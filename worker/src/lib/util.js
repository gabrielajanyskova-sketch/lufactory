export function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

// Base64 z bajtů (Uint8Array nebo ArrayBuffer) — přílohy e-mailů, štítky PDF.
export function bytesToBase64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < view.length; i++) binary += String.fromCharCode(view[i]);
  return btoa(binary);
}

// Base64 textu včetně diakritiky — obyčejné btoa() na ní spadne.
export function toBase64Utf8(str) {
  return bytesToBase64(new TextEncoder().encode(str));
}
