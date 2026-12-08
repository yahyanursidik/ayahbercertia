#!/usr/bin/env node
// Membuat aset logo dari brand/source/logo-horizontal.webp (PNG/WebP transparan) → logo header,
// logo untuk latar gelap, favicon, ikon aplikasi, dan gambar Open Graph. Jalankan ulang setiap kali
// logo sumber diganti:
//   npm run brand
//
// Panduan identitas visual: ayahbercerita-design/brand-guide.webp.
// Ikon aplikasi dibuat ulang dari kepala tokoh di logo horizontal (resolusi tinggi) mengikuti
// brand/source/app-icon-reference.png, agar tetap tajam di ukuran 512 px.

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = new URL('../', import.meta.url);
const path = (p) => fileURLToPath(new URL(p, ROOT));

const SRC_LOGO = path('brand/source/logo-horizontal.webp');
const ASSETS = path('src/assets/brand');
const PUBLIC = path('public');

// Palet utama (lihat juga src/styles/global.css).
const NAVY = '#0B2D4D';
const SUN = '#FFC700';
const SKY = '#2DB7E5';
const SKY_LIGHT = '#3CC8F5';
const SKY_DEEP = '#1BA3D8';
const CORAL = '#FF4D4D';
const PAPER = '#FFFDF7';

const svg = (w, h, body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`);

/** Logo horizontal, dipotong rapat ke isinya. */
async function loadLogo() {
  return sharp(SRC_LOGO).ensureAlpha().trim({ threshold: 1 }).png().toBuffer();
}

/**
 * Bingkai stiker putih di sekeliling bentuk (alpha di-dilate), dipakai agar logo navy tetap terbaca
 * di latar gelap dan agar kepala tokoh menonjol di atas petak biru.
 */
async function withSticker(png, stroke) {
  const { width, height } = await sharp(png).metadata();
  const padded = await sharp(png)
    .extend({ top: stroke, bottom: stroke, left: stroke, right: stroke, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();
  // Tiap langkah dipisah: sharp menjalankan operasi dalam urutan tetap, bukan urutan pemanggilan.
  const w = width + stroke * 2;
  const h = height + stroke * 2;
  const alpha = await sharp(padded).extractChannel('alpha').raw().toBuffer();
  const solid = Buffer.from(alpha.map((a) => (a > 24 ? 255 : 0)));
  // Dilasi lewat blur + ambang: tepi melebar ±stroke px dengan sudut membulat.
  const raw1 = { raw: { width: w, height: h, channels: 1 } };
  const spread = await sharp(solid, raw1).blur(stroke / 1.42).extractChannel(0).raw().toBuffer();
  const grown = Buffer.from(spread.map((v, i) => (v > 20 || solid[i] ? 255 : 0)));
  const mask = await sharp(grown, raw1).blur(0.8).extractChannel(0).png().toBuffer();
  const white = await sharp({ create: { width: w, height: h, channels: 3, background: '#ffffff' } })
    .joinChannel(mask)
    .png()
    .toBuffer();
  return sharp(white).composite([{ input: padded }]).png().toBuffer();
}

/**
 * Mengambil kepala tokoh dari logo horizontal: flood fill dari wajah melalui piksel yang bukan biru langit,
 * kuning, atau putih (garis tepi), lalu lubang di dalamnya diisi. Hasilnya kepala tanpa lingkaran/latar.
 */
async function extractHead() {
  const { data, info } = await sharp(SRC_LOGO).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: W, height: H } = info;
  const at = (p) => [data[p * 4], data[p * 4 + 1], data[p * 4 + 2], data[p * 4 + 3]];
  const isFigure = (p) => {
    const [r, g, b, a] = at(p);
    if (a < 100) return false;
    if (b > 170 && b - r > 90 && g > 120) return false; // biru langit
    if (r > 200 && g > 150 && b < 120) return false; // kuning
    if (Math.min(r, g, b) > 215) return false; // putih
    return true;
  };

  // Titik awal: tengah wajah (sepertiga kiri logo, kira-kira separuh tinggi).
  let seed = -1;
  for (let y = Math.round(H * 0.45); y < H * 0.6 && seed < 0; y++) {
    const p = y * W + Math.round(W * 0.19);
    if (isFigure(p)) seed = p;
  }
  if (seed < 0) throw new Error('Wajah tokoh tidak ditemukan di logo sumber.');

  const core = new Uint8Array(W * H);
  const limitX = Math.round(W * 0.36); // jangan merambat ke teks "Ayah"
  const stack = [seed];
  core[seed] = 1;
  while (stack.length) {
    const p = stack.pop();
    const x = p % W;
    const y = (p / W) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= limitX || ny >= H) continue;
      const q = ny * W + nx;
      if (!core[q] && isFigure(q)) {
        core[q] = 1;
        stack.push(q);
      }
    }
  }

  let minX = W, maxX = 0, minY = H, maxY = 0;
  for (let p = 0; p < W * H; p++) {
    if (!core[p]) continue;
    const x = p % W;
    const y = (p / W) | 0;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }

  // Isi lubang: semua yang tidak terjangkau dari tepi kotak pembatas termasuk bagian kepala.
  const bw = maxX - minX + 3;
  const bh = maxY - minY + 3;
  const outside = new Uint8Array(bw * bh);
  const inCore = (bx, by) => {
    const x = bx + minX - 1;
    const y = by + minY - 1;
    return x >= 0 && y >= 0 && x < W && y < H && core[y * W + x] === 1;
  };
  const q2 = [0];
  outside[0] = 1;
  while (q2.length) {
    const p = q2.pop();
    const x = p % bw;
    const y = (p / bw) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
      const q = ny * bw + nx;
      if (!outside[q] && !inCore(nx, ny)) {
        outside[q] = 1;
        q2.push(q);
      }
    }
  }

  const out = Buffer.alloc(bw * bh * 4);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const b = by * bw + bx;
      if (outside[b]) continue;
      const src = ((by + minY - 1) * W + (bx + minX - 1)) * 4;
      data.copy(out, b * 4, src, src + 4);
      out[b * 4 + 3] = 255;
    }
  }
  // Haluskan tepi hasil flood fill (alpha sedikit di-blur).
  const raw = { raw: { width: bw, height: bh, channels: 4 } };
  const hard = Buffer.from(outside.map((o) => (o ? 0 : 255)));
  const alpha = await sharp(hard, { raw: { width: bw, height: bh, channels: 1 } }).blur(0.7).extractChannel(0).raw().toBuffer();
  for (let i = 0; i < alpha.length; i++) out[i * 4 + 3] = alpha[i];
  return sharp(out, raw).png().toBuffer();
}

/** Lencana tombol putar merah bergaris putih, seperti di logo. */
function playBadge(size) {
  const s = size;
  return svg(
    s,
    s,
    `<rect x="${s * 0.06}" y="${s * 0.06}" width="${s * 0.88}" height="${s * 0.88}" rx="${s * 0.34}" fill="${CORAL}" stroke="#fff" stroke-width="${s * 0.09}"/>
     <path d="M${s * 0.4} ${s * 0.32} L${s * 0.7} ${s * 0.5} L${s * 0.4} ${s * 0.68} Z" fill="#fff" stroke="#fff" stroke-width="${s * 0.07}" stroke-linejoin="round"/>`,
  );
}

/**
 * Ikon aplikasi: petak biru langit bergradasi, kepala tokoh dengan bingkai stiker, dan (opsional)
 * lencana putar di kanan bawah.
 * @param {object} o
 * @param {number} o.size ukuran kanvas
 * @param {number} o.radius sudut petak (0 = persegi penuh, untuk iOS/maskable)
 * @param {number} o.inset jarak petak dari tepi kanvas (0..1)
 * @param {number} o.scale tinggi kepala relatif terhadap kanvas
 * @param {boolean} o.badge tampilkan lencana putar
 */
async function appIcon(headSticker, { size, radius = 0.22, inset = 0, scale = 0.7, badge = true }) {
  const tile = size * (1 - inset * 2);
  const off = size * inset;
  const base = svg(
    size,
    size,
    `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${SKY_LIGHT}"/><stop offset="1" stop-color="${SKY_DEEP}"/></linearGradient></defs>
     <rect x="${off}" y="${off}" width="${tile}" height="${tile}" rx="${tile * radius}" fill="url(#g)"/>`,
  );

  const headH = Math.round(size * scale);
  const head = await sharp(headSticker).resize({ height: headH, width: Math.round(size * 0.9), fit: 'inside' }).toBuffer();
  const hm = await sharp(head).metadata();
  const layers = [
    {
      input: head,
      left: Math.round((size - hm.width) / 2 - (badge ? size * 0.04 : 0)),
      top: Math.round((size - hm.height) / 2),
    },
  ];
  if (badge) {
    const b = Math.round(size * 0.3);
    layers.push({ input: playBadge(b), left: Math.round(off + tile - b - tile * 0.07), top: Math.round(off + tile - b - tile * 0.12) });
  }
  return sharp(base).composite(layers).png().toBuffer();
}

/** ICO berisi beberapa PNG (didukung semua peramban modern). */
function buildIco(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  let offset = 6 + 16 * pngs.length;
  const entries = pngs.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

/** Gambar Open Graph 1200×630: latar terang, aksen lingkaran biru & kuning, logo di tengah. */
async function ogImage(logo) {
  const W = 1200;
  const H = 630;
  const bg = svg(
    W,
    H,
    `<rect width="${W}" height="${H}" fill="${PAPER}"/>
     <circle cx="${W - 40}" cy="${H + 60}" r="230" fill="${SKY}"/>
     <circle cx="${W - 250}" cy="${H + 110}" r="190" fill="${SUN}"/>
     <circle cx="70" cy="-40" r="150" fill="${SUN}" opacity="0.35"/>
     <rect x="0" y="${H - 14}" width="${W}" height="14" fill="${NAVY}"/>`,
  );
  const fitted = await sharp(logo).resize(880, 400, { fit: 'inside' }).toBuffer();
  return sharp(bg).composite([{ input: fitted, gravity: 'center' }]).png().toBuffer();
}

async function main() {
  await mkdir(ASSETS, { recursive: true });

  const logo = await loadLogo();
  const logoOnDark = await withSticker(logo, 10);
  const head = await extractHead();
  const headSticker = await withSticker(head, 22);
  const headStickerThin = await withSticker(head, 12);

  // Sumber untuk <Image> astro:assets (dioptimasi ke WebP/AVIF saat build).
  await writeFile(`${ASSETS}/logo.png`, logo);
  await writeFile(`${ASSETS}/logo-on-dark.png`, logoOnDark);
  await writeFile(`${ASSETS}/logo-mark.png`, headSticker);

  // Favicon kecil: tanpa lencana agar wajah tetap terbaca di 16–48 px.
  const small = (size) => appIcon(headStickerThin, { size, radius: 0.24, scale: 0.84, badge: false });
  const ico = await Promise.all([16, 32, 48].map(async (size) => ({ size, data: await small(size) })));
  await writeFile(`${PUBLIC}/favicon.ico`, buildIco(ico));
  await writeFile(`${PUBLIC}/favicon-32.png`, await small(32));

  // iOS membulatkan sendiri dan tidak mendukung transparansi.
  await writeFile(`${PUBLIC}/apple-touch-icon.png`, await appIcon(headSticker, { size: 180, radius: 0, scale: 0.66 }));
  await writeFile(`${PUBLIC}/icon-192.png`, await appIcon(headSticker, { size: 192 }));
  await writeFile(`${PUBLIC}/icon-512.png`, await appIcon(headSticker, { size: 512 }));
  // Maskable: area aman 80% di tengah, latar penuh.
  await writeFile(`${PUBLIC}/icon-maskable-512.png`, await appIcon(headSticker, { size: 512, radius: 0, scale: 0.56 }));

  await writeFile(`${PUBLIC}/og-default.png`, await ogImage(logo));

  const meta = await sharp(logo).metadata();
  const headMeta = await sharp(head).metadata();
  console.log(`✓ Aset logo dibuat (logo ${meta.width}×${meta.height}, kepala tokoh ${headMeta.width}×${headMeta.height}).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
