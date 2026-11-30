import { SITE_URL } from './config.js';

// API volá jen vlastní web: ostrá doména, náhledy na *.lufactory.pages.dev
// a lokální `npm run serve`.
const ALLOWED_ORIGIN = /^(https:\/\/([a-z0-9-]+\.)?lufactory\.pages\.dev|http:\/\/localhost:\d+)$/;

export function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  return {
    'Access-Control-Allow-Origin': origin === SITE_URL || ALLOWED_ORIGIN.test(origin) ? origin : SITE_URL,
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    Vary: 'Origin'
  };
}

export function json(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status,
    headers: Object.assign({ 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' }, cors)
  });
}

export function tooManyRequests(cors) {
  return json({ error: 'too_many_requests' }, 429, cors);
}

// Chyba v požadavku klienta — router ji vrátí jako 400 místo 500.
export class BadRequestError extends Error {}

export async function readJson(request) {
  try {
    const body = await request.json();
    if (body === null || typeof body !== 'object') throw new Error('not an object');
    return body;
  } catch (err) {
    throw new BadRequestError('invalid_json');
  }
}
