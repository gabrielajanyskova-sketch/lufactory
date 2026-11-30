// Nastavení workeru. Ceny dopravy, IBAN, ID produktů, adresa workeru a údaje
// o prodávajícím se berou ze stejných souborů jako web (src/js/config.js,
// src/data/site.json) — wrangler je při nasazení přibalí, takže se web a
// worker nemůžou rozejít.
import site from '../../../src/data/site.json';
import { API_BASE, BANK_IBAN, SHIPPING, STATIC_PRODUCT_IDS } from '../../../src/js/config.js';

export { BANK_IBAN, SHIPPING };

export const SITE_URL = site.url;
export const WORKER_BASE = API_BASE;

export const BANK_ACCOUNT = '211573669/0300';

export const SELLER = {
  name: site.seller.name,
  ico: site.seller.ico,
  address: `${site.seller.streetAddress}, ${site.seller.addressLocality}, ${site.seller.postalCode}`
};

// Účet Cloudflare pro Browser Rendering (PDF faktur a obchodních podmínek).
export const CF_ACCOUNT_ID = '452377670fd13e08b76846017d811e7e';

// Musí zůstat stejné jako ORDER_STATUSES v src/js/admin/orders.js — klíč
// "hotovo" navíc spouští odeslání odkazu na recenzi.
export const ORDER_STATUS_LABELS = {
  nova: 'Nová',
  zaplaceno: 'Zaplaceno',
  odeslano: 'Odesláno',
  hotovo: 'Vyřízeno',
  zruseno: 'Zrušeno'
};

// Odesílatel pro PPL zásilky — stejná adresa jako SELLER, jen rozdělená na
// pole, protože to PPL API chce zvlášť.
export const PPL_SENDER = {
  name: site.seller.name,
  street: site.seller.streetAddress,
  city: site.seller.addressLocality,
  zipCode: site.seller.postalCode.replace(/\s/g, ''),
  country: site.seller.addressCountry
};
// Pevná výchozí váha balíčku, dokud nemáme reálné vážení.
export const PPL_DEFAULT_WEIGHT_KG = 0.5;
// Zakládání zásilek přes PPL API (na firemní smlouvu, PPL pak posílá fakturu).
// Vypnuto: balíky se posílají ručně jako soukromá osoba na výdejně PPL / ppl.cz
// na výdejnu nebo box, který si zákazník vybral v košíku (widget běží dál,
// kód výdejny je v adminu u objednávky). Zapnutí = true + secrety PPL_CLIENT_*.
export const PPL_API_ENABLED = false;
// Standardní balík PPL na adresu (bez dobírky).
export const PPL_PRODUCT_TYPE = 'BUSS';
// Balík na výdejní místo — podle PPL dokumentace musí být jiný typ produktu
// než na adresu, "BUSS" výdejní místa nepodporuje. Pokud tenhle typ nesedí
// se smlouvou, PPL to při vytvoření zásilky odmítne a chyba se ukáže v adminu.
export const PPL_PARCEL_SHOP_PRODUCT_TYPE = 'PRIV';

export function productPageUrl(productId) {
  return STATIC_PRODUCT_IDS.includes(productId)
    ? `${SITE_URL}/produkty/${productId}`
    : `${SITE_URL}/produkty/produkt?id=${encodeURIComponent(productId)}`;
}
