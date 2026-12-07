# Universal DeckWrite OS Builder Kit (Modern + Legacy PC + Raspberry Pi 1–5 + 7" DSI Touchscreen)

Turn any PC (from Windows XP / 7 era 32-bit x86 up to modern 64-bit) or Raspberry Pi (Pi 1, Zero, 2, 3, 4, or 5) into a dedicated **DeckWrite DVD-Video Recorder Appliance** that boots straight into full-screen capture preview + real-time 2500 kbps / 96 kbps AC-3 DVD-RW recording, with remote control over your LAN (`http://<hostname>.local:3000`).

## 1. Legacy PC (Windows XP – Windows 7 Era)

### 32-bit x86 (Pentium 4, Pentium M, Athlon XP, Atom Netbooks)
Uses Debian 12 Bookworm (`686-pae` 32-bit kernel) + Firefox ESR kiosk + VESA/Intel/Radeon/Nouveau legacy Xorg drivers:
```bash
sudo ./build-legacy-pc-iso.sh --arch=i386
```

### 64-bit Legacy BIOS (Core 2 Duo, Athlon 64 X2, Win7-era PCs)
Uses Debian 13 Trixie (`amd64` Legacy BIOS MBR) + Chromium kiosk + legacy Xorg drivers:
```bash
sudo ./build-legacy-pc-iso.sh --arch=amd64
```

## 2. Modern PC (BIOS + UEFI `amd64`)
```bash
sudo ./build-pc-iso.sh
```

## 3. Raspberry Pi 1 – 5 (Includes Official 7" DSI Touchscreen Drivers)
All Raspberry Pi images include `rpi-ft5406`, `edt-ft5406`, `vc4-kms-v3d`, `display_auto_detect=1`, `xserver-xorg-input-libinput`, `matchbox-keyboard`, HDMI audio (`hdmi_drive=2`), and `max_usb_current=1`:

- **Raspberry Pi 1 (A/B/A+/B+) & Pi Zero 1st gen (`armel` ARMv6)**:
  ```bash
  sudo ./build-rpi-img.sh --model=pi1
  ```
- **Raspberry Pi 2 & Pi 3 32-bit (`armhf` ARMv7 — recommended for 1 GB RAM)**:
  ```bash
  sudo ./build-rpi-img.sh --model=pi2-3
  ```
- **Raspberry Pi 3 / 4 / 5 64-bit (`arm64` ARMv8)**:
  ```bash
  sudo ./build-rpi-img.sh --model=pi3-4-5
  ```

Flash any `.iso` or `.img` to USB / microSD with:
```bash
sudo dd if=<image_file> of=/dev/sdX bs=4M status=progress oflag=sync
```

## 4. Convert an Existing Debian 12/13 or Raspberry Pi OS Install
```bash
sudo ./convert-debian-to-deckwrite-os.sh
sudo reboot
```
Pass `--rpi-touch` if forcing Official 7" DSI Touchscreen configuration manually.
