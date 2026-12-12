// Draws images/icon.png (128x128) with no dependencies: a sun peeking out behind a
// cloud, with code brackets on the cloud. Run: npm run icon
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 128;
const SS = 4; // supersampling for anti-aliasing

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

const SKY_TOP = hex('#1E3A5F');
const SKY_BOTTOM = hex('#3F7CC0');
const SUN = hex('#FFC93C');
const SUN_EDGE = hex('#FF9F1C');
const CLOUD = hex('#FFFFFF');
const CLOUD_SHADE = hex('#D7E6F5');
const CODE = hex('#3F7CC0');

const inRoundRect = (x, y, x0, y0, x1, y1, r) => {
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};
const inCircle = (x, y, cx, cy, r) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
const distToSegment = (x, y, ax, ay, bx, by) => {
  const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
  return Math.hypot(x - (ax + t * (bx - ax)), y - (ay + t * (by - ay)));
};

const inCloud = (x, y) =>
  inCircle(x, y, 44, 80, 20) ||
  inCircle(x, y, 68, 66, 26) ||
  inCircle(x, y, 92, 80, 18) ||
  inRoundRect(x, y, 24, 78, 110, 100, 11);

function sample(x, y) {
  // returns [r,g,b,a]
  if (!inRoundRect(x, y, 0, 0, SIZE, SIZE, 26)) return [0, 0, 0, 0];
  let c = lerp(SKY_TOP, SKY_BOTTOM, y / SIZE);

  // Sun with rays
  const sx = 88, sy = 40;
  const d = Math.hypot(x - sx, y - sy);
  const angle = Math.atan2(y - sy, x - sx);
  const ray = d > 25 && d < 36 && Math.cos(angle * 8) > 0.55;
  if (ray) c = SUN_EDGE;
  if (d < 21) c = lerp(SUN, SUN_EDGE, Math.max(0, (d - 12) / 9));

  // Cloud (with soft underside)
  if (inCloud(x, y)) {
    c = lerp(CLOUD, CLOUD_SHADE, Math.max(0, (y - 78) / 22));
    // "< / >" on the cloud
    const w = 3.2;
    const code =
      distToSegment(x, y, 50, 82, 42, 88) < w ||
      distToSegment(x, y, 42, 88, 50, 94) < w ||
      distToSegment(x, y, 72, 80, 64, 96) < w ||
      distToSegment(x, y, 86, 82, 94, 88) < w ||
      distToSegment(x, y, 94, 88, 86, 94) < w;
    if (code) c = CODE;
  }
  return [...c, 255];
}

const pixels = Buffer.alloc(SIZE * SIZE * 4);
for (let py = 0; py < SIZE; py++) {
  for (let px = 0; px < SIZE; px++) {
    const acc = [0, 0, 0, 0];
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const s = sample(px + (sx + 0.5) / SS, py + (sy + 0.5) / SS);
        acc[0] += s[0] * s[3];
        acc[1] += s[1] * s[3];
        acc[2] += s[2] * s[3];
        acc[3] += s[3];
      }
    }
    const i = (py * SIZE + px) * 4;
    const a = acc[3];
    pixels[i] = a ? Math.round(acc[0] / a) : 0;
    pixels[i + 1] = a ? Math.round(acc[1] / a) : 0;
    pixels[i + 2] = a ? Math.round(acc[2] / a) : 0;
    pixels[i + 3] = Math.round(a / (SS * SS));
  }
}

// PNG encoding
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y++) pixels.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const out = path.join(__dirname, '..', 'images', 'icon.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, png);
console.log('wrote', out, png.length, 'bytes');
