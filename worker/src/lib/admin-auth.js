import { emailLayout, sendResendEmail } from './email.js';
import { json, readJson } from './http.js';

// ---------- admin ----------

// Přihlášení do adminu je token vydaný workerem po ověření hesla + kódu,
// ne heslo samotné — vyprší, dá se kdykoliv zneplatnit odhlášením a je
// jiný než ADMIN_PASSWORD, takže i kdyby unikl, sám o sobě heslo neprozradí.
export async function isAdmin(request, env) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.replace(/^Bearer\s+/i, '');
  if (!token) return false;
  const row = await env.DB.prepare('SELECT expires_at, password_fp FROM admin_sessions WHERE token = ?').bind(token).first();
  if (!row) return false;
  const expired = new Date(row.expires_at).getTime() < Date.now();
  if (expired || !env.ADMIN_PASSWORD || row.password_fp !== await passwordFingerprint(env.ADMIN_PASSWORD)) {
    await env.DB.prepare('DELETE FROM admin_sessions WHERE token = ?').bind(token).run();
    return false;
  }
  return true;
}

// Ochrana přihlášení do adminu proti zkoušení hesel dokola — ne přes
// Cloudflare WAF (nastavuje se ručně v dashboardu), ale rovnou ve workeru,
// přes tabulku v D1, co už tak jako tak máme napojenou.
const LOGIN_ATTEMPT_LIMIT = 8;
const LOGIN_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;

// Druhý krok přihlášení — jednorázový kód e-mailem, aby samotné uniklé
// heslo nestačilo. Kód platí 10 minut, session pak 30 dní — na vlastním
// počítači se tak nemusí přihlašovat skoro vůbec, ale nový pokus (cizí
// počítač, uniklé heslo) pořád musí projít přes kód navíc.
const LOGIN_CODE_TTL_MS = 10 * 60 * 1000;
const LOGIN_CODE_MAX_ATTEMPTS = 5;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function randomToken() {
  return crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
}

// Kryptograficky náhodný 6místný kód (Math.random není pro bezpečnost vhodný).
function randomLoginCode() {
  const n = crypto.getRandomValues(new Uint32Array(1))[0];
  return String(100000 + (n % 900000));
}

// Otisk aktuálního hesla uložený u přihlášení — po změně ADMIN_PASSWORD
// přestanou všechna dřívější přihlášení platit.
async function passwordFingerprint(password) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('lufactory-admin:' + password));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Porovnání hesla v konstantním čase (přes SHA-256, ať mají obě strany
// stejnou délku) — z doby odpovědi nejde odhadovat, kolik znaků sedí.
async function secretEquals(given, expected) {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(given)),
    crypto.subtle.digest('SHA-256', enc.encode(expected))
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

export async function handleAdminLogin(request, env, cors) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const now = Date.now();

  const row = await env.DB.prepare(
    'SELECT attempt_count, window_start FROM login_attempts WHERE ip = ?'
  ).bind(ip).first();
  const windowActive = !!row
    && (now - new Date(row.window_start.replace(' ', 'T') + 'Z').getTime()) < LOGIN_ATTEMPT_WINDOW_MS;

  if (windowActive && row.attempt_count >= LOGIN_ATTEMPT_LIMIT) {
    return json({ error: 'too_many_attempts' }, 429, cors);
  }

  const body = await readJson(request);
  const ok = !!env.ADMIN_PASSWORD && await secretEquals(String(body.password || ''), env.ADMIN_PASSWORD);

  if (!ok) {
    if (windowActive) {
      await env.DB.prepare('UPDATE login_attempts SET attempt_count = attempt_count + 1 WHERE ip = ?').bind(ip).run();
    } else {
      await env.DB.prepare(
        `INSERT INTO login_attempts (ip, attempt_count, window_start) VALUES (?, 1, datetime('now'))
         ON CONFLICT(ip) DO UPDATE SET attempt_count = 1, window_start = datetime('now')`
      ).bind(ip).run();
    }
    return json({ ok: false }, 401, cors);
  }

  if (row) await env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip).run();

  const loginId = crypto.randomUUID();
  const code = randomLoginCode();
  const expiresAt = new Date(Date.now() + LOGIN_CODE_TTL_MS).toISOString();
  await env.DB.prepare(
    'INSERT INTO login_codes (login_id, code, expires_at, attempts) VALUES (?, ?, ?, 0)'
  ).bind(loginId, code, expiresAt).run();

  if (env.RESEND_API_KEY && env.SHOP_NOTIFICATION_EMAIL) {
    await sendResendEmail(env, {
      to: env.SHOP_NOTIFICATION_EMAIL,
      subject: 'Přihlašovací kód do adminu lufactory.cz',
      html: emailLayout(`
        <p style="margin:0 0 16px;font-size:17px;color:#2e2419;">Kód pro dokončení přihlášení do adminu:</p>
        <p style="margin:0 0 16px;font-size:28px;font-weight:bold;letter-spacing:6px;color:#81665b;">${code}</p>
        <p style="margin:0;font-size:13px;color:#786b58;">Platí 10 minut. Pokud jste se nepokoušeli přihlásit, kód nikomu nedávejte a heslo do adminu si radši změňte.</p>
      `)
    });
  }

  return json({ ok: true, requiresCode: true, loginId }, 200, cors);
}

export async function handleAdminVerifyCode(request, env, cors) {
  const body = await readJson(request);
  const loginId = String(body.loginId || '');
  const code = String(body.code || '').trim();
  if (!loginId || !code) return json({ error: 'missing_fields' }, 400, cors);

  const row = await env.DB.prepare(
    'SELECT code, expires_at, attempts FROM login_codes WHERE login_id = ?'
  ).bind(loginId).first();
  if (!row) return json({ error: 'invalid_code' }, 401, cors);

  if (new Date(row.expires_at).getTime() < Date.now()) {
    await env.DB.prepare('DELETE FROM login_codes WHERE login_id = ?').bind(loginId).run();
    return json({ error: 'code_expired' }, 401, cors);
  }
  if (row.attempts >= LOGIN_CODE_MAX_ATTEMPTS) {
    await env.DB.prepare('DELETE FROM login_codes WHERE login_id = ?').bind(loginId).run();
    return json({ error: 'too_many_attempts' }, 429, cors);
  }
  if (row.code !== code) {
    await env.DB.prepare('UPDATE login_codes SET attempts = attempts + 1 WHERE login_id = ?').bind(loginId).run();
    return json({ error: 'invalid_code' }, 401, cors);
  }

  await env.DB.prepare('DELETE FROM login_codes WHERE login_id = ?').bind(loginId).run();

  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  await env.DB.prepare('INSERT INTO admin_sessions (token, expires_at, password_fp) VALUES (?, ?, ?)')
    .bind(token, expiresAt, await passwordFingerprint(env.ADMIN_PASSWORD)).run();

  return json({ ok: true, token }, 200, cors);
}

export async function handleAdminLogout(request, env, cors) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.replace(/^Bearer\s+/i, '');
  if (token) await env.DB.prepare('DELETE FROM admin_sessions WHERE token = ?').bind(token).run();
  return json({ ok: true }, 200, cors);
}
