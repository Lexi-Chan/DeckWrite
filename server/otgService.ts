import { ChildProcess, execFile, spawn } from 'node:child_process';
import {
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import type { Request } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

interface PersistedOtgConfig {
  passcodeSalt?: string;
  passcodeHash?: string;
  customPublicUrl?: string | null;
}

interface PairingGrant {
  code: string;
  createdAt: number;
  expiresAt: number;
}

interface OtgTokenPayload {
  sub: 'otg';
  iat: number;
  exp: number;
  jti: string;
}

export interface OtgPublicStatus {
  authMode: 'env' | 'claimed' | 'unclaimed';
  hostOs: string;
  hostname: string;
  trustedLocalHost?: boolean;
  originAlreadyPublicHttps?: boolean;
  tunnelRunning: boolean;
  tunnelStarting: boolean;
  cloudflaredInstalled: boolean;
  installHint: string;
  activeOtgViewers: number;
  tunnelUrl?: string | null;
  tunnelError?: string | null;
  customPublicUrl?: string | null;
  activeUrl?: string | null;
  minTokenIssuedAt?: number;
}

export class OtgService {
  private readonly port: number;
  private readonly configPath: string;
  private readonly signingSecret: string;
  private config: PersistedOtgConfig = {};
  private tunnelProc: ChildProcess | null = null;
  private tunnelUrl: string | null = null;
  private tunnelStarting = false;
  private tunnelError: string | null = null;
  private cloudflaredDownloading: Promise<string | null> | null = null;
  private minTokenIssuedAt = 0;
  private revokedJtis = new Set<string>();
  private pairingGrants = new Map<string, PairingGrant>();
  private otgViewers = new Map<string, number>();
  private authFailures = new Map<string, { count: number; resetAt: number }>();

  constructor(port: number) {
    this.port = port;
    this.configPath = this.resolveConfigPath();
    this.config = this.loadConfig();
    const envSecret = (process.env.DECKWRITE_OTG_SECRET || '').trim();
    this.signingSecret = envSecret || randomBytes(32).toString('hex');
  }

  private resolveConfigPath(): string {
    try {
      const dir = path.join(os.homedir(), '.deckwrite');
      fs.mkdirSync(dir, { recursive: true });
      return path.join(dir, 'otg-config.json');
    } catch {
      return path.join(os.tmpdir(), 'deckwrite-otg-config.json');
    }
  }

  private loadConfig(): PersistedOtgConfig {
    try {
      if (fs.existsSync(this.configPath)) {
        const raw = fs.readFileSync(this.configPath, 'utf8');
        const parsed = JSON.parse(raw) as PersistedOtgConfig;
        if (parsed && typeof parsed === 'object') {
          return parsed;
        }
      }
    } catch {
      // ignore invalid file
    }
    return {};
  }

  private saveConfig(): void {
    try {
      fs.writeFileSync(
        this.configPath,
        JSON.stringify(this.config, null, 2),
        { encoding: 'utf8', mode: 0o600 }
      );
    } catch {
      // ignore if read-only fs
    }
  }

  private getEnvPasscode(): string {
    return (process.env.DECKWRITE_OTG_PASSCODE || '').trim();
  }

  public getAuthMode(): 'env' | 'claimed' | 'unclaimed' {
    if (this.getEnvPasscode().length > 0) return 'env';
    if (this.config.passcodeHash && this.config.passcodeSalt) return 'claimed';
    return 'unclaimed';
  }

  private hashPasscode(passcode: string, saltHex?: string): { salt: string; hash: string } {
    const salt = saltHex || randomBytes(16).toString('hex');
    const derived = scryptSync(passcode, salt, 64).toString('hex');
    return { salt, hash: derived };
  }

  private verifyPasscode(candidate: string): boolean {
    const trimmed = candidate.trim();
    if (!trimmed) return false;

    const envCode = this.getEnvPasscode();
    if (envCode.length > 0) {
      const a = createHash('sha256').update(trimmed).digest();
      const b = createHash('sha256').update(envCode).digest();
      return timingSafeEqual(a, b);
    }

    if (this.config.passcodeHash && this.config.passcodeSalt) {
      const candidateHash = scryptSync(trimmed, this.config.passcodeSalt, 64);
      const storedHash = Buffer.from(this.config.passcodeHash, 'hex');
      if (candidateHash.length !== storedHash.length) return false;
      return timingSafeEqual(candidateHash, storedHash);
    }

    return false;
  }

  private getClientIpKey(req: Request): string {
    const forwarded = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    return forwarded || req.socket?.remoteAddress || 'unknown';
  }

  private checkAuthRateLimit(req: Request): void {
    const key = this.getClientIpKey(req);
    const now = Date.now();
    const record = this.authFailures.get(key);
    if (record && record.resetAt > now && record.count >= 10) {
      throw new Error('Too many failed OTG unlock attempts. Try again in 5 minutes.');
    }
  }

  private recordAuthFailure(req: Request): void {
    const key = this.getClientIpKey(req);
    const now = Date.now();
    const existing = this.authFailures.get(key);
    if (!existing || existing.resetAt <= now) {
      this.authFailures.set(key, { count: 1, resetAt: now + 5 * 60_000 });
    } else {
      existing.count += 1;
    }
  }

  private clearAuthFailure(req: Request): void {
    this.authFailures.delete(this.getClientIpKey(req));
  }

  public isTrustedLocalRequest(req: Request): boolean {
    if (
      req.headers['cf-connecting-ip'] ||
      req.headers['x-forwarded-for'] ||
      req.headers.forwarded
    ) {
      return false;
    }
    const rawIp = (req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
    if (!rawIp) return false;
    if (rawIp === '127.0.0.1' || rawIp === '::1') return true;
    if (/^10\./.test(rawIp)) return true;
    if (/^192\.168\./.test(rawIp)) return true;
    const match172 = rawIp.match(/^172\.(\d+)\./);
    if (match172) {
      const second = Number(match172[1]);
      if (second >= 16 && second <= 31) return true;
    }
    return false;
  }

  private signToken(ttlMs = 7 * 24 * 60 * 60 * 1000): { token: string; expiresAt: number } {
    const now = Date.now();
    const expiresAt = now + ttlMs;
    const payload: OtgTokenPayload = {
      sub: 'otg',
      iat: now,
      exp: expiresAt,
      jti: randomBytes(12).toString('hex'),
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = createHmac('sha256', this.signingSecret)
      .update(encoded)
      .digest('base64url');
    return { token: `${encoded}.${sig}`, expiresAt };
  }

  public verifyBearerRequest(req: Request): OtgTokenPayload | null {
    const authHeader = String(req.headers.authorization || '');
    if (!authHeader.startsWith('Bearer ')) return null;
    const rawToken = authHeader.slice(7).trim();
    const dotIdx = rawToken.indexOf('.');
    if (dotIdx <= 0) return null;

    const encoded = rawToken.slice(0, dotIdx);
    const providedSig = rawToken.slice(dotIdx + 1);
    const expectedSig = createHmac('sha256', this.signingSecret)
      .update(encoded)
      .digest('base64url');

    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return null;
    }

    try {
      const payload = JSON.parse(
        Buffer.from(encoded, 'base64url').toString('utf8')
      ) as OtgTokenPayload;
      if (
        payload.sub !== 'otg' ||
        typeof payload.exp !== 'number' ||
        typeof payload.iat !== 'number' ||
        typeof payload.jti !== 'string'
      ) {
        return null;
      }
      if (payload.exp <= Date.now()) return null;
      if (payload.iat < this.minTokenIssuedAt) return null;
      if (this.revokedJtis.has(payload.jti)) return null;
      return payload;
    } catch {
      return null;
    }
  }

  public claimInitialPasscode(req: Request, passcode: string): { token: string; expiresAt: number } {
    this.checkAuthRateLimit(req);
    if (this.getAuthMode() !== 'unclaimed') {
      throw new Error('OTG passcode has already been claimed on this DeckWrite host.');
    }
    const clean = passcode.trim();
    if (clean.length < 6 || clean.length > 128) {
      throw new Error('OTG passcode must be between 6 and 128 characters.');
    }
    const { salt, hash } = this.hashPasscode(clean);
    this.config.passcodeSalt = salt;
    this.config.passcodeHash = hash;
    this.saveConfig();
    this.clearAuthFailure(req);
    return this.signToken();
  }

  public loginWithPasscode(req: Request, passcode: string): { token: string; expiresAt: number } {
    this.checkAuthRateLimit(req);
    if (this.getAuthMode() === 'unclaimed') {
      throw new Error('OTG passcode is not configured yet. Claim your initial OTG passcode first.');
    }
    if (!this.verifyPasscode(passcode)) {
      this.recordAuthFailure(req);
      throw new Error('Incorrect OTG passcode.');
    }
    this.clearAuthFailure(req);
    return this.signToken();
  }

  public updatePasscode(newPasscode: string): void {
    if (this.getEnvPasscode().length > 0) {
      throw new Error('OTG passcode is managed by DECKWRITE_OTG_PASSCODE in the server environment.');
    }
    const clean = newPasscode.trim();
    if (clean.length < 6 || clean.length > 128) {
      throw new Error('OTG passcode must be between 6 and 128 characters.');
    }
    const { salt, hash } = this.hashPasscode(clean);
    this.config.passcodeSalt = salt;
    this.config.passcodeHash = hash;
    this.minTokenIssuedAt = Date.now();
    this.saveConfig();
  }

  public createPairingGrant(): { code: string; expiresAt: number } {
    const now = Date.now();
    for (const [k, v] of this.pairingGrants.entries()) {
      if (v.expiresAt <= now) this.pairingGrants.delete(k);
    }
    const code = randomBytes(24).toString('base64url');
    const expiresAt = now + 10 * 60_000;
    this.pairingGrants.set(code, { code, createdAt: now, expiresAt });
    return { code, expiresAt };
  }

  public redeemPairingGrant(req: Request, code: string): { token: string; expiresAt: number } {
    this.checkAuthRateLimit(req);
    const clean = code.trim();
    const grant = clean ? this.pairingGrants.get(clean) : undefined;
    if (!grant || grant.expiresAt <= Date.now()) {
      if (clean) this.pairingGrants.delete(clean);
      this.recordAuthFailure(req);
      throw new Error('Pairing link expired or invalid. Generate a new QR code from your home PC.');
    }
    // Single-use pairing token: consume immediately
    this.pairingGrants.delete(clean);
    this.clearAuthFailure(req);
    return this.signToken();
  }

  public revokeAllSessions(): void {
    this.minTokenIssuedAt = Date.now();
    this.pairingGrants.clear();
  }

  public logoutSession(payload: OtgTokenPayload | null): void {
    if (payload?.jti) {
      this.revokedJtis.add(payload.jti);
    }
  }

  public setCustomPublicUrl(rawUrl: string): string | null {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      this.config.customPublicUrl = null;
      this.saveConfig();
      return null;
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error('Invalid public URL. Enter a full https:// or http:// URL.');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Public OTG URL must use https:// or http://.');
    }
    if (parsed.username || parsed.password) {
      throw new Error('Public OTG URL cannot include embedded credentials.');
    }
    const normalized = parsed.toString().replace(/\/+$/, '');
    this.config.customPublicUrl = normalized;
    this.saveConfig();
    return normalized;
  }

  public markViewerActive(sessionKey: string): void {
    const now = Date.now();
    this.otgViewers.set(sessionKey, now);
    for (const [k, ts] of this.otgViewers.entries()) {
      if (now - ts > 15_000) {
        this.otgViewers.delete(k);
      }
    }
  }

  public getActiveViewerCount(): number {
    const now = Date.now();
    let count = 0;
    for (const [k, ts] of this.otgViewers.entries()) {
      if (now - ts <= 15_000) {
        count += 1;
      } else {
        this.otgViewers.delete(k);
      }
    }
    return count;
  }

  private getCloudflaredInstallHint(): string {
    const platform = os.platform();
    if (platform === 'darwin') return 'brew install cloudflared';
    if (platform === 'win32') return 'winget install Cloudflare.cloudflared';
    return 'curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb -o cloudflared.deb && sudo dpkg -i cloudflared.deb';
  }

  private getManagedBinDir(): string {
    try {
      const dir = path.join(os.homedir(), '.deckwrite', 'bin');
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    } catch {
      const tmp = path.join(os.tmpdir(), 'deckwrite-bin');
      fs.mkdirSync(tmp, { recursive: true });
      return tmp;
    }
  }

  public async resolveCloudflaredBinary(): Promise<string | null> {
    const platform = os.platform();
    const exeName = platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
    const localCandidates = [
      path.join(this.getManagedBinDir(), exeName),
      path.join(process.cwd(), 'bin', exeName),
      path.join(path.dirname(process.argv[1] || process.cwd()), 'bin', exeName),
    ];
    for (const c of localCandidates) {
      if (fs.existsSync(c)) return c;
    }
    if (platform === 'win32') {
      try {
        const { stdout } = await execFileAsync('where', [exeName], { timeout: 2500 });
        const first = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
        if (first) return first;
      } catch {
        // fall through
      }
      return null;
    }
    for (const c of [
      '/opt/homebrew/bin/cloudflared',
      '/usr/local/bin/cloudflared',
      '/usr/bin/cloudflared',
    ]) {
      if (fs.existsSync(c)) return c;
    }
    try {
      const { stdout } = await execFileAsync('which', ['cloudflared'], { timeout: 2500 });
      const first = stdout.trim().split('\n')[0];
      return first || null;
    } catch {
      return null;
    }
  }

  private getCloudflaredDownloadSpec(): { url: string; archiveType: 'raw' | 'tgz' } | null {
    const platform = os.platform();
    const arch = os.arch();
    if (platform === 'linux') {
      const suffix =
        arch === 'arm64' ? 'arm64' : arch === 'arm' ? 'arm' : arch === 'x64' ? 'amd64' : null;
      if (!suffix) return null;
      return {
        url: `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${suffix}`,
        archiveType: 'raw',
      };
    }
    if (platform === 'darwin') {
      const suffix = arch === 'arm64' ? 'arm64' : 'amd64';
      return {
        url: `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-${suffix}.tgz`,
        archiveType: 'tgz',
      };
    }
    if (platform === 'win32') {
      const suffix = arch === 'ia32' ? '386' : 'amd64';
      return {
        url: `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-${suffix}.exe`,
        archiveType: 'raw',
      };
    }
    return null;
  }

  private async ensureCloudflaredBinary(): Promise<string | null> {
    const existing = await this.resolveCloudflaredBinary();
    if (existing) return existing;
    if (this.cloudflaredDownloading) return this.cloudflaredDownloading;

    const spec = this.getCloudflaredDownloadSpec();
    if (!spec) return null;

    this.cloudflaredDownloading = (async () => {
      const exeName = os.platform() === 'win32' ? 'cloudflared.exe' : 'cloudflared';
      const binDir = this.getManagedBinDir();
      const targetPath = path.join(binDir, exeName);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 30_000);
      try {
        const resp = await fetch(spec.url, { signal: ctrl.signal, redirect: 'follow' });
        if (!resp.ok) return null;
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.length < 100_000) return null;

        if (spec.archiveType === 'tgz') {
          const tgzPath = path.join(binDir, 'cloudflared.tgz');
          fs.writeFileSync(tgzPath, buf);
          try {
            await execFileAsync('tar', ['-xzf', tgzPath, '-C', binDir], { timeout: 15_000 });
          } finally {
            fs.rmSync(tgzPath, { force: true });
          }
        } else {
          fs.writeFileSync(targetPath, buf, { mode: 0o755 });
        }

        if (fs.existsSync(targetPath)) {
          if (os.platform() !== 'win32') {
            fs.chmodSync(targetPath, 0o755);
          }
          return targetPath;
        }
        return null;
      } catch {
        try {
          fs.rmSync(targetPath, { force: true });
        } catch {
          // ignore
        }
        return null;
      } finally {
        clearTimeout(timer);
        this.cloudflaredDownloading = null;
      }
    })();

    return this.cloudflaredDownloading;
  }

  public async startTunnel(): Promise<{ tunnelUrl: string }> {
    if (this.tunnelProc && this.tunnelUrl) {
      return { tunnelUrl: this.tunnelUrl };
    }
    if (this.tunnelStarting) {
      throw new Error('Encrypted OTG tunnel is already connecting...');
    }

    const bin = await this.ensureCloudflaredBinary();
    if (!bin) {
      throw new Error(
        `cloudflared is not installed on this computer and auto-download failed. Install it (${this.getCloudflaredInstallHint()}) or enter a Tailscale / custom HTTPS URL.`
      );
    }

    this.tunnelStarting = true;
    this.tunnelError = null;
    this.tunnelUrl = null;

    return await new Promise<{ tunnelUrl: string }>((resolve, reject) => {
      let settled = false;
      const proc = spawn(
        bin,
        ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${this.port}`],
        { shell: false }
      );
      this.tunnelProc = proc;

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.tunnelStarting = false;
          this.tunnelError = 'Timed out waiting for Cloudflare Quick Tunnel URL.';
          this.stopTunnel();
          reject(new Error(this.tunnelError));
        }
      }, 15_000);

      const handleChunk = (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (match && !settled) {
          settled = true;
          clearTimeout(timeout);
          this.tunnelStarting = false;
          this.tunnelUrl = match[0];
          this.tunnelError = null;
          resolve({ tunnelUrl: match[0] });
        }
      };

      proc.stdout?.on('data', handleChunk);
      proc.stderr?.on('data', handleChunk);

      proc.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          this.tunnelStarting = false;
          this.tunnelError = err.message || 'Failed to start cloudflared tunnel.';
          this.tunnelProc = null;
          reject(new Error(this.tunnelError));
        }
      });

      proc.on('close', (code) => {
        if (this.tunnelProc === proc) {
          this.tunnelProc = null;
          this.tunnelUrl = null;
        }
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          this.tunnelStarting = false;
          this.tunnelError = `Tunnel process exited (code ${code ?? 'unknown'}).`;
          reject(new Error(this.tunnelError));
        }
      });
    });
  }

  public stopTunnel(): void {
    this.tunnelStarting = false;
    this.tunnelUrl = null;
    if (this.tunnelProc) {
      try {
        this.tunnelProc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.tunnelProc = null;
    }
  }

  public async getPublicStatus(
    includeSensitive: boolean,
    fallbackOrigin?: string,
    trustedLocalHost = false
  ): Promise<OtgPublicStatus> {
    const hasCloudflared = Boolean(await this.resolveCloudflaredBinary());
    const appUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
    const resolvedOrigin =
      (appUrl && /^https?:\/\//i.test(appUrl) ? appUrl : null) ||
      fallbackOrigin ||
      null;
    const originIsPublicHttps = Boolean(
      resolvedOrigin &&
        /^https:\/\//i.test(resolvedOrigin) &&
        !/^https:\/\/(localhost|127\.0\.0\.1|10\.|192\.168\.)/i.test(resolvedOrigin)
    );
    const base: OtgPublicStatus = {
      authMode: this.getAuthMode(),
      hostOs: os.platform(),
      hostname: os.hostname(),
      trustedLocalHost,
      originAlreadyPublicHttps: originIsPublicHttps,
      tunnelRunning: Boolean(this.tunnelProc && this.tunnelUrl),
      tunnelStarting: this.tunnelStarting,
      cloudflaredInstalled: hasCloudflared,
      installHint: this.getCloudflaredInstallHint(),
      activeOtgViewers: this.getActiveViewerCount(),
    };
    if (includeSensitive) {
      const custom = this.config.customPublicUrl || null;
      const activeUrl =
        this.tunnelUrl ||
        custom ||
        resolvedOrigin ||
        null;
      base.tunnelUrl = this.tunnelUrl;
      base.tunnelError = this.tunnelError;
      base.customPublicUrl = custom;
      base.activeUrl = activeUrl;
      base.minTokenIssuedAt = this.minTokenIssuedAt;
    }
    return base;
  }
}
