import { WORKER_BASE } from './config.js';
import { notifyBackInStock } from './forms.js';
import { json, readJson } from './http.js';

// ---------- products ----------

// image_url je buď statická cesta webu (/assets/img/...), plná URL, nebo
// holý klíč nahraný přes admin do KV — ten jediný potřebuje prefix.
export function resolveImageUrl(imageUrl) {
  if (!imageUrl) return '';
  if (imageUrl.startsWith('http') || imageUrl.startsWith('/')) return imageUrl;
  return WORKER_BASE + '/api/images/' + imageUrl;
}

function parseGalleryUrls(raw) {
  try {
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

export async function getProducts(env, cors) {
  const { results } = await env.DB.prepare(
    'SELECT product_id, title, price, stock_qty, description, teaser, image_url, gallery_urls FROM products'
  ).all();
  const products = {};
  for (const row of results) {
    products[row.product_id] = {
      title: row.title,
      price: row.price,
      stockQty: row.stock_qty,
      description: row.description || '',
      teaser: row.teaser || '',
      imageUrl: resolveImageUrl(row.image_url),
      galleryUrls: parseGalleryUrls(row.gallery_urls).map(resolveImageUrl)
    };
  }
  return json(products, 200, cors);
}

export async function deleteProduct(env, cors, productId) {
  await env.DB.prepare('DELETE FROM products WHERE product_id = ?').bind(productId).run();
  return json({ ok: true }, 200, cors);
}

const MAX_DESCRIPTION_LENGTH = 1000;

export async function createProduct(request, env, cors) {
  const body = await readJson(request);
  if (!body.productId || !body.title || body.price == null) {
    return json({ error: 'missing_fields' }, 400, cors);
  }
  if ((body.description || '').length > MAX_DESCRIPTION_LENGTH) {
    return json({ error: 'description_too_long' }, 400, cors);
  }
  await env.DB.prepare(
    'INSERT INTO products (product_id, title, price, stock_qty, description, teaser) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(body.productId, body.title, Number(body.price), Number(body.stockQty) || 0, body.description || '', body.teaser || '').run();
  return json({ ok: true }, 200, cors);
}

export async function updateProduct(request, env, cors, productId) {
  const body = await readJson(request);
  if (body.description != null && body.description.length > MAX_DESCRIPTION_LENGTH) {
    return json({ error: 'description_too_long' }, 400, cors);
  }
  const fields = [];
  const values = [];
  if (body.title != null) { fields.push('title = ?'); values.push(body.title); }
  if (body.price != null) { fields.push('price = ?'); values.push(Number(body.price)); }
  if (body.stockQty != null) { fields.push('stock_qty = ?'); values.push(Number(body.stockQty)); }
  if (body.description != null) { fields.push('description = ?'); values.push(body.description); }
  if (body.teaser != null) { fields.push('teaser = ?'); values.push(body.teaser); }
  if (body.imageUrl != null) { fields.push('image_url = ?'); values.push(body.imageUrl); }
  if (body.galleryUrls != null) { fields.push('gallery_urls = ?'); values.push(JSON.stringify(body.galleryUrls)); }
  if (fields.length === 0) return json({ error: 'nothing_to_update' }, 400, cors);
  values.push(productId);

  let wasOutOfStock = false;
  if (body.stockQty != null && Number(body.stockQty) > 0) {
    const before = await env.DB.prepare('SELECT stock_qty FROM products WHERE product_id = ?').bind(productId).first();
    wasOutOfStock = !!before && before.stock_qty <= 0;
  }

  await env.DB.prepare(`UPDATE products SET ${fields.join(', ')} WHERE product_id = ?`).bind(...values).run();

  if (wasOutOfStock && env.RESEND_API_KEY) {
    try {
      await notifyBackInStock(env, productId);
    } catch (err) {
      console.error('notifyBackInStock failed', err);
    }
  }

  return json({ ok: true }, 200, cors);
}

// ---------- fotky produktů (Workers KV) ----------

// Fotky se servírují z domény workeru — povolené jsou jen skutečné
// obrázkové formáty (ne SVG ani HTML, které by mohly obsahovat skript).
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export async function uploadProductImage(request, env, cors, productId) {
  const body = await readJson(request);
  if (!body.contentBase64 || !body.contentType) {
    return json({ error: 'missing_fields' }, 400, cors);
  }
  const ext = IMAGE_TYPES[body.contentType];
  if (!ext) return json({ error: 'unsupported_image_type' }, 400, cors);
  let bytes;
  try {
    bytes = Uint8Array.from(atob(body.contentBase64), (c) => c.charCodeAt(0));
  } catch {
    return json({ error: 'invalid_image' }, 400, cors);
  }
  if (bytes.length > MAX_IMAGE_BYTES) return json({ error: 'image_too_large' }, 413, cors);
  const key = productId + '-' + Date.now() + '.' + ext;
  await env.IMAGES.put(key, bytes, { metadata: { contentType: body.contentType } });

  if (body.target === 'gallery') {
    const row = await env.DB.prepare('SELECT gallery_urls FROM products WHERE product_id = ?').bind(productId).first();
    const gallery = parseGalleryUrls(row && row.gallery_urls);
    gallery.push(key);
    await env.DB.prepare('UPDATE products SET gallery_urls = ? WHERE product_id = ?').bind(JSON.stringify(gallery), productId).run();
  } else {
    await env.DB.prepare('UPDATE products SET image_url = ? WHERE product_id = ?').bind(key, productId).run();
  }

  return json({ ok: true, imageUrl: WORKER_BASE + '/api/images/' + key }, 200, cors);
}

export async function serveImage(env, cors, key) {
  const obj = await env.IMAGES.getWithMetadata(key, 'arrayBuffer');
  if (!obj || !obj.value) return json({ error: 'not_found' }, 404, cors);
  const stored = obj.metadata && obj.metadata.contentType;
  const contentType = IMAGE_TYPES[stored] ? stored : 'application/octet-stream';
  return new Response(obj.value, {
    headers: Object.assign({
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=31536000',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox"
    }, cors)
  });
}
