import { productPageUrl } from './config.js';
import { emailLayout, sendResendEmail } from './email.js';
import { clip, isBot, isValidEmail } from './guard.js';
import { json, readJson } from './http.js';
import { totalsRowsHtml } from './order-emails.js';
import { escapeHtml } from './util.js';
import { reportError } from './alerts.js';

// ---------- odstoupení od smlouvy ----------

export async function submitWithdrawal(request, env, cors) {
  const body = await readJson(request);
  // Robotovi tváříme úspěch, ať nezkouší jiné cesty.
  if (isBot(body)) return json({ ok: true }, 200, cors);
  const name = clip(body.name, 200);
  const email = clip(body.email, 254);
  const address = clip(body.address, 300);
  const goods = clip(body.goods, 2000);
  const orderNumber = clip(body.orderNumber, 40);
  const receivedDate = clip(body.receivedDate, 20);

  if (!name || !email || !address || !goods) {
    return json({ error: 'missing_fields' }, 400, cors);
  }
  if (!isValidEmail(email)) return json({ error: 'invalid_email' }, 400, cors);

  // Uložit vždy, i kdyby e-mail selhal — jde o právně důležité oznámení,
  // nesmí zmizet jen proto, že Resend zrovna nejde.
  await env.DB.prepare(
    `INSERT INTO withdrawal_requests (customer_name, customer_email, customer_address, order_number, received_date, goods)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).bind(name, email, address, orderNumber || null, receivedDate || null, goods).run();

  if (env.RESEND_API_KEY) {
    try {
      await sendWithdrawalEmails(env, { name, email, address, orderNumber, receivedDate, goods });
    } catch (err) {
      await reportError(env, 'E-mail k odstoupení od smlouvy se nepodařilo odeslat', err);
    }
  }

  return json({ ok: true }, 200, cors);
}

async function sendWithdrawalEmails(env, { name, email, address, orderNumber, receivedDate, goods }) {
  const declarationRows = [['Jméno a příjmení', escapeHtml(name)], ['E-mail', escapeHtml(email)], ['Adresa', escapeHtml(address)]];
  if (orderNumber) declarationRows.push(['Číslo objednávky', escapeHtml(orderNumber)]);
  if (receivedDate) declarationRows.push(['Datum obdržení zboží', escapeHtml(receivedDate)]);
  declarationRows.push(['Datum odeslání', new Date().toLocaleDateString('cs-CZ')]);

  const shopHtml = emailLayout(`
    <p style="margin:0 0 16px;font-size:17px;color:#2e2419;">Odstoupení od smlouvy</p>
    <p style="margin:0 0 16px;">Oznamuji, že tímto odstupuji od smlouvy o nákupu tohoto zboží:</p>
    <p style="margin:0 0 16px;font-weight:bold;">${escapeHtml(goods)}</p>
    <table role="presentation" width="100%" style="border-collapse:collapse;font-size:14px;">${totalsRowsHtml(declarationRows)}</table>
  `);
  await sendResendEmail(env, {
    to: env.SHOP_NOTIFICATION_EMAIL,
    subject: `Odstoupení od smlouvy — ${name}`,
    html: shopHtml
  });

  const customerHtml = emailLayout(`
    <p style="margin:0 0 16px;font-size:17px;color:#2e2419;">Odstoupení od smlouvy jsme přijali</p>
    <p style="margin:0;">Dobrý den, ${escapeHtml(name)},</p>
    <p style="margin:8px 0 0;">vaše oznámení o odstoupení od smlouvy jsme v pořádku přijali. Brzy se vám ozveme s dalšími kroky ohledně vrácení zboží a peněz.</p>
  `);
  await sendResendEmail(env, {
    to: email,
    subject: 'Odstoupení od smlouvy jsme přijali — lufactory.cz',
    html: customerHtml
  });
}

// ---------- kontaktní formulář ----------

export async function submitContact(request, env, cors) {
  const body = await readJson(request);
  if (isBot(body)) return json({ ok: true }, 200, cors);
  const name = clip(body.name, 200);
  const email = clip(body.email, 254);
  const message = clip(body.message, 5000);

  if (!name || !email || !message) {
    return json({ error: 'missing_fields' }, 400, cors);
  }
  if (!isValidEmail(email)) return json({ error: 'invalid_email' }, 400, cors);
  if (!env.RESEND_API_KEY || !env.SHOP_NOTIFICATION_EMAIL) {
    return json({ error: 'mail_not_configured' }, 503, cors);
  }

  try {
    await sendResendEmail(env, {
      to: env.SHOP_NOTIFICATION_EMAIL,
      subject: 'Dotaz z webu — ' + name,
      replyTo: email,
      html: emailLayout(`
        <p style="margin:0 0 16px;font-size:17px;color:#2e2419;">Dotaz z kontaktního formuláře</p>
        <table role="presentation" width="100%" style="border-collapse:collapse;font-size:14px;margin-bottom:16px;">
          ${totalsRowsHtml([
            ['Jméno', escapeHtml(name)],
            ['E-mail', escapeHtml(email)]
          ])}
        </table>
        <p style="white-space:pre-wrap;margin:0;">${escapeHtml(message)}</p>
      `)
    });
  } catch (err) {
    // Nic neukládáme do databáze — ať zákazník dostane šanci to poslat
    // jinak (mailto), místo aby se dotaz beze stopy ztratil.
    await reportError(env, 'Zprávu z kontaktního formuláře se nepodařilo odeslat', err);
    return json({ error: 'send_failed' }, 502, cors);
  }

  return json({ ok: true }, 200, cors);
}

// ---------- upozornění na naskladnění ----------

export async function submitStockNotify(request, env, cors) {
  const body = await readJson(request);
  if (isBot(body)) return json({ ok: true }, 200, cors);
  const productId = clip(body.productId, 100);
  const email = clip(body.email, 254);
  if (!productId || !email) return json({ error: 'missing_fields' }, 400, cors);
  if (!isValidEmail(email)) return json({ error: 'invalid_email' }, 400, cors);

  const product = await env.DB.prepare('SELECT product_id FROM products WHERE product_id = ?').bind(productId).first();
  if (!product) return json({ error: 'unknown_product' }, 400, cors);

  const existing = await env.DB.prepare(
    'SELECT id FROM stock_notifications WHERE product_id = ? AND email = ? AND notified = 0'
  ).bind(productId, email).first();
  if (!existing) {
    await env.DB.prepare(
      'INSERT INTO stock_notifications (product_id, email) VALUES (?, ?)'
    ).bind(productId, email).run();
  }

  return json({ ok: true }, 200, cors);
}

export async function notifyBackInStock(env, productId) {
  const product = await env.DB.prepare('SELECT title FROM products WHERE product_id = ?').bind(productId).first();
  if (!product) return;
  const { results } = await env.DB.prepare(
    'SELECT id, email FROM stock_notifications WHERE product_id = ? AND notified = 0'
  ).bind(productId).all();
  if (!results.length) return;

  const url = productPageUrl(productId);
  for (const row of results) {
    const html = emailLayout(`
      <p style="margin:0 0 16px;font-size:17px;color:#2e2419;">${escapeHtml(product.title)} je zpět skladem!</p>
      <p style="margin:0;"><a href="${url}" style="display:inline-block;background:#81665b;color:#ffffff;padding:12px 24px;border-radius:999px;text-decoration:none;font-weight:600;">Zobrazit produkt</a></p>
    `);
    try {
      await sendResendEmail(env, { to: row.email, subject: `${product.title} je zpět skladem — lufactory.cz`, html });
    } catch (err) {
      console.error('back-in-stock email failed for', row.email, err);
      continue; // jedno selhání nesmí zastavit doručení ostatním
    }
    await env.DB.prepare('UPDATE stock_notifications SET notified = 1 WHERE id = ?').bind(row.id).run();
  }
}
