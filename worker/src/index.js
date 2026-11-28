const SITE_URL = 'https://www.lufactory.cz';

const BANK_ACCOUNT = '211573669/0300';
// IBAN spočítaný z BANK_ACCOUNT — musí zůstat stejné jako BANK_IBAN v
// src/js/config.js. Mění se jen když se změní číslo účtu.
const BANK_IBAN = 'CZ6503000000000211573669';

const SELLER = {
  name: 'Ing. Nikola Drnková',
  ico: '09999035',
  address: 'Na Homoli 484, Nová Ves, 250 63'
};

const CF_ACCOUNT_ID = '452377670fd13e08b76846017d811e7e';

// Odesílatel pro PPL zásilky — stejná adresa jako SELLER výše, jen rozdělená
// na pole, protože to PPL API chce zvlášť, ne jako jeden řetězec.
const PPL_SENDER = {
  name: SELLER.name,
  street: 'Na Homoli 484',
  city: 'Nová Ves',
  zipCode: '25063',
  country: 'CZ'
};
// Pevná výchozí váha balíčku, dokud nemáme reálné vážení — stejně jako u
// dřívější Zásilkovny, dá se upravit podle skutečnosti.
const PPL_DEFAULT_WEIGHT_KG = 0.5;
// Zakládání zásilek přes PPL API (na firemní smlouvu, PPL pak posílá fakturu).
// Vypnuto: balíky se posílají ručně jako soukromá osoba na výdejně PPL / ppl.cz
// na výdejnu nebo box, který si zákazník vybral v košíku (widget běží dál,
// kód výdejny je v adminu u objednávky). Zapnutí = true + secrety PPL_CLIENT_*.
const PPL_API_ENABLED = false;
// Standardní balík PPL na adresu (bez dobírky).
const PPL_PRODUCT_TYPE = 'BUSS';
// Balík na výdejní místo — podle PPL dokumentace musí být jiný typ produktu
// než na adresu, "BUSS" výdejní místa nepodporuje. Pokud tenhle typ nesedí
// s konkrétní smlouvou, PPL to při vytvoření zásilky odmítne a chybu
// uvidíme u objednávky v adminu (žádné tiché selhání).
const PPL_PARCEL_SHOP_PRODUCT_TYPE = 'PRIV';

// Worker URL musí zůstat stejné jako API_BASE v src/js/config.js
// — potřeba pro absolutní adresy fotek vracené z /api/products.
const WORKER_BASE = 'https://lufactory-api.gabriela-janyskova.workers.dev';

// Musí zůstat stejné jako SHIPPING v src/js/config.js — tady se cena dopravy
// ověřuje server-side (nikdy se nevěří ceně poslané klientem).
const SHIPPING = {
  pickup: { label: 'Osobní odběr (Nová Ves u Prahy / Praha 8, Čimice)', price: 0 },
  'zasilkovna-pickup': { label: 'Zásilkovna – výdejní místo', price: 89 },
  'zasilkovna-address': { label: 'Zásilkovna – doručení na adresu', price: 129 },
  'ppl-pickup': { label: 'PPL – výdejní místo', price: 76 },
  'ppl-address': { label: 'PPL – doručení na adresu', price: 106 }
};

// Musí zůstat stejné jako STATIC_PRODUCT_IDS v src/js/config.js — šest
// původních produktů má vlastní stránku, zbytek generickou šablonu.
const STATIC_PRODUCT_IDS = ['houbicka-mala', 'houbicka-stredni', 'houbicka-velka', 'houbicka-mix', 'peeling', 'cela-lufa'];

function productPageUrl(productId) {
  return STATIC_PRODUCT_IDS.includes(productId)
    ? `${SITE_URL}/produkty/${productId}`
    : `${SITE_URL}/produkty/produkt?id=${encodeURIComponent(productId)}`;
}

// ---------- ochrana veřejných formulářů ----------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidEmail(value) {
  return typeof value === 'string' && value.length <= 254 && EMAIL_RE.test(value);
}

// Ořízne mezery a omezí délku — nic z formuláře nesmí být neomezeně dlouhé.
function clip(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

// Skryté pole lf_hp na webu (posílá se jako `hp`): člověk ho nevidí ani na
// něj nenaTabuje, roboti vyplňující všechna pole ano.
function isBot(body) {
  return !!(body && body.hp);
}

// Limit požadavků na IP adresu: [počet, okno v ms].
const RATE_LIMITS = {
  orders: [10, 60 * 60 * 1000],
  contact: [5, 60 * 60 * 1000],
  withdrawal: [5, 60 * 60 * 1000],
  'stock-notify': [10, 60 * 60 * 1000],
  reviews: [10, 60 * 60 * 1000]
};

const RATE_LIMIT_RETENTION_MS = 24 * 60 * 60 * 1000;

let rateLimitTableReady = false;

// Jeden atomický upsert na požadavek; tabulka se založí sama při prvním použití.
async function isRateLimited(request, env, bucket) {
  const [limit, windowMs] = RATE_LIMITS[bucket];
  if (!rateLimitTableReady) {
    await env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, window_start INTEGER NOT NULL)'
    ).run();
    rateLimitTableReady = true;
  }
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

function tooManyRequests(cors) {
  return json({ error: 'too_many_requests' }, 429, cors);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeaders();

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: cors });
    }

    try {
      if (url.pathname === '/api/health' && request.method === 'GET') {
        return json({
          hasResendKey: !!env.RESEND_API_KEY,
          hasMailFrom: !!env.MAIL_FROM,
          hasNotificationEmail: !!env.SHOP_NOTIFICATION_EMAIL,
          hasDb: !!env.DB
        }, 200, cors);
      }
      if (url.pathname === '/api/products' && request.method === 'GET') {
        return await getProducts(env, cors);
      }
      const discountMatch = url.pathname.match(/^\/api\/discount\/([^/]+)$/);
      if (discountMatch && request.method === 'GET') {
        return await getDiscount(env, cors, decodeURIComponent(discountMatch[1]));
      }
      if (url.pathname === '/api/shipping-settings' && request.method === 'GET') {
        return await getShippingSettingsRoute(env, cors);
      }
      if (url.pathname === '/api/admin/shipping-settings' && request.method === 'PATCH') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await updateShippingSettings(request, env, cors);
      }
      if (url.pathname === '/api/orders' && request.method === 'POST') {
        if (await isRateLimited(request, env, 'orders')) return tooManyRequests(cors);
        return await createOrder(request, env, cors);
      }
      if (url.pathname === '/api/withdrawal' && request.method === 'POST') {
        if (await isRateLimited(request, env, 'withdrawal')) return tooManyRequests(cors);
        return await submitWithdrawal(request, env, cors);
      }
      if (url.pathname === '/api/contact' && request.method === 'POST') {
        if (await isRateLimited(request, env, 'contact')) return tooManyRequests(cors);
        return await submitContact(request, env, cors);
      }
      if (url.pathname === '/api/stock-notify' && request.method === 'POST') {
        if (await isRateLimited(request, env, 'stock-notify')) return tooManyRequests(cors);
        return await submitStockNotify(request, env, cors);
      }

      const reviewInviteMatch = url.pathname.match(/^\/api\/reviews\/invite\/([^/]+)$/);
      if (reviewInviteMatch && request.method === 'GET') {
        return await getReviewInvite(env, cors, reviewInviteMatch[1]);
      }
      if (url.pathname === '/api/reviews' && request.method === 'POST') {
        if (await isRateLimited(request, env, 'reviews')) return tooManyRequests(cors);
        return await submitReviews(request, env, cors);
      }
      if (url.pathname === '/api/reviews/latest' && request.method === 'GET') {
        return await getLatestReviews(env, cors);
      }
      const productReviewsMatch = url.pathname.match(/^\/api\/products\/([^/]+)\/reviews$/);
      if (productReviewsMatch && request.method === 'GET') {
        return await getProductReviews(env, cors, decodeURIComponent(productReviewsMatch[1]));
      }
      if (url.pathname === '/api/admin/reviews' && request.method === 'GET') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await listAdminReviews(env, cors);
      }
      const reviewAdminMatch = url.pathname.match(/^\/api\/admin\/reviews\/(\d+)$/);
      if (reviewAdminMatch && request.method === 'PATCH') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await updateReviewStatus(request, env, cors, Number(reviewAdminMatch[1]));
      }
      if (reviewAdminMatch && request.method === 'DELETE') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await deleteReview(env, cors, Number(reviewAdminMatch[1]));
      }

      if (url.pathname === '/api/admin/login' && request.method === 'POST') {
        return await handleAdminLogin(request, env, cors);
      }
      if (url.pathname === '/api/admin/verify-code' && request.method === 'POST') {
        return await handleAdminVerifyCode(request, env, cors);
      }
      if (url.pathname === '/api/admin/logout' && request.method === 'POST') {
        return await handleAdminLogout(request, env, cors);
      }
      if (url.pathname === '/api/admin/orders' && request.method === 'GET') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await listOrders(env, cors);
      }
      if (url.pathname === '/api/admin/orders-export.csv' && request.method === 'GET') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await exportOrdersCsv(env, cors);
      }
      const orderInvoiceMatch = url.pathname.match(/^\/api\/admin\/orders\/(\d+)\/invoice$/);
      if (orderInvoiceMatch && request.method === 'GET') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await getOrderInvoice(env, cors, Number(orderInvoiceMatch[1]));
      }
      const pplShipmentMatch = url.pathname.match(/^\/api\/admin\/orders\/(\d+)\/ppl-shipment$/);
      if (pplShipmentMatch && request.method === 'POST') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await createPplShipmentRoute(env, cors, Number(pplShipmentMatch[1]));
      }
      const pplLabelMatch = url.pathname.match(/^\/api\/admin\/orders\/(\d+)\/ppl-label$/);
      if (pplLabelMatch && request.method === 'GET') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await getPplLabel(env, cors, Number(pplLabelMatch[1]));
      }
      const orderStatusMatch = url.pathname.match(/^\/api\/admin\/orders\/(\d+)$/);
      if (orderStatusMatch && request.method === 'PATCH') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await updateOrderStatus(request, env, cors, Number(orderStatusMatch[1]));
      }
      if (orderStatusMatch && request.method === 'DELETE') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await deleteOrder(env, cors, Number(orderStatusMatch[1]));
      }
      if (url.pathname === '/api/admin/products' && request.method === 'POST') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await createProduct(request, env, cors);
      }
      const productMatch = url.pathname.match(/^\/api\/admin\/products\/([^/]+)$/);
      if (productMatch && request.method === 'PATCH') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await updateProduct(request, env, cors, decodeURIComponent(productMatch[1]));
      }
      if (productMatch && request.method === 'DELETE') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await deleteProduct(env, cors, decodeURIComponent(productMatch[1]));
      }
      const imageUploadMatch = url.pathname.match(/^\/api\/admin\/products\/([^/]+)\/image$/);
      if (imageUploadMatch && request.method === 'POST') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await uploadProductImage(request, env, cors, decodeURIComponent(imageUploadMatch[1]));
      }
      const imageServeMatch = url.pathname.match(/^\/api\/images\/(.+)$/);
      if (imageServeMatch && request.method === 'GET') {
        return await serveImage(env, cors, imageServeMatch[1]);
      }

      if (url.pathname === '/api/admin/discounts' && request.method === 'GET') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await listDiscountCodes(env, cors);
      }
      if (url.pathname === '/api/admin/discounts' && request.method === 'POST') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await createDiscountCode(request, env, cors);
      }
      const discountAdminMatch = url.pathname.match(/^\/api\/admin\/discounts\/([^/]+)$/);
      if (discountAdminMatch && request.method === 'PATCH') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await updateDiscountCode(request, env, cors, decodeURIComponent(discountAdminMatch[1]));
      }
      if (discountAdminMatch && request.method === 'DELETE') {
        if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401, cors);
        return await deleteDiscountCode(env, cors, decodeURIComponent(discountAdminMatch[1]));
      }

      return json({ error: 'not_found' }, 404, cors);
    } catch (err) {
      // Detail chyby jen do logu workeru, ne veřejně do odpovědi.
      console.error('unhandled', url.pathname, err);
      return json({ error: 'server_error' }, 500, cors);
    }
  }
};

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization'
  };
}

function json(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status,
    headers: Object.assign({ 'Content-Type': 'application/json' }, cors)
  });
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

// ---------- products ----------

// image_url je buď statická cesta webu (/assets/img/...), plná URL, nebo
// holý klíč nahraný přes admin do KV — ten jediný potřebuje prefix.
function resolveImageUrl(imageUrl) {
  if (!imageUrl) return '';
  if (imageUrl.startsWith('http') || imageUrl.startsWith('/')) return imageUrl;
  return WORKER_BASE + '/api/images/' + imageUrl;
}

function parseGalleryUrls(raw) {
  try {
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

async function getProducts(env, cors) {
  const { results } = await env.DB.prepare(
    'SELECT product_id, title, price, stock_qty, description, teaser, image_url, gallery_urls FROM products'
  ).all();
  const products = {};
  for (const row of results) {
    products[row.product_id] = {
      title: row.title,
      price: row.price,
      stockQty: row.stock_qty,
      description: row.description || '',
      teaser: row.teaser || '',
      imageUrl: resolveImageUrl(row.image_url),
      galleryUrls: parseGalleryUrls(row.gallery_urls).map(resolveImageUrl)
    };
  }
  return json(products, 200, cors);
}

// ---------- discount codes ----------

async function getDiscount(env, cors, code) {
  const row = await env.DB.prepare(
    'SELECT code, type, value FROM discount_codes WHERE code = ? AND active = 1'
  ).bind(code.toUpperCase()).first();
  if (!row) return json({ valid: false }, 200, cors);
  return json({ valid: true, code: row.code, type: row.type, value: row.value }, 200, cors);
}

async function discountAmount(env, code, subtotal) {
  if (!code) return 0;
  const row = await env.DB.prepare(
    'SELECT type, value FROM discount_codes WHERE code = ? AND active = 1'
  ).bind(code.toUpperCase()).first();
  if (!row) return 0;
  if (row.type === 'percent') return Math.round(subtotal * row.value / 100);
  return Math.min(row.value, subtotal);
}

// ---------- doprava zdarma nad částku ----------

async function getShippingSettings(env) {
  const row = await env.DB.prepare('SELECT active, threshold FROM shipping_settings WHERE id = 1').first();
  return row ? { active: !!row.active, threshold: row.threshold } : { active: false, threshold: 0 };
}

async function getShippingSettingsRoute(env, cors) {
  return json(await getShippingSettings(env), 200, cors);
}

async function updateShippingSettings(request, env, cors) {
  const body = await request.json();
  await env.DB.prepare('UPDATE shipping_settings SET active = ?, threshold = ? WHERE id = 1')
    .bind(body.active ? 1 : 0, Math.max(0, Number(body.threshold) || 0)).run();
  return json({ ok: true }, 200, cors);
}

// ---------- orders ----------

// Variabilní symbol musí být čistě číselný a max 10 číslic, takže z čísla
// objednávky (LF-20260831-4952) vezmeme jen datum ve zkráceném tvaru (26 08
// 31) a čtyřmístný kód — dá se tak na první pohled spárovat s objednávkou.
function generateOrderNumber() {
  const d = new Date();
  const pad = (n) => (n < 10 ? '0' : '') + n;
  const yy = String(d.getFullYear()).slice(-2);
  const mm = pad(d.getMonth() + 1);
  const dd = pad(d.getDate());
  const rand = Math.floor(1000 + Math.random() * 9000);
  return {
    orderNumber: 'LF-' + d.getFullYear() + mm + dd + '-' + rand,
    variableSymbol: yy + mm + dd + rand
  };
}

const PAYMENT_METHODS = ['transfer', 'cash'];
const PICKUP_POINT_METHODS = ['zasilkovna-pickup', 'ppl-pickup'];
const MAX_ORDER_LINES = 20;
const MAX_LINE_QTY = 99;

async function createOrder(request, env, cors) {
  const body = await request.json();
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
  const { orderNumber, variableSymbol } = generateOrderNumber();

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
      console.error('sendOrderEmails failed', err);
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

// ---------- e-mail ----------

function emailLayout(innerHtml) {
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

function totalsRowsHtml(rows) {
  return rows.map(([label, value]) => `<tr><td style="padding:3px 0;">${label}</td><td style="padding:3px 0;text-align:right;">${value}</td></tr>`).join('');
}

const LOW_STOCK_THRESHOLD = 2;

async function sendLowStockAlert(env, lowStockItems) {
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

async function sendOrderEmails(env, { orderNumber, variableSymbol, body, items, subtotal, discount, shipping, total }) {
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

// ---------- odstoupení od smlouvy ----------

async function submitWithdrawal(request, env, cors) {
  const body = await request.json();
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
      console.error('withdrawal email failed', err);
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

async function submitContact(request, env, cors) {
  const body = await request.json();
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
    console.error('contact email failed', err);
    return json({ error: 'send_failed' }, 502, cors);
  }

  return json({ ok: true }, 200, cors);
}

// ---------- recenze ----------

async function getReviewInvite(env, cors, token) {
  const order = await env.DB.prepare(
    'SELECT id, order_number, customer_name, review_submitted_at FROM orders WHERE review_token = ?'
  ).bind(token).first();
  if (!order) return json({ error: 'not_found' }, 404, cors);

  const { results: items } = await env.DB.prepare(
    'SELECT DISTINCT product_id, title FROM order_items WHERE order_id = ?'
  ).bind(order.id).all();

  return json({
    orderNumber: order.order_number,
    customerName: order.customer_name,
    alreadySubmitted: !!order.review_submitted_at,
    items
  }, 200, cors);
}

async function submitReviews(request, env, cors) {
  const body = await request.json();
  const token = String(body.token || '').trim();
  if (!token || !Array.isArray(body.reviews) || body.reviews.length === 0) {
    return json({ error: 'missing_fields' }, 400, cors);
  }

  const order = await env.DB.prepare(
    'SELECT id, customer_name, review_submitted_at FROM orders WHERE review_token = ?'
  ).bind(token).first();
  if (!order) return json({ error: 'invalid_token' }, 404, cors);
  if (order.review_submitted_at) return json({ error: 'already_submitted' }, 409, cors);

  // Nevěřit product_id poslanému klientem — recenzovat jde jen to, co
  // opravdu bylo v téhle objednávce.
  const { results: orderedItems } = await env.DB.prepare(
    'SELECT DISTINCT product_id FROM order_items WHERE order_id = ?'
  ).bind(order.id).all();
  const validIds = new Set(orderedItems.map((i) => i.product_id));

  const stmts = [];
  for (const r of body.reviews) {
    if (!validIds.has(r.productId)) continue;
    const rating = Math.max(1, Math.min(5, parseInt(r.rating, 10) || 0));
    if (!rating) continue;
    stmts.push(env.DB.prepare(
      'INSERT INTO reviews (product_id, order_id, customer_name, rating, comment, status) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(r.productId, order.id, order.customer_name, rating, String(r.comment || '').trim().slice(0, 500), 'pending'));
  }
  if (stmts.length === 0) return json({ error: 'no_valid_reviews' }, 400, cors);

  stmts.push(env.DB.prepare("UPDATE orders SET review_submitted_at = datetime('now') WHERE id = ?").bind(order.id));
  await env.DB.batch(stmts);

  return json({ ok: true }, 200, cors);
}

async function getProductReviews(env, cors, productId) {
  const { results } = await env.DB.prepare(
    'SELECT customer_name, rating, comment, created_at FROM reviews WHERE product_id = ? AND status = ? ORDER BY created_at DESC'
  ).bind(productId, 'approved').all();
  const count = results.length;
  const average = count ? Math.round((results.reduce((sum, r) => sum + r.rating, 0) / count) * 10) / 10 : 0;
  return json({ reviews: results, average, count }, 200, cors);
}

async function getLatestReviews(env, cors) {
  const { results } = await env.DB.prepare(
    `SELECT r.product_id, p.title AS product_title, r.customer_name, r.rating, r.comment, r.created_at
     FROM reviews r LEFT JOIN products p ON p.product_id = r.product_id
     WHERE r.status = 'approved'
     ORDER BY r.created_at DESC LIMIT 3`
  ).all();
  return json({ reviews: results }, 200, cors);
}

async function listAdminReviews(env, cors) {
  const { results } = await env.DB.prepare(
    `SELECT r.id, r.product_id, p.title AS product_title, r.customer_name, r.rating, r.comment, r.status, r.created_at
     FROM reviews r LEFT JOIN products p ON p.product_id = r.product_id
     ORDER BY r.created_at DESC LIMIT 200`
  ).all();
  return json({ reviews: results }, 200, cors);
}

async function updateReviewStatus(request, env, cors, id) {
  const body = await request.json();
  if (!['pending', 'approved', 'hidden'].includes(body.status)) {
    return json({ error: 'invalid_status' }, 400, cors);
  }
  await env.DB.prepare('UPDATE reviews SET status = ? WHERE id = ?').bind(body.status, id).run();
  return json({ ok: true }, 200, cors);
}

async function deleteReview(env, cors, id) {
  await env.DB.prepare('DELETE FROM reviews WHERE id = ?').bind(id).run();
  return json({ ok: true }, 200, cors);
}

// ---------- upozornění na naskladnění ----------

async function submitStockNotify(request, env, cors) {
  const body = await request.json();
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

async function notifyBackInStock(env, productId) {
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

// ---------- admin ----------

// Přihlášení do adminu je token vydaný workerem po ověření hesla + kódu,
// ne heslo samotné — vyprší, dá se kdykoliv zneplatnit odhlášením a je
// jiný než ADMIN_PASSWORD, takže i kdyby unikl, sám o sobě heslo neprozradí.
async function isAdmin(request, env) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.replace(/^Bearer\s+/i, '');
  if (!token) return false;
  const row = await env.DB.prepare('SELECT expires_at FROM admin_sessions WHERE token = ?').bind(token).first();
  if (!row) return false;
  if (new Date(row.expires_at).getTime() < Date.now()) {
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

async function handleAdminLogin(request, env, cors) {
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

  const body = await request.json();
  const ok = !!env.ADMIN_PASSWORD && body.password === env.ADMIN_PASSWORD;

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

async function handleAdminVerifyCode(request, env, cors) {
  const body = await request.json();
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
  await env.DB.prepare('INSERT INTO admin_sessions (token, expires_at) VALUES (?, ?)').bind(token, expiresAt).run();

  return json({ ok: true, token }, 200, cors);
}

async function handleAdminLogout(request, env, cors) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.replace(/^Bearer\s+/i, '');
  if (token) await env.DB.prepare('DELETE FROM admin_sessions WHERE token = ?').bind(token).run();
  return json({ ok: true }, 200, cors);
}

async function listOrders(env, cors) {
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

async function exportOrdersCsv(env, cors) {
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

async function deleteOrder(env, cors, orderId) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM order_items WHERE order_id = ?').bind(orderId),
    env.DB.prepare('DELETE FROM orders WHERE id = ?').bind(orderId)
  ]);
  return json({ ok: true }, 200, cors);
}

// ---------- PPL (myAPI2 na api.dhl.com) ----------
// Je-li PPL_API_ENABLED, štítek se vytváří automaticky, jakmile se objednávka
// s doručením PPL označí v adminu jako "Zaplaceno".

function arrayBufferToBase64(buffer) {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function pplApiEnabled(env) {
  return PPL_API_ENABLED && Boolean(env.PPL_CLIENT_ID && env.PPL_CLIENT_SECRET);
}

async function pplAccessToken(env) {
  const res = await fetch(env.PPL_API_BASE + 'login/getAccessToken', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: env.PPL_CLIENT_ID,
      client_secret: env.PPL_CLIENT_SECRET,
      scope: 'myapi2'
    })
  });
  if (!res.ok) throw new Error(`PPL token error: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  if (!data.access_token) throw new Error('PPL token error: no access_token in response');
  return data.access_token;
}

async function createPplShipment(env, order) {
  const token = await pplAccessToken(env);
  const isPickup = order.delivery_method === 'ppl-pickup';

  if (isPickup && !order.pickup_point_id) {
    throw new Error('Chybí vybrané výdejní místo PPL (pickup_point_id) u objednávky s doručením na výdejní místo');
  }

  const shipment = {
    referenceId: order.order_number,
    productType: isPickup ? PPL_PARCEL_SHOP_PRODUCT_TYPE : PPL_PRODUCT_TYPE,
    sender: PPL_SENDER,
    recipient: {
      name: order.customer_name,
      street: order.customer_street,
      city: order.customer_city,
      zipCode: order.customer_zip,
      country: 'CZ',
      phone: order.customer_phone || undefined,
      email: order.customer_email
    },
    shipmentSet: { numberOfShipments: 1 },
    weighedShipmentInfo: { weight: PPL_DEFAULT_WEIGHT_KG }
  };
  if (isPickup) {
    shipment.specificDelivery = { parcelShopCode: order.pickup_point_id };
  }

  const postRes = await fetch(env.PPL_API_BASE + 'shipment/batch', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      labelSettings: {
        format: 'Pdf',
        dpi: 300,
        completeLabelSettings: { isCompleteLabelRequested: true, pageSize: 'A4', position: 1 }
      },
      shipments: [shipment]
    })
  });
  if (postRes.status !== 201) {
    throw new Error(`PPL shipment create error: ${(await postRes.text()).slice(0, 500)}`);
  }
  const location = postRes.headers.get('Location');
  if (!location) throw new Error('PPL shipment create: no Location header in response');

  let shipmentItem = null;
  for (let i = 0; i < 10; i++) {
    const pollRes = await fetch(location, { headers: { Authorization: `Bearer ${token}` } });
    if (!pollRes.ok) throw new Error(`PPL shipment poll error: ${(await pollRes.text()).slice(0, 300)}`);
    const pollData = await pollRes.json();
    const item = (pollData.items || [])[0];
    if (!item) throw new Error('PPL shipment poll: no items in response');
    if (item.importState === 'Complete') { shipmentItem = item; break; }
    if (item.importState === 'Error') throw new Error(`PPL shipment error: ${JSON.stringify(pollData).slice(0, 300)}`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  if (!shipmentItem) throw new Error('PPL shipment: časový limit na vygenerování štítku vypršel');

  const labelRes = await fetch(shipmentItem.labelUrl, { headers: { Authorization: `Bearer ${token}` } });
  if (!labelRes.ok) throw new Error(`PPL label fetch error: ${(await labelRes.text()).slice(0, 300)}`);
  const labelBase64 = arrayBufferToBase64(await labelRes.arrayBuffer());

  return { shipmentNumber: shipmentItem.shipmentNumber, labelBase64 };
}

async function tryCreatePplShipment(env, order) {
  try {
    const { shipmentNumber, labelBase64 } = await createPplShipment(env, order);
    await env.DB.prepare('UPDATE orders SET ppl_shipment_number = ?, ppl_label_base64 = ?, ppl_error = NULL WHERE id = ?')
      .bind(shipmentNumber, labelBase64, order.id).run();
    return { ok: true, shipmentNumber };
  } catch (err) {
    const message = String((err && err.message) || err).slice(0, 500);
    console.error('createPplShipment failed', message);
    await env.DB.prepare('UPDATE orders SET ppl_error = ? WHERE id = ?').bind(message, order.id).run();
    return { ok: false, error: message };
  }
}

async function createPplShipmentRoute(env, cors, orderId) {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first();
  if (!order) return json({ error: 'not_found' }, 404, cors);
  if (order.ppl_shipment_number) return json({ error: 'already_created' }, 409, cors);
  if (!pplApiEnabled(env)) return json({ error: 'ppl_api_disabled' }, 409, cors);
  const result = await tryCreatePplShipment(env, order);
  return json(result, result.ok ? 200 : 502, cors);
}

async function getPplLabel(env, cors, orderId) {
  const order = await env.DB.prepare('SELECT ppl_label_base64 FROM orders WHERE id = ?').bind(orderId).first();
  if (!order || !order.ppl_label_base64) return json({ error: 'not_found' }, 404, cors);
  const bytes = Uint8Array.from(atob(order.ppl_label_base64), (c) => c.charCodeAt(0));
  return new Response(bytes, {
    status: 200,
    headers: Object.assign({ 'Content-Type': 'application/pdf' }, cors)
  });
}

const ORDER_STATUS_LABELS = {
  nova: 'Nová',
  zaplaceno: 'Zaplaceno',
  odeslano: 'Odesláno',
  hotovo: 'Vyřízeno',
  zruseno: 'Zrušeno'
};

async function updateOrderStatus(request, env, cors, orderId) {
  const body = await request.json();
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
      console.error('order status email failed', err);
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

async function sendReviewRequestEmail(env, order, token) {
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

async function sendStatusChangeEmail(env, order, status) {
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

// Base64 kódování musí umět diakritiku — obyčejné btoa() na ní spadne.
function toBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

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
  <p style="color:#786b58;margin:0 0 24px;">Datum vystavení: ${orderDate}</p>

  <table role="presentation" width="100%" style="margin-bottom:24px;">
    <tr>
      <td style="vertical-align:top;width:50%;">
        <strong>Dodavatel</strong><br>
        ${escapeHtml(SELLER.name)}<br>
        IČO: ${escapeHtml(SELLER.ico)}<br>
        ${escapeHtml(SELLER.address)}<br>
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

function bytesToBase64(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

// Cloudflare Browser Rendering vykreslí HTML do skutečného PDF. Vyžaduje
// secret CF_API_TOKEN (API token s oprávněním "Browser Rendering: Edit").
// Bez něj nebo při selhání se pošle HTML příloha jako záloha.
async function htmlToPdf(env, html) {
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

async function getOrderInvoice(env, cors, orderId) {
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

async function sendInvoiceEmail(env, order, items) {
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

async function deleteProduct(env, cors, productId) {
  await env.DB.prepare('DELETE FROM products WHERE product_id = ?').bind(productId).run();
  return json({ ok: true }, 200, cors);
}

const MAX_DESCRIPTION_LENGTH = 1000;

async function createProduct(request, env, cors) {
  const body = await request.json();
  if (!body.productId || !body.title || body.price == null) {
    return json({ error: 'missing_fields' }, 400, cors);
  }
  if ((body.description || '').length > MAX_DESCRIPTION_LENGTH) {
    return json({ error: 'description_too_long' }, 400, cors);
  }
  await env.DB.prepare(
    'INSERT INTO products (product_id, title, price, stock_qty, description, teaser) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(body.productId, body.title, Number(body.price), Number(body.stockQty) || 0, body.description || '', body.teaser || '').run();
  return json({ ok: true }, 200, cors);
}

async function updateProduct(request, env, cors, productId) {
  const body = await request.json();
  if (body.description != null && body.description.length > MAX_DESCRIPTION_LENGTH) {
    return json({ error: 'description_too_long' }, 400, cors);
  }
  const fields = [];
  const values = [];
  if (body.title != null) { fields.push('title = ?'); values.push(body.title); }
  if (body.price != null) { fields.push('price = ?'); values.push(Number(body.price)); }
  if (body.stockQty != null) { fields.push('stock_qty = ?'); values.push(Number(body.stockQty)); }
  if (body.description != null) { fields.push('description = ?'); values.push(body.description); }
  if (body.teaser != null) { fields.push('teaser = ?'); values.push(body.teaser); }
  if (body.imageUrl != null) { fields.push('image_url = ?'); values.push(body.imageUrl); }
  if (body.galleryUrls != null) { fields.push('gallery_urls = ?'); values.push(JSON.stringify(body.galleryUrls)); }
  if (fields.length === 0) return json({ error: 'nothing_to_update' }, 400, cors);
  values.push(productId);

  let wasOutOfStock = false;
  if (body.stockQty != null && Number(body.stockQty) > 0) {
    const before = await env.DB.prepare('SELECT stock_qty FROM products WHERE product_id = ?').bind(productId).first();
    wasOutOfStock = !!before && before.stock_qty <= 0;
  }

  await env.DB.prepare(`UPDATE products SET ${fields.join(', ')} WHERE product_id = ?`).bind(...values).run();

  if (wasOutOfStock && env.RESEND_API_KEY) {
    try {
      await notifyBackInStock(env, productId);
    } catch (err) {
      console.error('notifyBackInStock failed', err);
    }
  }

  return json({ ok: true }, 200, cors);
}

// ---------- fotky produktů (Workers KV) ----------

async function uploadProductImage(request, env, cors, productId) {
  const body = await request.json();
  if (!body.contentBase64 || !body.contentType) {
    return json({ error: 'missing_fields' }, 400, cors);
  }
  const bytes = Uint8Array.from(atob(body.contentBase64), (c) => c.charCodeAt(0));
  const ext = (body.contentType.split('/')[1] || 'jpg').replace('jpeg', 'jpg');
  const key = productId + '-' + Date.now() + '.' + ext;
  await env.IMAGES.put(key, bytes, { metadata: { contentType: body.contentType } });

  if (body.target === 'gallery') {
    const row = await env.DB.prepare('SELECT gallery_urls FROM products WHERE product_id = ?').bind(productId).first();
    const gallery = parseGalleryUrls(row && row.gallery_urls);
    gallery.push(key);
    await env.DB.prepare('UPDATE products SET gallery_urls = ? WHERE product_id = ?').bind(JSON.stringify(gallery), productId).run();
  } else {
    await env.DB.prepare('UPDATE products SET image_url = ? WHERE product_id = ?').bind(key, productId).run();
  }

  return json({ ok: true, imageUrl: WORKER_BASE + '/api/images/' + key }, 200, cors);
}

async function serveImage(env, cors, key) {
  const obj = await env.IMAGES.getWithMetadata(key, 'arrayBuffer');
  if (!obj || !obj.value) return json({ error: 'not_found' }, 404, cors);
  const contentType = (obj.metadata && obj.metadata.contentType) || 'application/octet-stream';
  return new Response(obj.value, {
    headers: Object.assign(
      { 'Content-Type': contentType, 'Cache-Control': 'public, max-age=31536000' },
      cors
    )
  });
}

// ---------- slevové kódy (admin) ----------

async function listDiscountCodes(env, cors) {
  const { results } = await env.DB.prepare(
    'SELECT code, type, value, active FROM discount_codes ORDER BY code'
  ).all();
  return json({ codes: results }, 200, cors);
}

async function createDiscountCode(request, env, cors) {
  const body = await request.json();
  if (!body.code || !body.type || body.value == null) {
    return json({ error: 'missing_fields' }, 400, cors);
  }
  await env.DB.prepare(
    'INSERT INTO discount_codes (code, type, value, active) VALUES (?, ?, ?, 1)'
  ).bind(body.code.toUpperCase(), body.type, Number(body.value)).run();
  return json({ ok: true }, 200, cors);
}

async function updateDiscountCode(request, env, cors, code) {
  const body = await request.json();
  const fields = [];
  const values = [];
  if (body.type != null) { fields.push('type = ?'); values.push(body.type); }
  if (body.value != null) { fields.push('value = ?'); values.push(Number(body.value)); }
  if (body.active != null) { fields.push('active = ?'); values.push(body.active ? 1 : 0); }
  if (fields.length === 0) return json({ error: 'nothing_to_update' }, 400, cors);
  values.push(code.toUpperCase());
  await env.DB.prepare(`UPDATE discount_codes SET ${fields.join(', ')} WHERE code = ?`).bind(...values).run();
  return json({ ok: true }, 200, cors);
}

async function deleteDiscountCode(env, cors, code) {
  await env.DB.prepare('DELETE FROM discount_codes WHERE code = ?').bind(code.toUpperCase()).run();
  return json({ ok: true }, 200, cors);
}

async function sendResendEmail(env, { to, subject, html, attachments = null, replyTo = null }) {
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
