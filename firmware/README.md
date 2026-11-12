# Firmware for DIY scope probes

Sketches that stream the [Osscie protocol](../docs/PROTOCOL.md):

| Folder | Board | Link | Rate |
|---|---|---|---|
| `osscie_uno` | Arduino Uno or Nano | USB serial at 1 000 000 baud | 2 × 9.6 kS/s, 10-bit |
| `osscie_pico` | Raspberry Pi Pico or Pico 2 (Arduino-Pico core) | native USB serial | 2 × 100 kS/s, 12-bit |
| `osscie_esp32_ble` | ESP32 (Arduino-ESP32 3.x) | Bluetooth LE, Nordic UART | 2 × 2 kS/s, 12-bit |

Open the sketch in the Arduino IDE, pick the board and upload. In Osscie choose **USB serial** (or **Bluetooth**)
and select the board.

These sketches follow the documented protocol, but they have not been run on hardware in this repository's
tests (the browser side is tested with simulated devices). Treat them as starting points.

**Safety:** ADC pins take 0 to 3.3 V (Pico, ESP32) or 0 to 5 V (Uno). Put a divider, clamp diodes and a series
resistor in front of anything else. Never connect a microcontroller to mains.

**Bluetooth:** the ESP32 sketch's Nordic UART service is open (no pairing or encryption), so anyone nearby can
read the stream or take the connection. Use it for harmless test signals, or add BLE bonding with a passkey.
