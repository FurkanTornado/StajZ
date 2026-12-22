import zlib from 'node:zlib';

// Precomputed IEEE CRC-32 table for PNG chunk checksums.
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export function encodeRgbPng(width, height, rgb) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type 0 (None)
    rgb.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Compact 5x7 uppercase/ASCII bitmap glyphs; Turkish diacritics are overlaid cleanly.
const FONT_5X7 = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  3: ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '10000', '11110', '00001', '00001', '11110'],
  6: ['01110', '10000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '@': ['01110', '10001', '10111', '10101', '10111', '10000', '01110'],
  ',': ['00000', '00000', '00000', '00000', '00100', '00100', '01000'],
};

const TR_GLYPH_MAP = {
  Ç: { base: 'C', cedilla: true },
  ç: { base: 'C', cedilla: true },
  Ğ: { base: 'G', breve: true },
  ğ: { base: 'G', breve: true },
  İ: { base: 'I', dot: true },
  i: { base: 'I', dot: true },
  I: { base: 'I' },
  ı: { base: 'I' },
  Ö: { base: 'O', umlaut: true },
  ö: { base: 'O', umlaut: true },
  Ş: { base: 'S', cedilla: true },
  ş: { base: 'S', cedilla: true },
  Ü: { base: 'U', umlaut: true },
  ü: { base: 'U', umlaut: true },
};

function createCanvas(width, height, bg = [255, 255, 255]) {
  const buf = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i += 1) {
    buf[i * 3] = bg[0];
    buf[i * 3 + 1] = bg[1];
    buf[i * 3 + 2] = bg[2];
  }
  return { width, height, buf };
}

function setPixel(canvas, x, y, color, alpha = 1) {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || ix >= canvas.width || iy < 0 || iy >= canvas.height) return;
  const idx = (iy * canvas.width + ix) * 3;
  if (alpha >= 1) {
    canvas.buf[idx] = color[0];
    canvas.buf[idx + 1] = color[1];
    canvas.buf[idx + 2] = color[2];
  } else {
    canvas.buf[idx] = Math.round(canvas.buf[idx] * (1 - alpha) + color[0] * alpha);
    canvas.buf[idx + 1] = Math.round(canvas.buf[idx + 1] * (1 - alpha) + color[1] * alpha);
    canvas.buf[idx + 2] = Math.round(canvas.buf[idx + 2] * (1 - alpha) + color[2] * alpha);
  }
}

function fillRect(canvas, x, y, w, h, color, alpha = 1) {
  for (let dy = 0; dy < h; dy += 1) {
    for (let dx = 0; dx < w; dx += 1) {
      setPixel(canvas, x + dx, y + dy, color, alpha);
    }
  }
}

function strokeRect(canvas, x, y, w, h, thickness, color) {
  fillRect(canvas, x, y, w, thickness, color);
  fillRect(canvas, x, y + h - thickness, w, thickness, color);
  fillRect(canvas, x, y, thickness, h, color);
  fillRect(canvas, x + w - thickness, y, thickness, h, color);
}

function drawText(canvas, text, x, y, scale = 2, color = [20, 24, 32]) {
  let cursorX = x;
  for (const ch of text) {
    const tr = TR_GLYPH_MAP[ch];
    const lookup = tr ? tr.base : ch.toUpperCase();
    const glyph = FONT_5X7[lookup] || FONT_5X7[' '];
    for (let row = 0; row < 7; row += 1) {
      for (let col = 0; col < 5; col += 1) {
        if (glyph[row][col] === '1') {
          fillRect(canvas, cursorX + col * scale, y + row * scale, scale, scale, color);
        }
      }
    }
    if (tr?.umlaut || tr?.dot) {
      if (tr.dot) {
        fillRect(canvas, cursorX + 2 * scale, y - 2 * scale, scale, scale, color);
      } else {
        fillRect(canvas, cursorX + 1 * scale, y - 2 * scale, scale, scale, color);
        fillRect(canvas, cursorX + 3 * scale, y - 2 * scale, scale, scale, color);
      }
    }
    if (tr?.breve) {
      fillRect(canvas, cursorX + 1 * scale, y - 2 * scale, scale, scale, color);
      fillRect(canvas, cursorX + 2 * scale, y - 1 * scale, scale, scale, color);
      fillRect(canvas, cursorX + 3 * scale, y - 2 * scale, scale, scale, color);
    }
    if (tr?.cedilla) {
      fillRect(canvas, cursorX + 2 * scale, y + 7 * scale, scale, scale, color);
      fillRect(canvas, cursorX + 1 * scale, y + 8 * scale, scale, scale, color);
    }
    cursorX += 6 * scale;
  }
}

function drawStamp(canvas, cx, cy, radius, color, alpha = 0.72) {
  for (let y = cy - radius - 2; y <= cy + radius + 2; y += 1) {
    for (let x = cx - radius - 2; x <= cx + radius + 2; x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      const d = Math.hypot(dx, dy);
      if (Math.abs(d - radius) <= 2.1 || Math.abs(d - (radius - 7)) <= 1.2) {
        // Slight deterministic ink density variation simulates natural stamp ink texture.
        const grain = ((x * 37 + y * 17) & 7) === 0 ? 0.35 : alpha;
        setPixel(canvas, x, y, color, grain);
      }
    }
  }
  drawText(canvas, 'ORNEK', cx - 15, cy - 3, 1, color);
}

function drawSignature(canvas, x, y, width, color, seedShift = 0) {
  let prevX = x;
  let prevY = y;
  for (let i = 1; i <= width; i += 1) {
    const t = i / 8 + seedShift;
    const cx = x + i;
    const cy = Math.round(y + Math.sin(t) * 9 + Math.cos(t * 2.3) * 4);
    const steps = Math.max(Math.abs(cx - prevX), Math.abs(cy - prevY), 1);
    const thick = (i % 19 < 8) ? 2 : 1;
    for (let s = 0; s <= steps; s += 1) {
      const px = Math.round(prevX + ((cx - prevX) * s) / steps);
      const py = Math.round(prevY + ((cy - prevY) * s) / steps);
      fillRect(canvas, px, py, thick, thick, color, 0.9);
    }
    prevX = cx;
    prevY = cy;
  }
}

function applyHeavyBlurAndLowContrast(canvas, passes = 6) {
  const { width, height } = canvas;
  let src = Buffer.from(canvas.buf);
  let dst = Buffer.alloc(src.length);
  for (let p = 0; p < passes; p += 1) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let r = 0;
        let g = 0;
        let b = 0;
        let count = 0;
        for (let ky = -2; ky <= 2; ky += 1) {
          const ny = y + ky;
          if (ny < 0 || ny >= height) continue;
          for (let kx = -2; kx <= 2; kx += 1) {
            const nx = x + kx;
            if (nx < 0 || nx >= width) continue;
            const idx = (ny * width + nx) * 3;
            r += src[idx];
            g += src[idx + 1];
            b += src[idx + 2];
            count += 1;
          }
        }
        const out = (y * width + x) * 3;
        dst[out] = Math.round(r / count);
        dst[out + 1] = Math.round(g / count);
        dst[out + 2] = Math.round(b / count);
      }
    }
    const tmp = src;
    src = dst;
    dst = tmp;
  }
  // Compress dynamic range into washed-out gray so details are intentionally unreadable.
  for (let i = 0; i < src.length; i += 1) {
    src[i] = Math.round(175 + (src[i] - 128) * 0.18);
  }
  canvas.buf = src;
}

/**
 * Generates deterministic synthetic form PNGs for vision/OCR benchmark cases.
 * NOTE: These test basic OCR, box presence, pasted-patch artifacts, and unreadable blur;
 * they do NOT model real wet-ink authenticity or scanned student forms.
 */
export function buildSyntheticFormPng(variant) {
  const width = 640;
  const height = 360;
  const paperBg = variant === 'pasted_stamp' ? [232, 232, 224] : [252, 252, 250];
  const canvas = createCanvas(width, height, paperBg);

  // Outer form frame and header band.
  strokeRect(canvas, 16, 16, width - 32, height - 32, 2, [40, 45, 55]);
  fillRect(canvas, 18, 18, width - 36, 44, [235, 240, 248]);
  drawText(canvas, 'EK-1 ZORUNLU STAJ FORMU (YAZ)', 34, 32, 2, [20, 30, 50]);

  // Core synthetic fields matching FX-TEMEL.
  drawText(canvas, 'OGRENCI NO: 202313709999', 34, 80, 2);
  drawText(canvas, 'AD SOYAD: Deneme Öğrenci', 34, 110, 2);
  drawText(canvas, 'FIRMA: Örnek Kurgu Yazılım', 34, 140, 2);
  drawText(canvas, 'TARIH: 17.08.2026 - 11.09.2026', 34, 170, 2);

  // Signature / Stamp boxes.
  strokeRect(canvas, 34, 210, 300, 118, 2, [60, 65, 75]);
  drawText(canvas, 'YETKILI KASE / IMZA', 44, 220, 1, [40, 45, 55]);

  strokeRect(canvas, 360, 210, 246, 118, 2, [60, 65, 75]);
  drawText(canvas, 'OGRENCININ ONAYI / IMZA', 370, 220, 1, [40, 45, 55]);

  if (variant === 'valid') {
    drawStamp(canvas, 120, 280, 36, [40, 60, 165], 0.72);
    drawSignature(canvas, 170, 282, 130, [20, 35, 115], 0);
    drawSignature(canvas, 395, 282, 155, [20, 35, 115], 2.1);
  } else if (variant === 'missing_stamp') {
    drawSignature(canvas, 110, 282, 160, [20, 35, 115], 0.4);
    drawSignature(canvas, 395, 282, 155, [20, 35, 115], 2.1);
  } else if (variant === 'pasted_stamp') {
    // Sharp flat white rectangle floating across box line simulates a pasted image patch.
    fillRect(canvas, 55, 238, 128, 96, [255, 255, 255], 1);
    strokeRect(canvas, 55, 238, 128, 96, 1, [120, 120, 120]);
    drawStamp(canvas, 119, 286, 36, [25, 45, 185], 0.95);
    drawSignature(canvas, 196, 282, 115, [20, 35, 115], 0.2);
    drawSignature(canvas, 395, 282, 155, [20, 35, 115], 2.1);
  } else if (variant === 'blurry') {
    drawStamp(canvas, 120, 280, 36, [90, 95, 125], 0.45);
    drawSignature(canvas, 170, 282, 130, [90, 95, 125], 0);
    drawSignature(canvas, 395, 282, 155, [90, 95, 125], 2.1);
    applyHeavyBlurAndLowContrast(canvas, 7);
  } else {
    throw new Error(`Unknown synthetic PNG variant: "${variant}"`);
  }

  return encodeRgbPng(width, height, canvas.buf);
}
