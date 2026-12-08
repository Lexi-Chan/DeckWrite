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
import type { FormatMode, StartJobPayload } from './src/types/recorder';

const currentDir =
  typeof __dirname !== 'undefined'
    ? __dirname
    : path.dirname(fileURLToPath(import.meta.url));

async function startServer() {
  const app = express();
  const server = http.createServer(app);
  const engine = new DvdRecorderEngine();

  app.use(express.json({ limit: '1mb' }));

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

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'state', data: engine.getState() }));
    ws.send(JSON.stringify({ type: 'history', data: engine.getHistory() }));

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data)
          ? data
          : Buffer.from(data as ArrayBuffer);
        engine.writeBrowserStreamChunk(buf);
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
      const caps = await getSystemCapabilities();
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
  const resolveDistArtifact = (fileName: string): string => {
    const p1 = path.resolve(currentDir, 'dist-deb', fileName);
    if (fs.existsSync(p1)) return p1;
    return path.resolve(process.cwd(), 'dist-deb', fileName);
  };

  const inspectFileInfo = (fileName: string) => {
    const filePath = resolveDistArtifact(fileName);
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
  const kitFileName = 'deckwrite-os-kit-1.1.0.tar.gz';
  const winFileName = 'deckwrite-1.1.0-windows-x64.zip';
  const macDmgFileName = 'deckwrite-1.1.0-macos-universal.dmg';
  const macTarFileName = 'deckwrite-1.1.0-macos-universal.tar.gz';

  app.get('/api/package/deb/info', (_req, res) => {
    try {
      const { available, filename, sizeBytes, sha256 } = inspectFileInfo(debFileName);
      res.json({ available, filename, sizeBytes, sha256 });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to inspect .deb file.',
      });
    }
  });

  app.get('/api/package/deb', (_req, res) => {
    const debFilePath = resolveDistArtifact(debFileName);
    if (!fs.existsSync(debFilePath)) {
      res.status(404).json({ error: '.deb package has not been built yet.' });
      return;
    }
    res.setHeader('Content-Type', 'application/vnd.debian.binary-package');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${debFileName}"`
    );
    res.sendFile(debFilePath);
  });

  app.get('/api/package/windows/info', (_req, res) => {
    try {
      const { available, filename, sizeBytes, sha256 } = inspectFileInfo(winFileName);
      res.json({ available, filename, sizeBytes, sha256 });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to inspect Windows package.',
      });
    }
  });

  app.get('/api/package/windows', (_req, res) => {
    const winFilePath = resolveDistArtifact(winFileName);
    if (!fs.existsSync(winFilePath)) {
      res.status(404).json({ error: 'Windows package has not been built yet.' });
      return;
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${winFileName}"`
    );
    res.sendFile(winFilePath);
  });

  app.get('/api/package/macos/info', (_req, res) => {
    try {
      const dmg = inspectFileInfo(macDmgFileName);
      const chosen = dmg.available ? dmg : inspectFileInfo(macTarFileName);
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
    const dmgPath = resolveDistArtifact(macDmgFileName);
    const tarPath = resolveDistArtifact(macTarFileName);
    if (fs.existsSync(dmgPath)) {
      res.setHeader('Content-Type', 'application/x-apple-diskimage');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${macDmgFileName}"`
      );
      res.sendFile(dmgPath);
      return;
    }
    if (fs.existsSync(tarPath)) {
      res.setHeader('Content-Type', 'application/gzip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${macTarFileName}"`
      );
      res.sendFile(tarPath);
      return;
    }
    res.status(404).json({ error: 'macOS package has not been built yet.' });
  });

  app.get('/api/os/kit/info', (_req, res) => {
    try {
      const { available, filename, sizeBytes, sha256 } = inspectFileInfo(kitFileName);
      res.json({ available, filename, sizeBytes, sha256 });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to inspect OS kit.',
      });
    }
  });

  app.get('/api/os/kit', (_req, res) => {
    const kitFilePath = resolveDistArtifact(kitFileName);
    if (!fs.existsSync(kitFilePath)) {
      res.status(404).json({ error: 'OS builder kit has not been built yet.' });
      return;
    }
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${kitFileName}"`
    );
    res.sendFile(kitFilePath);
  });

  app.get('/api/os/network', (_req, res) => {
    const port = Number(process.env.PORT) || 3000;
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
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: {
          server,
        },
        hmr: process.env.DISABLE_HMR === 'true' ? false : true,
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

  const PORT = Number(process.env.PORT) || 3000;
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`DeckWrite server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
