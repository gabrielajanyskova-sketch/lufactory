import { PPL_API_ENABLED, PPL_DEFAULT_WEIGHT_KG, PPL_PARCEL_SHOP_PRODUCT_TYPE, PPL_PRODUCT_TYPE, PPL_SENDER } from './config.js';
import { json } from './http.js';
import { bytesToBase64 } from './util.js';

// ---------- PPL (myAPI2 na api.dhl.com) ----------
// Je-li PPL_API_ENABLED, štítek se vytváří automaticky, jakmile se objednávka
// s doručením PPL označí v adminu jako "Zaplaceno".

export function pplApiEnabled(env) {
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
  const labelBase64 = bytesToBase64(await labelRes.arrayBuffer());

  return { shipmentNumber: shipmentItem.shipmentNumber, labelBase64 };
}

export async function tryCreatePplShipment(env, order) {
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

export async function createPplShipmentRoute(env, cors, orderId) {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first();
  if (!order) return json({ error: 'not_found' }, 404, cors);
  if (order.ppl_shipment_number) return json({ error: 'already_created' }, 409, cors);
  if (!pplApiEnabled(env)) return json({ error: 'ppl_api_disabled' }, 409, cors);
  const result = await tryCreatePplShipment(env, order);
  return json(result, result.ok ? 200 : 502, cors);
}

export async function getPplLabel(env, cors, orderId) {
  const order = await env.DB.prepare('SELECT ppl_label_base64 FROM orders WHERE id = ?').bind(orderId).first();
  if (!order || !order.ppl_label_base64) return json({ error: 'not_found' }, 404, cors);
  const bytes = Uint8Array.from(atob(order.ppl_label_base64), (c) => c.charCodeAt(0));
  return new Response(bytes, {
    status: 200,
    headers: Object.assign({ 'Content-Type': 'application/pdf' }, cors)
  });
}
