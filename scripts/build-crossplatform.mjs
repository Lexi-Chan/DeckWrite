import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const pkgVersion = (process.env.DECKWRITE_VERSION || '1.1.0').trim();
const buildNumberRaw = (process.env.DECKWRITE_BUILD_NUMBER || '').trim();
const distFrontend = path.join(rootDir, 'dist');
const outDir = path.join(rootDir, 'dist-deb');

const args = new Set(process.argv.slice(2));
const hasFilter =
  args.has('--windows') ||
  args.has('--macos') ||
  args.has('--mobile') ||
  args.has('--roku');
const doWindows = !hasFilter || args.has('--windows');
const doMacos = !hasFilter || args.has('--macos');
const doMobile = !hasFilter || args.has('--mobile');
const doRoku = !hasFilter || args.has('--roku') || args.has('--mobile');
const bundleNode = args.has('--bundle-node');
const buildDmg = args.has('--dmg');

if ((doWindows || doMacos) && !fs.existsSync(path.join(distFrontend, 'index.html'))) {
  console.error('Frontend dist/ not found. Run "npm run build" first.');
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });

function cleanOutDirMatching(regex) {
  for (const name of fs.readdirSync(outDir)) {
    if (regex.test(name)) {
      fs.rmSync(path.join(outDir, name), { force: true });
    }
  }
}

// Pure-Node CRC32 + PKZIP writer (works identically on Linux, macOS, Windows with zero external tools)
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date) {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const mins = date.getMinutes();
  const secs = Math.floor(date.getSeconds() / 2);
  const dosTime = (hours << 11) | (mins << 5) | secs;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

const IGNORED_DIRS = new Set(['.gradle', 'build', 'DerivedData', 'xcuserdata', '.git', 'node_modules']);

function collectFilesRecursively(baseDir, relPrefix = '') {
  const entries = [];
  for (const item of fs.readdirSync(baseDir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(item.name)) continue;
    const fullPath = path.join(baseDir, item.name);
    const zipRel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
    if (item.isDirectory()) {
      entries.push(...collectFilesRecursively(fullPath, zipRel));
    } else if (item.isFile()) {
      entries.push({ fullPath, zipRel: zipRel.replace(/\\/g, '/') });
    }
  }
  return entries;
}

function writeZipArchive(sourceDir, outZipPath, rootFolderName) {
  const files = collectFilesRecursively(sourceDir, rootFolderName);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const raw = fs.readFileSync(file.fullPath);
    const stat = fs.statSync(file.fullPath);
    const compressed = zlib.deflateRawSync(raw, { level: 6 });
    const useDeflate = compressed.length < raw.length;
    const payload = useDeflate ? compressed : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);
    const nameBuf = Buffer.from(file.zipRel, 'utf8');
    const { dosTime, dosDate } = toDosTimeDate(stat.mtime);

    // Local file header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    // Central directory header (46 bytes + name)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x031e, 4); // version made by (Unix 3.0)
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    const posixMode = (stat.mode & 0o111) !== 0 ? 0o100755 : 0o100644;
    centralHeader.writeUInt32LE((posixMode << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset >>> 0, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralSize = centralParts.reduce((acc, b) => acc + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize >>> 0, 12);
  eocd.writeUInt32LE(offset >>> 0, 16);
  eocd.writeUInt16LE(0, 20);

  const archiveBuf = Buffer.concat([...localParts, ...centralParts, eocd]);
  fs.writeFileSync(outZipPath, archiveBuf);
}

// 1. Bundle standalone server.cjs once via esbuild JS API
const tempBuildDir = path.join(rootDir, '.cross-staging');
fs.rmSync(tempBuildDir, { recursive: true, force: true });
fs.mkdirSync(tempBuildDir, { recursive: true });

const sharedServerCjs = path.join(tempBuildDir, 'server.cjs');
if (doWindows || doMacos) {
  const esbuild = await import('esbuild');
  console.log('Bundling cross-platform standalone server.cjs...');
  await esbuild.build({
    entryPoints: [path.join(rootDir, 'server.ts')],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: ['vite'],
    outfile: sharedServerCjs,
  });
}

// 2. Build Windows Package (.zip)
if (doWindows) {
  cleanOutDirMatching(/^deckwrite-.*-windows-x64\.zip$/);
  const winFolderName = 'deckwrite-windows';
  const winStage = path.join(tempBuildDir, winFolderName);
  const outWinZip = path.join(outDir, `deckwrite-${pkgVersion}-windows-x64.zip`);

  fs.mkdirSync(path.join(winStage, 'app', 'dist'), { recursive: true });
  fs.mkdirSync(path.join(winStage, 'bin'), { recursive: true });

  fs.copyFileSync(sharedServerCjs, path.join(winStage, 'app', 'server.cjs'));
  fs.cpSync(distFrontend, path.join(winStage, 'app', 'dist'), {
    recursive: true,
  });

  if (bundleNode && process.platform === 'win32') {
    fs.mkdirSync(path.join(winStage, 'node'), { recursive: true });
    fs.copyFileSync(process.execPath, path.join(winStage, 'node', 'node.exe'));
    console.log(`Bundled portable node.exe from ${process.execPath}`);
  }

  const deckwriteBat = `@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0app"

if "%DECKWRITE_PORT%"=="" (
  set "PORT=3000"
) else (
  set "PORT=%DECKWRITE_PORT%"
)

set "HEADLESS=0"
set "STOP_ONLY=0"

:parse_args
if "%~1"=="" goto args_done
if /I "%~1"=="--headless" set "HEADLESS=1"
if /I "%~1"=="--stop" set "STOP_ONLY=1"
set "ARG=%~1"
if /I "!ARG:~0,7!"=="--port=" set "PORT=!ARG:~7!"
shift
goto parse_args
:args_done

set "PID_FILE=%LOCALAPPDATA%\\DeckWrite\\deckwrite.pid"
set "LOG_FILE=%LOCALAPPDATA%\\DeckWrite\\deckwrite.log"
set "ERR_FILE=%LOCALAPPDATA%\\DeckWrite\\deckwrite.err.log"
if not exist "%LOCALAPPDATA%\\DeckWrite" mkdir "%LOCALAPPDATA%\\DeckWrite" >nul 2>nul

if "%STOP_ONLY%"=="1" (
  if exist "%PID_FILE%" (
    set /p OLD_PID=<"%PID_FILE%"
    if not "!OLD_PID!"=="" taskkill /PID !OLD_PID! /F >nul 2>nul
    del "%PID_FILE%" >nul 2>nul
    echo Stopped DeckWrite server.
  ) else (
    echo DeckWrite PID file not found.
  )
  exit /b 0
)

set "NODE_BIN="
if exist "%~dp0node\\node.exe" set "NODE_BIN=%~dp0node\\node.exe"
if "%NODE_BIN%"=="" (
  where node >nul 2>nul
  if not errorlevel 1 set "NODE_BIN=node"
)

if "%NODE_BIN%"=="" (
  echo.
  echo [DeckWrite] Node.js is required to run DeckWrite on Windows.
  echo Install Node.js LTS with:
  echo   winget install OpenJS.NodeJS.LTS
  echo Or download it from https://nodejs.org/
  echo.
  pause
  exit /b 1
)

if exist "%~dp0bin" set "PATH=%~dp0bin;%PATH%"

set "NODE_ENV=production"
echo Starting DeckWrite v${pkgVersion} on http://127.0.0.1:%PORT% ...

if "%HEADLESS%"=="1" (
  "%NODE_BIN%" "%~dp0app\\server.cjs"
  exit /b %errorlevel%
)

set "DW_NODE=%NODE_BIN%"
set "DW_APP_DIR=%~dp0app"
set "DW_APP_JS=%~dp0app\\server.cjs"
set "DW_PID_FILE=%PID_FILE%"
set "DW_LOG_FILE=%LOG_FILE%"
set "DW_ERR_FILE=%ERR_FILE%"

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$p = Start-Process -FilePath $env:DW_NODE -ArgumentList @($env:DW_APP_JS) -WorkingDirectory $env:DW_APP_DIR -RedirectStandardOutput $env:DW_LOG_FILE -RedirectStandardError $env:DW_ERR_FILE -WindowStyle Hidden -PassThru; Set-Content -Path $env:DW_PID_FILE -Value $p.Id"

set "READY=0"
for /L %%i in (1,1,30) do (
  powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:%PORT%/api/job/state' -TimeoutSec 1; if ($r.StatusCode -eq 200) { exit 0 } } catch {}; exit 1" >nul 2>nul
  if not errorlevel 1 (
    set "READY=1"
    goto open_ui
  )
  timeout /t 1 /nobreak >nul
)

:open_ui
if "%READY%"=="0" (
  echo.
  echo [DeckWrite] Warning: server did not respond in time on port %PORT%.
  echo Check logs at:
  echo   %LOG_FILE%
  echo   %ERR_FILE%
  if exist "%ERR_FILE%" type "%ERR_FILE%"
  pause
  exit /b 1
)
start "" "http://127.0.0.1:%PORT%"
echo DeckWrite is running at http://127.0.0.1:%PORT%
echo To stop DeckWrite later, run: DeckWrite.bat --stop
`;

  const installPs1 = `$ErrorActionPreference = 'Stop'
$SourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$InstallDir = Join-Path $env:LOCALAPPDATA 'DeckWrite'

Write-Host "Installing DeckWrite v${pkgVersion} to $InstallDir ..."
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

# Copy app, optional bin, optional bundled node, and launcher
foreach ($item in @('app', 'bin', 'node', 'DeckWrite.bat', 'Uninstall-DeckWrite-Windows.ps1', 'README-Windows.txt')) {
  $src = Join-Path $SourceDir $item
  if (Test-Path $src) {
    Copy-Item -Path $src -Destination $InstallDir -Recurse -Force
  }
}

# Check for ffmpeg and offer winget installation
$hasFfmpeg = $null -ne (Get-Command ffmpeg -ErrorAction SilentlyContinue) -or (Test-Path (Join-Path $InstallDir 'bin\\ffmpeg.exe'))
if (-not $hasFfmpeg) {
  Write-Host ""
  Write-Host "ffmpeg was not found in PATH or bin\\."
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    Write-Host "Installing FFmpeg via winget (Gyan.FFmpeg)..."
    try {
      winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements
    } catch {
      Write-Warning "Automatic FFmpeg install did not complete. Run: winget install Gyan.FFmpeg"
    }
  } else {
    Write-Warning "Please install FFmpeg and place ffmpeg.exe in $InstallDir\\bin or add it to PATH."
  }
}

$hasDvdAuthor = $null -ne (Get-Command dvdauthor -ErrorAction SilentlyContinue) -or (Test-Path (Join-Path $InstallDir 'bin\\dvdauthor.exe'))
if (-not $hasDvdAuthor) {
  Write-Warning "dvdauthor.exe was not found in PATH or $InstallDir\\bin. Install dvdauthor (e.g. choco install dvdauthor) to author VIDEO_TS structures."
}

# Create Desktop and Start Menu shortcuts
$WshShell = New-Object -ComObject WScript.Shell
$Launcher = Join-Path $InstallDir 'DeckWrite.bat'

$DesktopShortcut = $WshShell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'DeckWrite.lnk'))
$DesktopShortcut.TargetPath = $Launcher
$DesktopShortcut.WorkingDirectory = $InstallDir
$DesktopShortcut.Description = 'DeckWrite DVD-Video Recorder'
$DesktopShortcut.Save()

$StartMenuDir = Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs'
$StartShortcut = $WshShell.CreateShortcut((Join-Path $StartMenuDir 'DeckWrite.lnk'))
$StartShortcut.TargetPath = $Launcher
$StartShortcut.WorkingDirectory = $InstallDir
$StartShortcut.Description = 'DeckWrite DVD-Video Recorder'
$StartShortcut.Save()

Write-Host ""
Write-Host "DeckWrite installed cleanly! Launch it from the Desktop or Start Menu."
Write-Host "Built-in Windows IMAPI2 handles DVD-RW formatting and DVD burning natively."
`;

  const uninstallPs1 = `$ErrorActionPreference = 'SilentlyContinue'
$InstallDir = Join-Path $env:LOCALAPPDATA 'DeckWrite'
$PidFile = Join-Path $InstallDir 'deckwrite.pid'
if (Test-Path $PidFile) {
  $pidVal = Get-Content $PidFile
  if ($pidVal) { Stop-Process -Id ([int]$pidVal) -Force }
}
Remove-Item (Join-Path ([Environment]::GetFolderPath('Desktop')) 'DeckWrite.lnk') -Force
Remove-Item (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs\\DeckWrite.lnk') -Force
Remove-Item $InstallDir -Recurse -Force
Write-Host "DeckWrite removed from $InstallDir."
`;

  const readmeWin = `DeckWrite v${pkgVersion} for Windows (x64)
=========================================

WHAT IS INCLUDED
----------------
- Standalone DeckWrite Node backend (app\\server.cjs) & Web UI (app\\dist)
- Native Windows IMAPI2 support for:
  * Optical drive enumeration (D:, E:, ...)
  * DVD-RW / DVD+RW quick & full erase (MsftDiscFormat2Erase)
  * Pre-format detection (Format Now -> Record & Burn)
  * UDF 1.02 DVD-Video mastering & disc burning (MsftDiscFormat2Data)
  * Disc tray eject (MsftDiscRecorder2)
- Windows DirectShow capture support via ffmpeg (-f dshow) OR browser capture

QUICK START
-----------
1. Extract this entire ZIP folder somewhere permanent, OR run:
     powershell -ExecutionPolicy Bypass -File Install-DeckWrite-Windows.ps1
2. Double-click DeckWrite.bat (or the DeckWrite Desktop shortcut).
3. Your browser opens http://127.0.0.1:3000 automatically.

DEPENDENCIES ON WINDOWS
-----------------------
1. Node.js 20+:
   Already included if node\\node.exe is present in this ZIP; otherwise install:
     winget install OpenJS.NodeJS.LTS
2. FFmpeg (required for encoding):
     winget install Gyan.FFmpeg
   (Or drop ffmpeg.exe into the bin\\ folder next to DeckWrite.bat.)
3. dvdauthor (required for VIDEO_TS authoring):
     choco install dvdauthor
   Or place dvdauthor.exe (+ its DLLs) in the bin\\ folder next to DeckWrite.bat.
4. Optical burning & formatting require NO third-party tools — Windows built-in IMAPI2 is used automatically!
`;

  const binReadme = `Optional portable tools folder
==============================
DeckWrite automatically checks this folder (bin\\) BEFORE your system PATH.
You can drop portable binaries here if you do not install them system-wide:
  - ffmpeg.exe
  - dvdauthor.exe (+ required MinGW/cygwin/libxml2 DLLs)
  - growisofs.exe (optional; Windows IMAPI2 works automatically without it)
`;

  fs.writeFileSync(path.join(winStage, 'DeckWrite.bat'), deckwriteBat.replace(/\n/g, '\r\n'));
  fs.writeFileSync(
    path.join(winStage, 'Install-DeckWrite-Windows.ps1'),
    installPs1.replace(/\n/g, '\r\n')
  );
  fs.writeFileSync(
    path.join(winStage, 'Uninstall-DeckWrite-Windows.ps1'),
    uninstallPs1.replace(/\n/g, '\r\n')
  );
  fs.writeFileSync(
    path.join(winStage, 'README-Windows.txt'),
    readmeWin.replace(/\n/g, '\r\n')
  );
  fs.writeFileSync(
    path.join(winStage, 'bin', 'README.txt'),
    binReadme.replace(/\n/g, '\r\n')
  );

  writeZipArchive(winStage, outWinZip, winFolderName);
  console.log(`Built ${outWinZip} (${fs.statSync(outWinZip).size} bytes)`);
}

// 3. Build macOS Bundle (.tar.gz + optional .dmg on macOS)
if (doMacos) {
  cleanOutDirMatching(/^deckwrite-.*-macos-universal\.(tar\.gz|dmg)$/);
  const macFolderName = `deckwrite-${pkgVersion}-macos-universal`;
  const macStage = path.join(tempBuildDir, macFolderName);
  const appRoot = path.join(macStage, 'DeckWrite.app', 'Contents');
  const macOsDir = path.join(appRoot, 'MacOS');
  const resDir = path.join(appRoot, 'Resources');

  fs.mkdirSync(macOsDir, { recursive: true });
  fs.mkdirSync(path.join(resDir, 'app', 'dist'), { recursive: true });

  fs.copyFileSync(sharedServerCjs, path.join(resDir, 'app', 'server.cjs'));
  fs.cpSync(distFrontend, path.join(resDir, 'app', 'dist'), {
    recursive: true,
  });

  const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>DeckWrite</string>
  <key>CFBundleExecutable</key>
  <string>DeckWrite</string>
  <key>CFBundleIdentifier</key>
  <string>io.deckwrite.app</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>DeckWrite</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${pkgVersion}</string>
  <key>CFBundleVersion</key>
  <string>${pkgVersion}</string>
  <key>LSMinimumSystemVersion</key>
  <string>11.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSCameraUsageDescription</key>
  <string>DeckWrite needs camera/capture device access to preview and record live video.</string>
  <key>NSMicrophoneUsageDescription</key>
  <string>DeckWrite needs audio input access to capture stereo audio alongside video.</string>
</dict>
</plist>
`;

  const macLauncher = `#!/bin/bash
set -e

# Ensure Homebrew & standard tool paths are present when launched from Finder
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

CONTENTS_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="$CONTENTS_DIR/Resources/app"
PORT="\${DECKWRITE_PORT:-3000}"
LOG_DIR="$HOME/Library/Logs"
LOG_FILE="$LOG_DIR/DeckWrite.log"
PID_FILE="$HOME/Library/Application Support/DeckWrite/deckwrite.pid"
mkdir -p "$LOG_DIR" "$(dirname "$PID_FILE")"

if [ "\${1:-}" = "--stop" ]; then
  if [ -f "$PID_FILE" ]; then
    OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
      kill "$OLD_PID"
      echo "Stopped DeckWrite (PID $OLD_PID)."
    fi
    rm -f "$PID_FILE"
  fi
  exit 0
fi

NODE_BIN=""
if [ -x "$CONTENTS_DIR/Resources/node/bin/node" ]; then
  NODE_BIN="$CONTENTS_DIR/Resources/node/bin/node"
elif command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
fi

if [ -z "$NODE_BIN" ]; then
  osascript -e 'display dialog "Node.js 20+ is required to run DeckWrite on macOS.\n\nInstall via Homebrew:\n  brew install node ffmpeg dvdauthor" buttons {"OK"} default button 1 with title "DeckWrite"' >/dev/null 2>&1 || true
  exit 1
fi

is_listening() {
  "$NODE_BIN" -e "fetch('http://127.0.0.1:\${PORT}/api/job/state').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null
}

if ! is_listening; then
  cd "$APP_DIR"
  NODE_ENV=production PORT="$PORT" nohup "$NODE_BIN" "$APP_DIR/server.cjs" >"$LOG_FILE" 2>&1 &
  SERVER_PID=$!
  echo "$SERVER_PID" > "$PID_FILE"

  for _ in $(seq 1 50); do
    if is_listening; then
      break
    fi
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
      osascript -e 'display dialog "DeckWrite server failed to start.\n\nCheck log at ~/Library/Logs/DeckWrite.log" buttons {"OK"} default button 1 with title "DeckWrite"' >/dev/null 2>&1 || true
      exit 1
    fi
    sleep 0.2
  done
fi

if [ "\${1:-}" = "--headless" ]; then
  wait "$SERVER_PID" 2>/dev/null || true
else
  open "http://127.0.0.1:$PORT"
fi
`;

  const installMacSh = `#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "=== Installing DeckWrite v${pkgVersion} for macOS ==="

if command -v brew >/dev/null 2>&1; then
  echo "Installing runtime tools via Homebrew (node, ffmpeg, dvdauthor)..."
  brew install node ffmpeg dvdauthor || true
else
  echo "Homebrew not found. Please install Homebrew from https://brew.sh and run:"
  echo "  brew install node ffmpeg dvdauthor"
fi

TARGET_APP_DIR="/Applications"
if [ ! -w "$TARGET_APP_DIR" ]; then
  TARGET_APP_DIR="$HOME/Applications"
  mkdir -p "$TARGET_APP_DIR"
fi

echo "Copying DeckWrite.app to $TARGET_APP_DIR ..."
rm -rf "$TARGET_APP_DIR/DeckWrite.app"
cp -R "$SCRIPT_DIR/DeckWrite.app" "$TARGET_APP_DIR/DeckWrite.app"
xattr -dr com.apple.quarantine "$TARGET_APP_DIR/DeckWrite.app" >/dev/null 2>&1 || true

echo "Installed to $TARGET_APP_DIR/DeckWrite.app"
open "$TARGET_APP_DIR/DeckWrite.app"
`;

  const readmeMac = `DeckWrite v${pkgVersion} for macOS (Apple Silicon + Intel)
=======================================================

QUICK START
-----------
1. Install runtime CLI tools via Homebrew:
     brew install node ffmpeg dvdauthor
   (macOS already includes drutil & hdiutil for DVD drive detection,
    DVD-RW erase, UDF 1.02 mastering, burning, and disc eject.)
2. Run ./install-macos.sh (or drag DeckWrite.app to /Applications).
   If macOS Gatekeeper warns on first launch:
     xattr -dr com.apple.quarantine /Applications/DeckWrite.app
3. Launch DeckWrite.app — your browser will open http://127.0.0.1:3000.

CAPTURE OPTIONS ON macOS
------------------------
- Browser Capture Card mode: standard UVC HDMI-to-USB capture cards work directly.
- Direct AVFoundation mode: uses ffmpeg (-f avfoundation) for low-latency native capture.
- To stop the background server manually:
    /Applications/DeckWrite.app/Contents/MacOS/DeckWrite --stop
`;

  const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">
  <rect width="128" height="128" rx="24" fill="#0B0D10"/>
  <circle cx="64" cy="64" r="44" fill="#181C24" stroke="#334155" stroke-width="4"/>
  <circle cx="64" cy="64" r="14" fill="#0B0D10" stroke="#94A3B8" stroke-width="3"/>
  <circle cx="96" cy="32" r="10" fill="#DC2626"/>
</svg>
`;

  fs.writeFileSync(path.join(appRoot, 'Info.plist'), infoPlist);
  fs.writeFileSync(path.join(macOsDir, 'DeckWrite'), macLauncher, {
    mode: 0o755,
  });
  fs.writeFileSync(path.join(resDir, 'deckwrite.svg'), iconSvg);
  fs.writeFileSync(path.join(macStage, 'install-macos.sh'), installMacSh, {
    mode: 0o755,
  });
  fs.writeFileSync(path.join(macStage, 'README-macOS.txt'), readmeMac);

  const outMacTar = path.join(outDir, `${macFolderName}.tar.gz`);
  execFileSync('tar', ['-czf', outMacTar, '-C', tempBuildDir, macFolderName], {
    stdio: 'inherit',
  });
  console.log(`Built ${outMacTar} (${fs.statSync(outMacTar).size} bytes)`);

  if (buildDmg && process.platform === 'darwin') {
    const outMacDmg = path.join(outDir, `${macFolderName}.dmg`);
    fs.rmSync(outMacDmg, { force: true });
    try {
      execFileSync(
        'hdiutil',
        [
          'create',
          '-volname',
          `DeckWrite ${pkgVersion}`,
          '-srcfolder',
          macStage,
          '-fs',
          'HFS+',
          '-ov',
          '-format',
          'UDZO',
          outMacDmg,
        ],
        { stdio: 'inherit', timeout: 90_000 }
      );
      console.log(`Built ${outMacDmg} (${fs.statSync(outMacDmg).size} bytes)`);
    } catch (err) {
      fs.rmSync(outMacDmg, { force: true });
      console.warn(
        `Warning: hdiutil DMG creation failed or timed out (${
          err instanceof Error ? err.message : String(err)
        }); .tar.gz bundle is still ready.`
      );
    }
  }
}

// 4. Package DeckWrite Remote Mobile Projects (Android 4.4–16 + iOS 8–27)
if (doMobile) {
  cleanOutDirMatching(/^deckwrite-remote-.*-(android\.apk|android-source\.zip|ios-source\.zip)$/);
  const androidDir = path.join(rootDir, 'mobile', 'android');
  if (fs.existsSync(androidDir)) {
    const outAndroidZip = path.join(
      outDir,
      `deckwrite-remote-${pkgVersion}-android-source.zip`
    );
    writeZipArchive(androidDir, outAndroidZip, 'deckwrite-remote-android');
    console.log(`Built ${outAndroidZip} (${fs.statSync(outAndroidZip).size} bytes)`);

    const builtApk = path.join(
      androidDir,
      'app',
      'build',
      'outputs',
      'apk',
      'debug',
      'app-debug.apk'
    );
    if (fs.existsSync(builtApk)) {
      const outApk = path.join(outDir, `deckwrite-remote-${pkgVersion}-android.apk`);
      fs.copyFileSync(builtApk, outApk);
      console.log(`Copied ${outApk} (${fs.statSync(outApk).size} bytes)`);
    }
  }

  const iosDir = path.join(rootDir, 'mobile', 'ios');
  if (fs.existsSync(iosDir)) {
    const outIosZip = path.join(
      outDir,
      `deckwrite-remote-${pkgVersion}-ios-source.zip`
    );
    writeZipArchive(iosDir, outIosZip, 'deckwrite-remote-ios');
    console.log(`Built ${outIosZip} (${fs.statSync(outIosZip).size} bytes)`);
  }
}

// 5. Package DeckCast Roku Channel (sideloadable ZIP with manifest at root)
if (doRoku) {
  cleanOutDirMatching(/^deckcast-.*(-roku\.zip|\.pkg)$/);
  const rokuDir = path.join(rootDir, 'mobile', 'roku');
  const manifestPath = path.join(rokuDir, 'manifest');
  const mainBrsPath = path.join(rokuDir, 'source', 'main.brs');
  if (fs.existsSync(rokuDir)) {
    if (!fs.existsSync(manifestPath) || !fs.existsSync(mainBrsPath)) {
      console.error('DeckCast Roku channel is missing manifest or source/main.brs.');
      process.exit(1);
    }

    // Stage Roku files cleanly so we can bake major/minor/build_version into manifest without dirtying git
    const rokuStage = path.join(tempBuildDir, 'roku-stage');
    fs.cpSync(rokuDir, rokuStage, { recursive: true });
    const verParts = pkgVersion.replace(/[^0-9.]/g, '').split('.').filter(Boolean);
    const majVer = Number.parseInt(verParts[0] || '1', 10) || 1;
    const minVer = Number.parseInt(verParts[1] || '1', 10) || 0;
    const patchVer = Number.parseInt(verParts[2] || '0', 10);
    const bldVer = buildNumberRaw
      ? Number.parseInt(buildNumberRaw, 10) || patchVer || 0
      : patchVer || 0;

    let manifestTxt = fs.readFileSync(path.join(rokuStage, 'manifest'), 'utf8');
    manifestTxt = manifestTxt
      .replace(/^major_version=.*$/m, `major_version=${majVer}`)
      .replace(/^minor_version=.*$/m, `minor_version=${minVer}`)
      .replace(/^build_version=.*$/m, `build_version=${bldVer}`);
    fs.writeFileSync(path.join(rokuStage, 'manifest'), manifestTxt, 'utf8');

    const outRokuZip = path.join(
      outDir,
      `deckcast-${pkgVersion}-roku.zip`
    );
    // Roku Application Installer requires manifest at the root of the ZIP archive
    writeZipArchive(rokuStage, outRokuZip, '');
    console.log(`Built ${outRokuZip} (${fs.statSync(outRokuZip).size} bytes, manifest v${majVer}.${minVer}.${bldVer})`);
  }
}

fs.rmSync(tempBuildDir, { recursive: true, force: true });
