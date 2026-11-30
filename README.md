# lufactory.cz — e-shop

Ručně vyráběné houbičky z lufy — statický web sestavovaný jednoduchým buildem
(Node + esbuild, bez frameworku) a nasazovaný na Cloudflare Pages, s Cloudflare
Workerem (`worker/`) jako backendem pro objednávky, sklad a administraci.

## Rychlý start

```bash
npm ci            # jednou po naklonování
npm run build     # sestaví web ze src/ do dist/
npm run check     # zkontroluje dist/ (meta údaje, odkazy, JSON-LD, HTML, …)
npm run serve     # náhled dist/ na http://localhost:8080 (chová se jako Pages)
npm run lint      # ESLint (web, worker, skripty)
npm test          # testy workeru (objednávky, ceny, sklad, admin, …)
```

`dist/` je generovaný výstup — needituje se a není v gitu.

## Struktura

```
src/
  pages/              stránky (index, produkty, kosik, obchodni-podminky, …, produkty/produkt)
  templates/product.html   šablona stránky produktu (generuje se pro každý produkt z dat)
  partials/           opakované bloky: head, header, footer, cart-panel, product-card
  data/products.json  6 produktů: názvy, ceny, popisy, fotky, karty, „mohlo by se líbit“
  data/site.json      údaje o firmě (název, IČO, adresa) pro schema.org
  css/style.css       styly webu (vkládají se do každé stránky jako <style>)
  css/admin.css       styly jen pro administraci
  js/                 JavaScript po modulech (cart/, forms/, ui/, reviews/, pages/, admin/)
  js/config.js        jediné místo pro adresu API, ceny dopravy, IBAN, ID produktů
  public/             kopíruje se beze změny: obrázky, písma, robots.txt, llms.txt, _headers
scripts/
  build.mjs           sestavení (partials, generované stránky, sitemap, schema, bundly)
  schema.mjs          strukturovaná data (OnlineStore, Product, FAQPage, BreadcrumbList, …)
  check.mjs           kontrola výstupu
  serve.mjs           lokální náhled
worker/
  src/index.js        rozcestník API; logika v src/lib/ (objednávky, e-maily, admin, …)
  migrations/         struktura databáze D1 (SQL, aplikuje se při nasazení)
  test/               testy (Vitest v runtime Workers)
  wrangler.toml       bindings, proměnné, týdenní záloha (cron)
.github/workflows/    build + lint + kontrola + testy u každého pushe; nasazení workeru
.github/dependabot.yml  měsíční aktualizace závislostí
```

### Jak to skládá build

Ve stránkách jsou direktivy na samostatném řádku:

| Direktiva | Co udělá |
|---|---|
| `<!-- @include header -->` | vloží `src/partials/header.html` (`header home` = varianta pro hlavní stránku) |
| `<!-- @inline-css style.css -->` | vloží `src/css/style.css` jako `<style>` |
| `<!-- @card peeling featured -->` | karta produktu z `products.json` (`featured` = zvýrazněná) |
| `<!-- @manufacturer -->` | údaje o výrobci ze `site.json` (stránka produktu, povinné podle GPSR) |
| `<!-- @schema organization -->` | JSON-LD (`organization`, `faq`, `product-list`, `product ID`, `breadcrumbs ID`) |

FAQ schema se skládá z viditelných otázek (`.faq-item`) na stránce, takže se
nemůže rozejít s textem. Odkazy na `/assets/js/*.js` a `/assets/css/*.css` build
přepíše na verze s hashem v názvu (dlouhá cache v prohlížeči).

## Běžné úpravy

- **Text nebo layout stránky** — `src/pages/<stránka>.html`.
- **Hlavička, patička, menu, košík** — `src/partials/`, změna platí pro všechny stránky.
- **Produkt (text, fotky, cena na stránce)** — `src/data/products.json`; stránka
  `produkty/<id>`, karty i sitemapa se vygenerují samy. Nový statický produkt
  přidej i do `STATIC_PRODUCT_IDS` v `src/js/config.js` (kontrola to hlídá; worker
  ho bere odtud).
- **Nová stránka** — nový soubor v `src/pages/` (vzor: `obchodni-podminky.html`);
  indexovatelné stránky doplň do `sitemap()` v `scripts/build.mjs`.
- **Styly** — `src/css/style.css`.
- **Cena dopravy** — `SHIPPING` v `src/js/config.js` (worker ho bere odtud,
  změna se projeví po nasazení workeru).
- **Sklad, ceny, slevy, objednávky, recenze, nové produkty** — přes `/admin`
  (zaheslované), viz `worker/README.md`. Produkty přidané v adminu dostanou
  stránku `produkty/produkt?id=...` bez úpravy kódu.

Před commitem: `npm run lint && npm run build && npm run check && npm test`.
Totéž běží automaticky na GitHubu (Actions) u každého pushe.

## Nasazení

- **Web (Cloudflare Pages)** — připojené na tento repozitář, nasazuje se při
  pushi do `main`. Nastavení projektu (Workers & Pages → lufactory → Settings →
  Builds): **Build command `npm run build`, Build output directory `dist`**.
- **Worker** — nasazuje GitHub Actions po pushi do `main` (testy → migrace
  databáze → `wrangler deploy`); jednorázové nastavení tokenu viz
  `worker/README.md`.

### Hlavičky a CSP (`src/public/_headers`)

HSTS, X-Frame-Options, Permissions-Policy a Content-Security-Policy (skripty jen
z vlastní domény). Na `/kosik` je plná politika zatím jen `Report-Only`, protože
widgety Zásilkovny a PPL načítají vlastní zdroje: po ověření výběru pobočky
v provozu (konzole prohlížeče bez hlášek „Content-Security-Policy“) lze řádek
`Content-Security-Policy-Report-Only` přejmenovat na `Content-Security-Policy`.
Při přidání nové externí služby (analytika, video, …) je potřeba ji v CSP povolit.

### security.txt

`src/public/.well-known/security.txt` (kontakt pro hlášení bezpečnostních chyb)
má datum `Expires` — jednou ročně ho prodluž. `npm run check` začne hlásit
chybu 30 dní před vypršením.

## Vyhledávače a srovnávače

- **Sitemapa** `/sitemap.xml` (s datem poslední změny z gitu) a `robots.txt`
  generuje build.
- **Produktové feedy** generuje worker z aktuálních cen a skladu:
  - Google Merchant Center: `https://lufactory-api.gabriela-janyskova.workers.dev/api/feeds/google.xml`
  - Heureka a Zboží.cz: `https://lufactory-api.gabriela-janyskova.workers.dev/api/feeds/heureka.xml`
    (jen produkty skladem)

  Dopravu a kategorie nastav přímo v administraci srovnávače.
- **Jednorázově mimo kód** (bez toho se nový web do vyhledávání dostává
  jen pomalu):
  1. [Google Search Console](https://search.google.com/search-console) →
     přidat doménu `lufactory.cz` (ověření TXT záznamem v Cloudflare DNS) →
     Sitemapy → odeslat `https://www.lufactory.cz/sitemap.xml` → u hlavní
     stránky a produktů „Kontrola URL“ → „Požádat o indexování“.
  2. [Seznam Webmaster](https://webmaster.seznam.cz) → přidat
     `https://www.lufactory.cz` → ověřit → odeslat sitemapu.
  3. [Firmy.cz](https://www.firmy.cz) a [Google Firemní profil](https://business.google.com)
     s odkazem na web; odkaz na web i v profilu na Instagramu.
  4. Volitelně Google Merchant Center, Zboží.cz a Heureka s feedy výše.

## Košík a objednávka

Košík je v `localStorage`; zboží není rezervované, množství se vždy porovnává
s aktuálním skladem z API. Objednávka jde přes worker (ceny, sklad a slevy
ověřené server-side, D1, e-mail přes Resend); při nedostupnosti workeru web
nabídne odeslání e-mailem (mailto).

## Soukromí

Písma jsou hostovaná na vlastní doméně, web nevkládá obsah třetích stran (mapy, videa),
web nepoužívá cookies ani analytiku — cookie lišta proto není potřeba.

## Další kroky / nápady

- Platební brána (Comgate/GoPay) — zatím převod s QR kódem / hotově
- Sledování objednávky pro zákazníka
