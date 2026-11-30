import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import worker from '../src/index.js';

export const ORIGIN = 'https://www.lufactory.cz';

export async function call(pathname, { method = 'GET', body, token, headers = {}, raw, envOverride } = {}) {
  const init = { method, headers: { Origin: ORIGIN, 'CF-Connecting-IP': '203.0.113.7', ...headers } };
  if (token) init.headers.Authorization = 'Bearer ' + token;
  if (raw !== undefined) init.body = raw;
  else if (body !== undefined) init.body = JSON.stringify(body);
  if (init.body) init.headers['Content-Type'] = 'application/json';
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request('https://api.test' + pathname, init), envOverride || env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

export async function seedProducts(rows = [
  ['houbicka-mala', 'Houbička malá', 120, 10],
  ['peeling', 'Peelingová houbička', 150, 1]
]) {
  await env.DB.batch(rows.map(([id, title, price, stock]) =>
    env.DB.prepare('INSERT INTO products (product_id, title, price, stock_qty) VALUES (?, ?, ?, ?)').bind(id, title, price, stock)
  ));
}

export function orderBody(overrides = {}) {
  return {
    customer: { name: 'Jana Nováková', email: 'jana@example.cz', phone: '', street: 'Lipová 1', zip: '110 00', city: 'Praha' },
    items: [{ productId: 'houbicka-mala', qty: 2 }],
    delivery: { method: 'zasilkovna-pickup', detail: 'Z-BOX Praha 1' },
    payment: { method: 'transfer' },
    ...overrides
  };
}

export async function adminToken() {
  const login = await call('/api/admin/login', { method: 'POST', body: { password: 'testovaci-heslo' } });
  const { loginId } = await login.json();
  const { code } = await env.DB.prepare('SELECT code FROM login_codes WHERE login_id = ?').bind(loginId).first();
  const verify = await call('/api/admin/verify-code', { method: 'POST', body: { loginId, code } });
  return (await verify.json()).token;
}
