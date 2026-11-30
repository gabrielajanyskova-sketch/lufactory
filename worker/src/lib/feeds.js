// Produktové feedy pro srovnávače: Google Merchant Center (RSS 2.0) a
// Heureka / Zboží.cz (formát Heureka, který Zboží.cz také čte). Ceny a sklad
// jsou z databáze, popisy a fotky šesti původních produktů ze
// src/data/products.json; produkty přidané v adminu mají vlastní z databáze.
import staticProducts from '../../../src/data/products.json';
import { SITE_URL, productPageUrl } from './config.js';
import { resolveImageUrl } from './products.js';
import { escapeHtml } from './util.js';

const BRAND = 'lufactory';
const staticById = Object.fromEntries(staticProducts.map((p) => [p.id, p]));

const absolute = (url) => (url && url.startsWith('/') ? SITE_URL + url : url);
const plain = (html) => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

export async function feedProducts(env) {
  const { results } = await env.DB.prepare(
    'SELECT product_id, title, price, stock_qty, description, image_url FROM products ORDER BY product_id'
  ).all();
  return results
    .map((row) => {
      const known = staticById[row.product_id];
      return {
        id: row.product_id,
        title: row.title,
        description: known ? known.metaDescription : plain(row.description),
        url: productPageUrl(row.product_id),
        image: absolute(known ? known.image : resolveImageUrl(row.image_url)),
        price: row.price,
        inStock: row.stock_qty > 0
      };
    })
    .filter((p) => p.title && p.price > 0 && p.image);
}

function xmlResponse(body) {
  return new Response(body, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' }
  });
}

export async function googleFeed(env) {
  const items = (await feedProducts(env)).map((p) => `    <item>
      <g:id>${escapeHtml(p.id)}</g:id>
      <title>${escapeHtml(p.title)}</title>
      <description>${escapeHtml(p.description)}</description>
      <link>${escapeHtml(p.url)}</link>
      <g:image_link>${escapeHtml(p.image)}</g:image_link>
      <g:price>${p.price.toFixed(2)} CZK</g:price>
      <g:availability>${p.inStock ? 'in_stock' : 'out_of_stock'}</g:availability>
      <g:condition>new</g:condition>
      <g:brand>${BRAND}</g:brand>
      <g:identifier_exists>no</g:identifier_exists>
    </item>`).join('\n');
  return xmlResponse(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>${BRAND}</title>
    <link>${SITE_URL}</link>
    <description>Ručně vyráběné houbičky z lufy</description>
${items}
  </channel>
</rss>
`);
}

// Vyprodané produkty se do Heureky / Zboží.cz neposílají (nejdou koupit).
export async function heurekaFeed(env) {
  const items = (await feedProducts(env)).filter((p) => p.inStock).map((p) => `  <SHOPITEM>
    <ITEM_ID>${escapeHtml(p.id)}</ITEM_ID>
    <PRODUCTNAME>${escapeHtml(p.title)}</PRODUCTNAME>
    <PRODUCT>${escapeHtml(p.title)}</PRODUCT>
    <DESCRIPTION>${escapeHtml(p.description)}</DESCRIPTION>
    <URL>${escapeHtml(p.url)}</URL>
    <IMGURL>${escapeHtml(p.image)}</IMGURL>
    <PRICE_VAT>${p.price}</PRICE_VAT>
    <MANUFACTURER>${BRAND}</MANUFACTURER>
    <DELIVERY_DATE>0</DELIVERY_DATE>
  </SHOPITEM>`).join('\n');
  return xmlResponse(`<?xml version="1.0" encoding="UTF-8"?>
<SHOP>
${items}
</SHOP>
`);
}
