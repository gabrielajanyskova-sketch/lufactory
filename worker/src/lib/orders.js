import { ORDER_STATUS_LABELS, SHIPPING } from './config.js';
import { discountAmount } from './discounts.js';
import { clip, isBot, isValidEmail } from './guard.js';
import { json, readJson } from './http.js';
import { sendInvoiceEmail } from './invoice.js';
import { LOW_STOCK_THRESHOLD, sendLowStockAlert, sendOrderEmails, sendReviewRequestEmail, sendStatusChangeEmail } from './order-emails.js';
import { pplApiEnabled, tryCreatePplShipment } from './ppl.js';
import { getShippingSettings } from './shipping.js';
import { reportError } from './alerts.js';

// ---------- orders ----------

// Variabilní symbol musí být čistě číselný a max 10 číslic, takže z čísla
// objednávky (LF-20260831-4952) vezmeme jen datum ve zkráceném tvaru (26 08
// 31) a čtyřmístný kód — dá se tak na první pohled spárovat s objednávkou.
// Datum je české (worker běží v UTC), kód se losuje znovu, dokud není volný
// (unikátní index v migraci 0002 hlídá i souběžné objednávky).
export function orderNumberFor(date, code) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Prague', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(date).map((p) => [p.type, p.value]));
  return {
    orderNumber: `LF-${parts.year}${parts.month}${parts.day}-${code}`,
    variableSymbol: `${parts.year.slice(-2)}${parts.month}${parts.day}${code}`
  };
}

async function generateOrderNumber(env) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const code = 1000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 9000);
    const candidate = orderNumberFor(new Date(), code);
    const taken = await env.DB.prepare('SELECT 1 FROM orders WHERE variable_symbol = ?')
      .bind(candidate.variableSymbol).first();
    if (!taken) return candidate;
  }
  throw new Error('generateOrderNumber: no free variable symbol');
}

const PAYMENT_METHODS = ['transfer', 'cash'];
const PICKUP_POINT_METHODS = ['zasilkovna-pickup', 'ppl-pickup'];
const MAX_ORDER_LINES = 20;
const MAX_LINE_QTY = 99;

export async function createOrder(request, env, cors) {
  const body = await readJson(request);
  if (isBot(body)) return json({ error: 'rejected' }, 400, cors);

  const c = body.customer || {};
  body.customer = {
    name: clip(c.name, 200),
    email: clip(c.email, 254),
    phone: clip(c.phone, 40),
    street: clip(c.street, 200),
    zip: clip(c.zip, 20),
    city: clip(c.city, 100)
  };
  body.note = clip(body.note, 2000);
  if (!body.customer.name || !body.customer.street || !body.customer.zip || !body.customer.city) {
    return json({ error: 'missing_customer_fields' }, 400, cors);
  }
  if (!isValidEmail(body.customer.email)) {
    return json({ error: 'invalid_email' }, 400, cors);
  }
  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > MAX_ORDER_LINES) {
    return json({ error: 'empty_cart' }, 400, cors);
  }
  if (!body.delivery || !SHIPPING[body.delivery.method]) {
    return json({ error: 'invalid_delivery_method' }, 400, cors);
  }
  body.delivery.detail = clip(body.delivery.detail, 300);
  body.delivery.pickupPointId = body.delivery.pickupPointId ? clip(body.delivery.pickupPointId, 64) : null;
  if (PICKUP_POINT_METHODS.includes(body.delivery.method) && !body.delivery.detail) {
    return json({ error: 'missing_pickup_point' }, 400, cors);
  }
  // PPL zásilku na výdejní místo nejde bez kódu pobočky z widgetu vytvořit.
  if (body.delivery.method === 'ppl-pickup' && !body.delivery.pickupPointId) {
    return json({ error: 'missing_pickup_point' }, 400, cors);
  }
  if (!body.payment || !PAYMENT_METHODS.includes(body.payment.method)) {
    return json({ error: 'invalid_payment_method' }, 400, cors);
  }
  if (body.payment.method === 'cash' && body.delivery.method !== 'pickup') {
    return json({ error: 'invalid_payment_method' }, 400, cors);
  }

  // Look up real prices/titles/stock server-side — never trust client-supplied prices.
  const items = [];
  for (const line of body.items) {
    const product = await env.DB.prepare(
      'SELECT product_id, title, price, stock_qty FROM products WHERE product_id = ?'
    ).bind(line.productId).first();
    if (!product) return json({ error: 'unknown_product', productId: line.productId }, 400, cors);
    const qty = Math.min(MAX_LINE_QTY, Math.max(1, parseInt(line.qty, 10) || 1));
    if (product.stock_qty < qty) {
      return json({ error: 'insufficient_stock', productId: line.productId, available: product.stock_qty }, 409, cors);
    }
    items.push({
      productId: product.product_id,
      title: product.title,
      price: product.price,
      qty,
      remainingStock: product.stock_qty - qty
    });
  }

  const subtotal = items.reduce((sum, i) => sum + i.price * i.qty, 0);
  const discount = await discountAmount(env, body.discountCode, subtotal);
  const shippingInfo = SHIPPING[body.delivery.method];
  const freeShipping = await getShippingSettings(env);
  const shippingPrice = (freeShipping.active && subtotal >= freeShipping.threshold) ? 0 : shippingInfo.price;
  const shipping = { label: shippingInfo.label, price: shippingPrice };
  const total = Math.max(0, subtotal - discount) + shipping.price;
  const { orderNumber, variableSymbol } = await generateOrderNumber(env);

  // Sklad se odečte ještě před uložením objednávky podmíněným UPDATE —
  // dvě souběžné objednávky tak nemůžou prodat tentýž poslední kus (kontrola
  // výše je jen rychlá odpověď). Když se některý řádek nepovede, už odečtené
  // kusy se vrátí.
  const stockResults = await env.DB.batch(items.map((item) =>
    env.DB.prepare(
      'UPDATE products SET stock_qty = stock_qty - ? WHERE product_id = ? AND stock_qty >= ?'
    ).bind(item.qty, item.productId, item.qty)
  ));
  const reserved = stockResults.map((r) => !!(r.meta && r.meta.changes > 0));
  const restoreStock = () => {
    const stmts = items.filter((_, i) => reserved[i]).map((item) =>
      env.DB.prepare('UPDATE products SET stock_qty = stock_qty + ? WHERE product_id = ?').bind(item.qty, item.productId)
    );
    return stmts.length ? env.DB.batch(stmts) : null;
  };
  const failed = reserved.indexOf(false);
  if (failed !== -1) {
    await restoreStock();
    return json({ error: 'insufficient_stock', productId: items[failed].productId, available: 0 }, 409, cors);
  }

  let insert;
  try {
    insert = await env.DB.prepare(
      `INSERT INTO orders (order_number, variable_symbol, status, customer_name, customer_email, customer_phone,
         customer_street, customer_zip, customer_city,
         delivery_method, delivery_detail, pickup_point_id, payment_method, discount_code, note,
         subtotal, discount_amount, shipping_price, total)
       VALUES (?, ?, 'nova', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      orderNumber,
      variableSymbol,
      body.customer.name,
      body.customer.email,
      body.customer.phone || '',
      body.customer.street || '',
      body.customer.zip || '',
      body.customer.city || '',
      body.delivery.method,
      body.delivery.detail || '',
      body.delivery.pickupPointId || null,
      body.payment.method,
      (body.discountCode || '').toUpperCase() || null,
      body.note || '',
      subtotal,
      discount,
      shipping.price,
      total
    ).run();
  } catch (err) {
    await restoreStock();
    throw err;
  }

  const orderId = insert.meta.last_row_id;
  await env.DB.batch(items.map((item) =>
    env.DB.prepare(
      'INSERT INTO order_items (order_id, product_id, title, price, qty) VALUES (?, ?, ?, ?, ?)'
    ).bind(orderId, item.productId, item.title, item.price, item.qty)
  ));

  if (env.RESEND_API_KEY) {
    // E-mail je jen doprovodný krok — objednávka a sklad jsou už uložené,
    // takže selhání Resendu nesmí shodit odpověď na chybu (klient by pak
    // objednávku zbytečně odeslal znovu přes mailto).
    try {
      await sendOrderEmails(env, { orderNumber, variableSymbol, body, items, subtotal, discount, shipping, total });
    } catch (err) {
      await reportError(env, 'Potvrzení objednávky ' + orderNumber + ' se nepodařilo odeslat', err);
    }

    const lowStockItems = items.filter((item) => item.remainingStock <= LOW_STOCK_THRESHOLD);
    if (lowStockItems.length > 0) {
      try {
        await sendLowStockAlert(env, lowStockItems);
      } catch (err) {
        console.error('sendLowStockAlert failed', err);
      }
    }
  }

  return json({ orderNumber, status: 'nova', subtotal, discountAmount: discount, shippingPrice: shipping.price, total, variableSymbol, paymentMethod: body.payment.method }, 200, cors);
}

export async function listOrders(env, cors) {
  const { results: orders } = await env.DB.prepare(
    `SELECT id, order_number, variable_symbol, status, customer_name, customer_email, customer_phone,
       customer_street, customer_zip, customer_city, delivery_method, delivery_detail, pickup_point_id,
       payment_method, discount_code, note, subtotal, discount_amount, shipping_price,
       total, created_at, ppl_shipment_number, ppl_error
     FROM orders ORDER BY created_at DESC LIMIT 200`
  ).all();
  const { results: items } = await env.DB.prepare(
    'SELECT order_id, product_id, title, price, qty FROM order_items'
  ).all();
  const itemsByOrder = {};
  for (const item of items) {
    (itemsByOrder[item.order_id] = itemsByOrder[item.order_id] || []).push(item);
  }
  const withItems = orders.map((o) => Object.assign({}, o, { items: itemsByOrder[o.id] || [] }));
  return json({ orders: withItems, pplApi: pplApiEnabled(env) }, 200, cors);
}

// Středník, ne čárka — český Excel s čárkou jako oddělovačem nepočítá a
// naskládá celý řádek do jednoho sloupce.
function csvEscape(value) {
  let str = String(value == null ? '' : value);
  // Zabránit CSV/formula injection — jméno/adresa začínající na =, +, -, @
  // by se v Excelu/Sheets mohlo vykonat jako vzorec.
  if (/^[=+\-@]/.test(str)) str = "'" + str;
  if (/["\n;]/.test(str)) return '"' + str.replace(/"/g, '""') + '"';
  return str;
}

export async function exportOrdersCsv(env, cors) {
  const { results: orders } = await env.DB.prepare(
    `SELECT id, order_number, variable_symbol, status, customer_name, customer_email, customer_phone,
       customer_street, customer_zip, customer_city, delivery_method, delivery_detail,
       payment_method, discount_code, subtotal, discount_amount, shipping_price, total, created_at
     FROM orders ORDER BY created_at DESC`
  ).all();
  const { results: items } = await env.DB.prepare(
    'SELECT order_id, title, qty FROM order_items'
  ).all();
  const itemsByOrder = {};
  for (const item of items) {
    (itemsByOrder[item.order_id] = itemsByOrder[item.order_id] || []).push(item.title + ' x' + item.qty);
  }

  const header = [
    'Číslo objednávky', 'Variabilní symbol', 'Datum', 'Stav', 'Jméno', 'Ulice', 'PSČ', 'Město', 'E-mail', 'Telefon',
    'Doprava', 'Detail dopravy', 'Položky', 'Slevový kód', 'Mezisoučet', 'Sleva', 'Doprava (Kč)', 'Celkem', 'Platba'
  ];
  const rows = orders.map((o) => [
    o.order_number,
    o.variable_symbol || '',
    o.created_at,
    ORDER_STATUS_LABELS[o.status] || o.status,
    o.customer_name,
    o.customer_street,
    o.customer_zip,
    o.customer_city,
    o.customer_email,
    o.customer_phone,
    (SHIPPING[o.delivery_method] && SHIPPING[o.delivery_method].label) || o.delivery_method,
    o.delivery_detail || '',
    (itemsByOrder[o.id] || []).join(' | '),
    o.discount_code || '',
    o.subtotal,
    o.discount_amount,
    o.shipping_price,
    o.total,
    o.payment_method === 'cash' ? 'hotově' : 'převod'
  ]);

  const csv = [header].concat(rows).map((row) => row.map(csvEscape).join(';')).join('\r\n');
  const bom = String.fromCharCode(0xfeff);
  return new Response(bom + csv, {
    headers: Object.assign({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="objednavky.csv"'
    }, cors)
  });
}

export async function deleteOrder(env, cors, orderId) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM order_items WHERE order_id = ?').bind(orderId),
    env.DB.prepare('DELETE FROM orders WHERE id = ?').bind(orderId)
  ]);
  return json({ ok: true }, 200, cors);
}


export async function updateOrderStatus(request, env, cors, orderId) {
  const body = await readJson(request);
  if (!body.status) return json({ error: 'missing_status' }, 400, cors);
  await env.DB.prepare('UPDATE orders SET status = ? WHERE id = ?').bind(body.status, orderId).run();

  if (env.RESEND_API_KEY) {
    // Stejně jako u potvrzení objednávky — selhání e-mailu nesmí shodit
    // samotnou změnu stavu, ta už je v databázi hotová.
    try {
      const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first();
      if (order) {
        await sendStatusChangeEmail(env, order, body.status);
        if (body.status === 'odeslano') {
          const { results: items } = await env.DB.prepare(
            'SELECT title, price, qty FROM order_items WHERE order_id = ?'
          ).bind(orderId).all();
          await sendInvoiceEmail(env, order, items);
        }
        if (body.status === 'hotovo' && !order.review_token) {
          const token = crypto.randomUUID();
          await env.DB.prepare('UPDATE orders SET review_token = ? WHERE id = ?').bind(token, orderId).run();
          await sendReviewRequestEmail(env, order, token);
        }
      }
    } catch (err) {
      await reportError(env, 'E-mail o změně stavu objednávky se nepodařilo odeslat', err);
    }
  }

  if (body.status === 'zaplaceno' && pplApiEnabled(env)) {
    const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first();
    const isPplDelivery = order && (order.delivery_method === 'ppl-address' || order.delivery_method === 'ppl-pickup');
    if (isPplDelivery && !order.ppl_shipment_number) {
      await tryCreatePplShipment(env, order);
    }
  }

  return json({ ok: true }, 200, cors);
}
