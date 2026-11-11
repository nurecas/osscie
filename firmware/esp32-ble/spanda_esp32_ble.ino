// Spanda Bluetooth stream for ESP32 (Arduino-ESP32 core 3.x). Advertises the Nordic UART service as
// "Spanda ESP32" and sends two channels (GPIO 34 and 35, 12-bit) at 2 kS/s each as Spanda binary frames.
// Inputs take 0..3.3 V only: use a divider and clamp diodes for anything else, and never mains.

#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLE2902.h>

#define NUS_SERVICE "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
#define NUS_TX      "6e400003-b5a3-f393-e0a9-e50e24dcca9e"
#define NUS_RX      "6e400002-b5a3-f393-e0a9-e50e24dcca9e"

const uint8_t CHANNELS = 2;
const uint32_t RATE = 2000;
const uint16_t N = 32;
BLECharacteristic *tx;
bool connected = false;
uint16_t seq = 0;
uint16_t samples[N * CHANNELS];
uint16_t fillPos = 0;
uint32_t nextUs = 0;

class Callbacks : public BLEServerCallbacks {
  void onConnect(BLEServer *) override { connected = true; }
  void onDisconnect(BLEServer *s) override { connected = false; s->getAdvertising()->start(); }
};

static uint16_t crc16(const uint8_t *p, size_t n, uint16_t crc = 0xFFFF) {
  while (n--) {
    crc ^= (uint16_t)(*p++) << 8;
    for (uint8_t i = 0; i < 8; i++) crc = (crc & 0x8000) ? (crc << 1) ^ 0x1021 : crc << 1;
  }
  return crc;
}

void setup() {
  analogReadResolution(12);
  BLEDevice::init("Spanda ESP32");
  BLEDevice::setMTU(247);
  BLEServer *server = BLEDevice::createServer();
  server->setCallbacks(new Callbacks());
  BLEService *svc = server->createService(NUS_SERVICE);
  tx = svc->createCharacteristic(NUS_TX, BLECharacteristic::PROPERTY_NOTIFY);
  tx->addDescriptor(new BLE2902());
  svc->createCharacteristic(NUS_RX, BLECharacteristic::PROPERTY_WRITE);
  svc->start();
  BLEAdvertising *adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(NUS_SERVICE);
  adv->start();
  nextUs = micros();
}

void sendFrame() {
  uint8_t frame[20 + N * CHANNELS * 2 + 2];
  const float scale = 3.3f / 4095.0f, offset = 0.0f;
  frame[0] = 0xA5; frame[1] = 0x5A; frame[2] = 1; frame[3] = 2 | ((CHANNELS - 1) << 4);
  memcpy(&frame[4], &RATE, 4);
  frame[8] = N & 0xFF; frame[9] = N >> 8; frame[10] = seq & 0xFF; frame[11] = seq >> 8;
  memcpy(&frame[12], &scale, 4); memcpy(&frame[16], &offset, 4);
  memcpy(&frame[20], samples, N * CHANNELS * 2);
  uint16_t crc = crc16(frame + 2, 18 + N * CHANNELS * 2);
  frame[sizeof(frame) - 2] = crc & 0xFF; frame[sizeof(frame) - 1] = crc >> 8;
  // notifications carry at most MTU - 3 bytes; Spanda reassembles split frames
  for (size_t off = 0; off < sizeof(frame); off += 180) {
    size_t len = min((size_t)180, sizeof(frame) - off);
    tx->setValue(frame + off, len);
    tx->notify();
  }
  seq++;
}

void loop() {
  if ((int32_t)(micros() - nextUs) < 0) return;
  nextUs += 1000000UL / RATE;
  samples[fillPos++] = analogRead(34);
  samples[fillPos++] = analogRead(35);
  if (fillPos == N * CHANNELS) {
    fillPos = 0;
    if (connected) sendFrame();
  }
}
