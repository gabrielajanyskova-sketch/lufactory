import { BANK_ACCOUNT, CF_ACCOUNT_ID, SELLER, SHIPPING } from './config.js';
import { sendResendEmail } from './email.js';
import { json } from './http.js';
import { bytesToBase64, escapeHtml, toBase64Utf8 } from './util.js';

function buildInvoiceHtml(order, items) {
  const itemRows = items.map((i) => `<tr>
      <td style="padding:6px 8px;border-bottom:1px solid #e6dcc8;">${escapeHtml(i.title)}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #e6dcc8;text-align:center;">${i.qty}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #e6dcc8;text-align:right;">${i.price} Kč</td>
      <td style="padding:6px 8px;border-bottom:1px solid #e6dcc8;text-align:right;">${i.price * i.qty} Kč</td>
    </tr>`).join('');

  // Datum vystavení = datum objednávky, ne datum kdy se faktura zrovna
  // prohlíží/generuje — created_at je uložené jako UTC bez 'Z', bez toho
  // by ho new Date() v některých enginech vzalo jako lokální čas.
  const orderDate = new Date(order.created_at.replace(' ', 'T') + 'Z').toLocaleDateString('cs-CZ');
  const shippingInfo = SHIPPING[order.delivery_method];
  const shippingLabel = shippingInfo ? shippingInfo.label : order.delivery_method;
  const paymentLabel = order.payment_method === 'cash' ? 'Hotově při odběru' : 'Bankovním převodem';

  return `<!doctype html>
<html lang="cs"><head><meta charset="utf-8"><title>Faktura ${escapeHtml(order.order_number)}</title></head>
<body style="font-family:Georgia,'Times New Roman',serif;color:#2e2419;max-width:640px;margin:0 auto;padding:32px;">
  <h1 style="font-size:22px;margin:0 0 4px;">Faktura č. ${escapeHtml(order.order_number)}</h1>
  <p style="color:#786b58;margin:0 0 24px;">Datum vystavení: ${orderDate}${order.variable_symbol ? ` · Variabilní symbol: ${escapeHtml(order.variable_symbol)}` : ''}</p>

  <table role="presentation" width="100%" style="margin-bottom:24px;">
    <tr>
      <td style="vertical-align:top;width:50%;">
        <strong>Dodavatel</strong><br>
        ${escapeHtml(SELLER.name)}<br>
        IČO: ${escapeHtml(SELLER.ico)}<br>
        ${escapeHtml(SELLER.address)}<br>
        Fyzická osoba zapsaná v živnostenském rejstříku<br>
        Neplátce DPH<br>
        Číslo účtu: ${escapeHtml(BANK_ACCOUNT)}
      </td>
      <td style="vertical-align:top;width:50%;">
        <strong>Odběratel</strong><br>
        ${escapeHtml(order.customer_name)}<br>
        ${escapeHtml(order.customer_street)}<br>
        ${escapeHtml(order.customer_zip)} ${escapeHtml(order.customer_city)}<br>
        ${escapeHtml(order.customer_email)}${order.customer_phone ? '<br>' + escapeHtml(order.customer_phone) : ''}
      </td>
    </tr>
  </table>

  <table role="presentation" width="100%" style="margin-bottom:24px;font-size:14px;background:#faf6ef;border-radius:8px;">
    <tr>
      <td style="padding:8px 12px;"><strong>Doprava:</strong> ${escapeHtml(shippingLabel)}${order.delivery_detail ? ' — ' + escapeHtml(order.delivery_detail) : ''}</td>
    </tr>
    <tr>
      <td style="padding:8px 12px;"><strong>Platba:</strong> ${escapeHtml(paymentLabel)}</td>
    </tr>
  </table>

  <table role="presentation" width="100%" style="border-collapse:collapse;font-size:14px;">
    <thead>
      <tr style="background:#f1e8d6;">
        <th style="padding:6px 8px;text-align:left;">Položka</th>
        <th style="padding:6px 8px;text-align:center;">Množství</th>
        <th style="padding:6px 8px;text-align:right;">Cena/ks</th>
        <th style="padding:6px 8px;text-align:right;">Celkem</th>
      </tr>
    </thead>
    <tbody>${itemRows}</tbody>
  </table>

  <table role="presentation" width="100%" style="margin-top:16px;font-size:14px;">
    <tr><td style="padding:3px 8px;">Mezisoučet</td><td style="padding:3px 8px;text-align:right;">${order.subtotal} Kč</td></tr>
    ${order.discount_amount > 0 ? `<tr><td style="padding:3px 8px;">Sleva</td><td style="padding:3px 8px;text-align:right;">−${order.discount_amount} Kč</td></tr>` : ''}
    <tr><td style="padding:3px 8px;">Doprava</td><td style="padding:3px 8px;text-align:right;">${order.shipping_price} Kč</td></tr>
    <tr><td style="padding:6px 8px;font-weight:bold;">Celkem k úhradě</td><td style="padding:6px 8px;text-align:right;font-weight:bold;">${order.total} Kč</td></tr>
  </table>

  <p style="margin-top:24px;font-size:13px;color:#786b58;">Vystaveno automaticky systémem lufactory.cz.</p>
</body></html>`;
}

// Cloudflare Browser Rendering vykreslí HTML do skutečného PDF. Vyžaduje
// secret CF_API_TOKEN (API token s oprávněním "Browser Rendering: Edit").
// Bez něj nebo při selhání se pošle HTML příloha jako záloha.
export async function htmlToPdf(env, html) {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/browser-rendering/pdf`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.CF_API_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ html })
    }
  );
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Browser Rendering error ${res.status}: ${detail}`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

export async function getOrderInvoice(env, cors, orderId) {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first();
  if (!order) return json({ error: 'not_found' }, 404, cors);
  const { results: items } = await env.DB.prepare(
    'SELECT title, price, qty FROM order_items WHERE order_id = ?'
  ).bind(orderId).all();

  const html = buildInvoiceHtml(order, items);

  if (env.CF_API_TOKEN) {
    try {
      const pdfBytes = await htmlToPdf(env, html);
      return new Response(pdfBytes, {
        headers: Object.assign({
          'Content-Type': 'application/pdf',
          'Content-Disposition': `inline; filename="faktura-${order.order_number}.pdf"`
        }, cors)
      });
    } catch (err) {
      console.error('htmlToPdf failed, falling back to HTML', err);
    }
  }

  return new Response(html, {
    headers: Object.assign({ 'Content-Type': 'text/html; charset=utf-8' }, cors)
  });
}

export async function sendInvoiceEmail(env, order, items) {
  const html = buildInvoiceHtml(order, items);
  let filename = 'faktura-' + order.order_number + '.html';
  let content = toBase64Utf8(html);
  let intro = `V příloze posíláme fakturu k vaší objednávce ${escapeHtml(order.order_number)}. Otevře se v prohlížeči — pokud potřebujete PDF, jde v prohlížeči vytisknout a uložit jako PDF.`;

  if (env.CF_API_TOKEN) {
    try {
      const pdfBytes = await htmlToPdf(env, html);
      filename = 'faktura-' + order.order_number + '.pdf';
      content = bytesToBase64(pdfBytes);
      intro = `V příloze posíláme fakturu k vaší objednávce ${escapeHtml(order.order_number)}.`;
    } catch (err) {
      console.error('htmlToPdf failed, falling back to HTML attachment', err);
    }
  }

  await sendResendEmail(env, {
    to: order.customer_email,
    subject: `Faktura k objednávce ${order.order_number}`,
    html: `<p>${intro}</p>`,
    attachments: [{ filename, content }]
  });
}
