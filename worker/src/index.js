import { handleAdminLogin, handleAdminLogout, handleAdminVerifyCode, isAdmin } from './lib/admin-auth.js';
import { reportError } from './lib/alerts.js';
import { runScheduledBackup } from './lib/backup.js';
import { createDiscountCode, deleteDiscountCode, getDiscount, listDiscountCodes, updateDiscountCode } from './lib/discounts.js';
import { submitContact, submitStockNotify, submitWithdrawal } from './lib/forms.js';
import { isRateLimited } from './lib/guard.js';
import { BadRequestError, corsHeaders, json, tooManyRequests } from './lib/http.js';
import { googleFeed, heurekaFeed } from './lib/feeds.js';
import { getOrderInvoice } from './lib/invoice.js';
import { createOrder, deleteOrder, exportOrdersCsv, listOrders, updateOrderStatus } from './lib/orders.js';
import { paymentQrRoute } from './lib/payment-qr.js';
import { createPplShipmentRoute, getPplLabel } from './lib/ppl.js';
import { createProduct, deleteProduct, getProducts, serveImage, updateProduct, uploadProductImage } from './lib/products.js';
import { deleteReview, getLatestReviews, getProductReviews, getReviewInvite, listAdminReviews, submitReviews, updateReviewStatus } from './lib/reviews.js';
import { getShippingSettingsRoute, updateShippingSettings } from './lib/shipping.js';

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runScheduledBackup(env));
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const cors = corsHeaders(request);

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: cors });
    }

    try {
      if (url.pathname === '/api/health' && request.method === 'GET') {
        return json({ ok: true }, 200, cors);
      }
      if (url.pathname === '/api/feeds/google.xml' && request.method === 'GET') {
        return await googleFeed(env);
      }
      if (url.pathname === '/api/feeds/heureka.xml' && request.method === 'GET') {
        return await heurekaFeed(env);
      }
      if (url.pathname === '/api/payment-qr.png' && request.method === 'GET') {
        return await paymentQrRoute(url, cors);
      }
      if (url.pathname === '/api/products' && request.method === 'GET') {
        return await getProducts(env, cors);
      }
      const discountMatch = url.pathname.match(/^\/api\/discount\/([^/]+)$/);
      if (discountMatch && request.method === 'GET') {
        if (await isRateLimited(request, env, 'discount')) return tooManyRequests(cors);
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
      if (err instanceof BadRequestError) return json({ error: err.message }, 400, cors);
      // Detail chyby jen do logu a e-mailu obchodu, ne veřejně do odpovědi.
      ctx.waitUntil(reportError(env, `Chyba ${request.method} ${url.pathname}`, err));
      return json({ error: 'server_error' }, 500, cors);
    }
  }
};
