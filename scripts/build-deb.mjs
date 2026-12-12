import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const pkgName = 'deckwrite';
const pkgVersion = (process.env.DECKWRITE_VERSION || '1.1.0').trim();
const pkgArch = 'all';
const debFilename = `${pkgName}_${pkgVersion}_${pkgArch}.deb`;

const distFrontend = path.join(rootDir, 'dist');
const stagingRoot = path.join(rootDir, '.deb-staging');
const outDir = path.join(rootDir, 'dist-deb');
const outDeb = path.join(outDir, debFilename);

if (!fs.existsSync(path.join(distFrontend, 'index.html'))) {
  console.error('Frontend dist/ not found. Run "npm run build" first.');
  process.exit(1);
}

// Clean previous staging and older versioned Debian / OS Kit packages
fs.rmSync(stagingRoot, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
for (const oldFile of fs.readdirSync(outDir)) {
  if (/^deckwrite_.*_all\.deb$/.test(oldFile) || /^deckwrite-os-kit-.*\.tar\.gz$/.test(oldFile)) {
    fs.rmSync(path.join(outDir, oldFile), { force: true });
  }
}

// Create Debian FHS directories
const dirs = [
  'DEBIAN',
  'opt/deckwrite',
  'opt/deckwrite/dist',
  'usr/bin',
  'usr/lib/systemd/user',
  'usr/share/applications',
  'usr/share/icons/hicolor/scalable/apps',
  'usr/share/doc/deckwrite',
];
for (const d of dirs) {
  fs.mkdirSync(path.join(stagingRoot, d), { recursive: true, mode: 0o755 });
}

// 1. Bundle standalone CJS server (excludes vite dev-only dependency)
const bundledServerPath = path.join(stagingRoot, 'opt/deckwrite/server.cjs');
console.log('Bundling standalone server.cjs...');
execFileSync(
  path.join(rootDir, 'node_modules/.bin/esbuild'),
  [
    path.join(rootDir, 'server.ts'),
    '--bundle',
    '--platform=node',
    '--target=node20',
    '--format=cjs',
    '--external:vite',
    `--outfile=${bundledServerPath}`,
  ],
  { stdio: 'inherit', cwd: rootDir }
);

// 2. Copy Vite production dist/ assets
console.log('Copying frontend dist/ assets...');
fs.cpSync(distFrontend, path.join(stagingRoot, 'opt/deckwrite/dist'), {
  recursive: true,
});

// 3. Launcher script /usr/bin/deckwrite
const launcherScript = `#!/bin/bash
set -e

PORT="\${DECKWRITE_PORT:-3000}"
HEADLESS=0
STOP_ONLY=0

for arg in "$@"; do
  case "$arg" in
    --headless)
      HEADLESS=1
      ;;
    --stop)
      STOP_ONLY=1
      ;;
    --port=*)
      PORT="\${arg#*=}"
      ;;
    --help|-h)
      echo "DeckWrite Real-Time DVD-Video Recorder"
      echo "Usage: deckwrite [--headless] [--stop] [--port=3000]"
      exit 0
      ;;
  esac
done

RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/tmp}"
PID_FILE="$RUNTIME_DIR/deckwrite.pid"
LOG_FILE="$RUNTIME_DIR/deckwrite.log"

if [ "$STOP_ONLY" -eq 1 ]; then
  if [ -f "$PID_FILE" ]; then
    OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
      kill "$OLD_PID"
      echo "Stopped DeckWrite (PID $OLD_PID)."
    fi
    rm -f "$PID_FILE"
  else
    echo "DeckWrite is not running."
  fi
  exit 0
fi

NODE_BIN="$(command -v node || echo /usr/bin/node)"

is_listening() {
  "$NODE_BIN" -e "fetch('http://127.0.0.1:\${PORT}/api/job/state').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null
}

if ! is_listening; then
  cd /opt/deckwrite
  NODE_ENV=production PORT="$PORT" nohup "$NODE_BIN" /opt/deckwrite/server.cjs >"$LOG_FILE" 2>&1 &
  SERVER_PID=$!
  echo "$SERVER_PID" > "$PID_FILE"

  for _ in $(seq 1 50); do
    if is_listening; then
      break
    fi
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
      echo "DeckWrite server exited unexpectedly. Log ($LOG_FILE):" >&2
      cat "$LOG_FILE" >&2 || true
      exit 1
    fi
    sleep 0.2
  done
fi

URL="http://127.0.0.1:$PORT"
echo "DeckWrite running at $URL"

if [ "$HEADLESS" -eq 0 ]; then
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$URL" >/dev/null 2>&1 &
  elif command -v chromium >/dev/null 2>&1; then
    chromium "$URL" >/dev/null 2>&1 &
  elif command -v chromium-browser >/dev/null 2>&1; then
    chromium-browser "$URL" >/dev/null 2>&1 &
  elif command -v firefox >/dev/null 2>&1; then
    firefox "$URL" >/dev/null 2>&1 &
  elif command -v firefox-esr >/dev/null 2>&1; then
    firefox-esr "$URL" >/dev/null 2>&1 &
  fi
else
  wait "$SERVER_PID" 2>/dev/null || true
fi
`;
const launcherPath = path.join(stagingRoot, 'usr/bin/deckwrite');
fs.writeFileSync(launcherPath, launcherScript, { mode: 0o755 });

// 4. Systemd user service
const systemdUnit = `[Unit]
Description=DeckWrite Real-Time DVD-Video Recorder
After=network.target sound.target

[Service]
Type=simple
WorkingDirectory=/opt/deckwrite
Environment=NODE_ENV=production
Environment=PORT=3000
ExecStart=/usr/bin/node /opt/deckwrite/server.cjs
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
`;
fs.writeFileSync(
  path.join(stagingRoot, 'usr/lib/systemd/user/deckwrite.service'),
  systemdUnit,
  { mode: 0o644 }
);

// 5. FreeDesktop .desktop entry
const desktopEntry = `[Desktop Entry]
Version=1.0
Type=Application
Name=DeckWrite DVD Recorder
GenericName=Real-Time DVD-Video Recorder
Comment=Record live capture card video & audio to DVD-RW with automatic dvdauthor finalization
Exec=/usr/bin/deckwrite
Icon=deckwrite
Terminal=false
Categories=AudioVideo;Video;Recorder;DiscBurning;
StartupNotify=true
`;
fs.writeFileSync(
  path.join(stagingRoot, 'usr/share/applications/deckwrite.desktop'),
  desktopEntry,
  { mode: 0o644 }
);

// 6. SVG App Icon
const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">
  <rect width="128" height="128" rx="24" fill="#0B0D10"/>
  <circle cx="64" cy="64" r="44" fill="#181C24" stroke="#334155" stroke-width="4"/>
  <circle cx="64" cy="64" r="14" fill="#0B0D10" stroke="#94A3B8" stroke-width="3"/>
  <circle cx="96" cy="32" r="10" fill="#DC2626"/>
</svg>
`;
fs.writeFileSync(
  path.join(stagingRoot, 'usr/share/icons/hicolor/scalable/apps/deckwrite.svg'),
  iconSvg,
  { mode: 0o644 }
);

// 7. Copyright doc (good Debian packaging hygiene)
const copyrightTxt = `Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/
Upstream-Name: deckwrite
Source: local

Files: *
Copyright: 2026 DeckWrite
License: MIT
 Permission is hereby granted, free of charge, to any person obtaining a copy
 of this software to deal in the Software without restriction.
`;
fs.writeFileSync(
  path.join(stagingRoot, 'usr/share/doc/deckwrite/copyright'),
  copyrightTxt,
  { mode: 0o644 }
);

// Compute installed size in KiB
function dirSizeKb(dir) {
  let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      bytes += dirSizeKb(full) * 1024;
    } else {
      bytes += fs.statSync(full).size;
    }
  }
  return Math.ceil(bytes / 1024);
}
const installedSizeKb = dirSizeKb(path.join(stagingRoot, 'opt')) + dirSizeKb(path.join(stagingRoot, 'usr'));

// 8. DEBIAN/control
const controlContent = `Package: ${pkgName}
Version: ${pkgVersion}
Section: video
Priority: optional
Architecture: ${pkgArch}
Installed-Size: ${installedSizeKb}
Maintainer: DeckWrite Maintainers <deckwrite@localhost>
Depends: nodejs (>= 18), ffmpeg, dvdauthor, dvd+rw-tools, genisoimage | xorriso, eject, v4l-utils, alsa-utils
Recommends: pulseaudio-utils | pipewire-pulse, xdg-utils
Description: Real-time DVD-Video recorder and disc burner for Debian 13
 DeckWrite captures live video and selectable audio in real time at
 2500 kbps MPEG-2 video and 96 kbps AC-3 audio, formats DVD-RW media
 beforehand via dvd+rw-format, runs timed recordings (e.g. 2 hours),
 authors standalone-player compatible VIDEO_TS structures via dvdauthor,
 burns finalized discs with growisofs -dvd-compat, and deletes temporary
 MPG files after burning while keeping live A/V preview active.
`;
fs.writeFileSync(path.join(stagingRoot, 'DEBIAN/control'), controlContent, {
  mode: 0o644,
});

// 9. DEBIAN/postinst & DEBIAN/prerm
const postinst = `#!/bin/sh
set -e
chmod 0755 /usr/bin/deckwrite
pkill -f '/opt/deckwrite/server\\.cjs' >/dev/null 2>&1 || true
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi
echo ""
echo "DeckWrite installed."
echo "Ensure your desktop user belongs to cdrom, video, and audio groups:"
echo "  sudo usermod -aG cdrom,video,audio \\$USER"
echo "Run 'deckwrite' from your Applications menu or terminal (http://127.0.0.1:3000)."
echo ""
`;
fs.writeFileSync(path.join(stagingRoot, 'DEBIAN/postinst'), postinst, {
  mode: 0o755,
});

const prerm = `#!/bin/sh
set -e
if [ -n "\${XDG_RUNTIME_DIR:-}" ] && [ -f "$XDG_RUNTIME_DIR/deckwrite.pid" ]; then
  kill "$(cat "$XDG_RUNTIME_DIR/deckwrite.pid")" 2>/dev/null || true
  rm -f "$XDG_RUNTIME_DIR/deckwrite.pid"
fi
`;
fs.writeFileSync(path.join(stagingRoot, 'DEBIAN/prerm'), prerm, {
  mode: 0o755,
});

// 10. Build .deb with dpkg-deb
console.log(`Building ${outDeb}...`);
execFileSync('dpkg-deb', ['--root-owner-group', '--build', stagingRoot, outDeb], {
  stdio: 'inherit',
});

// Clean staging
fs.rmSync(stagingRoot, { recursive: true, force: true });

console.log(`Built ${outDeb} (${fs.statSync(outDeb).size} bytes)`);

// 11. Build Universal DeckWrite OS Builder Kit tarball (includes .deb + PC ISO + RPi ARM64 + Converter)
const osBuilderSrc = path.join(rootDir, 'os-builder');
if (fs.existsSync(osBuilderSrc)) {
  const kitName = `deckwrite-os-kit-${pkgVersion}`;
  const kitStaging = path.join(rootDir, '.kit-staging');
  const kitFolder = path.join(kitStaging, kitName);
  const outTar = path.join(outDir, `${kitName}.tar.gz`);

  fs.rmSync(kitStaging, { recursive: true, force: true });
  fs.mkdirSync(kitFolder, { recursive: true });
  fs.cpSync(osBuilderSrc, kitFolder, { recursive: true });
  fs.copyFileSync(outDeb, path.join(kitFolder, debFilename));
  fs.writeFileSync(path.join(kitFolder, 'VERSION'), `${pkgVersion}\n`, 'utf8');

  // Ensure all shell scripts inside the kit are executable
  for (const rel of [
    'build-pc-iso.sh',
    'build-legacy-pc-iso.sh',
    'build-rpi-img.sh',
    'convert-debian-to-deckwrite-os.sh',
    'common/deckwrite-kiosk.sh',
  ]) {
    const p = path.join(kitFolder, rel);
    if (fs.existsSync(p)) fs.chmodSync(p, 0o755);
  }

  execFileSync('tar', ['-czf', outTar, '-C', kitStaging, kitName], {
    stdio: 'inherit',
  });
  fs.rmSync(kitStaging, { recursive: true, force: true });
  console.log(`Built ${outTar} (${fs.statSync(outTar).size} bytes)`);
}
