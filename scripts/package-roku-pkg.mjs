import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const pkgVersion = (process.env.DECKWRITE_VERSION || '1.1.0').trim();
const outDir = path.join(rootDir, 'dist-deb');
const zipPath = fs.existsSync(path.join(outDir, `deckcast-${pkgVersion}-roku.zip`))
  ? path.join(outDir, `deckcast-${pkgVersion}-roku.zip`)
  : (() => {
      const found = fs.existsSync(outDir)
        ? fs.readdirSync(outDir).find((f) => /^deckcast-.*-roku\.zip$/.test(f))
        : null;
      return found ? path.join(outDir, found) : path.join(outDir, `deckcast-${pkgVersion}-roku.zip`);
    })();
const pkgPath = path.join(outDir, `deckcast-${pkgVersion}-roku.pkg`);

const rawTarget = (process.env.ROKU_DEV_TARGET || '').trim();
const devPassword = (process.env.ROKU_DEV_PASSWORD || '').trim();
const pkgPassword = (process.env.ROKU_PKG_PASSWORD || '').trim();
const appName = (process.env.ROKU_APP_NAME || `DeckCast/${pkgVersion}`).trim();

if (!rawTarget || !devPassword || !pkgPassword) {
  console.log(
    'Skipping signed Roku .pkg creation (ROKU_DEV_TARGET, ROKU_DEV_PASSWORD, and ROKU_PKG_PASSWORD secrets are required because Roku hardware signs .pkg files).'
  );
  process.exit(0);
}

if (!fs.existsSync(zipPath)) {
  console.error(`Roku ZIP not found: ${zipPath}`);
  process.exit(1);
}

const baseUrl = /^https?:\/\//i.test(rawTarget)
  ? rawTarget.replace(/\/+$/, '')
  : `http://${rawTarget.replace(/\/+$/, '')}`;

function runCurl(args) {
  return execFileSync('curl', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

console.log(`Installing ${path.basename(zipPath)} onto Roku packager at ${baseUrl}...`);
const installHtml = runCurl([
  '-sS',
  '--fail-with-body',
  '--digest',
  '-u',
  `rokudev:${devPassword}`,
  '-F',
  'mysubmit=Install',
  '-F',
  `archive=@${zipPath}`,
  `${baseUrl}/plugin_install`,
]);

if (/Install Failure/i.test(installHtml)) {
  console.error('Roku rejected channel sideload during /plugin_install.');
  process.exit(1);
}

const pkgTime = String(Math.floor(Date.now() / 1000));
console.log('Signing Roku .pkg on device via /plugin_package...');
const packageHtml = runCurl([
  '-sS',
  '--fail-with-body',
  '--digest',
  '-u',
  `rokudev:${devPassword}`,
  '-F',
  'mysubmit=Package',
  '-F',
  `app_name=${appName}`,
  '-F',
  `passwd=${pkgPassword}`,
  '-F',
  `pkg_time=${pkgTime}`,
  `${baseUrl}/plugin_package`,
]);

const match = packageHtml.match(/href="(pkgs\/[^"]+\.pkg)"/i);
if (!match) {
  console.error('Could not locate signed .pkg link in Roku /plugin_package response.');
  process.exit(1);
}

const remotePkgUrl = `${baseUrl}/${match[1].replace(/^\/+/, '')}`;
console.log(`Downloading signed package from ${remotePkgUrl}...`);
execFileSync(
  'curl',
  [
    '-sS',
    '--fail',
    '--digest',
    '-u',
    `rokudev:${devPassword}`,
    '-o',
    pkgPath,
    remotePkgUrl,
  ],
  { stdio: 'inherit' }
);

const stat = fs.statSync(pkgPath);
console.log(`Built signed Roku package ${pkgPath} (${stat.size} bytes)`);
