import { createHash } from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import {
  DvdRecorderEngine,
  getHostOs,
  getSystemCapabilities,
  inspectDiscMedia,
  validateAudioDeviceId,
  validateOpticalDevice,
  validateVideoDevice,
} from './server/dvdPipeline';
import { REMOTE_LEGACY_HTML } from './server/remoteLegacyHtml';
import { OtgService } from './server/otgService';
import {
  UpnpService,
  buildSoapFault,
  buildSoapResponse,
  extractSoapTag,
} from './server/upnpService';
import type {
  FormatMode,
  StartJobPayload,
  SystemCapabilities,
} from './src/types/recorder';

const currentDir =
  typeof __dirname !== 'undefined'
    ? __dirname
    : path.dirname(fileURLToPath(import.meta.url));

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;
  const app = express();
  const server = http.createServer(app);
  const engine = new DvdRecorderEngine();
  const upnp = new UpnpService(PORT, () => engine.getRemoteViewerCount());
  const otg = new OtgService(PORT);

  // OTG is designed to be opened from a separate phone/browser origin. Allow
  // bearer-token requests and answer preflight before Express JSON parsing/routes.
  app.use((req, res, next) => {
    const isOtgApi = req.path.startsWith('/api/otg/');
    const isOtherCorsPath =
      req.path.startsWith('/upnp/') ||
      req.path.startsWith('/api/') ||
      req.path.startsWith('/assets/') ||
      req.path === '/remote';

    if (isOtgApi || isOtherCorsPath) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, SOAPAction'
      );
      res.setHeader('Access-Control-Max-Age', '86400');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  // Cached system capabilities for fast mobile remote polling (10s TTL)
  let cachedCaps: { at: number; data: SystemCapabilities } | null = null;
  const getCachedCapabilities = async (force = false): Promise<SystemCapabilities> => {
    if (!force && cachedCaps && Date.now() - cachedCaps.at < 10_000) {
      return cachedCaps.data;
    }
    const data = await getSystemCapabilities();
    cachedCaps = { at: Date.now(), data };
    return data;
  };

  // WebSocket server for real-time job state updates + live binary capture stream
  // Use noServer so Vite HMR upgrades on the same HTTP server are never rejected
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://localhost');
      if (reqUrl.pathname === '/ws/capture') {
        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit('connection', ws, req);
        });
      }
    } catch {
      socket.destroy();
    }
  });

  const broadcastJson = (type: string, data: unknown) => {
    const payload = JSON.stringify({ type, data });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  };

  engine.on('state', (state) => {
    broadcastJson('state', state);
  });

  engine.on('history', (history) => {
    broadcastJson('history', history);
  });

  engine.on('schedules', (schedules) => {
    broadcastJson('schedules', schedules);
  });

  engine.on('remote-viewer-change', (active: boolean) => {
    broadcastJson('remote-preview-requested', active);
  });

  engine.on('remote-audio-change', (active: boolean) => {
    broadcastJson('remote-audio-requested', active);
  });

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'state', data: engine.getState() }));
    ws.send(JSON.stringify({ type: 'history', data: engine.getHistory() }));
    ws.send(
      JSON.stringify({
        type: 'schedules',
        data: engine.getScheduledRecordings(),
      })
    );
    ws.send(
      JSON.stringify({
        type: 'remote-preview-requested',
        data: engine.isRemotePreviewRequested(),
      })
    );
    ws.send(
      JSON.stringify({
        type: 'remote-audio-requested',
        data: engine.isRemoteAudioRequested(),
      })
    );

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data)
          ? data
          : Buffer.from(data as ArrayBuffer);
        // Magic prefix 'DWRJ' = Desktop live capture JPEG preview frame for mobile UPnP remote
        if (
          buf.length > 8 &&
          buf[0] === 0x44 &&
          buf[1] === 0x57 &&
          buf[2] === 0x52 &&
          buf[3] === 0x4a
        ) {
          engine.pushRemotePreviewFrame(buf.subarray(4), true);
          return;
        }
        // Magic prefix 'DWRA' = Desktop live capture 22050Hz mono s16le PCM audio for mobile remote
        if (
          buf.length > 8 &&
          buf[0] === 0x44 &&
          buf[1] === 0x57 &&
          buf[2] === 0x52 &&
          buf[3] === 0x41
        ) {
          engine.pushRemoteAudioPcm(buf.subarray(4), true);
          return;
        }
        engine.writeBrowserStreamChunk(buf);
      } else {
        try {
          const msg = JSON.parse(data.toString('utf8')) as {
            type?: string;
            data?: { videoDevices?: Array<{ deviceId: string; label: string }>; audioDevices?: Array<{ deviceId: string; label: string }> };
          };
          if (msg.type === 'browser-devices' && msg.data) {
            engine.setBrowserDevices({
              videoDevices: msg.data.videoDevices || [],
              audioDevices: msg.data.audioDevices || [],
            });
          }
        } catch {
          // ignore malformed control JSON
        }
      }
    });
  });

  // Periodic timer sync broadcast while recording so countdown clock stays crisp
  setInterval(() => {
    const state = engine.getState();
    if (state.phase === 'recording') {
      broadcastJson('state', state);
    }
  }, 1000);

  // --- API Routes ---
  app.get('/api/system/status', async (_req, res) => {
    try {
      const caps = await getCachedCapabilities(true);
      res.json(caps);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to probe system.',
      });
    }
  });

  const defaultOpticalDrive = (): string => {
    const hostOs = getHostOs();
    if (hostOs === 'win32') return 'D:';
    if (hostOs === 'darwin') return 'drutil:1';
    return '/dev/sr0';
  };

  app.get('/api/disc/info', async (req, res) => {
    try {
      const rawDevice =
        typeof req.query.device === 'string'
          ? req.query.device
          : defaultOpticalDrive();
      const device = validateOpticalDevice(rawDevice);
      const info = await inspectDiscMedia(device);
      res.json({ device, ...info });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid disc query.',
      });
    }
  });

  app.post('/api/disc/format', async (req, res) => {
    try {
      const drive = validateOpticalDevice(
        String(req.body?.drive || defaultOpticalDrive())
      );
      const formatMode: FormatMode =
        req.body?.formatMode === 'full' ? 'full' : 'quick';
      const result = await engine.formatDiscOnly(drive, formatMode);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Disc format failed.',
      });
    }
  });

  app.post('/api/disc/eject', async (req, res) => {
    try {
      const drive = validateOpticalDevice(
        String(req.body?.drive || defaultOpticalDrive())
      );
      await engine.ejectDisc(drive);
      res.json({ success: true });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Disc eject failed.',
      });
    }
  });

  app.get('/api/job/state', (_req, res) => {
    res.json(engine.getState());
  });

  app.get('/api/job/history', (_req, res) => {
    res.json(engine.getHistory());
  });

  app.post('/api/job/start', async (req, res) => {
    try {
      const body = req.body as Partial<StartJobPayload>;
      if (!body || typeof body !== 'object') {
        res.status(400).json({ error: 'Missing request payload.' });
        return;
      }
      const parsedAudioBackend =
        body.linuxAudioBackend === 'alsa' ||
        body.linuxAudioBackend === 'avfoundation' ||
        body.linuxAudioBackend === 'dshow'
          ? body.linuxAudioBackend
          : 'pulse';
      const state = await engine.startJob({
        captureEngine:
          body.captureEngine === 'linux-v4l2' ? 'linux-v4l2' : 'browser-stream',
        drive: String(body.drive || defaultOpticalDrive()),
        volumeLabel: String(body.volumeLabel || 'DECKWRITE_DVD'),
        tvStandard: body.tvStandard === 'pal' ? 'pal' : 'ntsc',
        aspectRatio: body.aspectRatio === '4:3' ? '4:3' : '16:9',
        formatMode: body.formatMode === 'full' ? 'full' : 'quick',
        qualityMode:
          body.qualityMode === 'lock-235'
            ? 'lock-235'
            : body.qualityMode === 'fixed-2500'
            ? 'fixed-2500'
            : 'adaptive-235',
        durationSeconds: Number(body.durationSeconds || 7200),
        linuxVideoDevice: body.linuxVideoDevice
          ? String(body.linuxVideoDevice)
          : undefined,
        linuxAudioDevice: body.linuxAudioDevice
          ? String(body.linuxAudioDevice)
          : undefined,
        linuxAudioBackend: parsedAudioBackend,
        browserVideoDeviceId: body.browserVideoDeviceId
          ? String(body.browserVideoDeviceId)
          : undefined,
        browserAudioDeviceId: body.browserAudioDeviceId
          ? String(body.browserAudioDeviceId)
          : undefined,
        browserMimeType: body.browserMimeType
          ? String(body.browserMimeType)
          : undefined,
        cpuProfile:
          body.cpuProfile === 'legacy-fast' ? 'legacy-fast' : 'standard',
      });
      res.json(state);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to start job.',
      });
    }
  });

  app.post('/api/job/stop', (_req, res) => {
    engine.stopRecordingEarly();
    res.json({ success: true, state: engine.getState() });
  });

  app.post('/api/job/abort', (_req, res) => {
    engine.abortJob();
    res.json({ success: true, state: engine.getState() });
  });

  // Direct Capture (V4L2 / AVFoundation / DirectShow) live preview stream endpoints
  app.post('/api/preview/v4l2/start', async (req, res) => {
    try {
      const videoDevice = validateVideoDevice(
        String(req.body?.videoDevice || '')
      );
      const audioDevice = req.body?.audioDevice
        ? validateAudioDeviceId(String(req.body.audioDevice))
        : undefined;
      const rawBackend = req.body?.audioBackend;
      const audioBackend =
        rawBackend === 'alsa' ||
        rawBackend === 'avfoundation' ||
        rawBackend === 'dshow'
          ? rawBackend
          : 'pulse';
      await engine.startStandbyV4l2Preview(
        videoDevice,
        audioDevice,
        audioBackend
      );
      res.json({ success: true });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to start direct preview.',
      });
    }
  });

  app.post('/api/preview/v4l2/stop', (_req, res) => {
    engine.stopStandbyV4l2Preview();
    res.json({ success: true });
  });

  app.get('/api/preview/v4l2-stream', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'video/webm',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Connection: 'keep-alive',
    });

    const remove = engine.addV4l2PreviewListener((chunk) => {
      if (!res.writableEnded) {
        res.write(chunk);
      }
    });

    req.on('close', () => {
      remove();
    });
  });

  // Distributable package & OS kit download endpoints
  const resolveDistArtifact = (
    fallbackName: string,
    pattern?: RegExp
  ): { fileName: string; filePath: string } => {
    const candidateDirs = [
      path.resolve(currentDir, 'dist-deb'),
      path.resolve(process.cwd(), 'dist-deb'),
    ];
    for (const dir of candidateDirs) {
      if (pattern && fs.existsSync(dir)) {
        try {
          const matches = fs
            .readdirSync(dir)
            .filter((f) => pattern.test(f))
            .map((f) => ({
              f,
              full: path.join(dir, f),
              mtime: fs.statSync(path.join(dir, f)).mtimeMs,
            }))
            .sort((a, b) => b.mtime - a.mtime);
          if (matches.length > 0) {
            return { fileName: matches[0].f, filePath: matches[0].full };
          }
        } catch {
          // ignore
        }
      }
      const pExact = path.join(dir, fallbackName);
      if (fs.existsSync(pExact)) {
        return { fileName: fallbackName, filePath: pExact };
      }
    }
    return {
      fileName: fallbackName,
      filePath: path.resolve(process.cwd(), 'dist-deb', fallbackName),
    };
  };

  const inspectFileInfo = (fallbackName: string, pattern?: RegExp) => {
    const { fileName, filePath } = resolveDistArtifact(fallbackName, pattern);
    if (!fs.existsSync(filePath)) {
      return {
        available: false,
        filename: fileName,
        sizeBytes: 0,
        sha256: null as string | null,
        filePath,
      };
    }
    const buf = fs.readFileSync(filePath);
    const sha256 = createHash('sha256').update(buf).digest('hex');
    return {
      available: true,
      filename: fileName,
      sizeBytes: buf.length,
      sha256,
      filePath,
    };
  };

  const debFileName = 'deckwrite_1.1.0_all.deb';
  const debPattern = /^deckwrite_.*_all\.deb$/;
  const kitFileName = 'deckwrite-os-kit-1.1.0.tar.gz';
  const kitPattern = /^deckwrite-os-kit-.*\.tar\.gz$/;
  const winFileName = 'deckwrite-1.1.0-windows-x64.zip';
  const winPattern = /^deckwrite-.*-windows-x64\.zip$/;
  const macDmgFileName = 'deckwrite-1.1.0-macos-universal.dmg';
  const macDmgPattern = /^deckwrite-.*-macos-universal\.dmg$/;
  const macTarFileName = 'deckwrite-1.1.0-macos-universal.tar.gz';
  const macTarPattern = /^deckwrite-.*-macos-universal\.tar\.gz$/;

  app.get('/api/package/deb/info', (_req, res) => {
    try {
      const { available, filename, sizeBytes, sha256 } = inspectFileInfo(debFileName, debPattern);
      res.json({ available, filename, sizeBytes, sha256 });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to inspect .deb file.',
      });
    }
  });

  app.get('/api/package/deb', (_req, res) => {
    const { fileName, filePath: debFilePath } = resolveDistArtifact(debFileName, debPattern);
    if (!fs.existsSync(debFilePath)) {
      res.status(404).json({ error: '.deb package has not been built yet.' });
      return;
    }
    res.setHeader('Content-Type', 'application/vnd.debian.binary-package');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${fileName}"`
    );
    res.sendFile(debFilePath);
  });

  app.get('/api/package/windows/info', (_req, res) => {
    try {
      const { available, filename, sizeBytes, sha256 } = inspectFileInfo(winFileName, winPattern);
      res.json({ available, filename, sizeBytes, sha256 });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to inspect Windows package.',
      });
    }
  });

  app.get('/api/package/windows', (_req, res) => {
    const { fileName, filePath: winFilePath } = resolveDistArtifact(winFileName, winPattern);
    if (!fs.existsSync(winFilePath)) {
      res.status(404).json({ error: 'Windows package has not been built yet.' });
      return;
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${fileName}"`
    );
    res.sendFile(winFilePath);
  });

  app.get('/api/package/macos/info', (_req, res) => {
    try {
      const dmg = inspectFileInfo(macDmgFileName, macDmgPattern);
      const chosen = dmg.available ? dmg : inspectFileInfo(macTarFileName, macTarPattern);
      res.json({
        available: chosen.available,
        filename: chosen.filename,
        sizeBytes: chosen.sizeBytes,
        sha256: chosen.sha256,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to inspect macOS package.',
      });
    }
  });

  app.get('/api/package/macos', (_req, res) => {
    const dmgResolved = resolveDistArtifact(macDmgFileName, macDmgPattern);
    const tarResolved = resolveDistArtifact(macTarFileName, macTarPattern);
    if (fs.existsSync(dmgResolved.filePath)) {
      res.setHeader('Content-Type', 'application/x-apple-diskimage');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${dmgResolved.fileName}"`
      );
      res.sendFile(dmgResolved.filePath);
      return;
    }
    if (fs.existsSync(tarResolved.filePath)) {
      res.setHeader('Content-Type', 'application/gzip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${tarResolved.fileName}"`
      );
      res.sendFile(tarResolved.filePath);
      return;
    }
    res.status(404).json({ error: 'macOS package has not been built yet.' });
  });

  const androidApkName = 'deckwrite-remote-1.1.0-android.apk';
  const androidApkPattern = /^deckwrite-remote-.*-android\.apk$/;
  const androidZipName = 'deckwrite-remote-1.1.0-android-source.zip';
  const androidZipPattern = /^deckwrite-remote-.*-android-source\.zip$/;
  const iosZipName = 'deckwrite-remote-1.1.0-ios-source.zip';
  const iosZipPattern = /^deckwrite-remote-.*-ios-source\.zip$/;

  app.get('/api/package/android/info', (_req, res) => {
    try {
      const apk = inspectFileInfo(androidApkName, androidApkPattern);
      const chosen = apk.available ? apk : inspectFileInfo(androidZipName, androidZipPattern);
      res.json({
        available: chosen.available,
        filename: chosen.filename,
        sizeBytes: chosen.sizeBytes,
        sha256: chosen.sha256,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to inspect Android package.',
      });
    }
  });

  app.get('/api/package/android', (_req, res) => {
    const apkResolved = resolveDistArtifact(androidApkName, androidApkPattern);
    const zipResolved = resolveDistArtifact(androidZipName, androidZipPattern);
    if (fs.existsSync(apkResolved.filePath)) {
      res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      res.setHeader('Content-Disposition', `attachment; filename="${apkResolved.fileName}"`);
      res.sendFile(apkResolved.filePath);
      return;
    }
    if (fs.existsSync(zipResolved.filePath)) {
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${zipResolved.fileName}"`);
      res.sendFile(zipResolved.filePath);
      return;
    }
    res.status(404).json({ error: 'Android remote package has not been built yet.' });
  });

  app.get('/api/package/ios/info', (_req, res) => {
    try {
      const { available, filename, sizeBytes, sha256 } = inspectFileInfo(iosZipName, iosZipPattern);
      res.json({ available, filename, sizeBytes, sha256 });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to inspect iOS package.',
      });
    }
  });

  app.get('/api/package/ios', (_req, res) => {
    const { fileName, filePath: iosPath } = resolveDistArtifact(iosZipName, iosZipPattern);
    if (!fs.existsSync(iosPath)) {
      res.status(404).json({ error: 'iOS remote project has not been built yet.' });
      return;
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.sendFile(iosPath);
  });

  const rokuZipName = 'deckcast-1.1.0-roku.zip';
  const rokuZipPattern = /^deckcast-.*-roku\.zip$/;

  app.get('/api/package/roku/info', (_req, res) => {
    try {
      const { available, filename, sizeBytes, sha256 } = inspectFileInfo(rokuZipName, rokuZipPattern);
      res.json({ available, filename, sizeBytes, sha256 });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to inspect Roku package.',
      });
    }
  });

  app.get('/api/package/roku', (_req, res) => {
    const { fileName, filePath: rokuPath } = resolveDistArtifact(rokuZipName, rokuZipPattern);
    if (!fs.existsSync(rokuPath)) {
      res.status(404).json({ error: 'DeckCast Roku channel has not been built yet.' });
      return;
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.sendFile(rokuPath);
  });

  // --- Scheduling & UPnP / Legacy Mobile Remote Endpoints ---
  const normalizeStartPayload = (body: Partial<StartJobPayload>): StartJobPayload => {
    const parsedAudioBackend =
      body.linuxAudioBackend === 'alsa' ||
      body.linuxAudioBackend === 'avfoundation' ||
      body.linuxAudioBackend === 'dshow'
        ? body.linuxAudioBackend
        : 'pulse';
    return {
      captureEngine:
        body.captureEngine === 'linux-v4l2' ? 'linux-v4l2' : 'browser-stream',
      drive: String(body.drive || defaultOpticalDrive()),
      volumeLabel: String(body.volumeLabel || 'DECKWRITE_DVD'),
      tvStandard: body.tvStandard === 'pal' ? 'pal' : 'ntsc',
      aspectRatio: body.aspectRatio === '4:3' ? '4:3' : '16:9',
      formatMode: body.formatMode === 'full' ? 'full' : 'quick',
      qualityMode:
        body.qualityMode === 'lock-235'
          ? 'lock-235'
          : body.qualityMode === 'fixed-2500'
          ? 'fixed-2500'
          : 'adaptive-235',
      durationSeconds: Number(body.durationSeconds || 7200),
      linuxVideoDevice: body.linuxVideoDevice
        ? String(body.linuxVideoDevice)
        : undefined,
      linuxAudioDevice: body.linuxAudioDevice
        ? String(body.linuxAudioDevice)
        : undefined,
      linuxAudioBackend: parsedAudioBackend,
      browserVideoDeviceId: body.browserVideoDeviceId
        ? String(body.browserVideoDeviceId)
        : undefined,
      browserAudioDeviceId: body.browserAudioDeviceId
        ? String(body.browserAudioDeviceId)
        : undefined,
      browserMimeType: body.browserMimeType
        ? String(body.browserMimeType)
        : undefined,
      cpuProfile: body.cpuProfile === 'legacy-fast' ? 'legacy-fast' : 'standard',
    };
  };

  app.get('/api/schedule', (_req, res) => {
    res.json(engine.getScheduledRecordings());
  });

  app.post('/api/schedule', (req, res) => {
    try {
      const body = req.body as {
        scheduledAt?: string;
        delayMinutes?: number;
        payload?: Partial<StartJobPayload>;
      };
      const payload = normalizeStartPayload(body?.payload || (req.body as Partial<StartJobPayload>));
      const created = engine.scheduleRecording({
        scheduledAt: typeof body?.scheduledAt === 'string' ? body.scheduledAt : undefined,
        delayMinutes: typeof body?.delayMinutes === 'number' ? body.delayMinutes : undefined,
        payload,
      });
      res.json(created);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to schedule recording.',
      });
    }
  });

  app.post('/api/schedule/:id/cancel', (req, res) => {
    const ok = engine.cancelScheduledRecording(String(req.params.id || ''));
    res.json({ success: ok, schedules: engine.getScheduledRecordings() });
  });

  app.delete('/api/schedule/:id', (req, res) => {
    const ok = engine.cancelScheduledRecording(String(req.params.id || ''));
    res.json({ success: ok, schedules: engine.getScheduledRecordings() });
  });

  app.get('/api/upnp/status', (_req, res) => {
    res.json(upnp.getStatus());
  });

  app.post('/api/upnp/config', (req, res) => {
    const status = upnp.setConfig({
      enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined,
      friendlyName:
        typeof req.body?.friendlyName === 'string'
          ? req.body.friendlyName
          : undefined,
    });
    res.json(status);
  });

  app.get('/upnp/device.xml', (req, res) => {
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(upnp.renderDeviceDescriptionXml(req.headers.host));
  });

  app.get('/upnp/scpd.xml', (_req, res) => {
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(upnp.renderScpdXml());
  });

  app.post(
    '/upnp/control',
    express.text({ type: ['text/xml', 'application/xml', '*/*'], limit: '256kb' }),
    async (req, res) => {
      const xml =
        typeof req.body === 'string'
          ? req.body
          : Buffer.isBuffer(req.body)
          ? req.body.toString('utf8')
          : '';
      const soapHeader = String(req.headers.soapaction || '');
      const actionMatch =
        soapHeader.match(/#([A-Za-z0-9_]+)/) ||
        xml.match(/<u:([A-Za-z0-9_]+)/) ||
        xml.match(/<(?:[a-zA-Z0-9_-]+:)?Body[^>]*>\s*<(?:[a-zA-Z0-9_-]+:)?([A-Za-z0-9_]+)/i) ||
        xml.match(/<([A-Za-z0-9_]+)\s+xmlns=/);
      const action = actionMatch ? actionMatch[1] : '';

      res.setHeader('Content-Type', 'text/xml; charset=utf-8');
      try {
        if (action === 'GetStatus') {
          res.send(
            buildSoapResponse('GetStatus', {
              StatusJson: JSON.stringify({
                jobState: engine.getState(),
                schedules: engine.getScheduledRecordings(),
              }),
            })
          );
          return;
        }
        if (action === 'GetCapabilities') {
          const caps = await getCachedCapabilities(false);
          res.send(
            buildSoapResponse('GetCapabilities', {
              CapabilitiesJson: JSON.stringify(caps),
            })
          );
          return;
        }
        if (action === 'StartRecording') {
          const rawJson = extractSoapTag(xml, 'PayloadJson') || '{}';
          const parsed = JSON.parse(rawJson) as Partial<StartJobPayload>;
          const st = await engine.startJob(normalizeStartPayload(parsed));
          res.send(
            buildSoapResponse('StartRecording', {
              ResultJson: JSON.stringify(st),
            })
          );
          return;
        }
        if (action === 'ScheduleRecording') {
          const rawJson = extractSoapTag(xml, 'ScheduleJson') || '{}';
          const parsed = JSON.parse(rawJson) as {
            scheduledAt?: string;
            delayMinutes?: number;
            payload?: Partial<StartJobPayload>;
          };
          const created = engine.scheduleRecording({
            scheduledAt: parsed.scheduledAt,
            delayMinutes: parsed.delayMinutes,
            payload: normalizeStartPayload(parsed.payload || {}),
          });
          res.send(
            buildSoapResponse('ScheduleRecording', {
              ResultJson: JSON.stringify(created),
            })
          );
          return;
        }
        if (action === 'StopRecording') {
          engine.stopRecordingEarly();
          res.send(
            buildSoapResponse('StopRecording', {
              ResultJson: JSON.stringify({ success: true }),
            })
          );
          return;
        }
        if (action === 'AbortRecording') {
          engine.abortJob();
          res.send(
            buildSoapResponse('AbortRecording', {
              ResultJson: JSON.stringify({ success: true }),
            })
          );
          return;
        }
        if (action === 'FormatDisc') {
          const drive = validateOpticalDevice(
            extractSoapTag(xml, 'Drive') || defaultOpticalDrive()
          );
          const mode: FormatMode =
            extractSoapTag(xml, 'FormatMode') === 'full' ? 'full' : 'quick';
          const result = await engine.formatDiscOnly(drive, mode);
          res.send(
            buildSoapResponse('FormatDisc', {
              ResultJson: JSON.stringify(result),
            })
          );
          return;
        }
        if (action === 'EjectDisc') {
          const drive = validateOpticalDevice(
            extractSoapTag(xml, 'Drive') || defaultOpticalDrive()
          );
          await engine.ejectDisc(drive);
          res.send(
            buildSoapResponse('EjectDisc', {
              ResultJson: JSON.stringify({ success: true }),
            })
          );
          return;
        }
        res.status(500).send(buildSoapFault(`Unknown UPnP action: ${action}`));
      } catch (err) {
        res
          .status(500)
          .send(
            buildSoapFault(
              err instanceof Error ? err.message : 'UPnP SOAP action failed.'
            )
          );
      }
    }
  );

  app.get('/api/remote/info', async (_req, res) => {
    try {
      const caps = await getCachedCapabilities(false);
      res.json({
        upnp: upnp.getStatus(),
        jobState: engine.getState(),
        capabilities: {
          hostOs: caps.hostOs,
          hostname: caps.hostname,
          allCoreInstalled: caps.allCoreInstalled,
          opticalDrives: caps.opticalDrives.map((d) => ({
            device: d.device,
            model: d.model,
            vendor: d.vendor,
            mediaStatus: d.mediaStatus,
          })),
          linuxVideoDevices: caps.linuxVideoDevices,
          linuxAudioDevices: caps.linuxAudioDevices,
        },
        browserDevices: engine.getBrowserDevices(),
        previewState: engine.getHardwarePreviewStatus(),
        schedules: engine.getScheduledRecordings(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Remote info failed.',
      });
    }
  });

  app.get('/api/remote/preview.jpg', (_req, res) => {
    const jpeg = engine.getLatestPreviewJpeg();
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Content-Length', String(jpeg.length));
    res.send(jpeg);
  });

  app.get('/api/remote/preview.mjpeg', (req, res) => {
    req.socket?.setNoDelay(true);
    const boundary = 'deckwriteframe';
    res.writeHead(200, {
      'Content-Type': `multipart/x-mixed-replace; boundary=${boundary}`,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Connection: 'keep-alive',
    });

    let lastSentAt = 0;
    const writeFrame = (jpeg: Buffer) => {
      if (res.writableEnded || res.destroyed) return;
      if (res.writableLength > 512 * 1024) return; // drop frame for congested client instead of lagging behind 30 fps
      lastSentAt = Date.now();
      res.write(
        `--${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`
      );
      res.write(jpeg);
      res.write('\r\n');
    };

    writeFrame(engine.getLatestPreviewJpeg());
    const remove = engine.addMjpegListener(writeFrame);
    const keepalive = setInterval(() => {
      if (Date.now() - lastSentAt >= 2800) {
        writeFrame(engine.getLatestPreviewJpeg());
      }
    }, 3000);

    req.on('close', () => {
      clearInterval(keepalive);
      remove();
    });
  });

  app.get('/api/remote/preview.pcm', (req, res) => {
    req.socket?.setNoDelay(true);
    res.writeHead(200, {
      'Content-Type': 'audio/L16; rate=22050; channels=1',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Connection: 'keep-alive',
    });
    res.flushHeaders?.();

    const remove = engine.addRemoteAudioPcmListener((pcm) => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(pcm);
      }
    });

    req.on('close', () => {
      remove();
    });
  });

  app.get('/api/remote/preview.mp3', (req, res) => {
    req.socket?.setNoDelay(true);
    res.writeHead(200, {
      'Content-Type': 'audio/mpeg',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Connection: 'keep-alive',
    });
    res.flushHeaders?.();

    const remove = engine.addRemoteAudioMp3Listener((mp3) => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(mp3);
      }
    });

    req.on('close', () => {
      remove();
    });
  });

  // --- Roku DeckCast Synchronized Video + Mandatory Audio Live HLS Endpoints ---
  app.get('/api/remote/roku/ping', (_req, res) => {
    engine.markRokuViewerActive();
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.json({
      ok: true,
      phase: engine.getState().phase,
      previewState: engine.getHardwarePreviewStatus(),
    });
  });

  app.post('/api/remote/roku/source', async (req, res) => {
    try {
      const videoDevice = validateVideoDevice(
        String(req.body?.videoDevice || '')
      );
      const audioDevice = req.body?.audioDevice
        ? validateAudioDeviceId(String(req.body.audioDevice))
        : undefined;
      const rawBackend = req.body?.audioBackend;
      const audioBackend =
        rawBackend === 'alsa' ||
        rawBackend === 'avfoundation' ||
        rawBackend === 'dshow'
          ? rawBackend
          : 'pulse';
      await engine.startStandbyV4l2Preview(
        videoDevice,
        audioDevice,
        audioBackend,
        true
      );
      engine.markRokuViewerActive();
      res.json({ success: true, previewState: engine.getHardwarePreviewStatus() });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Unable to switch capture source.',
      });
    }
  });

  app.get('/api/remote/roku/stream.m3u8', async (_req, res) => {
    const playlist = await engine.readRokuPlaylist();
    if (!playlist) {
      res.status(503).send('Roku live HLS stream initializing — retry in 1s');
      return;
    }
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.send(playlist);
  });

  app.get('/api/remote/roku/:segment', (req, res) => {
    const segName = String(req.params.segment || '');
    const data = engine.readRokuSegment(segName);
    if (!data) {
      res.status(404).send('Segment not found');
      return;
    }
    res.setHeader('Content-Type', 'video/mp2t');
    res.setHeader('Content-Length', String(data.length));
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.send(data);
  });

  app.get('/remote', (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(REMOTE_LEGACY_HTML);
  });

  app.get('/api/os/kit/info', (_req, res) => {
    try {
      const { available, filename, sizeBytes, sha256 } = inspectFileInfo(kitFileName, kitPattern);
      res.json({ available, filename, sizeBytes, sha256 });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to inspect OS kit.',
      });
    }
  });

  app.get('/api/os/kit', (_req, res) => {
    const { fileName, filePath: kitFilePath } = resolveDistArtifact(kitFileName, kitPattern);
    if (!fs.existsSync(kitFilePath)) {
      res.status(404).json({ error: 'OS builder kit has not been built yet.' });
      return;
    }
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${fileName}"`
    );
    res.sendFile(kitFilePath);
  });

  app.get('/api/os/network', (_req, res) => {
    const port = PORT;
    const hostname = os.hostname();
    const ifaces = os.networkInterfaces();
    const urls: string[] = [];
    for (const entries of Object.values(ifaces)) {
      if (!entries) continue;
      for (const info of entries) {
        if (info.family === 'IPv4' && !info.internal) {
          urls.push(`http://${info.address}:${port}`);
        }
      }
    }
    res.json({
      hostname,
      mdnsUrl: `http://${hostname}.local:${port}`,
      urls,
    });
  });

  // --- On-The-Go (OTG) Anywhere Access, Tunnel & Remote Control Endpoints ---
  const deriveRequestOrigin = (req: express.Request): string | undefined => {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
      .split(',')[0]
      .trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim();
    if (!host) return undefined;
    return `${proto === 'https' ? 'https' : 'http'}://${host}`;
  };

  const requireOtgBearer: express.RequestHandler = (req, res, next) => {
    const payload = otg.verifyBearerRequest(req);
    if (!payload) {
      res.status(401).json({ error: 'OTG authentication required.' });
      return;
    }
    otg.markViewerActive(payload.jti);
    next();
  };

  const requireOtgHostOrBearer: express.RequestHandler = (req, res, next) => {
    const payload = otg.verifyBearerRequest(req);
    if (payload) {
      otg.markViewerActive(payload.jti);
      next();
      return;
    }
    if (otg.isTrustedLocalRequest(req)) {
      next();
      return;
    }
    res.status(401).json({
      error: 'Unlock OTG Mode with your passcode or manage from the local DeckWrite host.',
    });
  };

  app.get('/api/otg/status', async (req, res) => {
    try {
      const payload = otg.verifyBearerRequest(req);
      if (payload) {
        otg.markViewerActive(payload.jti);
      }
      const trustedLocal = otg.isTrustedLocalRequest(req);
      const includeSensitive = Boolean(payload || trustedLocal);
      const status = await otg.getPublicStatus(
        includeSensitive,
        deriveRequestOrigin(req),
        trustedLocal
      );
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.json({
        ...status,
        authenticated: Boolean(payload),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to query OTG status.',
      });
    }
  });

  app.post('/api/otg/claim', (req, res) => {
    try {
      const passcode = String(req.body?.passcode || '');
      const session = otg.claimInitialPasscode(req, passcode);
      res.json(session);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to set initial OTG passcode.',
      });
    }
  });

  app.post('/api/otg/login', (req, res) => {
    try {
      const passcode = String(req.body?.passcode || '');
      const session = otg.loginWithPasscode(req, passcode);
      res.json(session);
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Invalid OTG passcode.',
      });
    }
  });

  app.post('/api/otg/pair', (req, res) => {
    try {
      const code = String(req.body?.code || '');
      const session = otg.redeemPairingGrant(req, code);
      res.json(session);
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Invalid or expired pairing code.',
      });
    }
  });

  app.post('/api/otg/logout', (req, res) => {
    try {
      otg.logoutSession(otg.verifyBearerRequest(req));
      res.json({ success: true });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Logout failed.',
      });
    }
  });

  app.post('/api/otg/passcode', requireOtgHostOrBearer, (req, res) => {
    try {
      const passcode = String(req.body?.passcode || '');
      otg.updatePasscode(passcode);
      res.json({ success: true });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to update OTG passcode.',
      });
    }
  });

  app.post('/api/otg/config', requireOtgHostOrBearer, async (req, res) => {
    try {
      otg.setCustomPublicUrl(String(req.body?.customPublicUrl || ''));
      const status = await otg.getPublicStatus(
        true,
        deriveRequestOrigin(req),
        otg.isTrustedLocalRequest(req)
      );
      res.json(status);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid OTG URL configuration.',
      });
    }
  });

  app.post('/api/otg/pairing-code', requireOtgHostOrBearer, (_req, res) => {
    try {
      const grant = otg.createPairingGrant();
      res.json(grant);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to generate pairing grant.',
      });
    }
  });

  app.post('/api/otg/revoke-all', requireOtgHostOrBearer, (_req, res) => {
    try {
      otg.revokeAllSessions();
      res.json({ success: true });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to revoke sessions.',
      });
    }
  });

  app.post('/api/otg/tunnel/start', requireOtgHostOrBearer, async (req, res) => {
    try {
      const { tunnelUrl } = await otg.startTunnel();
      const status = await otg.getPublicStatus(
        true,
        deriveRequestOrigin(req),
        otg.isTrustedLocalRequest(req)
      );
      res.json({ ...status, tunnelUrl });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to start encrypted OTG tunnel.',
      });
    }
  });

  app.post('/api/otg/tunnel/stop', requireOtgHostOrBearer, async (req, res) => {
    try {
      otg.stopTunnel();
      const status = await otg.getPublicStatus(
        true,
        deriveRequestOrigin(req),
        otg.isTrustedLocalRequest(req)
      );
      res.json(status);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to stop tunnel.',
      });
    }
  });

  app.get('/api/otg/overview', requireOtgBearer, async (req, res) => {
    try {
      const caps = await getCachedCapabilities(false);
      const otgStatus = await otg.getPublicStatus(
        true,
        deriveRequestOrigin(req),
        otg.isTrustedLocalRequest(req)
      );
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.json({
        otg: otgStatus,
        jobState: engine.getState(),
        schedules: engine.getScheduledRecordings(),
        history: engine.getHistory().slice(0, 12),
        capabilities: {
          hostOs: caps.hostOs,
          hostname: caps.hostname,
          allCoreInstalled: caps.allCoreInstalled,
          opticalDrives: caps.opticalDrives,
          linuxVideoDevices: caps.linuxVideoDevices,
          linuxAudioDevices: caps.linuxAudioDevices,
        },
        browserDevices: engine.getBrowserDevices(),
        previewState: engine.getHardwarePreviewStatus(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load OTG overview.',
      });
    }
  });

  app.get('/api/otg/preview.jpg', requireOtgBearer, (_req, res) => {
    void engine.ensureRemoteHardwarePreview();
    const jpeg = engine.getLatestPreviewJpeg();
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Content-Length', String(jpeg.length));
    res.send(jpeg);
  });

  app.get('/api/otg/preview.mjpeg', requireOtgBearer, (req, res) => {
    req.socket?.setNoDelay(true);
    void engine.ensureRemoteHardwarePreview();
    const reqFps = Number(req.query.fps) || 12;
    const clampedFps = Math.max(1, Math.min(30, reqFps));
    const minIntervalMs = Math.floor(1000 / clampedFps);

    const boundary = 'deckwriteotgframe';
    res.writeHead(200, {
      'Content-Type': `multipart/x-mixed-replace; boundary=${boundary}`,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Connection: 'keep-alive',
    });

    let lastSentAt = 0;
    const writeFrame = (jpeg: Buffer, force = false) => {
      if (res.writableEnded || res.destroyed) return;
      if (res.writableLength > 256 * 1024) return;
      const now = Date.now();
      if (!force && now - lastSentAt < minIntervalMs) return;
      lastSentAt = now;
      res.write(
        `--${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`
      );
      res.write(jpeg);
      res.write('\r\n');
    };

    writeFrame(engine.getLatestPreviewJpeg(), true);
    const remove = engine.addMjpegListener((jpeg) => writeFrame(jpeg, false));
    const keepalive = setInterval(() => {
      if (Date.now() - lastSentAt >= 2800) {
        writeFrame(engine.getLatestPreviewJpeg(), true);
      }
    }, 3000);

    req.on('close', () => {
      clearInterval(keepalive);
      remove();
    });
  });

  app.get('/api/otg/preview.pcm', requireOtgBearer, (req, res) => {
    req.socket?.setNoDelay(true);
    void engine.ensureRemoteHardwarePreview();
    res.writeHead(200, {
      'Content-Type': 'audio/L16; rate=22050; channels=1',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Connection: 'keep-alive',
    });
    res.flushHeaders?.();

    const remove = engine.addRemoteAudioPcmListener((pcm) => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(pcm);
      }
    });

    req.on('close', () => {
      remove();
    });
  });

  app.get('/api/otg/preview.mp3', requireOtgBearer, (req, res) => {
    req.socket?.setNoDelay(true);
    void engine.ensureRemoteHardwarePreview();
    res.writeHead(200, {
      'Content-Type': 'audio/mpeg',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Connection: 'keep-alive',
    });
    res.flushHeaders?.();

    const remove = engine.addRemoteAudioMp3Listener((mp3) => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(mp3);
      }
    });

    req.on('close', () => {
      remove();
    });
  });

  app.post('/api/otg/preview/start', requireOtgBearer, async (req, res) => {
    try {
      const rawVideo = String(req.body?.videoDevice || '').trim();
      if (!rawVideo) {
        await engine.ensureRemoteHardwarePreview();
        res.json({ success: true, previewState: engine.getHardwarePreviewStatus() });
        return;
      }
      const videoDevice = validateVideoDevice(rawVideo);
      const audioDevice = req.body?.audioDevice
        ? validateAudioDeviceId(String(req.body.audioDevice))
        : undefined;
      const rawBackend = req.body?.audioBackend;
      const audioBackend =
        rawBackend === 'alsa' ||
        rawBackend === 'avfoundation' ||
        rawBackend === 'dshow'
          ? rawBackend
          : 'pulse';
      await engine.startStandbyV4l2Preview(
        videoDevice,
        audioDevice,
        audioBackend,
        true
      );
      res.json({ success: true, previewState: engine.getHardwarePreviewStatus() });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to switch OTG capture preview.',
      });
    }
  });

  app.post('/api/otg/job/start', requireOtgBearer, async (req, res) => {
    try {
      const body = req.body as Partial<StartJobPayload>;
      if (!body || typeof body !== 'object') {
        res.status(400).json({ error: 'Missing recording payload.' });
        return;
      }
      const state = await engine.startJob(normalizeStartPayload(body));
      res.json(state);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to start OTG recording.',
      });
    }
  });

  app.post('/api/otg/job/stop', requireOtgBearer, (_req, res) => {
    try {
      engine.stopRecordingEarly();
      res.json({ success: true, state: engine.getState() });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to stop recording.',
      });
    }
  });

  app.post('/api/otg/job/abort', requireOtgBearer, (_req, res) => {
    try {
      engine.abortJob();
      res.json({ success: true, state: engine.getState() });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to abort recording.',
      });
    }
  });

  app.post('/api/otg/disc/format', requireOtgBearer, async (req, res) => {
    try {
      const drive = validateOpticalDevice(
        String(req.body?.drive || defaultOpticalDrive())
      );
      const formatMode: FormatMode =
        req.body?.formatMode === 'full' ? 'full' : 'quick';
      const result = await engine.formatDiscOnly(drive, formatMode);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'OTG disc format failed.',
      });
    }
  });

  app.post('/api/otg/disc/eject', requireOtgBearer, async (req, res) => {
    try {
      const drive = validateOpticalDevice(
        String(req.body?.drive || defaultOpticalDrive())
      );
      await engine.ejectDisc(drive);
      res.json({ success: true });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'OTG disc eject failed.',
      });
    }
  });

  app.post('/api/otg/schedule', requireOtgBearer, (req, res) => {
    try {
      const body = req.body as {
        scheduledAt?: string;
        delayMinutes?: number;
        payload?: Partial<StartJobPayload>;
      };
      const payload = normalizeStartPayload(
        body?.payload || (req.body as Partial<StartJobPayload>)
      );
      const created = engine.scheduleRecording({
        scheduledAt:
          typeof body?.scheduledAt === 'string' ? body.scheduledAt : undefined,
        delayMinutes:
          typeof body?.delayMinutes === 'number' ? body.delayMinutes : undefined,
        payload,
      });
      res.json(created);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to schedule OTG recording.',
      });
    }
  });

  app.post('/api/otg/schedule/:id/cancel', requireOtgBearer, (req, res) => {
    try {
      const ok = engine.cancelScheduledRecording(String(req.params.id || ''));
      res.json({ success: ok, schedules: engine.getScheduledRecordings() });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to cancel schedule.',
      });
    }
  });

  // Ensure unknown or malformed /api/* and /upnp/* requests never fall through to HTML error pages
  app.use('/api', (req, res) => {
    res.status(404).json({ error: `API endpoint not found: ${req.method} ${req.originalUrl}` });
  });

  app.use('/upnp', (_req, res) => {
    res.setHeader('Content-Type', 'text/xml; charset=utf-8');
    res.status(404).send(buildSoapFault('UPnP endpoint not found.'));
  });

  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (req.path.startsWith('/api/')) {
        const status =
          typeof (err as { status?: number })?.status === 'number'
            ? (err as { status: number }).status
            : 400;
        const message =
          err instanceof Error ? err.message : 'Invalid API request payload.';
        res.status(status).json({ error: message });
        return;
      }
      next(err);
    }
  );

  // Vite dev middleware or static production serving
  const candidateDistDirs = [
    path.resolve(currentDir, 'dist'),
    path.resolve(process.cwd(), 'dist'),
    path.resolve(path.dirname(process.argv[1] || process.cwd()), 'dist'),
  ];
  const distPath =
    candidateDistDirs.find((d) => fs.existsSync(path.join(d, 'index.html'))) ||
    candidateDistDirs[0];

  const hasViteDevSource = fs.existsSync(
    path.resolve(currentDir, 'src', 'main.tsx')
  );
  const useStaticDist =
    process.env.NODE_ENV === 'production' ||
    (!hasViteDevSource && fs.existsSync(path.join(distPath, 'index.html')));

  if (!useStaticDist) {
    const { createServer: createViteServer } = await import('vite');
    const disableHmr =
      process.env.DISABLE_HMR === 'true' ||
      Boolean(process.env.CONTROL_PLANE_PORT);

    if (disableHmr) {
      app.get('/@vite/client', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) { return url; }
export class ErrorOverlay {}
`);
      });
    }

    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: disableHmr ? false : ({ server } as any),
        hmr: disableHmr ? false : { server },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distPath, { index: 'index.html' }));
    app.get('*', (req, res) => {
      if (
        req.path.startsWith('/api/') ||
        req.path.startsWith('/assets/') ||
        /\.(js|mjs|css|map|png|jpg|jpeg|svg|ico|woff2?)$/i.test(req.path)
      ) {
        res.status(404).send('Not found');
        return;
      }
      const indexHtmlPath = path.join(distPath, 'index.html');
      if (!fs.existsSync(indexHtmlPath)) {
        res
          .status(500)
          .send(
            'DeckWrite UI dist/index.html not found. Run npm run build first.'
          );
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`DeckWrite server listening on http://0.0.0.0:${PORT}`);
    upnp.start();
  });

  const shutdown = () => {
    otg.stopTunnel();
    engine.stopRokuHls();
    upnp.stop();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
