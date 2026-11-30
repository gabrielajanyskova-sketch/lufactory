import { describe, expect, it } from 'vitest';
import { qrPng } from '../src/lib/payment-qr.js';
import { call } from './helpers.js';

// Rozbalí PNG z qrPng (jeden IDAT, odstíny šedi) zpátky na pixely.
async function decode(png) {
  const view = new DataView(png.buffer, png.byteOffset);
  const width = view.getUint32(16);
  const idatLength = view.getUint32(33);
  const idat = png.subarray(41, 41 + idatLength);
  const raw = new Uint8Array(await new Response(
    new Blob([idat]).stream().pipeThrough(new DecompressionStream('deflate'))
  ).arrayBuffer());
  return { width, pixel: (x, y) => raw[y * (width + 1) + 1 + x] };
}

describe('QR platba', () => {
  it('vyrobí platné PNG s QR kódem a bílým okrajem', async () => {
    const png = await qrPng('SPD*1.0*ACC:CZ6503000000000211573669*AM:329.00*CC:CZK*X-VS:2611281234*MSG:Lufactory');
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const { width, pixel } = await decode(png);
    expect(width % 6).toBe(0);
    expect(pixel(0, 0)).toBe(255);          // okraj je bílý
    expect(pixel(4 * 6, 4 * 6)).toBe(0);    // levý horní roh hledacího vzoru je černý
  });

  it('GET /api/payment-qr.png vrátí obrázek', async () => {
    const res = await call('/api/payment-qr.png?amount=329&vs=2611281234');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(100);
  });

  it.each([
    ['?amount=0&vs=1'],
    ['?amount=329&vs=abc'],
    ['?amount=329'],
    ['?amount=99999999&vs=1']
  ])('odmítne neplatné parametry %s', async (query) => {
    expect((await call('/api/payment-qr.png' + query)).status).toBe(400);
  });
});
