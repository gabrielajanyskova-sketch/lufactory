# lufactory-api — Cloudflare Worker

Backend pro celý e-shop: skutečné ceny/sklad/slevové kódy z D1 databáze
(`lufactory-orders`), ukládání objednávek, e-mailová potvrzení a faktury přes
Resend, fotky produktů ve Workers KV, a admin API pro `/admin.html`.

Dokud tenhle worker neběží (nebo je nedostupný), web funguje dál na mailto —
tlačítko objednávky otevře e-mailový klient místo živého API, takže
se nic nikdy „nerozbije". Stejný fallback na mailto má i kontaktní formulář
na hlavní stránce (`/api/contact`) — ten se na rozdíl od objednávek a
odstoupení od smlouvy nikam neukládá, jen se rovnou pošle e-mailem na
`SHOP_NOTIFICATION_EMAIL` s nastaveným reply-to na e-mail zákazníka (takže
odpověď z e-mailového klienta jde rovnou jemu), a když se poslání nepovede,
worker to nahlásí jako chybu, aby prohlížeč spadl zpátky na mailto místo
tichého ztracení dotazu.

## Kód

`src/index.js` je jen rozcestník (router); logika je v `src/lib/` podle
oblastí: `orders.js`, `order-emails.js`, `invoice.js`, `ppl.js`,
`products.js`, `reviews.js`, `forms.js` (kontakt, odstoupení, naskladnění),
`admin-auth.js`, `discounts.js`, `shipping.js`, `backup.js`, `alerts.js`,
`guard.js` (limity a kontroly formulářů), `http.js`, `email.js`, `util.js`,
`payment-qr.js` (QR platba jako PNG pro potvrzovací e-mail — generuje ji
worker sám, nic se neposílá cizí službě), `feeds.js` (feedy pro srovnávače).

`src/lib/config.js` bere ceny dopravy, IBAN, ID produktů, adresu workeru a
údaje o prodávajícím přímo z `src/js/config.js` a `src/data/site.json` webu —
wrangler je při nasazení přibalí, takže se web a worker nemůžou rozejít.

## Testy

```bash
npm test          # z kořene repozitáře
```

Testy (`test/*.test.js`) běží ve skutečném runtime Workers (Miniflare)
s lokální D1 databází založenou z `migrations/` — nic se neposílá ven
(bez `RESEND_API_KEY` se e-maily přeskočí). Pokrývají výpočet ceny, sklad,
slevy, dopravu zdarma, kontroly objednávky, přihlášení do adminu, CORS a
zálohu. Běží automaticky na GitHubu u každého pushe.

## Nasazení

Po pushi do `main` nasadí worker GitHub Actions
(`.github/workflows/deploy-worker.yml`): testy → založení bucketu pro zálohy
(jen poprvé) → migrace databáze → `wrangler deploy`. Ručně z počítače:
`npm run worker:deploy` (po `npx wrangler login`).

**Jednorázové nastavení:**

1. Cloudflare dashboard → R2 → zapnout R2 (bezplatný tarif stačí).
2. Cloudflare → My Profile → API Tokens → Create Token → Custom token s
   oprávněními: *Account · Workers Scripts · Edit*, *Account · D1 · Edit*,
   *Account · Workers R2 Storage · Edit*.
3. GitHub → repozitář → Settings → Secrets and variables → Actions → New
   repository secret: `CLOUDFLARE_API_TOKEN` (token z bodu 2) a
   `CLOUDFLARE_ACCOUNT_ID` (`452377670fd13e08b76846017d811e7e`).
4. Actions → „Nasazení workeru“ → Run workflow (první nasazení).

Dokud secrety v GitHubu nejsou, workflow nasazení jen přeskočí s varováním.
**Ruční vkládání kódu v dashboardu (Edit code) už nepoužívej** — worker má
víc souborů a další nasazení z GitHubu by ruční změnu stejně přepsalo.

Proměnné z `[vars]` ve `wrangler.toml` se nasazují s kódem; proměnné
nastavené jen v dashboardu zůstávají (`keep_vars`). Secrety se nastavují
v dashboardu (Settings → Variables and Secrets) nebo `npx wrangler secret put
NAZEV --config worker/wrangler.toml`:

- `RESEND_API_KEY`, `ADMIN_PASSWORD`
- volitelně `CF_API_TOKEN` (PDF faktur a obchodních podmínek — bez něj se
  posílají jako HTML příloha)
- volitelně `PPL_CLIENT_ID`, `PPL_CLIENT_SECRET` — jen pro zásilky přes PPL
  API, které jsou teď vypnuté (viz níže)

## Databáze a migrace

Struktura databáze je v `migrations/` (`0001_initial.sql` = výchozí stav,
další soubory = změny). Změna struktury = **nový soubor** `000N_popis.sql`,
existující se neupravují. Nasazení je aplikuje samo (`wrangler d1 migrations
apply`); které už proběhly, si D1 pamatuje v tabulce `d1_migrations`.

`0002_unique_order_numbers.sql` přidává unikátní index na číslo objednávky a
variabilní symbol. Kdyby v ostré databázi už nějaký duplikát byl, migrace
selže (nic se nezmění) — dotaz na jeho nalezení je v souboru.

## Zálohy

- **D1 Time Travel** — obnova databáze do libovolného okamžiku za posledních
  30 dní: `npx wrangler d1 time-travel restore lufactory-orders --timestamp=…
  --config worker/wrangler.toml`.
- **Týdenní export do R2** — každé pondělí ráno (`[triggers]` ve
  `wrangler.toml`) uloží worker všechny tabulky jako JSON do bucketu
  `lufactory-backups` (`d1/lufactory-orders-RRRR-MM-DD.json`), starší než
  90 dní maže. Stáhnout jde v dashboardu R2.

## Hlášení chyb

Chyby workeru jsou v dashboardu (Workers & Pages → lufactory-api → Logs).
Vážné chyby — pád požadavku, neodeslané potvrzení objednávky, neodeslaný
kontaktní formulář nebo odstoupení, neúspěšná záloha — přijdou navíc e-mailem
na `SHOP_NOTIFICATION_EMAIL`, stejná chyba nejvýš jednou za hodinu.

## Propojení s webem

`API_BASE` v `src/js/config.js` musí ukazovat na URL tohohle workeru. API
odpovídá jen vlastnímu webu (CORS): `www.lufactory.cz`, náhledy
`*.lufactory.pages.dev` a `localhost`.

## Bezpečnost administrace

- Přihlášení: heslo (`ADMIN_PASSWORD`) + jednorázový kód e-mailem, token
  platí 30 dní. **Po změně `ADMIN_PASSWORD` přestanou všechna dřívější
  přihlášení platit** (u přihlášení je uložený otisk hesla, migrace 0003).
- Fotky produktů: jen JPEG, PNG, WebP, GIF a AVIF do 8 MB; servírují se
  s `nosniff` a `sandbox`, takže ani podvržený soubor nemůže spustit skript.
- Slevové kódy: procenta 1–100, pevná sleva kladná; ověřování kódu v košíku
  má limit 30 pokusů za hodinu na IP adresu.

## Ochrana veřejných formulářů

Objednávky, kontakt, odstoupení od smlouvy, upozornění na naskladnění a
recenze mají limit požadavků na IP adresu (`RATE_LIMITS` v `src/lib/guard.js`,
např. 10 objednávek / 5 dotazů za hodinu). Počítadla jsou v tabulce
**`rate_limits`**.

Formuláře na webu posílají skryté pole `hp` (past na roboty): vyplněné =
požadavek se zahodí (objednávka dostane chybu, ostatní formuláře tichý
úspěch). Worker dál ověřuje formát e-mailu, délku polí, způsob platby
(`transfer`/`cash`, hotově jen u osobního odběru) a u výdejních míst vyplněnou
pobočku (u PPL i kód z widgetu).

Sklad se odečítá podmíněně ještě před uložením objednávky — dvě souběžné
objednávky tak nemůžou prodat tentýž poslední kus.

## Databáze (`lufactory-orders`)

- **`products`** — `product_id`, `title`, `price`, `stock_qty`, `description`
  (celý popis na stránce produktu), `teaser` (jedna věta na kartičce v
  přehledu), `image_url` (hlavní fotka), `gallery_urls` (JSON pole dalších
  fotek)
- **`discount_codes`** — `code`, `type` (`percent`/`fixed`), `value`, `active`
- **`shipping_settings`** — jeden řádek (`id = 1`) s `active` a `threshold`:
  doprava zdarma nad danou částkou, nastavuje se v adminu (záložka
  "Slevové kódy")
- **`orders`** — objednávky včetně fakturační adresy a `variable_symbol`;
  `pickup_point_id` je kód vybrané výdejny (Zásilkovna i PPL), na rozdíl od
  `delivery_detail`, což je jen text adresy pro zobrazení
- **`order_items`** — položky jednotlivých objednávek
- **`withdrawal_requests`** — oznámení o odstoupení od smlouvy z formuláře na
  `obchodni-podminky.html` (jméno, e-mail, adresa, zboží, volitelně číslo
  objednávky a datum obdržení) — ukládá se vždy, i kdyby e-mail selhal
- **`reviews`** — hodnocení produktů (`product_id`, `order_id`, jméno,
  `rating` 1–5, `comment`, `status` — `pending`/`approved`/`hidden`)
- `orders.review_token` a `orders.review_submitted_at` — jednorázový token
  pro odkaz na `recenze.html`, vygeneruje se při nastavení stavu objednávky
  na "Vyřízeno" a pošle se zákazníkovi e-mailem
- **`stock_notifications`** — e-maily lidí, kteří chtějí vědět, až bude
  vyprodaný produkt zase skladem (`product_id`, `email`, `notified`) — pošle
  se automaticky, jakmile se v adminu zvýší sklad z 0 na víc
- **`login_attempts`** — ochrana přihlášení do adminu proti zkoušení hesel
  dokola (`ip`, `attempt_count`, `window_start`): po 8 špatných pokusech z
  jedné IP během 15 minut worker přihlášení dočasně odmítne, i se správným
  heslem
- **`login_codes`** — jednorázové 6místné kódy pro druhý krok přihlášení
  (`login_id`, `code`, `expires_at`, `attempts`), posílají se e-mailem na
  `SHOP_NOTIFICATION_EMAIL`, platí 10 minut, max 5 pokusů o zadání
- **`admin_sessions`** — vydané přihlašovací tokeny (`token`, `expires_at`),
  platí 30 dní od přihlášení nebo dokud se admin sám neodhlásí

U 6 původních ručně napsaných produktů (houbičky, peeling, celá lufa) zůstává
zdroj pravdy pro vzhled/text jejich **vlastní stránky** v HTML
(`produkty/*.html`) — databáze u nich slouží hlavně pro cenu/sklad/slevy a pro
zobrazení v adminu. Nové produkty přidané přes `/admin.html` žijí čistě v
databázi a dostávají generickou stránku `produkty/produkt.html?id=...`.

## Správa přes `/admin.html`

Veškerá běžná správa (ceny, sklad, fotky, popisky, slevové kódy, stav
objednávek, faktury, export do CSV) se dělá přes `/admin.html`, ne přes ruční
SQL příkazy. Přihlašovací heslo je secret `ADMIN_PASSWORD` — po jeho zadání
worker pošle na `SHOP_NOTIFICATION_EMAIL` jednorázový kód, teprve po jeho
zadání se vydá přihlašovací token platný 30 dní.

Přímý SQL zásah do databáze (např. hromadná úprava) jde udělat přes Cloudflare
dashboard → D1 → `lufactory-orders` → Console, nebo `wrangler d1 execute`,
pokud máš wrangler funkční lokálně.

## Nízký sklad a faktury

Když po objednávce klesne sklad produktu na 2 ks nebo míň, přijde e-mail na
`SHOP_NOTIFICATION_EMAIL`. Nastavením stavu objednávky na "Odesláno" v adminu
se zákazníkovi automaticky pošle faktura (PDF, pokud je nastavený
`CF_API_TOKEN`, jinak HTML příloha).

## PPL — ruční odeslání (API vypnuté)

Zásilky přes PPL API (firemní smlouva → faktura od PPL) jsou vypnuté
konstantou `PPL_API_ENABLED = false` ve `worker/src/lib/config.js`. Balíky se
posílají ručně jako soukromá osoba (výdejna PPL / ppl.cz). Zákazník si v
košíku dál vybírá výdejnu nebo box na mapě; v adminu je u objednávky
„PPL – výdejní místo“ název, adresa a **kód** (KM…) s tlačítkem
**Kopírovat** pro zadání při odeslání. Tlačítko „Vytvořit zásilku PPL“ se
nezobrazuje a automatické vytvoření při „Zaplaceno“ neproběhne.

Zapnutí zpět: `PPL_API_ENABLED = true` a nastavené secrety `PPL_CLIENT_*`.
Dál popsané chování platí jen pro zapnuté API.

## PPL — automatický štítek

Když se objednávka s dopravou PPL ("doručení na adresu" nebo "výdejní místo")
nastaví v adminu na "Zaplaceno", worker sám vytvoří zásilku přes PPL myAPI2
(`orders.ppl_shipment_number`) a stáhne štítek (`orders.ppl_label_base64`).
V adminu se u objednávky objeví tlačítko **Vytvořit zásilku PPL** (ruční
spuštění, kdyby se to nestihlo automaticky) a po úspěchu **Štítek PPL**
(stáhne PDF). Neúspěch se ukládá do `orders.ppl_error` a zobrazí se u
objednávky, zásilka se nikdy nevytvoří dvakrát. Váha balíčku je zatím pevná
(`PPL_DEFAULT_WEIGHT_KG` ve `worker/src/lib/config.js`).

U výdejního místa (`ppl-pickup`) zákazník v košíku vybere konkrétní pobočku
přes PPL Access Point Widget (`kliennt.ppl.cz/widgetadmin`, veřejný
`api-key` v `src/pages/kosik.html`) — widget vrátí kód pobočky (`ap.code`),
ten se uloží jako `orders.pickup_point_id` a worker ho při vytváření
zásilky pošle jako `specificDelivery.parcelShopCode`. Typ produktu je pro
výdejní místo jiný než na adresu (`PPL_PARCEL_SHOP_PRODUCT_TYPE` vs.
`PPL_PRODUCT_TYPE` ve `worker/src/lib/config.js`) — PPL podle smlouvy požaduje
konkrétní typ, pokud `PRIV` nesedí, worker to při vytváření zásilky odmítne
a chyba se zobrazí u objednávky v adminu.

## Recenze

Nastavením stavu objednávky na "Vyřízeno" se zákazníkovi pošle e-mail s
odkazem na `/recenze?token=...`, kde může ohodnotit každý koupený
produkt hvězdičkami a napsat komentář. Recenze čekají v adminu (záložka
"Recenze") na schválení, než se zobrazí veřejně na stránce produktu — teprve
schválené se počítají do průměrného hodnocení a do schema.org
`AggregateRating`.
