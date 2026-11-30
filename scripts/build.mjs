// Sestaví web ze src/ do dist/: vloží sdílené bloky (partials), vygeneruje
// stránky produktů a karty z src/data/products.json, sitemapu a zkopíruje
// statické soubory. Spuštění: npm run build
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { createSchemas } from './schema.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');
const site = JSON.parse(read('data/site.json'));
const SITE_URL = site.url;
const products = JSON.parse(read('data/products.json'));
const productsById = Object.fromEntries(products.map((p) => [p.id, p]));

function productUrl(p) {
  return `/produkty/${p.id}`;
}

const schemas = createSchemas(site, productUrl);

function productById(id) {
  const p = productsById[id];
  if (!p) throw new Error(`Neznámý produkt: ${id}`);
  return p;
}

// {{name}} a {{a.b}} — hodnoty z dat jsou HTML (důvěryhodný obsah z repozitáře).
function fill(template, vars) {
  return template.replace(/\{\{([\w.]+)\}\}/g, (m, key) => {
    const value = key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), vars);
    if (value === undefined) throw new Error(`Chybí hodnota pro ${m}`);
    return String(value);
  });
}

// Řádek začínající {{#flag}} zůstane jen tehdy, když je flag zapnutý.
function applyLineFlags(text, flags) {
  return text.replace(/^\{\{#(\w+)\}\}(.*\n?)/gm, (m, flag, rest) => (flags[flag] ? rest : ''));
}

function indent(text, prefix) {
  return text.split('\n').map((line) => (line ? prefix + line : line)).join('\n');
}

function partial(name, flags = {}) {
  const raw = read(`partials/${name}.html`).replace(/\n$/, '');
  return applyLineFlags(raw, flags).replaceAll('{{navBase}}', flags.home ? '' : '/');
}

function card(id, featured) {
  const p = productById(id);
  return fill(partial('product-card'), {
    ...p,
    url: productUrl(p),
    cardTitle: p.card.title || p.h1,
    featuredClass: featured ? ' product-card--featured' : ''
  });
}

// Údaje o výrobci u každého produktu — nařízení EU o obecné bezpečnosti
// výrobků (GPSR) je vyžaduje i u nabídky na internetu.
function manufacturer() {
  const s = site.seller;
  return `<p class="product-manufacturer"><strong>Výrobce:</strong> ${s.name}, ${s.streetAddress}, ${s.postalCode} ${s.addressLocality}, <a href="mailto:${site.email}">${site.email}</a>. Přírodní výrobek z lufy; mezi použitími nechte houbičku proschnout.</p>`;
}

const DIRECTIVE = /^( *)<!-- @(\w[\w-]*) ?(.*?) -->$/gm;

// Direktivy na samostatném řádku; odsazení direktivy se přenese na vložený blok.
// FAQ schema se skládá z hotové stránky, proto až ve druhém průchodu.
function render(html) {
  const firstPass = html.replace(DIRECTIVE, (m, pad, directive, args) => {
    const [name, ...rest] = args.split(/\s+/).filter(Boolean);
    let out;
    if (directive === 'include') {
      out = partial(name, Object.fromEntries(rest.map((f) => [f, true])));
    } else if (directive === 'inline-css') {
      out = `<style>\n${read(`css/${name}`).trim()}\n</style>`;
    } else if (directive === 'manufacturer') {
      out = manufacturer();
    } else if (directive === 'card') {
      out = card(name, rest.includes('featured'));
    } else if (directive === 'schema' && name === 'faq') {
      return m;
    } else if (directive === 'schema') {
      out = schemaBlock(name, rest[0]);
    } else {
      throw new Error(`Neznámá direktiva: ${m}`);
    }
    return indent(out, pad);
  });
  return firstPass.replace(DIRECTIVE, (m, pad) => indent(schemas.faq(firstPass), pad));
}

function schemaBlock(name, id) {
  if (name === 'organization') return schemas.organization();
  if (name === 'product-list') return schemas.productList(products);
  if (name === 'product') return schemas.product(productById(id));
  if (name === 'breadcrumbs') return schemas.breadcrumbs(productById(id));
  throw new Error(`Neznámé schema: ${name}`);
}

function renderProductPage(p) {
  const html = fill(read('templates/product.html'), {
    ...p,
    absUrl: SITE_URL + productUrl(p),
    absImage: SITE_URL + p.image,
    descriptionParagraphs: indent(p.description.join('\n'), '          '),
    galleryImages: indent(p.gallery.map((g) =>
      `<img src="${g.src}"${g.full ? ` data-full="${g.full}"` : ''} alt="${g.alt}" width="${g.width}" height="${g.height}" loading="lazy">`
    ).join('\n'), '        '),
    relatedCards: p.related.map((id) => `        <!-- @card ${id} -->`).join('\n\n')
  });
  return render(html);
}

// Datum posledního commitu, který změnil dané zdrojové soubory (pro
// <lastmod> v sitemapě). Bez gitu (nebo mimo repozitář) se lastmod vynechá.
function lastCommitDate(files) {
  try {
    return execFileSync('git', ['log', '-1', '--format=%cs', '--', ...files], { cwd: ROOT, encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}

// Indexovatelné stránky v pořadí, v jakém mají být v sitemapě, se soubory,
// ze kterých vznikají.
function sitemap() {
  const pages = [
    ['/', ['src/pages/index.html', 'src/data/products.json']],
    ['/produkty', ['src/pages/produkty.html', 'src/data/products.json']],
    ...products.map((p) => [productUrl(p), ['src/templates/product.html', 'src/data/products.json']]),
    ['/obchodni-podminky', ['src/pages/obchodni-podminky.html']],
    ['/ochrana-osobnich-udaju', ['src/pages/ochrana-osobnich-udaju.html']]
  ];
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + pages.map(([u, files]) => {
      const lastmod = lastCommitDate(files);
      return `  <url>\n    <loc>${SITE_URL}${u}</loc>\n${lastmod ? `    <lastmod>${lastmod}</lastmod>\n` : ''}  </url>\n`;
    }).join('')
    + '</urlset>\n';
}

// Samostatná verze obchodních podmínek bez menu, skriptů a formuláře —
// worker ji přikládá k potvrzení objednávky (§ 1824 OZ: smlouva včetně
// podmínek v textové podobě). Obsah je mezi značkami <!-- dokument:… -->.
function termsDocument(pageHtml) {
  const body = (pageHtml.match(/<!-- dokument:zacatek -->\n([\s\S]*?)\n *<!-- dokument:konec -->/) || [])[1];
  if (!body) throw new Error('obchodni-podminky.html: chybí značky dokument:zacatek / dokument:konec');
  const content = body
    .replace(/ *<!-- dokument:vynechat -->[\s\S]*?<!-- dokument:vynechat-konec -->\n/g, '')
    .replace(/href="\//g, `href="${SITE_URL}/`);
  return `<!DOCTYPE html>
<html lang="cs">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex">
<title>Obchodní podmínky lufactory.cz</title>
<style>
body { max-width: 760px; margin: 32px auto; padding: 0 16px; font: 15px/1.6 Georgia, 'Times New Roman', serif; color: #2e2419; }
h1 { font-size: 26px; } h2 { font-size: 18px; margin-top: 28px; } a { color: #81665b; }
</style>
</head>
<body>
<h1>Obchodní podmínky</h1>
${content}
<h2>Vzorový formulář pro odstoupení od smlouvy</h2>
<p><em>(vyplňte tento formulář a pošlete jej zpět pouze v případě, že chcete odstoupit od smlouvy; odstoupit lze i online na <a href="${SITE_URL}/obchodni-podminky#odstoupeni-od-smlouvy">${SITE_URL.replace('https://', '')}/obchodni-podminky</a>)</em></p>
<p>Adresát: ${site.seller.name}, ${site.seller.streetAddress}, ${site.seller.postalCode} ${site.seller.addressLocality}, ${site.email}</p>
<p>Oznamuji, že tímto odstupuji od smlouvy o nákupu tohoto zboží: …………………………………</p>
<p>Datum objednání / datum obdržení: …………………………………</p>
<p>Číslo objednávky: …………………………………</p>
<p>Jméno a příjmení spotřebitele: …………………………………</p>
<p>Adresa spotřebitele: …………………………………</p>
<p>Podpis spotřebitele (pouze pokud je tento formulář zasílán v listinné podobě): …………………………………</p>
<p>Datum: …………………………………</p>
</body>
</html>
`;
}

function write(rel, content) {
  const target = path.join(DIST, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : [full];
  });
}

fs.rmSync(DIST, { recursive: true, force: true });
fs.cpSync(path.join(SRC, 'public'), DIST, { recursive: true });

// JavaScript (moduly → jeden soubor) a samostatné CSS adminu. Názvy souborů
// nesou hash obsahu (site-AB12CD34.js), takže se dají cachovat natrvalo a po
// změně si prohlížeč stáhne novou verzi; odkazy v HTML se přepíšou níže.
const assetMap = {};
async function bundle(entryPoints, outdir, extra = {}) {
  const result = await esbuild.build({
    bundle: true, minify: true, target: 'es2018', logLevel: 'warning', absWorkingDir: ROOT,
    entryPoints, outdir: path.join(DIST, outdir), entryNames: '[name]-[hash]', metafile: true, ...extra
  });
  for (const [file, info] of Object.entries(result.metafile.outputs)) {
    if (!info.entryPoint) continue;
    const name = path.basename(info.entryPoint).replace('index.js', 'admin.js').replace(/\.cjs$/, '.js');
    assetMap[`/${outdir}/${name}`] = '/' + path.relative(DIST, path.join(ROOT, file));
  }
}
await bundle({ site: 'src/js/site.js', admin: 'src/js/admin/index.js' }, 'assets/js', { format: 'iife' });
// Knihovna třetí strany s globální funkcí qrcode() — jen minifikace. Je .cjs,
// aby ji worker (QR platba v e-mailu) mohl importovat jako CommonJS.
await bundle(['src/js/vendor/qrcode.cjs'], 'assets/js', { bundle: false });
await bundle(['src/css/admin.css'], 'assets/css');

function withHashedAssets(html) {
  return html.replace(/(src|href)="(\/assets\/(?:js|css)\/[\w.-]+)"/g, (m, attr, url) => {
    if (!assetMap[url]) throw new Error(`Neznámý soubor ${url} — chybí v buildu?`);
    return `${attr}="${assetMap[url]}"`;
  });
}

const pagesDir = path.join(SRC, 'pages');
for (const file of walk(pagesDir)) {
  write(path.relative(pagesDir, file), withHashedAssets(render(fs.readFileSync(file, 'utf8'))));
}
for (const p of products) {
  write(`produkty/${p.id}.html`, withHashedAssets(renderProductPage(p)));
}
write('sitemap.xml', sitemap());
write('dokumenty/obchodni-podminky.html', termsDocument(read('pages/obchodni-podminky.html')));

console.log(`dist/ sestaveno: ${walk(DIST).length} souborů`);
