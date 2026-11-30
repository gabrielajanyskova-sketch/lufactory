import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { orderNumberFor } from '../src/lib/orders.js';
import { call, orderBody, seedProducts } from './helpers.js';

beforeEach(() => seedProducts());

const stockOf = async (id) => (await env.DB.prepare('SELECT stock_qty FROM products WHERE product_id = ?').bind(id).first()).stock_qty;

describe('POST /api/orders', () => {
  it('spočítá cenu na serveru a odečte sklad', async () => {
    const res = await call('/api/orders', { method: 'POST', body: orderBody({ items: [{ productId: 'houbicka-mala', qty: 2, price: 1 }] }) });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ subtotal: 240, discountAmount: 0, shippingPrice: 99, total: 339, status: 'nova' });
    expect(data.orderNumber).toMatch(/^LF-\d{8}-\d{4}$/);
    expect(data.variableSymbol).toMatch(/^\d{10}$/);
    expect(await stockOf('houbicka-mala')).toBe(8);
    const items = await env.DB.prepare('SELECT product_id, price, qty FROM order_items').all();
    expect(items.results).toEqual([{ product_id: 'houbicka-mala', price: 120, qty: 2 }]);
  });

  it('nepustí víc kusů, než je skladem, a sklad nechá být', async () => {
    const res = await call('/api/orders', { method: 'POST', body: orderBody({ items: [{ productId: 'peeling', qty: 2 }] }) });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'insufficient_stock', productId: 'peeling', available: 1 });
    expect(await stockOf('peeling')).toBe(1);
  });

  it('uplatní procentní slevu a dopravu zdarma nad limit', async () => {
    await env.DB.prepare("INSERT INTO discount_codes (code, type, value, active) VALUES ('LUFA10', 'percent', 10, 1)").run();
    await env.DB.prepare('UPDATE shipping_settings SET active = 1, threshold = 200 WHERE id = 1').run();
    const res = await call('/api/orders', { method: 'POST', body: orderBody({ discountCode: 'lufa10' }) });
    expect(await res.json()).toMatchObject({ subtotal: 240, discountAmount: 24, shippingPrice: 0, total: 216 });
  });

  it('neaktivní slevový kód ignoruje', async () => {
    await env.DB.prepare("INSERT INTO discount_codes (code, type, value, active) VALUES ('STARY', 'fixed', 50, 0)").run();
    const res = await call('/api/orders', { method: 'POST', body: orderBody({ discountCode: 'STARY' }) });
    expect((await res.json()).discountAmount).toBe(0);
  });

  it.each([
    ['hotovost mimo osobní odběr', { payment: { method: 'cash' } }, 'invalid_payment_method'],
    ['PPL výdejna bez kódu pobočky', { delivery: { method: 'ppl-pickup', detail: 'Výdejna' } }, 'missing_pickup_point'],
    ['neznámá doprava', { delivery: { method: 'drak' } }, 'invalid_delivery_method'],
    ['špatný e-mail', { customer: { ...orderBody().customer, email: 'jana' } }, 'invalid_email'],
    ['prázdný košík', { items: [] }, 'empty_cart'],
    ['vyplněná past na roboty', { hp: 'x' }, 'rejected']
  ])('odmítne objednávku: %s', async (_, overrides, error) => {
    const res = await call('/api/orders', { method: 'POST', body: orderBody(overrides) });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(error);
    expect(await stockOf('houbicka-mala')).toBe(10);
  });

  it('na poškozený JSON odpoví 400', async () => {
    const res = await call('/api/orders', { method: 'POST', raw: '{nejde' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_json');
  });

  it('každá objednávka dostane jiný variabilní symbol', async () => {
    const symbols = new Set();
    for (let i = 0; i < 5; i++) {
      const res = await call('/api/orders', { method: 'POST', body: orderBody({ items: [{ productId: 'houbicka-mala', qty: 1 }] }) });
      symbols.add((await res.json()).variableSymbol);
    }
    expect(symbols.size).toBe(5);
  });
});

describe('orderNumberFor', () => {
  it('bere české datum, ne UTC', () => {
    // 31. 12. 2026 23:30 UTC = 1. 1. 2027 0:30 v Praze
    expect(orderNumberFor(new Date('2026-12-31T23:30:00Z'), 4952)).toEqual({
      orderNumber: 'LF-20270101-4952',
      variableSymbol: '2701014952'
    });
  });
});
