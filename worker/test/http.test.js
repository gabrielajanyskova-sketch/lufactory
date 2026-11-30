import { describe, expect, it } from 'vitest';
import { call } from './helpers.js';

describe('CORS a obecné odpovědi', () => {
  it.each([
    ['https://www.lufactory.cz', 'https://www.lufactory.cz'],
    ['https://abc123.lufactory.pages.dev', 'https://abc123.lufactory.pages.dev'],
    ['http://localhost:8080', 'http://localhost:8080'],
    ['https://zly-web.example', 'https://www.lufactory.cz']
  ])('Origin %s → Access-Control-Allow-Origin %s', async (origin, allowed) => {
    const res = await call('/api/health', { headers: { Origin: origin } });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(allowed);
  });

  it('health neprozrazuje nastavení', async () => {
    expect(await (await call('/api/health')).json()).toEqual({ ok: true });
  });

  it('neznámá adresa vrátí 404', async () => {
    expect((await call('/api/neexistuje')).status).toBe(404);
  });
});

describe('recenze', () => {
  it('na webu ukazují jen křestní jméno a iniciálu', async () => {
    const { env } = await import('cloudflare:workers');
    await env.DB.prepare("INSERT INTO products (product_id, title, price, stock_qty) VALUES ('peeling', 'Peeling', 150, 1)").run();
    await env.DB.prepare("INSERT INTO reviews (product_id, customer_name, rating, comment, status) VALUES ('peeling', 'Jana Marie Nováková', 5, 'Super', 'approved'), ('peeling', 'Petr', 4, '', 'approved'), ('peeling', 'Skrytý Autor', 1, '', 'pending')").run();
    const data = await (await call('/api/products/peeling/reviews')).json();
    expect(data.reviews.map((r) => r.customer_name).sort()).toEqual(['Jana N.', 'Petr']);
    const latest = await (await call('/api/reviews/latest')).json();
    expect(latest.reviews.map((r) => r.customer_name)).not.toContain('Jana Marie Nováková');
  });
});
