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

  app.get('/api/disc/info', async (req, res) => {
    try {
      const rawDevice =
        typeof req.query.device === 'string' ? req.query.device : '/dev/sr0';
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
      const drive = validateOpticalDevice(String(req.body?.drive || '/dev/sr0'));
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
      const drive = validateOpticalDevice(String(req.body?.drive || '/dev/sr0'));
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
      const state = await engine.startJob({
        captureEngine:
          body.captureEngine === 'linux-v4l2' ? 'linux-v4l2' : 'browser-stream',
        drive: String(body.drive || '/dev/sr0'),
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
        linuxAudioBackend:
          body.linuxAudioBackend === 'alsa' ? 'alsa' : 'pulse',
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

  // Direct V4L2 + Pulse/ALSA live preview stream endpoints
  app.post('/api/preview/v4l2/start', async (req, res) => {
    try {
      const videoDevice = validateVideoDevice(
        String(req.body?.videoDevice || '')
      );
      const audioDevice = req.body?.audioDevice
        ? validateAudioDeviceId(String(req.body.audioDevice))
        : undefined;
      const audioBackend = req.body?.audioBackend === 'alsa' ? 'alsa' : 'pulse';
      await engine.startStandbyV4l2Preview(
        videoDevice,
        audioDevice,
        audioBackend
      );
      res.json({ success: true });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to start V4L2 preview.',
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

  // Debian .deb package & Universal OS kit download endpoints
  const debFileName = 'deckwrite_1.1.0_all.deb';
  const debFilePath = path.resolve(currentDir, 'dist-deb', debFileName);
  const kitFileName = 'deckwrite-os-kit-1.1.0.tar.gz';
  const kitFilePath = path.resolve(currentDir, 'dist-deb', kitFileName);

  app.get('/api/package/deb/info', (_req, res) => {
    try {
      if (!fs.existsSync(debFilePath)) {
        res.json({
          available: false,
          filename: debFileName,
          sizeBytes: 0,
          sha256: null,
        });
        return;
      }
      const buf = fs.readFileSync(debFilePath);
      const sha256 = createHash('sha256').update(buf).digest('hex');
      res.json({
        available: true,
        filename: debFileName,
        sizeBytes: buf.length,
        sha256,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to inspect .deb file.',
      });
    }
  });

  app.get('/api/package/deb', (_req, res) => {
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

  app.get('/api/os/kit/info', (_req, res) => {
    try {
      if (!fs.existsSync(kitFilePath)) {
        res.json({
          available: false,
          filename: kitFileName,
          sizeBytes: 0,
          sha256: null,
        });
        return;
      }
      const buf = fs.readFileSync(kitFilePath);
      const sha256 = createHash('sha256').update(buf).digest('hex');
      res.json({
        available: true,
        filename: kitFileName,
        sizeBytes: buf.length,
        sha256,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to inspect OS kit.',
      });
    }
  });

  app.get('/api/os/kit', (_req, res) => {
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
  if (process.env.NODE_ENV !== 'production') {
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
    const distPath = path.resolve(currentDir, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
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
