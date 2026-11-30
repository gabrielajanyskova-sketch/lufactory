import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, seedProducts } from './helpers.js';

beforeEach(async () => {
  await seedProducts([
    ['houbicka-mala', 'Houbička na nádobí – malá (3 ks)', 120, 5],
    ['peeling', 'Peelingová houbička na tělo', 150, 0]
  ]);
  await env.DB.prepare("INSERT INTO products (product_id, title, price, stock_qty, description, image_url) VALUES ('novinka', 'Mýdlenka & podložka', 90, 3, '<p>Z lufy</p>', 'novinka-1.webp')").run();
});

describe('produktové feedy', () => {
  it('Google: cena, sklad, adresy a escapování', async () => {
    const res = await call('/api/feeds/google.xml');
    expect(res.headers.get('Content-Type')).toContain('application/xml');
    const xml = await res.text();
    expect(xml.match(/<item>/g)).toHaveLength(3);
    expect(xml).toContain('<link>https://www.lufactory.cz/produkty/houbicka-mala</link>');
    expect(xml).toContain('<g:image_link>https://www.lufactory.cz/assets/img/product-mala.webp</g:image_link>');
    expect(xml).toContain('<g:price>120.00 CZK</g:price>');
    expect(xml).toMatch(/<g:id>peeling<\/g:id>[\s\S]*?<g:availability>out_of_stock<\/g:availability>/);
    expect(xml).toContain('<title>Mýdlenka &amp; podložka</title>');
    expect(xml).toContain('<link>https://www.lufactory.cz/produkty/produkt?id=novinka</link>');
    expect(xml).toContain('<description>Z lufy</description>');
  });

  it('Heureka / Zboží.cz: jen produkty skladem', async () => {
    const xml = await (await call('/api/feeds/heureka.xml')).text();
    expect(xml.match(/<SHOPITEM>/g)).toHaveLength(2);
    expect(xml).toMatch(/<ITEM_ID>houbicka-mala<\/ITEM_ID>[\s\S]*?<PRICE_VAT>120<\/PRICE_VAT>[\s\S]*?<DELIVERY_DATE>0<\/DELIVERY_DATE>/);
    expect(xml).not.toContain('<ITEM_ID>peeling</ITEM_ID>');
  });
});
