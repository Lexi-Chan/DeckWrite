import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const outImagesDir = path.resolve(__dirname, '..', 'mobile', 'roku', 'images');

fs.mkdirSync(outImagesDir, { recursive: true });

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

function encodePngRgba(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// 5x7 crisp pixel glyphs for "DECKCAST" & subtitle
const GLYPHS = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
};

function drawWordmark(rgba, width, height, text, cx, cy, pixelScale, color) {
  const charW = 5 * pixelScale;
  const gap = 2 * pixelScale;
  const totalW = text.length * charW + (text.length - 1) * gap;
  const startX = Math.round(cx - totalW / 2);
  const startY = Math.round(cy - (7 * pixelScale) / 2);

  for (let idx = 0; idx < text.length; idx++) {
    const ch = text[idx];
    const grid = GLYPHS[ch];
    if (!grid) continue;
    const gx = startX + idx * (charW + gap);
    const isAccent = idx >= 4; // "CAST" highlighted softly
    const cr = isAccent ? 52 : color[0];
    const cg = isAccent ? 211 : color[1];
    const cb = isAccent ? 153 : color[2];

    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 5; col++) {
        if (grid[row][col] !== '1') continue;
        for (let py = 0; py < pixelScale; py++) {
          for (let px = 0; px < pixelScale; px++) {
            const x = gx + col * pixelScale + px;
            const y = startY + row * pixelScale + py;
            if (x < 0 || x >= width || y < 0 || y >= height) continue;
            const off = (y * width + x) * 4;
            rgba[off] = cr;
            rgba[off + 1] = cg;
            rgba[off + 2] = cb;
            rgba[off + 3] = 255;
          }
        }
      }
    }
  }
}

function renderArtwork(width, height, isSplash) {
  const rgba = Buffer.alloc(width * height * 4);
  const cx = isSplash ? width * 0.5 : width * 0.5;
  const discCy = isSplash ? height * 0.41 : height * 0.39;
  const minDim = Math.min(width, height);
  const rOuter = minDim * (isSplash ? 0.165 : 0.255);
  const rInner = rOuter * 0.32;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      // Clean dark broadcast background with subtle radial depth
      const dx = (x - width * 0.5) / width;
      const dy = (y - discCy) / height;
      const radial = Math.max(0, 1 - Math.hypot(dx * 1.4, dy * 1.4));
      let r = Math.round(11 + radial * 14);
      let g = Math.round(13 + radial * 18);
      let b = Math.round(16 + radial * 24);

      const d = Math.hypot(x - cx, y - discCy);
      // Outer metallic disc body
      if (d <= rOuter && d >= rInner) {
        const angle = Math.atan2(y - discCy, x - cx);
        const sheen = 0.5 + 0.5 * Math.cos(angle * 2 - 0.7);
        r = Math.round(24 + sheen * 18);
        g = Math.round(29 + sheen * 24);
        b = Math.round(38 + sheen * 32);

        if (Math.abs(d - rOuter) < Math.max(1.5, minDim * 0.004)) {
          r = 71;
          g = 85;
          b = 105;
        }
        if (Math.abs(d - rInner) < Math.max(1.2, minDim * 0.003)) {
          r = 100;
          g = 116;
          b = 139;
        }
      }

      // Broadcast arc wave upper-right of disc
      const arcAngle = Math.atan2(y - discCy, x - cx);
      if (arcAngle > -1.15 && arcAngle < 0.25) {
        const arc1 = rOuter * 1.24;
        const arc2 = rOuter * 1.46;
        const stroke = Math.max(2.0, minDim * 0.008);
        if (Math.abs(d - arc1) < stroke || Math.abs(d - arc2) < stroke) {
          r = 16;
          g = 185;
          b = 129;
        }
      }

      // Live capture red dot upper-right corner of disc
      const recX = cx + rOuter * 0.85;
      const recY = discCy - rOuter * 0.78;
      const recR = rOuter * 0.17;
      if (Math.hypot(x - recX, y - recY) <= recR) {
        r = 225;
        g = 29;
        b = 72;
      }

      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = 255;
    }
  }

  const wordScale = Math.max(2, Math.round(minDim * (isSplash ? 0.0095 : 0.0155)));
  const wordY = isSplash ? height * 0.72 : height * 0.80;
  drawWordmark(rgba, width, height, 'DECKCAST', cx, wordY, wordScale, [248, 250, 252]);

  return encodePngRgba(width, height, rgba);
}

const specs = [
  { name: 'channel_focus_hd.png', w: 290, h: 218, splash: false },
  { name: 'channel_focus_sd.png', w: 214, h: 144, splash: false },
  { name: 'splash_fhd.png', w: 1920, h: 1080, splash: true },
  { name: 'splash_hd.png', w: 1280, h: 720, splash: true },
  { name: 'splash_sd.png', w: 720, h: 480, splash: true },
];

for (const spec of specs) {
  const buf = renderArtwork(spec.w, spec.h, spec.splash);
  const dest = path.join(outImagesDir, spec.name);
  fs.writeFileSync(dest, buf);
  console.log(`Generated ${dest} (${spec.w}x${spec.h}, ${buf.length} bytes)`);
}
