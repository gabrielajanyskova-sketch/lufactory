import { BANK_ACCOUNT, BANK_IBAN, ORDER_STATUS_LABELS, SITE_URL } from './config.js';
import { emailLayout, sendResendEmail } from './email.js';
import { htmlToPdf } from './invoice.js';
import { bytesToBase64, escapeHtml, toBase64Utf8 } from './util.js';

// Stejný SPD (Short Payment Descriptor) formát jako buildPaymentQrSvg v
// src/js/cart/checkout.js, jen vykreslený přes veřejné qrserver.com API místo
// místní JS knihovny — e-mail neumí spustit JavaScript, potřebuje hotový obrázek.
function paymentQrImageUrl(amount, variableSymbol) {
  const spd = 'SPD*1.0*ACC:' + BANK_IBAN + '*AM:' + amount.toFixed(2) + '*CC:CZK*X-VS:' + variableSymbol + '*MSG:Lufactory';
  return 'https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=' + encodeURIComponent(spd);
}

function itemRowsHtml(items) {
  return items.map((i) => `<tr>
      <td style="padding:6px 0;border-bottom:1px solid #e6dcc8;">${escapeHtml(i.title)} &times; ${i.qty}</td>
      <td style="padding:6px 0;border-bottom:1px solid #e6dcc8;text-align:right;white-space:nowrap;">${i.price * i.qty} Kč</td>
    </tr>`).join('');
}

export function totalsRowsHtml(rows) {
  return rows.map(([label, value]) => `<tr><td style="padding:3px 0;">${label}</td><td style="padding:3px 0;text-align:right;">${value}</td></tr>`).join('');
}

export const LOW_STOCK_THRESHOLD = 2;

export async function sendLowStockAlert(env, lowStockItems) {
  const rows = lowStockItems.map((item) => [
    escapeHtml(item.title),
    item.remainingStock > 0 ? `zbývá ${item.remainingStock} ks` : 'vyprodáno'
  ]);
  const html = emailLayout(`
    <p style="margin:0 0 16px;font-size:17px;color:#2e2419;">Dochází sklad</p>
    <table role="presentation" width="100%" style="border-collapse:collapse;font-size:14px;">${totalsRowsHtml(rows)}</table>
  `);
  await sendResendEmail(env, {
    to: env.SHOP_NOTIFICATION_EMAIL,
    subject: 'Dochází sklad u ' + lowStockItems.length + ' produktu' + (lowStockItems.length > 1 ? 'ů' : ''),
    html
  });
}

// Obchodní podmínky jako příloha potvrzení objednávky (§ 1824 OZ). Stránku
// /dokumenty/obchodni-podminky generuje build webu; PDF přes Browser
// Rendering, když je nastavený CF_API_TOKEN, jinak HTML. Když se stažení
// nepovede, e-mail odejde bez přílohy (odkaz na podmínky v něm je vždycky).
const TERMS_DOCUMENT_URL = SITE_URL + '/dokumenty/obchodni-podminky';

async function termsAttachment(env) {
  try {
    const res = await fetch(TERMS_DOCUMENT_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    if (env.CF_API_TOKEN) {
      try {
        return { filename: 'obchodni-podminky-lufactory.pdf', content: bytesToBase64(await htmlToPdf(env, html)) };
      } catch (err) {
        console.error('terms PDF failed, attaching HTML', err);
      }
    }
    return { filename: 'obchodni-podminky-lufactory.html', content: toBase64Utf8(html) };
  } catch (err) {
    console.error('terms attachment failed', err);
    return null;
  }
}

export async function sendOrderEmails(env, { orderNumber, variableSymbol, body, items, subtotal, discount, shipping, total }) {
  const totalsRows = [['Mezisoučet', `${subtotal} Kč`]];
  if (discount > 0) totalsRows.push([`Sleva (${(body.discountCode || '').toUpperCase()})`, `−${discount} Kč`]);
  totalsRows.push(['Doprava', shipping.price === 0 ? 'zdarma' : `${shipping.price} Kč`]);

  const isCash = body.payment.method === 'cash';
  const paymentHtml = isCash
    ? `<p style="margin:20px 0 0;">Platba: hotově při odběru.</p>`
    : `
    <p style="margin:20px 0 0;">Platba: bankovním převodem na účet níže.</p>
    <table role="presentation" width="100%" style="border-collapse:collapse;margin-top:10px;background:#faf6ef;border-radius:8px;font-size:14px;">
      ${totalsRowsHtml([
        ['Číslo účtu', BANK_ACCOUNT],
        ['Variabilní symbol', variableSymbol],
        ['Částka', `${total} Kč`]
      ])}
    </table>
    <img src="${paymentQrImageUrl(total, variableSymbol)}" width="180" height="180" alt="QR platba" style="display:block;margin:16px auto 0;">
    <p style="margin:6px 0 0;font-size:13px;color:#786b58;text-align:center;">Naskenujte v bankovní appce — účet, částka i variabilní symbol se vyplní sami.</p>`;

  const terms = await termsAttachment(env);
  const customerHtml = emailLayout(`
    <p style="margin:0 0 16px;font-size:17px;color:#2e2419;">Děkujeme za objednávku č. <strong>${escapeHtml(orderNumber)}</strong>!</p>
    <table role="presentation" width="100%" style="border-collapse:collapse;font-size:14px;">${itemRowsHtml(items)}</table>
    <table role="presentation" width="100%" style="border-collapse:collapse;font-size:14px;margin-top:12px;">${totalsRowsHtml(totalsRows)}</table>
    <table role="presentation" width="100%" style="border-collapse:collapse;margin-top:10px;background:#faf6ef;border-radius:8px;">
      <tr><td style="padding:10px 14px;font-weight:bold;color:#2e2419;">Celkem</td><td style="padding:10px 14px;text-align:right;font-weight:bold;color:#81665b;font-size:17px;">${total} Kč</td></tr>
    </table>
    ${paymentHtml}
    <p style="margin:8px 0 0;">Brzy se vám ozveme s dalšími informacemi.</p>
    <p style="margin:16px 0 0;font-size:13px;color:#786b58;">Objednávka se řídí <a href="${SITE_URL}/obchodni-podminky" style="color:#81665b;">obchodními podmínkami</a> účinnými ke dni objednávky${terms ? ' — posíláme je v příloze' : ''}.</p>
  `);

  await sendResendEmail(env, {
    to: body.customer.email,
    subject: `Potvrzení objednávky ${orderNumber} – lufactory.cz`,
    html: customerHtml,
    attachments: terms ? [terms] : null
  });

  const shopHtml = emailLayout(`
    <p style="margin:0 0 16px;font-size:17px;color:#2e2419;">Nová objednávka <strong>${escapeHtml(orderNumber)}</strong></p>
    <table role="presentation" width="100%" style="border-collapse:collapse;font-size:14px;margin-bottom:16px;">
      ${totalsRowsHtml([
        ['Jméno', escapeHtml(body.customer.name)],
        ['Adresa', escapeHtml(`${body.customer.street}, ${body.customer.zip} ${body.customer.city}`)],
        ['E-mail', escapeHtml(body.customer.email)],
        ['Telefon', escapeHtml(body.customer.phone || '-')],
        ['Doprava', `${escapeHtml(shipping.label)}${body.delivery.detail ? ' — ' + escapeHtml(body.delivery.detail) : ''}`],
        ['Platba', isCash ? 'Hotově při odběru' : 'Bankovním převodem'],
        ['Poznámka', escapeHtml(body.note || '-')]
      ])}
    </table>
    <table role="presentation" width="100%" style="border-collapse:collapse;font-size:14px;">${itemRowsHtml(items)}</table>
    <table role="presentation" width="100%" style="border-collapse:collapse;margin-top:10px;background:#faf6ef;border-radius:8px;">
      <tr><td style="padding:10px 14px;font-weight:bold;color:#2e2419;">Celkem</td><td style="padding:10px 14px;text-align:right;font-weight:bold;color:#81665b;font-size:17px;">${total} Kč</td></tr>
    </table>
  `);

  await sendResendEmail(env, {
    to: env.SHOP_NOTIFICATION_EMAIL,
    subject: `Nová objednávka ${orderNumber}`,
    html: shopHtml
  });
}

export async function sendReviewRequestEmail(env, order, token) {
  const link = `${SITE_URL}/recenze?token=${token}`;
  const html = emailLayout(`
    <p style="margin:0 0 16px;font-size:17px;color:#2e2419;">Jak se vám houbičky líbí?</p>
    <p style="margin:0 0 16px;">Doufáme, že jste s objednávkou č. <strong>${escapeHtml(order.order_number)}</strong> spokojeni. Budeme moc rádi, když nám napíšete pár slov hodnocení — pomůže to dalším zákazníkům při výběru.</p>
    <p style="margin:0;"><a href="${link}" style="display:inline-block;background:#81665b;color:#ffffff;padding:12px 24px;border-radius:999px;text-decoration:none;font-weight:600;">Napsat hodnocení</a></p>
  `);
  await sendResendEmail(env, {
    to: order.customer_email,
    subject: 'Jak se vám líbí vaše houbičky? — lufactory.cz',
    html
  });
}

export async function sendStatusChangeEmail(env, order, status) {
  const label = ORDER_STATUS_LABELS[status] || status;
  const html = emailLayout(`
    <p style="margin:0 0 16px;font-size:17px;color:#2e2419;">Stav objednávky č. <strong>${escapeHtml(order.order_number)}</strong> se změnil.</p>
    <p style="margin:0;">Nový stav: <strong>${escapeHtml(label)}</strong></p>
  `);
  await sendResendEmail(env, {
    to: order.customer_email,
    subject: `Objednávka ${order.order_number} — ${label}`,
    html
  });
}
