// Osscie two-channel stream for Arduino Uno / Nano (ATmega328P, 16 MHz).
// Samples A0 and A1 alternately at 19.2 kHz in total (9.6 kHz per channel, 10-bit) and sends Osscie binary
// frames at 1,000,000 baud. Set the source's baud rate to 1000000 in Osscie.
// Inputs take 0..5 V only: use a divider and clamp diodes for anything else, and never mains.

#include <avr/interrupt.h>

const uint8_t  CHANNELS = 2;
const uint16_t N = 128;                   // samples per channel per frame
const uint32_t RATE = 9600;               // per channel
volatile uint16_t buf[2][N * CHANNELS];
volatile uint8_t fill = 0;                // buffer being filled
volatile uint16_t pos = 0;
volatile bool ready[2] = {false, false};
uint16_t seq = 0;

static uint16_t crc_byte(uint16_t crc, uint8_t b) {
  crc ^= (uint16_t)b << 8;
  for (uint8_t i = 0; i < 8; i++) crc = (crc & 0x8000) ? (crc << 1) ^ 0x1021 : crc << 1;
  return crc;
}

static uint16_t put(uint16_t crc, uint8_t b, bool count) {
  Serial.write(b);
  return count ? crc_byte(crc, b) : crc;
}

void setup() {
  Serial.begin(1000000);
  ADMUX = _BV(REFS0);                     // AVcc reference, channel 0
  ADCSRA = _BV(ADEN) | _BV(ADPS2) | _BV(ADPS1); // prescaler 64: 250 kHz ADC clock
  ADCSRA |= _BV(ADSC);
  cli();
  TCCR1A = 0;
  TCCR1B = _BV(WGM12) | _BV(CS10);        // CTC, no prescaler
  OCR1A = (F_CPU / (RATE * CHANNELS)) - 1;
  TIMSK1 = _BV(OCIE1A);
  sei();
}

ISR(TIMER1_COMPA_vect) {
  uint16_t v = ADC;                       // result of the conversion started last time
  uint8_t ch = pos % CHANNELS;
  ADMUX = _BV(REFS0) | ((ch + 1) % CHANNELS);
  ADCSRA |= _BV(ADSC);
  buf[fill][pos++] = v;
  if (pos == N * CHANNELS) { ready[fill] = true; fill ^= 1; pos = 0; }
}

void send(uint8_t b) {
  uint16_t crc = 0xFFFF;
  const float scale = 5.0f / 1023.0f, offset = 0.0f;
  uint8_t hdr[20];
  hdr[0] = 0xA5; hdr[1] = 0x5A; hdr[2] = 1; hdr[3] = 2 | ((CHANNELS - 1) << 4);
  hdr[4] = RATE & 0xFF; hdr[5] = (RATE >> 8) & 0xFF; hdr[6] = (RATE >> 16) & 0xFF; hdr[7] = (RATE >> 24) & 0xFF;
  hdr[8] = N & 0xFF; hdr[9] = N >> 8; hdr[10] = seq & 0xFF; hdr[11] = seq >> 8;
  memcpy(&hdr[12], &scale, 4); memcpy(&hdr[16], &offset, 4);
  for (uint8_t i = 0; i < 20; i++) crc = put(crc, hdr[i], i >= 2);
  for (uint16_t i = 0; i < N * CHANNELS; i++) {
    uint16_t v = buf[b][i];
    crc = put(crc, v & 0xFF, true);
    crc = put(crc, v >> 8, true);
  }
  Serial.write(crc & 0xFF); Serial.write(crc >> 8);
  seq++;
}

void loop() {
  for (uint8_t b = 0; b < 2; b++) {
    if (ready[b]) { send(b); ready[b] = false; }
  }
}
