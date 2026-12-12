import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const pkgVersion = (process.env.DECKWRITE_VERSION || '1.1.0').trim();
const buildNumber = (process.env.DECKWRITE_BUILD_NUMBER || '2').trim();
const iosSrcDir = path.join(rootDir, 'mobile', 'ios', 'DeckWriteRemote');
const iosProjDir = path.join(rootDir, 'mobile', 'ios');
const outDir = path.join(rootDir, 'dist-deb');
const stageDir = path.join(rootDir, '.ios-staging');

fs.mkdirSync(outDir, { recursive: true });
for (const oldFile of fs.readdirSync(outDir)) {
  if (/^deckwrite-remote-.*-ios\.ipa$/.test(oldFile) || /^deckwrite-remote_.*_iphoneos-arm(64)?\.deb$/.test(oldFile)) {
    fs.rmSync(path.join(outDir, oldFile), { force: true });
  }
}
fs.rmSync(stageDir, { recursive: true, force: true });
fs.mkdirSync(stageDir, { recursive: true });

// Pure-Node CRC32 & ZIP writer (preserves POSIX executable permissions 0100755 for Mach-O inside .ipa)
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
  return {
    dosTime: (hours << 11) | (mins << 5) | secs,
    dosDate: ((year - 1980) << 9) | (month << 5) | day,
  };
}

function collectFiles(baseDir, relPrefix = '') {
  const out = [];
  for (const item of fs.readdirSync(baseDir, { withFileTypes: true })) {
    const fullPath = path.join(baseDir, item.name);
    const zipRel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
    if (item.isDirectory()) {
      out.push(...collectFiles(fullPath, zipRel));
    } else if (item.isFile()) {
      out.push({ fullPath, zipRel: zipRel.replace(/\\/g, '/') });
    }
  }
  return out;
}

function writeZipFromDir(sourceDir, outZipPath, rootPrefix) {
  const files = collectFiles(sourceDir, rootPrefix);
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

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x031e, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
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

  const centralSize = centralParts.reduce((a, b) => a + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize >>> 0, 12);
  eocd.writeUInt32LE(offset >>> 0, 16);
  eocd.writeUInt16LE(0, 20);

  fs.writeFileSync(outZipPath, Buffer.concat([...localParts, ...centralParts, eocd]));
}

// Pure-Node PNG renderer so the .ipa and .deb have crisp iOS SpringBoard app icons
function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function renderDeckWriteIconPng(size) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  const cx = size / 2;
  const cy = size / 2;
  const rOuter = size * 0.36;
  const rInner = size * 0.12;
  const rx = size * 0.75;
  const ry = size * 0.25;
  const rRec = size * 0.085;

  for (let y = 0; y < size; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < size; x++) {
      const idx = y * stride + 1 + x * 4;
      let r = 11;
      let g = 13;
      let b = 16;

      const dx = x - cx;
      const dy = y - cy;
      const d = Math.hypot(dx, dy);
      if (d <= rOuter && d >= rInner) {
        r = 30;
        g = 36;
        b = 48;
        if (Math.abs(d - rOuter) < 2.2 || Math.abs(d - rInner) < 1.8) {
          r = 71;
          g = 85;
          b = 105;
        }
      }
      if (Math.hypot(x - rx, y - ry) <= rRec) {
        r = 220;
        g = 38;
        b = 38;
      }
      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildResolvedInfoPlist() {
  const raw = fs.readFileSync(path.join(iosSrcDir, 'Info.plist'), 'utf8');
  return raw
    .replace(/\$\(EXECUTABLE_NAME\)/g, 'DeckWriteRemote')
    .replace(/\$\(PRODUCT_BUNDLE_IDENTIFIER\)/g, 'io.deckwrite.remote')
    .replace(/\$\(PRODUCT_NAME\)/g, 'DeckWriteRemote')
    .replace(
      /(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]+(<\/string>)/,
      `$1${pkgVersion}$2`
    )
    .replace(
      /(<key>CFBundleVersion<\/key>\s*<string>)[^<]+(<\/string>)/,
      `$1${buildNumber}$2`
    )
    .replace(
      '<key>LSRequiresIPhoneOS</key>',
      `<key>MinimumOSVersion</key>
	<string>8.0</string>
	<key>UIDeviceFamily</key>
	<array>
		<integer>1</integer>
		<integer>2</integer>
	</array>
	<key>CFBundleIconFiles</key>
	<array>
		<string>AppIcon60x60</string>
		<string>AppIcon76x76</string>
	</array>
	<key>LSRequiresIPhoneOS</key>`
    );
}

function ensureLinuxToolchainAndSdk() {
  const candidates = [
    process.env.IOS_BUILD_DIR,
    '/opt/ios-build',
    path.join(rootDir, '.ios-toolchain'),
  ].filter(Boolean);

  let buildDir = candidates.find(
    (d) =>
      fs.existsSync(path.join(d, 'linux', 'iphone', 'bin', 'clang')) &&
      fs.existsSync(path.join(d, 'iPhoneOS16.5.sdk'))
  );

  if (!buildDir) {
    buildDir = process.env.IOS_BUILD_DIR || '/opt/ios-build';
    try {
      fs.mkdirSync(buildDir, { recursive: true });
    } catch {
      buildDir = path.join(rootDir, '.ios-toolchain');
      fs.mkdirSync(buildDir, { recursive: true });
    }

    const hostArch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
    const toolchainUrl = `https://github.com/L1ghtmann/llvm-project/releases/latest/download/iOSToolchain-${hostArch}.tar.xz`;
    const sdkUrl =
      'https://github.com/theos/sdks/releases/download/master-146e41f/iPhoneOS16.5.sdk.tar.xz';
    const tcArchive = path.join(stageDir, 'toolchain.tar.xz');
    const sdkArchive = path.join(stageDir, 'sdk.tar.xz');

    if (!fs.existsSync(path.join(buildDir, 'linux', 'iphone', 'bin', 'clang'))) {
      console.log(`Downloading Linux iOS LLVM toolchain (${hostArch})...`);
      execFileSync('curl', ['-fsSL', '-L', toolchainUrl, '-o', tcArchive], {
        stdio: 'inherit',
      });
      execFileSync(
        'python3',
        [
          '-c',
          'import sys, tarfile; tarfile.open(sys.argv[1], "r:xz").extractall(sys.argv[2])',
          tcArchive,
          buildDir,
        ],
        { stdio: 'inherit' }
      );
      fs.rmSync(tcArchive, { force: true });
    }

    if (!fs.existsSync(path.join(buildDir, 'iPhoneOS16.5.sdk'))) {
      console.log('Downloading patched iPhoneOS16.5.sdk...');
      execFileSync('curl', ['-fsSL', '-L', sdkUrl, '-o', sdkArchive], {
        stdio: 'inherit',
      });
      execFileSync(
        'python3',
        [
          '-c',
          'import sys, tarfile; tarfile.open(sys.argv[1], "r:xz").extractall(sys.argv[2])',
          sdkArchive,
          buildDir,
        ],
        { stdio: 'inherit' }
      );
      fs.rmSync(sdkArchive, { force: true });
    }
  }

  return {
    binDir: path.join(buildDir, 'linux', 'iphone', 'bin'),
    sdkDir: path.join(buildDir, 'iPhoneOS16.5.sdk'),
  };
}

function compileDeckWriteAppBundle(appBundlePath) {
  fs.mkdirSync(appBundlePath, { recursive: true });
  const mFiles = fs
    .readdirSync(iosSrcDir)
    .filter((f) => f.endsWith('.m'))
    .sort()
    .map((f) => path.join(iosSrcDir, f));
  const entitlementsPath = path.join(iosSrcDir, 'entitlements.plist');

  if (process.platform === 'darwin') {
    console.log('Compiling DeckWriteRemote.app natively with Xcode...');
    const derived = path.join(stageDir, 'DerivedData');
    execFileSync(
      'xcodebuild',
      [
        'build',
        '-project',
        path.join(iosProjDir, 'DeckWriteRemote.xcodeproj'),
        '-scheme',
        'DeckWriteRemote',
        '-sdk',
        'iphoneos',
        '-destination',
        'generic/platform=iOS',
        '-configuration',
        'Release',
        'IPHONEOS_DEPLOYMENT_TARGET=8.0',
        'CODE_SIGNING_ALLOWED=NO',
        'CODE_SIGNING_REQUIRED=NO',
        'CODE_SIGN_IDENTITY=',
        '-derivedDataPath',
        derived,
      ],
      { stdio: 'inherit' }
    );
    const builtApp = path.join(
      derived,
      'Build',
      'Products',
      'Release-iphoneos',
      'DeckWriteRemote.app'
    );
    fs.cpSync(builtApp, appBundlePath, { recursive: true });
  } else {
    const { binDir, sdkDir } = ensureLinuxToolchainAndSdk();
    const clang = path.join(binDir, 'clang');
    const ld = path.join(binDir, 'ld');
    const lipo = path.join(binDir, 'lipo');
    const ldid = path.join(binDir, 'ldid');

    const objArmv7Dir = path.join(stageDir, 'obj-armv7');
    const objArm64Dir = path.join(stageDir, 'obj-arm64');
    fs.mkdirSync(objArmv7Dir, { recursive: true });
    fs.mkdirSync(objArm64Dir, { recursive: true });

    console.log('Cross-compiling DeckWriteRemote (armv7 + arm64, min iOS 8.0)...');
    const objsArmv7 = [];
    const objsArm64 = [];

    for (const src of mFiles) {
      const base = path.basename(src, '.m');
      const o7 = path.join(objArmv7Dir, `${base}.o`);
      const o64 = path.join(objArm64Dir, `${base}.o`);
      execFileSync(
        clang,
        [
          '-target',
          'armv7-apple-ios8.0',
          '-isysroot',
          sdkDir,
          '-fobjc-arc',
          '-fmodules',
          '-O2',
          '-I',
          iosSrcDir,
          '-c',
          src,
          '-o',
          o7,
        ],
        { stdio: 'inherit' }
      );
      execFileSync(
        clang,
        [
          '-target',
          'arm64-apple-ios8.0',
          '-isysroot',
          sdkDir,
          '-fobjc-arc',
          '-fmodules',
          '-O2',
          '-I',
          iosSrcDir,
          '-c',
          src,
          '-o',
          o64,
        ],
        { stdio: 'inherit' }
      );
      objsArmv7.push(o7);
      objsArm64.push(o64);
    }

    const binArmv7 = path.join(stageDir, 'DeckWriteRemote-armv7');
    const binArm64 = path.join(stageDir, 'DeckWriteRemote-arm64');
    const commonLink = [
      '-platform_version',
      'ios',
      '8.0.0',
      '16.5',
      '-syslibroot',
      sdkDir,
      '-framework',
      'UIKit',
      '-framework',
      'Foundation',
      '-framework',
      'CoreGraphics',
      '-framework',
      'AudioToolbox',
      '-lobjc',
      '-lSystem',
    ];

    execFileSync(ld, ['-arch', 'armv7', ...commonLink, ...objsArmv7, '-o', binArmv7], {
      stdio: 'inherit',
    });
    execFileSync(ld, ['-arch', 'arm64', ...commonLink, ...objsArm64, '-o', binArm64], {
      stdio: 'inherit',
    });

    const outBin = path.join(appBundlePath, 'DeckWriteRemote');
    execFileSync(lipo, ['-create', binArmv7, binArm64, '-output', outBin], {
      stdio: 'inherit',
    });
    fs.chmodSync(outBin, 0o755);

    const signArgs = fs.existsSync(entitlementsPath)
      ? [`-S${entitlementsPath}`, '-Iio.deckwrite.remote', outBin]
      : ['-S', '-Iio.deckwrite.remote', outBin];
    execFileSync(ldid, signArgs, { stdio: 'inherit' });
  }

  fs.writeFileSync(path.join(appBundlePath, 'Info.plist'), buildResolvedInfoPlist());
  fs.writeFileSync(path.join(appBundlePath, 'PkgInfo'), 'APPL????');
  fs.writeFileSync(
    path.join(appBundlePath, 'AppIcon60x60@2x.png'),
    renderDeckWriteIconPng(120)
  );
  fs.writeFileSync(
    path.join(appBundlePath, 'AppIcon60x60@3x.png'),
    renderDeckWriteIconPng(180)
  );
  fs.writeFileSync(
    path.join(appBundlePath, 'AppIcon76x76@2x.png'),
    renderDeckWriteIconPng(152)
  );
}

function buildJailbreakDeb(appBundlePath, opts) {
  const debStage = path.join(stageDir, `deb-${opts.arch}`);
  const debianDir = path.join(debStage, 'DEBIAN');
  const installDir = path.join(debStage, opts.relInstallParent);
  fs.mkdirSync(debianDir, { recursive: true });
  fs.mkdirSync(installDir, { recursive: true });
  fs.cpSync(appBundlePath, path.join(installDir, 'DeckWriteRemote.app'), {
    recursive: true,
  });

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
    return Math.max(1, Math.ceil(bytes / 1024));
  }
  const installedSizeKb = dirSizeKb(path.join(installDir, 'DeckWriteRemote.app'));

  const control = `Package: io.deckwrite.remote
Name: DeckWrite Remote
Version: ${pkgVersion}
Architecture: ${opts.arch}
Installed-Size: ${installedSizeKb}
Description: Remote UPnP deck control, 30 fps live preview (MJPEG + PCM audio), and recording scheduler for DeckWrite (${opts.flavorLabel}, iOS 8-27).
Maintainer: DeckWrite <hello@deckwrite.local>
Author: DeckWrite
Section: Multimedia
Depends: firmware (>= 8.0)
`;
  const postinst = `#!/bin/sh
set -e
${opts.uicacheBin} -p ${opts.installedAppPath} >/dev/null 2>&1 || ${opts.uicacheBin} >/dev/null 2>&1 || true
exit 0
`;
  const postrm = `#!/bin/sh
set -e
${opts.uicacheBin} -u ${opts.installedAppPath} >/dev/null 2>&1 || ${opts.uicacheBin} >/dev/null 2>&1 || true
exit 0
`;

  fs.writeFileSync(path.join(debianDir, 'control'), control);
  fs.writeFileSync(path.join(debianDir, 'postinst'), postinst, { mode: 0o755 });
  fs.writeFileSync(path.join(debianDir, 'postrm'), postrm, { mode: 0o755 });

  const outDeb = path.join(outDir, `deckwrite-remote_${pkgVersion}_${opts.arch}.deb`);
  execFileSync('dpkg-deb', ['--root-owner-group', '-Zgzip', '-b', debStage, outDeb], {
    stdio: 'inherit',
  });
  console.log(`Built ${outDeb} (${fs.statSync(outDeb).size} bytes)`);
}

// 1. Build signed universal (armv7 + arm64) .app bundle
const appBundlePath = path.join(stageDir, 'Payload', 'DeckWriteRemote.app');
compileDeckWriteAppBundle(appBundlePath);

// 2. Package unsigned / ldid-signed .ipa (TrollStore, AppSync, Sideloadly, AltStore)
const outIpa = path.join(outDir, `deckwrite-remote-${pkgVersion}-ios.ipa`);
writeZipFromDir(path.join(stageDir, 'Payload'), outIpa, 'Payload');
console.log(`Built ${outIpa} (${fs.statSync(outIpa).size} bytes)`);

// 3. Package rootful (iphoneos-arm, iOS 8-16) and rootless (iphoneos-arm64, iOS 15-27) Jailbreak .deb files
buildJailbreakDeb(appBundlePath, {
  arch: 'iphoneos-arm',
  flavorLabel: 'Rootful iOS 8-16',
  relInstallParent: 'Applications',
  installedAppPath: '/Applications/DeckWriteRemote.app',
  uicacheBin: '/usr/bin/uicache',
});

buildJailbreakDeb(appBundlePath, {
  arch: 'iphoneos-arm64',
  flavorLabel: 'Rootless Dopamine/palera1n iOS 15-27',
  relInstallParent: path.join('var', 'jb', 'Applications'),
  installedAppPath: '/var/jb/Applications/DeckWriteRemote.app',
  uicacheBin: '/var/jb/usr/bin/uicache',
});

fs.rmSync(stageDir, { recursive: true, force: true });
