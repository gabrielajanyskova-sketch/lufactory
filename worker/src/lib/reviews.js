import { json, readJson } from './http.js';

// ---------- recenze ----------

export async function getReviewInvite(env, cors, token) {
  const order = await env.DB.prepare(
    'SELECT id, order_number, customer_name, review_submitted_at FROM orders WHERE review_token = ?'
  ).bind(token).first();
  if (!order) return json({ error: 'not_found' }, 404, cors);

  const { results: items } = await env.DB.prepare(
    'SELECT DISTINCT product_id, title FROM order_items WHERE order_id = ?'
  ).bind(order.id).all();

  return json({
    orderNumber: order.order_number,
    customerName: order.customer_name,
    alreadySubmitted: !!order.review_submitted_at,
    items
  }, 200, cors);
}

export async function submitReviews(request, env, cors) {
  const body = await readJson(request);
  const token = String(body.token || '').trim();
  if (!token || !Array.isArray(body.reviews) || body.reviews.length === 0) {
    return json({ error: 'missing_fields' }, 400, cors);
  }

  const order = await env.DB.prepare(
    'SELECT id, customer_name, review_submitted_at FROM orders WHERE review_token = ?'
  ).bind(token).first();
  if (!order) return json({ error: 'invalid_token' }, 404, cors);
  if (order.review_submitted_at) return json({ error: 'already_submitted' }, 409, cors);

  // Nevěřit product_id poslanému klientem — recenzovat jde jen to, co
  // opravdu bylo v téhle objednávce.
  const { results: orderedItems } = await env.DB.prepare(
    'SELECT DISTINCT product_id FROM order_items WHERE order_id = ?'
  ).bind(order.id).all();
  const validIds = new Set(orderedItems.map((i) => i.product_id));

  const stmts = [];
  for (const r of body.reviews) {
    if (!validIds.has(r.productId)) continue;
    const rating = Math.max(1, Math.min(5, parseInt(r.rating, 10) || 0));
    if (!rating) continue;
    stmts.push(env.DB.prepare(
      'INSERT INTO reviews (product_id, order_id, customer_name, rating, comment, status) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(r.productId, order.id, order.customer_name, rating, String(r.comment || '').trim().slice(0, 500), 'pending'));
  }
  if (stmts.length === 0) return json({ error: 'no_valid_reviews' }, 400, cors);

  stmts.push(env.DB.prepare("UPDATE orders SET review_submitted_at = datetime('now') WHERE id = ?").bind(order.id));
  await env.DB.batch(stmts);

  return json({ ok: true }, 200, cors);
}

// Na webu se zveřejňuje jen křestní jméno a iniciála příjmení („Jana N.“) —
// celé jméno z objednávky zůstává jen v administraci.
export function publicName(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Zákazník';
  return parts.length === 1 ? parts[0] : `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

const withPublicName = (r) => Object.assign({}, r, { customer_name: publicName(r.customer_name) });

export async function getProductReviews(env, cors, productId) {
  const { results } = await env.DB.prepare(
    'SELECT customer_name, rating, comment, created_at FROM reviews WHERE product_id = ? AND status = ? ORDER BY created_at DESC'
  ).bind(productId, 'approved').all();
  const count = results.length;
  const average = count ? Math.round((results.reduce((sum, r) => sum + r.rating, 0) / count) * 10) / 10 : 0;
  return json({ reviews: results.map(withPublicName), average, count }, 200, cors);
}

export async function getLatestReviews(env, cors) {
  const { results } = await env.DB.prepare(
    `SELECT r.product_id, p.title AS product_title, r.customer_name, r.rating, r.comment, r.created_at
     FROM reviews r LEFT JOIN products p ON p.product_id = r.product_id
     WHERE r.status = 'approved'
     ORDER BY r.created_at DESC LIMIT 3`
  ).all();
  return json({ reviews: results.map(withPublicName) }, 200, cors);
}

export async function listAdminReviews(env, cors) {
  const { results } = await env.DB.prepare(
    `SELECT r.id, r.product_id, p.title AS product_title, r.customer_name, r.rating, r.comment, r.status, r.created_at
     FROM reviews r LEFT JOIN products p ON p.product_id = r.product_id
     ORDER BY r.created_at DESC LIMIT 200`
  ).all();
  return json({ reviews: results }, 200, cors);
}

export async function updateReviewStatus(request, env, cors, id) {
  const body = await readJson(request);
  if (!['pending', 'approved', 'hidden'].includes(body.status)) {
    return json({ error: 'invalid_status' }, 400, cors);
  }
  await env.DB.prepare('UPDATE reviews SET status = ? WHERE id = ?').bind(body.status, id).run();
  return json({ ok: true }, 200, cors);
}

export async function deleteReview(env, cors, id) {
  await env.DB.prepare('DELETE FROM reviews WHERE id = ?').bind(id).run();
  return json({ ok: true }, 200, cors);
}
