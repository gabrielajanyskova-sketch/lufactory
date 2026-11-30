import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { adminToken, call, orderBody, seedProducts } from './helpers.js';

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABc3UBGAAAAABJRU5ErkJggg==';

describe('bezpečnost', () => {
  it('po změně hesla do adminu přestanou stará přihlášení platit', async () => {
    const token = await adminToken();
    expect((await call('/api/admin/orders', { token })).status).toBe(200);
    const changed = { ...env, ADMIN_PASSWORD: 'nove-heslo' };
    expect((await call('/api/admin/orders', { token, envOverride: changed })).status).toBe(401);
  });

  it('fotka produktu: jen obrázkové formáty, servíruje se s nosniff a sandboxem', async () => {
    await seedProducts();
    const token = await adminToken();
    const svg = await call('/api/admin/products/peeling/image', {
      method: 'POST', token, body: { contentBase64: btoa('<svg onload="alert(1)"/>'), contentType: 'image/svg+xml' }
    });
    expect(svg.status).toBe(400);
    const html = await call('/api/admin/products/peeling/image', {
      method: 'POST', token, body: { contentBase64: btoa('<script>alert(1)</script>'), contentType: 'text/html' }
    });
    expect(html.status).toBe(400);
    const png = await call('/api/admin/products/peeling/image', {
      method: 'POST', token, body: { contentBase64: PNG_BASE64, contentType: 'image/png' }
    });
    expect(png.status).toBe(200);
    const key = (await png.json()).imageUrl.split('/api/images/')[1];
    const served = await call('/api/images/' + key);
    expect(served.headers.get('Content-Type')).toBe('image/png');
    expect(served.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(served.headers.get('Content-Security-Policy')).toContain('sandbox');
  });

  it('starý soubor s jiným typem se servíruje jako ke stažení, ne jako stránka', async () => {
    await env.IMAGES.put('stary.html', '<script>alert(1)</script>', { metadata: { contentType: 'text/html' } });
    const res = await call('/api/images/stary.html');
    expect(res.headers.get('Content-Type')).toBe('application/octet-stream');
  });

  it.each([
    [{ code: 'X1', type: 'percent', value: 150 }],
    [{ code: 'X2', type: 'percent', value: 0 }],
    [{ code: 'X3', type: 'fixed', value: -50 }],
    [{ code: 'X4', type: 'darek', value: 10 }],
    [{ code: '<b>', type: 'fixed', value: 10 }]
  ])('slevový kód s nesmyslnou hodnotou nejde založit: %j', async (body) => {
    const token = await adminToken();
    expect((await call('/api/admin/discounts', { method: 'POST', token, body })).status).toBe(400);
  });

  it('i kdyby v databázi byla sleva nad 100 %, objednávka nebude záporná ani zdarma navíc', async () => {
    await seedProducts();
    await env.DB.prepare("INSERT INTO discount_codes (code, type, value, active) VALUES ('ZLE', 'percent', 300, 1), ('MINUS', 'fixed', -500, 1)").run();
    const big = await (await call('/api/orders', { method: 'POST', body: orderBody({ discountCode: 'ZLE' }) })).json();
    expect(big).toMatchObject({ subtotal: 240, discountAmount: 240, total: 99 });
    const minus = await (await call('/api/orders', { method: 'POST', body: orderBody({ discountCode: 'MINUS' }) })).json();
    expect(minus).toMatchObject({ discountAmount: 0, total: 339 });
  });

  it('slevové kódy nejde hádat bez omezení', async () => {
    let last;
    for (let i = 0; i < 31; i++) last = await call('/api/discount/TIP' + i);
    expect(last.status).toBe(429);
  });

  it('JSON odpovědi mají nosniff', async () => {
    expect((await call('/api/health')).headers.get('X-Content-Type-Options')).toBe('nosniff');
  });
});
