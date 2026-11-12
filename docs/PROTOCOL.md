# Spanda stream protocol

Any device that can write bytes over USB serial or Bluetooth (Nordic UART service) can feed Spanda. There are
two formats; Spanda detects which one it is receiving.

## 1. Binary frames (recommended)

All multi-byte fields are little-endian.

| Offset | Size | Field | Notes |
|---|---|---|---|
| 0 | 1 | sync `0xA5` | |
| 1 | 1 | sync `0x5A` | |
| 2 | 1 | version | `1` |
| 3 | 1 | format | bits 0-3: sample type (0 `u8`, 1 `i8`, 2 `u16`, 3 `i16`, 4 `f32`); bits 4-5: channels − 1 (1 to 4); bits 6-7: 0 |
| 4 | 4 | sample rate | Hz per channel, 1 to 100 000 000 (`u32`) |
| 8 | 2 | N | samples per channel in this frame, 1 to 4096 (`u16`) |
| 10 | 2 | sequence | increments by one per frame, wraps at 65535; a jump marks lost data |
| 12 | 4 | scale | volts per LSB (`f32`, finite, not 0) |
| 16 | 4 | offset | volts added after scaling (`f32`) |
| 20 | N × channels × size | samples | interleaved: ch0, ch1, …, ch0, ch1, … |
| end | 2 | CRC | CRC-16/CCITT-FALSE (poly `0x1021`, init `0xFFFF`) over bytes 2 to the end of the samples |

Volts = raw × scale + offset. A 12-bit ADC on 3.3 V sends `u16` with scale `3.3 / 4095` and offset `0`;
with a divider or an offset front end, put its gain and offset into those two fields.

Spanda checks every header field and the CRC; anything that fails is skipped byte by byte until the next valid
frame, so a device can start sending at any time. The reference encoder is `encodeFrame()` in
`src/sources/serialProtocol.js`; `crc16("123456789")` is `0x29B1`.

## 2. Text lines

Lines of numbers separated by spaces, commas, tabs or semicolons, as Arduino's Serial Plotter accepts:

```
0.12 1.98
a:0.13,b:1.97
```

Up to four values per line become CH1 to CH4 (`label:value` pairs are accepted; the labels are not shown). Text carries no
timing, so Spanda estimates the sample rate from how fast lines arrive, or uses the rate set in the source
settings. Text is limited by the serial link to a few thousand samples per second; use binary frames for more.

## Bluetooth

Advertise the Nordic UART service `6e400001-b5a3-f393-e0a9-e50e24dcca9e` (or a name starting with
`Spanda`) and send the same bytes as notifications on `6e400003-b5a3-f393-e0a9-e50e24dcca9e`. Frames may be
split across notifications.

## Safety

Microcontroller ADC pins take 0 to 3.3 V (or 5 V on a classic Arduino). Measure anything else through a
divider, clamp diodes and a series resistor, and never connect anything to mains.

## Bluetooth security

The Nordic UART service in the ESP32 sketch is open: no pairing, no encryption. Anyone within range can read the
stream or take the one connection while it is free. Stream only harmless test signals this way, or add pairing
(BLE bonding with a passkey) to the sketch before using it near others.
