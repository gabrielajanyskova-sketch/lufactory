// ---------- ochrana veřejných formulářů ----------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(value) {
  return typeof value === 'string' && value.length <= 254 && EMAIL_RE.test(value);
}

// Ořízne mezery a omezí délku — nic z formuláře nesmí být neomezeně dlouhé.
export function clip(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

// Skryté pole lf_hp na webu (posílá se jako `hp`): člověk ho nevidí ani na
// něj nenaTabuje, roboti vyplňující všechna pole ano.
export function isBot(body) {
  return !!(body && body.hp);
}

// Limit požadavků na IP adresu: [počet, okno v ms].
const RATE_LIMITS = {
  orders: [10, 60 * 60 * 1000],
  contact: [5, 60 * 60 * 1000],
  withdrawal: [5, 60 * 60 * 1000],
  'stock-notify': [10, 60 * 60 * 1000],
  reviews: [10, 60 * 60 * 1000],
  // Ověření slevového kódu v košíku — ať nejde kódy hádat hrubou silou.
  discount: [30, 60 * 60 * 1000]
};

const RATE_LIMIT_RETENTION_MS = 24 * 60 * 60 * 1000;

// Jeden atomický upsert na požadavek (tabulka rate_limits, worker/migrations).
export async function isRateLimited(request, env, bucket) {
  const [limit, windowMs] = RATE_LIMITS[bucket];
  // IP adresy se neuchovávají déle než 24 hodin (viz zásady ochrany osobních údajů).
  await env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(Date.now() - RATE_LIMIT_RETENTION_MS).run();
  const key = bucket + ':' + (request.headers.get('CF-Connecting-IP') || 'unknown');
  const now = Date.now();
  const windowEdge = now - windowMs;
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, count, window_start) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN window_start < ? THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN window_start < ? THEN ? ELSE window_start END
     RETURNING count`
  ).bind(key, now, windowEdge, windowEdge, now).first();
  return row.count > limit;
}
