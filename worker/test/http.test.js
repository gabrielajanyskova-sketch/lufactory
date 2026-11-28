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
