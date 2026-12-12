import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const opts = {
    debDir: path.join(rootDir, 'dist-deb'),
    outDir: path.join(rootDir, 'docs'),
    baseUrl: process.env.GITHUB_PAGES_URL || '',
    includeDownloads: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' && argv[i + 1]) {
      opts.outDir = path.resolve(rootDir, argv[++i]);
    } else if (a === '--deb-dir' && argv[i + 1]) {
      opts.debDir = path.resolve(rootDir, argv[++i]);
    } else if (a === '--base-url' && argv[i + 1]) {
      opts.baseUrl = argv[++i];
    } else if (a === '--include-downloads') {
      opts.includeDownloads = true;
    }
  }
  if (!opts.baseUrl && process.env.GITHUB_REPOSITORY) {
    const [owner, repo] = process.env.GITHUB_REPOSITORY.split('/');
    if (owner && repo) {
      opts.baseUrl =
        repo.toLowerCase() === `${owner.toLowerCase()}.github.io`
          ? `https://${owner}.github.io`
          : `https://${owner}.github.io/${repo}`;
    }
  }
  opts.baseUrl = opts.baseUrl.replace(/\/+$/, '');
  return opts;
}

const opts = parseArgs(process.argv.slice(2));

if (!fs.existsSync(opts.debDir)) {
  console.error(`dist-deb directory not found: ${opts.debDir}`);
  process.exit(1);
}

// Pure-Node CRC32 & PNG renderer for CydiaIcon.png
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

      const d = Math.hypot(x - cx, y - cy);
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
  ihdr[8] = 8;
  ihdr[9] = 6;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function hashesForBuffer(buf) {
  return {
    size: buf.length,
    md5: crypto.createHash('md5').update(buf).digest('hex'),
    sha1: crypto.createHash('sha1').update(buf).digest('hex'),
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    sha512: crypto.createHash('sha512').update(buf).digest('hex'),
  };
}

function compressBzip2(buf) {
  return execFileSync(
    'python3',
    ['-c', 'import sys, bz2; sys.stdout.buffer.write(bz2.compress(sys.stdin.buffer.read(), 9))'],
    { input: buf }
  );
}

function compressXz(buf) {
  return execFileSync(
    'python3',
    ['-c', 'import sys, lzma; sys.stdout.buffer.write(lzma.compress(sys.stdin.buffer.read(), preset=6))'],
    { input: buf }
  );
}

function writePackagesVariants(dirPath, packagesText) {
  fs.mkdirSync(dirPath, { recursive: true });
  const raw = Buffer.from(packagesText, 'utf8');
  const gz = zlib.gzipSync(raw, { level: 9 });
  const bz2 = compressBzip2(raw);
  const xz = compressXz(raw);

  fs.writeFileSync(path.join(dirPath, 'Packages'), raw);
  fs.writeFileSync(path.join(dirPath, 'Packages.gz'), gz);
  fs.writeFileSync(path.join(dirPath, 'Packages.bz2'), bz2);
  fs.writeFileSync(path.join(dirPath, 'Packages.xz'), xz);

  return [
    { name: 'Packages', ...hashesForBuffer(raw) },
    { name: 'Packages.bz2', ...hashesForBuffer(bz2) },
    { name: 'Packages.gz', ...hashesForBuffer(gz) },
    { name: 'Packages.xz', ...hashesForBuffer(xz) },
  ];
}

function readDebMetadata(debPath) {
  const rawControl = execFileSync('dpkg-deb', ['-f', debPath], {
    encoding: 'utf8',
  }).replace(/\r\n/g, '\n');

  const lines = rawControl.trimEnd().split('\n');
  const fields = new Map();
  let lastKey = null;
  for (const line of lines) {
    if (/^[ \t]/.test(line) && lastKey) {
      fields.set(lastKey, `${fields.get(lastKey)}\n${line}`);
    } else {
      const colonIdx = line.indexOf(':');
      if (colonIdx > 0) {
        const key = line.slice(0, colonIdx).trim();
        const val = line.slice(colonIdx + 1).trim();
        fields.set(key, val);
        lastKey = key;
      }
    }
  }

  const bytes = fs.readFileSync(debPath);
  const digests = hashesForBuffer(bytes);
  return {
    debPath,
    filename: path.basename(debPath),
    rawControl: rawControl.trimEnd(),
    fields,
    digests,
  };
}

function formatPackageStanza(meta, filenameInRepo, extraHeaders = []) {
  const orderedKeys = [
    'Package',
    'Name',
    'Version',
    'Architecture',
    'Section',
    'Priority',
    'Maintainer',
    'Author',
    'Installed-Size',
    'Depends',
    'Recommends',
    'Suggests',
    'Conflicts',
    'Replaces',
    'Provides',
  ];

  const used = new Set();
  const outLines = [];

  for (const k of orderedKeys) {
    if (meta.fields.has(k)) {
      outLines.push(`${k}: ${meta.fields.get(k)}`);
      used.add(k);
    }
  }

  for (const [k, v] of meta.fields.entries()) {
    if (used.has(k) || k === 'Description') continue;
    outLines.push(`${k}: ${v}`);
    used.add(k);
  }

  outLines.push(`Filename: ${filenameInRepo}`);
  outLines.push(`Size: ${meta.digests.size}`);
  outLines.push(`MD5sum: ${meta.digests.md5}`);
  outLines.push(`SHA1: ${meta.digests.sha1}`);
  outLines.push(`SHA256: ${meta.digests.sha256}`);
  outLines.push(`SHA512: ${meta.digests.sha512}`);

  for (const h of extraHeaders) {
    if (h) outLines.push(h);
  }

  if (meta.fields.has('Description')) {
    outLines.push(`Description: ${meta.fields.get('Description')}`);
  }

  return outLines.join('\n');
}

function formatReleaseFile(headerFields, fileEntries) {
  const lines = [];
  for (const [k, v] of headerFields) {
    lines.push(`${k}: ${v}`);
  }

  const sections = [
    ['MD5Sum', 'md5'],
    ['SHA1', 'sha1'],
    ['SHA256', 'sha256'],
    ['SHA512', 'sha512'],
  ];

  for (const [title, prop] of sections) {
    lines.push(`${title}:`);
    for (const f of fileEntries) {
      lines.push(` ${f[prop]} ${String(f.size).padStart(16)} ${f.relPath}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

function signReleaseFilesIfConfigured(releasePaths, outGpgKeyringDir) {
  const privKey = (process.env.APT_GPG_PRIVATE_KEY || '').trim();
  if (!privKey) return false;

  const tmpGpgHome = fs.mkdtempSync(path.join(os.tmpdir(), 'deckwrite-gpg-'));
  try {
    fs.chmodSync(tmpGpgHome, 0o700);
    const gpgEnv = { ...process.env, GNUPGHOME: tmpGpgHome };

    execFileSync('gpg', ['--batch', '--yes', '--import'], {
      input: privKey,
      env: gpgEnv,
      stdio: ['pipe', 'pipe', 'inherit'],
    });

    const passArgs = process.env.APT_GPG_PASSPHRASE
      ? ['--pinentry-mode', 'loopback', '--passphrase', process.env.APT_GPG_PASSPHRASE]
      : ['--pinentry-mode', 'loopback', '--passphrase', ''];

    for (const relPath of releasePaths) {
      execFileSync(
        'gpg',
        ['--batch', '--yes', ...passArgs, '-abs', '-o', `${relPath}.gpg`, relPath],
        { env: gpgEnv, stdio: 'inherit' }
      );
      execFileSync(
        'gpg',
        ['--batch', '--yes', ...passArgs, '--clearsign', '-o', path.join(path.dirname(relPath), 'InRelease'), relPath],
        { env: gpgEnv, stdio: 'inherit' }
      );
    }

    const asciiPub = execFileSync('gpg', ['--batch', '--yes', '--armor', '--export'], {
      env: gpgEnv,
    });
    const binPub = execFileSync('gpg', ['--batch', '--yes', '--export'], {
      env: gpgEnv,
    });
    fs.writeFileSync(path.join(outGpgKeyringDir, 'deckwrite.asc'), asciiPub);
    fs.writeFileSync(path.join(outGpgKeyringDir, 'deckwrite-archive-keyring.gpg'), binPub);
    return true;
  } finally {
    fs.rmSync(tmpGpgHome, { recursive: true, force: true });
  }
}

// 1. Clean generated repository subdirectories while preserving Jekyll site files
fs.mkdirSync(opts.outDir, { recursive: true });
for (const cleanTarget of [
  'debs',
  'debian',
  'downloads',
  'Packages',
  'Packages.gz',
  'Packages.bz2',
  'Packages.xz',
  'Release',
  'Release.gpg',
  'InRelease',
]) {
  fs.rmSync(path.join(opts.outDir, cleanTarget), { recursive: true, force: true });
}

// 2. Discover .deb files in dist-deb/
const allDebFiles = fs
  .readdirSync(opts.debDir)
  .filter((f) => f.endsWith('.deb'))
  .sort()
  .map((f) => readDebMetadata(path.join(opts.debDir, f)));

const iosDebs = allDebFiles.filter((d) => {
  const arch = d.fields.get('Architecture') || '';
  return arch === 'iphoneos-arm' || arch === 'iphoneos-arm64';
});

const debianDebs = allDebFiles.filter((d) => {
  const arch = d.fields.get('Architecture') || '';
  return arch !== 'iphoneos-arm' && arch !== 'iphoneos-arm64';
});

if (iosDebs.length === 0) {
  console.error('No iOS jailbreak .deb files found in dist-deb/. Run "npm run build:ios" first.');
  process.exit(1);
}
if (debianDebs.length === 0) {
  console.error('No Debian .deb files found in dist-deb/. Run "npm run build:deb" first.');
  process.exit(1);
}

const rfcDate = new Date().toUTCString().replace('GMT', '+0000');
const releaseFilesToSign = [];
const repoVersion =
  (process.env.DECKWRITE_VERSION || '').trim() ||
  debianDebs[0]?.fields.get('Version') ||
  iosDebs[0]?.fields.get('Version') ||
  '1.1.0';

// 3. Build Cydia / Zebra / Sileo APT Repository at root of outDir (/)
console.log(`Building Cydia / Zebra / Sileo repository in ${opts.outDir}...`);
const iosDebsOutDir = path.join(opts.outDir, 'debs');
fs.mkdirSync(iosDebsOutDir, { recursive: true });

fs.writeFileSync(path.join(opts.outDir, 'CydiaIcon.png'), renderDeckWriteIconPng(120));
fs.writeFileSync(path.join(opts.outDir, 'CydiaIcon@2x.png'), renderDeckWriteIconPng(180));

const iosStanzas = [];
for (const deb of iosDebs) {
  const destDeb = path.join(iosDebsOutDir, deb.filename);
  fs.copyFileSync(deb.debPath, destDeb);

  const pkgId = deb.fields.get('Package') || 'io.deckwrite.remote';
  const extras = [];
  if (opts.baseUrl) {
    extras.push(`Icon: ${opts.baseUrl}/CydiaIcon.png`);
    extras.push(`Depiction: ${opts.baseUrl}/depictions/${pkgId}/index.html`);
    extras.push(`SileoDepiction: ${opts.baseUrl}/depictions/${pkgId}/sileo.json`);
  }
  iosStanzas.push(formatPackageStanza(deb, `debs/${deb.filename}`, extras));
}

const iosPackagesText = `${iosStanzas.join('\n\n')}\n`;
const iosVariantHashes = writePackagesVariants(opts.outDir, iosPackagesText);

const iosReleaseText = formatReleaseFile(
  [
    ['Origin', 'DeckWrite'],
    ['Label', 'DeckWrite'],
    ['Suite', 'stable'],
    ['Version', repoVersion],
    ['Codename', 'deckwrite'],
    ['Date', rfcDate],
    ['Architectures', 'iphoneos-arm iphoneos-arm64'],
    ['Components', 'main'],
    [
      'Description',
      'DeckWrite Remote (iOS 8-27 rootful & rootless) repository for Cydia, Zebra, and Sileo.',
    ],
  ],
  iosVariantHashes.map((v) => ({ ...v, relPath: v.name }))
);
const iosReleasePath = path.join(opts.outDir, 'Release');
fs.writeFileSync(iosReleasePath, iosReleaseText);
releaseFilesToSign.push(iosReleasePath);

// 4. Build Debian / Ubuntu / Raspberry Pi OS APT Repository at outDir/debian/
console.log(`Building Debian APT repository in ${path.join(opts.outDir, 'debian')}...`);
const debianRoot = path.join(opts.outDir, 'debian');
const debianArches = ['all', 'amd64', 'arm64', 'armhf', 'i386'];
const distStableDir = path.join(debianRoot, 'dists', 'stable');

const debianStanzasAll = [];
for (const deb of debianDebs) {
  const pkgName = (deb.fields.get('Package') || 'deckwrite').toLowerCase();
  const poolLetter = pkgName.slice(0, 1);
  const relPoolPath = `pool/main/${poolLetter}/${pkgName}/${deb.filename}`;
  const fullPoolPath = path.join(debianRoot, relPoolPath);
  fs.mkdirSync(path.dirname(fullPoolPath), { recursive: true });
  fs.copyFileSync(deb.debPath, fullPoolPath);
  debianStanzasAll.push({ deb, relPoolPath });
}

const distReleaseEntries = [];
for (const arch of debianArches) {
  const archStanzas = debianStanzasAll
    .filter(({ deb }) => (deb.fields.get('Architecture') || 'all') === arch)
    .map(({ deb, relPoolPath }) => formatPackageStanza(deb, relPoolPath));

  const pkgText = archStanzas.length > 0 ? `${archStanzas.join('\n\n')}\n` : '';
  const binRelDir = path.posix.join('main', `binary-${arch}`);
  const variants = writePackagesVariants(path.join(distStableDir, binRelDir), pkgText);
  for (const v of variants) {
    distReleaseEntries.push({
      ...v,
      relPath: `${binRelDir}/${v.name}`,
    });
  }
}

const debianDistReleaseText = formatReleaseFile(
  [
    ['Origin', 'DeckWrite'],
    ['Label', 'DeckWrite APT Repository'],
    ['Suite', 'stable'],
    ['Codename', 'stable'],
    ['Version', repoVersion],
    ['Date', rfcDate],
    ['Architectures', debianArches.join(' ')],
    ['Components', 'main'],
    [
      'Description',
      'DeckWrite real-time DVD-Video recorder & burner APT repository for Debian, Ubuntu, and Raspberry Pi OS.',
    ],
  ],
  distReleaseEntries
);
const debianDistReleasePath = path.join(distStableDir, 'Release');
fs.writeFileSync(debianDistReleasePath, debianDistReleaseText);
releaseFilesToSign.push(debianDistReleasePath);

// Also provide flat APT repo metadata directly at /debian/ (supports `deb [trusted=yes] .../debian ./`)
const debianFlatText = `${debianStanzasAll
  .map(({ deb, relPoolPath }) => formatPackageStanza(deb, relPoolPath))
  .join('\n\n')}\n`;
const debianFlatVariants = writePackagesVariants(debianRoot, debianFlatText);
const debianFlatReleaseText = formatReleaseFile(
  [
    ['Origin', 'DeckWrite'],
    ['Label', 'DeckWrite APT Repository'],
    ['Suite', 'stable'],
    ['Codename', 'stable'],
    ['Version', repoVersion],
    ['Date', rfcDate],
    ['Architectures', debianArches.join(' ')],
    ['Components', 'main'],
    ['Description', 'DeckWrite Debian APT Repository (flat fallback)'],
  ],
  debianFlatVariants.map((v) => ({ ...v, relPath: v.name }))
);
const debianFlatReleasePath = path.join(debianRoot, 'Release');
fs.writeFileSync(debianFlatReleasePath, debianFlatReleaseText);
releaseFilesToSign.push(debianFlatReleasePath);

// Optional GPG signing when APT_GPG_PRIVATE_KEY secret is set
const gpgSigned = signReleaseFilesIfConfigured(releaseFilesToSign, debianRoot);

// 5. Optional direct .ipa / .apk copies into outDir/downloads/
const extraDownloads = [];
if (opts.includeDownloads) {
  const dlDir = path.join(opts.outDir, 'downloads');
  fs.mkdirSync(dlDir, { recursive: true });
  for (const f of fs.readdirSync(opts.debDir)) {
    if (
      f.endsWith('.ipa') ||
      f.endsWith('.apk') ||
      /^deckcast-.*-roku\.zip$/.test(f) ||
      /^deckcast-.*\.pkg$/.test(f)
    ) {
      const src = path.join(opts.debDir, f);
      fs.copyFileSync(src, path.join(dlDir, f));
      const h = hashesForBuffer(fs.readFileSync(src));
      extraDownloads.push({
        filename: f,
        urlPath: `downloads/${f}`,
        size: h.size,
        sha256: h.sha256,
      });
    }
  }
}

// 6. Write Jekyll _data/repo.json so Jekyll templates automatically list up-to-date package metadata
const dataDir = path.join(opts.outDir, '_data');
fs.mkdirSync(dataDir, { recursive: true });
const repoSummary = {
  generatedAt: new Date().toISOString(),
  version: repoVersion,
  baseUrl: opts.baseUrl || null,
  gpgSigned,
  iosPackages: iosDebs.map((d) => ({
    package: d.fields.get('Package'),
    name: d.fields.get('Name'),
    version: d.fields.get('Version'),
    architecture: d.fields.get('Architecture'),
    flavor:
      d.fields.get('Architecture') === 'iphoneos-arm64'
        ? 'Rootless (Dopamine / palera1n, iOS 15-27)'
        : 'Rootful (Cydia / Sileo / Zebra, iOS 8-16)',
    filename: d.filename,
    urlPath: `debs/${d.filename}`,
    size: d.digests.size,
    sha256: d.digests.sha256,
  })),
  debianPackages: debianStanzasAll.map(({ deb, relPoolPath }) => ({
    package: deb.fields.get('Package'),
    version: deb.fields.get('Version'),
    architecture: deb.fields.get('Architecture'),
    depends: deb.fields.get('Depends'),
    filename: deb.filename,
    urlPath: `debian/${relPoolPath}`,
    size: deb.digests.size,
    sha256: deb.digests.sha256,
  })),
  extraDownloads,
};
fs.writeFileSync(path.join(dataDir, 'repo.json'), `${JSON.stringify(repoSummary, null, 2)}\n`);

console.log(
  `APT & iOS repo generated cleanly in ${opts.outDir} (${debianDebs.length} Debian pkg, ${iosDebs.length} iOS pkgs, GPG signed: ${gpgSigned}).`
);
