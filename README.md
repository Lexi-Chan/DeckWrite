# DeckWrite

A cross-platform, real-time DVD-Video recorder web application for **Linux/Debian**, **Windows**, and **macOS**, plus a `.deb` package and bootable **DeckWrite OS** appliance builder for modern PCs, legacy Windows XP–7 era PCs, and Raspberry Pi 1–5.

> [!WARNING]
> **Disclosure:** This entire project has been **vibecoded** and may not work reliably on every hardware setup, capture device, optical drive, or OS version. **Please test with rewritable media (`DVD-RW` / `DVD+RW`) first.** If you run into any bugs, build failures, or hardware issues, please **file a report in GitHub Issues** with your OS/hardware details and command output.

---

## Features

- **Cross-Platform Capture & Hardware Burn Pipeline**
  - **Linux / Debian 13:** Direct V4L2 + PulseAudio/ALSA or browser capture, `dvd+rw-format`, `dvdauthor`, and `growisofs -dvd-compat`.
  - **Windows 10 / 11:** Browser capture or DirectShow (`ffmpeg -f dshow`), native **Windows IMAPI2** (`MsftDiscFormat2Erase` / `MsftDiscFormat2Data`) UDF 1.02 DVD-RW formatting, burning, and tray eject with no external burning software needed.
  - **macOS (Apple Silicon & Intel):** Browser capture or AVFoundation (`ffmpeg -f avfoundation`), native `drutil` erase/eject, and `hdiutil makehybrid` + `hdiutil burn` UDF 1.02 DVD-Video burning.
- **Pre-Format Detection**
  - Clicking **Format Now** marks the selected drive as pre-formatted, transforming the main action into **Record & Burn** so formatting is skipped when the job starts. Jumping straight to recording formats the disc automatically beforehand.
- **Adaptive 2.35 GB Quality**
  - Whenever less than `2.35 GB` is about to be burned to disc, DeckWrite automatically adapts MPEG-2 video (`0500`–`9000 kbps`) and AC-3 audio (`64`–`448 kbps`) to target `2.35 GB` cleanly, with an optional **Exact 2.35G** lock mode and `standard` / `legacy-fast` CPU profiles.
- **UPnP Discovery & DeckWrite Remote (Android 4.4–Latest & iOS 8–27)**
  - Every computer version (Linux, Windows, macOS) runs a UPnP SSDP responder (`239.255.255.250:1900`), SOAP control service (`/upnp/control`), recording scheduler (`/api/schedule`), live MJPEG capture preview (`/api/remote/preview.mjpeg`), and an ultra-compatible ES5 remote web UI at `http://<host-ip>:3000/remote` for Android 4.4 WebView and iOS 8 Safari.
  - Native **DeckWrite Remote** mobile projects live in [`mobile/android/`](./mobile/android) (`minSdk 19` Android 4.4 KitKat – SDK 35) and [`mobile/ios/`](./mobile/ios) (Objective-C/UIKit, `iOS 8.0` – `iOS 27`).
- **Universal DeckWrite OS Builder Kit (`os-builder/`)**
  - Dedicated kiosk appliance builders for Modern PCs (`amd64`), Legacy XP-era 32-bit x86 (`i386`), Legacy Win7-era 64-bit (`amd64`), Raspberry Pi 1–5 (`pi1`, `pi2-3`, `pi3-4-5` with Official 7" DSI Touchscreen drivers), and existing Debian/Raspberry Pi OS converters.

---

## Quick Start

### Windows (`.zip`)
1. Download `deckwrite-*-windows-x64.zip` from **GitHub Releases** (GitHub Release builds bundle portable `node.exe`).
2. Extract the archive and run `DeckWrite.bat`, or run `powershell -ExecutionPolicy Bypass -File Install-DeckWrite-Windows.ps1` to install Desktop & Start Menu shortcuts in `%LOCALAPPDATA%\DeckWrite`.
3. Install `ffmpeg` (`winget install Gyan.FFmpeg`) and `dvdauthor` (`choco install dvdauthor`, or place `dvdauthor.exe` in the `bin\` folder). Optical formatting and burning use Windows' built-in IMAPI2 engine.

### macOS (`.dmg` or `.tar.gz`)
1. Download `deckwrite-*-macos-universal.dmg` (or `.tar.gz`) from **GitHub Releases**.
2. Install prerequisites via Homebrew:
   ```bash
   brew install node ffmpeg dvdauthor
   ```
3. Run `./install-macos.sh` (or drag `DeckWrite.app` into `/Applications`). Optical drive detection, erasing, and UDF burning use built-in `drutil` and `hdiutil`.

### Debian / Linux (`.deb` or APT Repository)
1. **APT Repository (GitHub Pages):** Once GitHub Pages is deployed from this repo's `docs/` Jekyll site (via GitHub Actions or branch `/docs`), add `https://<user>.github.io/<repo>/debian`:
   ```bash
   echo "deb [trusted=yes] https://<user>.github.io/<repo>/debian stable main" | sudo tee /etc/apt/sources.list.d/deckwrite.list
   sudo apt update && sudo apt install deckwrite
   ```
2. **Or install manually from GitHub Releases:**
   ```bash
   sudo apt install ./deckwrite_1.1.0_all.deb
   sudo usermod -aG cdrom,video,audio $USER
   ```
3. Log out/in if needed, then run `deckwrite` and open `http://127.0.0.1:3000`.

### DeckWrite Remote (Android 4.4+ & iOS 8–27)
- **iOS Jailbreak Repo (Cydia / Zebra / Sileo, iOS 8–27 Rootful & Rootless):** Add your GitHub Pages root URL (`https://<user>.github.io/<repo>/`) in Cydia, Zebra, or Sileo, or open it in Safari for one-tap install links (`io.deckwrite.remote`).
- **iOS Sideload (`.ipa`):** Sideload `deckwrite-remote-1.1.0-ios.ipa` from GitHub Releases (TrollStore, AltStore, Sideloadly) or build [`mobile/ios/DeckWriteRemote.xcodeproj`](./mobile/ios/DeckWriteRemote.xcodeproj) in Xcode.
- **Android (`4.4 KitKat` – Latest Android):** Sideload `deckwrite-remote-1.1.0-android.apk` from GitHub Releases or build [`mobile/android/`](./mobile/android) with Android Studio / Gradle.
- **No-Install Legacy Web Browser:** On any Android 4.4 or iOS 8 device on the same Wi-Fi, open `http://<computer-ip>:3000/remote` (or view live endpoints in the desktop **Remote / UPnP** tab).

---

## Development & Building Packages Locally

```bash
npm install
npm run dev                 # Start dev server on http://localhost:3000
npm run build:deb           # Build Debian .deb + OS kit tarball -> dist-deb/
npm run build:windows       # Build Windows x64 ZIP -> dist-deb/
npm run build:macos         # Build macOS .app tarball -> dist-deb/
npm run build:ios           # Build iOS 8-27 .ipa + rootful & rootless .deb -> dist-deb/
npm run build:repo          # Build Debian APT + Cydia/Zebra/Sileo Jekyll repo -> docs/
npm run build:crossplatform # Build Windows, macOS, and Android/iOS source bundles -> dist-deb/
```

---

## GitHub Actions & Automated Releases

The workflow in [`.github/workflows/build.yml`](./.github/workflows/build.yml) builds all desktop and mobile packages across **Ubuntu** and **Windows** runners on pushes to `main`/`master` and `v*` tags, publishes to **GitHub Releases** via `softprops/action-gh-release@v3`, and builds/deploys the **Jekyll GitHub Pages** Debian APT + Cydia/Zebra/Sileo repository (`docs/`):
- `deckwrite_*_all.deb` & `deckwrite-os-kit-*.tar.gz`
- `deckwrite-*-windows-x64.zip` (with bundled portable `node.exe`)
- `deckwrite-*-macos-universal.tar.gz`
- `deckwrite-remote-*-android.apk`, `deckwrite-remote-*-ios.ipa`, `deckwrite-remote_*_iphoneos-arm.deb`, `deckwrite-remote_*_iphoneos-arm64.deb`, `deckwrite-remote-*-android-source.zip`, & `deckwrite-remote-*-ios-source.zip`
- Bootable PC, Legacy x86, and Raspberry Pi `.iso.xz`/`.img.xz` images (on `v*` tags or manual `build_os_images = true`)

---

## Reporting Problems

Because this codebase was entirely vibecoded, edge cases and broken hardware/OS combinations are expected. If something fails to build, boot, detect your drive, capture audio/video, discover devices over UPnP, or burn a disc, please **open an issue** on this repository with your OS version, hardware specs (PC/Mac/RPi, capture card, optical drive, mobile OS version), and terminal or DeckWrite log output.

