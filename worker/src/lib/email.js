import { SITE_URL } from './config.js';

// ---------- e-mail ----------

export function emailLayout(innerHtml) {
  return `<!doctype html>
<html lang="cs"><head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;background:#faf6ef;font-family:Georgia,'Times New Roman',serif;color:#4a4038;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#faf6ef;padding:32px 16px;">
    <tr><td align="center">
      <table role="presentation" width="100%" style="max-width:480px;background:#ffffff;border:1px solid #e6dcc8;border-radius:12px;overflow:hidden;">
        <tr><td align="center" style="background:#faf6ef;padding:24px;border-bottom:1px solid #e6dcc8;">
          <img src="${SITE_URL}/assets/img/logo.webp" width="160" height="67" alt="lufactory" style="display:block;margin:0 auto;">
        </td></tr>
        <tr><td style="padding:28px 24px;font-size:15px;line-height:1.6;">
          ${innerHtml}
        </td></tr>
        <tr><td style="padding:16px 24px;background:#faf6ef;border-top:1px solid #e6dcc8;text-align:center;font-size:12px;color:#786b58;">
          lufactory.cz &middot; <a href="mailto:info@lufactory.cz" style="color:#81665b;">info@lufactory.cz</a>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

export async function sendResendEmail(env, { to, subject, html, attachments = null, replyTo = null }) {
  const payload = { from: env.MAIL_FROM, to: [to], subject, html };
  if (attachments) payload.attachments = attachments;
  if (replyTo) payload.reply_to = replyTo;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Resend error ${res.status}: ${detail}`);
  }
}
