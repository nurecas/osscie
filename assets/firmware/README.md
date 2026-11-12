# Scope firmware

These files are the open-source **fx2lafw** firmware from the sigrok project, unmodified:

| File | Scope | SHA-256 |
|---|---|---|
| `fx2lafw-hantek-6022be.fw` | Hantek 6022BE | `5a4df01996ec362b5f9956aa0eb0ba9d717d0d71b4e1b2e4ee730a5cb56132f9` |
| `fx2lafw-hantek-6022bl.fw` | Hantek 6022BL | `e31eb54405e05073b39efb44968254305cd3442228f1f493a691015e04fa6c4b` |
| `fx2lafw-sainsmart-dds120.fw` | SainSmart DDS120 | `2b09880e5b3c49d13dd7b0269eab8d4f1462679e918f74ede3a58a4d87b212db` |

- Version: sigrok-firmware-fx2lafw 0.1.7 (Ubuntu package 0.1.7-1).
- Licence: GNU General Public License, version 2 or later (see `COPYING`).
- Source of these exact builds (GPL): the Ubuntu source package 0.1.7-1,
  http://archive.ubuntu.com/ubuntu/pool/universe/s/sigrok-firmware-fx2lafw/sigrok-firmware-fx2lafw_0.1.7.orig.tar.gz
  with its packaging (`sigrok-firmware-fx2lafw_0.1.7-1.dsc` and `sigrok-firmware-fx2lafw_0.1.7-1.debian.tar.xz` in the
  same folder). Upstream: https://sigrok.org/wiki/Fx2lafw and https://github.com/sigrokproject/sigrok-firmware-fx2lafw.

Osscie checks each file's SHA-256 against the values above before uploading it. The firmware goes into the
scope's RAM over USB each time the scope is plugged in; nothing is written to the scope permanently.
