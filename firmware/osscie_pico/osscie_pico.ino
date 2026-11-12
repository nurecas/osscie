// Osscie two-channel stream for Raspberry Pi Pico / Pico 2 (Arduino-Pico core by Earle Philhower).
// The ADC runs free in round-robin over GP26 (ADC0) and GP27 (ADC1), 12-bit, filled by DMA. Frames go out
// over native USB, so the baud rate setting in Osscie does not matter.
// Inputs take 0..3.3 V only: use a divider and clamp diodes for anything else, and never mains.

#include <hardware/adc.h>
#include <hardware/dma.h>

const uint8_t  CHANNELS = 2;
const uint32_t RATE = 100000;             // per channel; 2 x 100 kS/s x 2 bytes = 400 kB/s over USB
const uint16_t N = 1024;                  // samples per channel per frame
static uint16_t buf[2][N * CHANNELS];
static int dmaChan;
static volatile uint8_t done = 0xFF;
static uint8_t filling = 0;
static uint16_t seq = 0;

static uint16_t crc16(const uint8_t *p, size_t n, uint16_t crc = 0xFFFF) {
  while (n--) {
    crc ^= (uint16_t)(*p++) << 8;
    for (uint8_t i = 0; i < 8; i++) crc = (crc & 0x8000) ? (crc << 1) ^ 0x1021 : crc << 1;
  }
  return crc;
}

static void startDma(uint8_t b) {
  dma_channel_set_write_addr(dmaChan, buf[b], false);
  dma_channel_set_trans_count(dmaChan, N * CHANNELS, true);
}

static void onDma() {
  dma_hw->ints0 = 1u << dmaChan;
  done = filling;
  filling ^= 1;
  startDma(filling);
}

void setup() {
  Serial.begin(115200);
  adc_init();
  adc_gpio_init(26);
  adc_gpio_init(27);
  adc_select_input(0);
  adc_set_round_robin(0b00011);
  adc_fifo_setup(true, true, 1, false, false);
  adc_set_clkdiv(48000000.0f / (RATE * CHANNELS) - 1.0f);
  dmaChan = dma_claim_unused_channel(true);
  dma_channel_config c = dma_channel_get_default_config(dmaChan);
  channel_config_set_transfer_data_size(&c, DMA_SIZE_16);
  channel_config_set_read_increment(&c, false);
  channel_config_set_write_increment(&c, true);
  channel_config_set_dreq(&c, DREQ_ADC);
  dma_channel_configure(dmaChan, &c, buf[0], &adc_hw->fifo, N * CHANNELS, false);
  dma_channel_set_irq0_enabled(dmaChan, true);
  irq_set_exclusive_handler(DMA_IRQ_0, onDma);
  irq_set_enabled(DMA_IRQ_0, true);
  startDma(0);
  adc_run(true);
}

void loop() {
  if (done == 0xFF) return;
  uint8_t b = done;
  done = 0xFF;
  uint8_t hdr[20];
  const float scale = 3.3f / 4095.0f, offset = 0.0f;
  hdr[0] = 0xA5; hdr[1] = 0x5A; hdr[2] = 1; hdr[3] = 2 | ((CHANNELS - 1) << 4);
  memcpy(&hdr[4], &RATE, 4);
  hdr[8] = N & 0xFF; hdr[9] = N >> 8; hdr[10] = seq & 0xFF; hdr[11] = seq >> 8;
  memcpy(&hdr[12], &scale, 4); memcpy(&hdr[16], &offset, 4);
  for (uint32_t i = 0; i < N * CHANNELS; i++) buf[b][i] &= 0x0FFF; // drop the ADC error flag bit
  uint16_t crc = crc16(hdr + 2, 18);
  crc = crc16((const uint8_t *)buf[b], sizeof(buf[b]), crc);
  Serial.write(hdr, 20);
  Serial.write((const uint8_t *)buf[b], sizeof(buf[b]));
  uint8_t tail[2] = { (uint8_t)(crc & 0xFF), (uint8_t)(crc >> 8) };
  Serial.write(tail, 2);
  seq++;
}
