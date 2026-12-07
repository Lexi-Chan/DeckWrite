# DeckWrite

A real-time Debian DVD-Video recorder web application, `.deb` package, and bootable **DeckWrite OS** appliance builder for modern PCs, legacy Windows XP–7 era PCs, and Raspberry Pi 1–5.

> [!WARNING]
> **Disclosure:** This entire project has been **vibecoded** and may not work reliably on every hardware setup, capture device, optical drive, or Linux distribution. **Please test with rewritable media (`DVD-RW` / `DVD+RW`) first.** If you run into any bugs, build failures, or hardware issues, please **file a report in GitHub Issues** with your OS/hardware details and command output.

---

## Features

- **Live Capture Preview & Audio Monitoring**
  - Browser WebRTC/MediaDevices live video + Web Audio stereo VU meter monitoring, or direct Linux V4L2 + ALSA/PulseAudio live preview.
  - Capture preview remains active before, during, and after recording ends.
- **Timed Real-Time DVD-Video Pipeline (Adaptive 2.35 GB Quality)**
  - Optional pre-recording quick disc format (`dvd+rw-format`).
  - **Adaptive 2.35 GB bitrate scaling:** Whenever less than `2.35 GB` is about to be burned to disc, DeckWrite automatically adapts video (`0500`–`9000 kbps` MPEG-2) and audio (`64`–`448 kbps` AC-3) quality to target `2.35 GB` cleanly, with an optional **Exact 2.35G** lock mode and `standard` / `legacy-fast` CPU profiles.
  - Automatic `dvdauthor` `VIDEO_TS` authoring with 10-minute chapter markers and `growisofs -dvd-compat` burning/finalization.
  - Automatic cleanup of temporary `.mpg` files and staging directories after each job.
- **Installable Debian `.deb` Package**
  - Bundles the production frontend and standalone Node server into `/opt/deckwrite`, registers a desktop entry, and installs `/usr/bin/deckwrite` (listening on port `3000`).
- **Universal DeckWrite OS Builder Kit (`os-builder/`)**
  - Dedicated kiosk appliance builders for:
    - **Modern PC (`amd64` BIOS + UEFI):** `os-builder/build-pc-iso.sh`
    - **Legacy XP-era 32-bit x86 PCs (`i386` Debian 12 Bookworm `686-pae` + Firefox ESR):** `os-builder/build-legacy-pc-iso.sh --arch=i386`
    - **Legacy Win7-era 64-bit BIOS PCs (`amd64`):** `os-builder/build-legacy-pc-iso.sh --arch=amd64`
    - **Raspberry Pi 1–5 (`pi1`, `pi2-3`, `pi3-4-5`) with Official 7" DSI Touchscreen drivers:** `os-builder/build-rpi-img.sh`
    - **Existing Debian 12/13 or Raspberry Pi OS in-place converter:** `os-builder/convert-debian-to-deckwrite-os.sh`

---

## Quick Start (Debian `.deb`)

1. Download `deckwrite_*_all.deb` from **GitHub Releases** (or build it locally—see below).
2. Install with `apt` so system dependencies (`ffmpeg`, `dvdauthor`, `dvd+rw-tools`, `genisoimage`, `v4l-utils`, `alsa-utils`, `nodejs`) are resolved automatically:

   ```bash
   sudo apt install ./deckwrite_1.1.0_all.deb
   ```

3. Add your user to the optical drive, video capture, and audio groups (then log out and back in):

   ```bash
   sudo usermod -aG cdrom,video,audio $USER
   ```

4. Launch `deckwrite` from your Applications menu or terminal and open `http://127.0.0.1:3000`.

---

## Development & Building from Source

### Requirements
- Node.js 24+ (or 20+)
- On Debian/Linux for building `.deb` packages: `dpkg-deb`, `tar`, `gzip`
- On Debian/Linux for real hardware recording: `ffmpeg`, `dvdauthor`, `dvd+rw-tools`, `genisoimage`, `v4l-utils`, `alsa-utils`

### Run in Development Mode
```bash
npm install
npm run dev
```
The server starts on `http://localhost:3000`.

### Build the `.deb` & OS Builder Kit Locally
```bash
npm run build:deb
```
Outputs to `dist-deb/`:
- `dist-deb/deckwrite_1.1.0_all.deb`
- `dist-deb/deckwrite-os-kit-1.1.0.tar.gz`

---

## Building Bootable DeckWrite OS Images

See [`os-builder/README.md`](./os-builder/README.md) for target-specific instructions covering modern PCs, XP/Windows 7-era legacy machines, Raspberry Pi 1–5 (with 7" DSI touchscreen support), and converting an existing Debian/Raspberry Pi OS system.

---

## GitHub Actions & Automated Releases

The workflow in [`.github/workflows/build.yml`](./.github/workflows/build.yml) runs on pushes to `main`/`master`, `v*` tags, pull requests, and manual `workflow_dispatch`:

- **Every non-PR build** lints (`tsc --noEmit`), compiles the `.deb` and OS kit tarball, verifies the `.deb` contents, and publishes both files to **GitHub Releases** via `softprops/action-gh-release@v3`.
- **Full bootable OS images** (`.iso.xz` and `.img.xz` for PC, Legacy PC, and Raspberry Pi 1–5) are built and attached to the release automatically on `v*` tags or when triggering the workflow manually with `build_os_images = true`.

---

## Reporting Problems

Because this codebase was entirely vibecoded, edge cases and broken hardware/distro combinations are expected. If something fails to build, boot, detect your drive, capture audio/video, or burn a disc, please **open an issue** on this repository with:

1. Your hardware specs (PC architecture or Raspberry Pi model, capture card, optical drive)
2. Your OS / Debian version or OS image target
3. Relevant terminal output, browser console errors, or DeckWrite command logs
