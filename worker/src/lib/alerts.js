import { emailLayout, sendResendEmail } from './email.js';
import { escapeHtml } from './util.js';

const ALERT_INTERVAL_MS = 60 * 60 * 1000;

// Chyba, o které má obchod vědět (neodeslané potvrzení objednávky, pád
// workeru…): zapíše se do Workers Logs a pošle e-mailem na
// SHOP_NOTIFICATION_EMAIL — stejný druh chyby nejvýš jednou za hodinu.
export async function reportError(env, context, err) {
  console.error(context, err);
  if (!env.RESEND_API_KEY || !env.SHOP_NOTIFICATION_EMAIL || !env.DB) return;
  try {
    const now = Date.now();
    const key = 'alert:' + context;
    const row = await env.DB.prepare(
      `INSERT INTO rate_limits (key, count, window_start) VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN window_start < ? THEN 1 ELSE count + 1 END,
         window_start = CASE WHEN window_start < ? THEN ? ELSE window_start END
       RETURNING count`
    ).bind(key, now, now - ALERT_INTERVAL_MS, now - ALERT_INTERVAL_MS, now).first();
    if (row.count > 1) return;
    const detail = err && err.stack ? err.stack : String(err);
    await sendResendEmail(env, {
      to: env.SHOP_NOTIFICATION_EMAIL,
      subject: `Chyba na e-shopu: ${context}`,
      html: emailLayout(`
        <p style="margin:0 0 12px;font-size:17px;color:#2e2419;">Na e-shopu nastala chyba</p>
        <p style="margin:0 0 12px;"><strong>${escapeHtml(context)}</strong></p>
        <pre style="white-space:pre-wrap;font-size:12px;background:#faf6ef;padding:12px;border-radius:8px;">${escapeHtml(detail.slice(0, 2000))}</pre>
        <p style="margin:12px 0 0;font-size:13px;color:#786b58;">Podrobnosti jsou v Cloudflare → Workers &amp; Pages → lufactory-api → Logs. Další stejná chyba přijde e-mailem nejdřív za hodinu.</p>
      `)
    });
  } catch (alertErr) {
    console.error('reportError failed', alertErr);
  }
}
