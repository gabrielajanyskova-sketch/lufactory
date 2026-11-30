// QR platba (český formát SPD) jako PNG obrázek pro e-maily — e-mailový
// klient neumí spustit JavaScript ani spolehlivě zobrazit SVG, potřebuje
// hotový obrázek. Generuje se tady ve workeru stejnou knihovnou, jakou
// používá košík (src/js/vendor/qrcode.cjs), takže se nic neposílá cizí službě.
import qrcodeGenerator from '../../../src/js/vendor/qrcode.cjs';
import { paymentSpd } from '../../../src/js/config.js';
import { json } from './http.js';

const MAX_AMOUNT = 1000000;

// Matice QR kódu → PNG (8bit odstíny šedi, bez průhlednosti).
export async function qrPng(text, { scale = 6, margin = 4 } = {}) {
  const qr = qrcodeGenerator(0, 'M');
  qr.addData(text);
  qr.make();
  const modules = qr.getModuleCount();
  const size = (modules + margin * 2) * scale;

  // Každý řádek: bajt filtru (0 = žádný) + pixely (0 černá, 255 bílá).
  const raw = new Uint8Array(size * (size + 1));
  for (let y = 0; y < size; y++) {
    const row = y * (size + 1);
    raw[row] = 0;
    const my = Math.floor(y / scale) - margin;
    for (let x = 0; x < size; x++) {
      const mx = Math.floor(x / scale) - margin;
      const dark = my >= 0 && mx >= 0 && my < modules && mx < modules && qr.isDark(my, mx);
      raw[row + 1 + x] = dark ? 0 : 255;
    }
  }
  const idat = new Uint8Array(await new Response(
    new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))
  ).arrayBuffer());

  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, size);
  view.setUint32(4, size);
  ihdr.set([8, 0, 0, 0, 0], 8); // 8 bitů, odstíny šedi, deflate, filtry, bez prokládání

  return concat([
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', new Uint8Array(0))
  ]);
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// GET /api/payment-qr.png?amount=329&vs=2611281234 — obrázek v potvrzení
// objednávky. Účet je pevně daný (BANK_IBAN), takže adresa nic nevyzrazuje.
export async function paymentQrRoute(url, cors) {
  const amount = Number(url.searchParams.get('amount'));
  const vs = url.searchParams.get('vs') || '';
  if (!(amount > 0 && amount <= MAX_AMOUNT) || !/^\d{1,10}$/.test(vs)) {
    return json({ error: 'invalid_params' }, 400, cors);
  }
  const png = await qrPng(paymentSpd(amount, vs));
  return new Response(png, {
    headers: Object.assign({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }, cors)
  });
}

export function paymentQrImageUrl(workerBase, amount, variableSymbol) {
  return `${workerBase}/api/payment-qr.png?amount=${amount}&vs=${encodeURIComponent(variableSymbol)}`;
}
