import { json, readJson } from './http.js';

// ---------- doprava zdarma nad částku ----------

export async function getShippingSettings(env) {
  const row = await env.DB.prepare('SELECT active, threshold FROM shipping_settings WHERE id = 1').first();
  return row ? { active: !!row.active, threshold: row.threshold } : { active: false, threshold: 0 };
}

export async function getShippingSettingsRoute(env, cors) {
  return json(await getShippingSettings(env), 200, cors);
}

export async function updateShippingSettings(request, env, cors) {
  const body = await readJson(request);
  await env.DB.prepare('UPDATE shipping_settings SET active = ?, threshold = ? WHERE id = 1')
    .bind(body.active ? 1 : 0, Math.max(0, Number(body.threshold) || 0)).run();
  return json({ ok: true }, 200, cors);
}
