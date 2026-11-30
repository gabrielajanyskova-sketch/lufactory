import { json, readJson } from './http.js';

// ---------- discount codes ----------

export async function getDiscount(env, cors, code) {
  const row = await env.DB.prepare(
    'SELECT code, type, value FROM discount_codes WHERE code = ? AND active = 1'
  ).bind(code.toUpperCase()).first();
  if (!row) return json({ valid: false }, 200, cors);
  return json({ valid: true, code: row.code, type: row.type, value: row.value }, 200, cors);
}

export async function discountAmount(env, code, subtotal) {
  if (!code) return 0;
  const row = await env.DB.prepare(
    'SELECT type, value FROM discount_codes WHERE code = ? AND active = 1'
  ).bind(code.toUpperCase()).first();
  if (!row) return 0;
  if (row.type === 'percent') return Math.round(subtotal * row.value / 100);
  return Math.min(row.value, subtotal);
}

// ---------- slevové kódy (admin) ----------

export async function listDiscountCodes(env, cors) {
  const { results } = await env.DB.prepare(
    'SELECT code, type, value, active FROM discount_codes ORDER BY code'
  ).all();
  return json({ codes: results }, 200, cors);
}

export async function createDiscountCode(request, env, cors) {
  const body = await readJson(request);
  if (!body.code || !body.type || body.value == null) {
    return json({ error: 'missing_fields' }, 400, cors);
  }
  await env.DB.prepare(
    'INSERT INTO discount_codes (code, type, value, active) VALUES (?, ?, ?, 1)'
  ).bind(body.code.toUpperCase(), body.type, Number(body.value)).run();
  return json({ ok: true }, 200, cors);
}

export async function updateDiscountCode(request, env, cors, code) {
  const body = await readJson(request);
  const fields = [];
  const values = [];
  if (body.type != null) { fields.push('type = ?'); values.push(body.type); }
  if (body.value != null) { fields.push('value = ?'); values.push(Number(body.value)); }
  if (body.active != null) { fields.push('active = ?'); values.push(body.active ? 1 : 0); }
  if (fields.length === 0) return json({ error: 'nothing_to_update' }, 400, cors);
  values.push(code.toUpperCase());
  await env.DB.prepare(`UPDATE discount_codes SET ${fields.join(', ')} WHERE code = ?`).bind(...values).run();
  return json({ ok: true }, 200, cors);
}

export async function deleteDiscountCode(env, cors, code) {
  await env.DB.prepare('DELETE FROM discount_codes WHERE code = ?').bind(code.toUpperCase()).run();
  return json({ ok: true }, 200, cors);
}
