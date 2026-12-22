// Builds the restaurant preset through a running builder with and without its English version
// (architecture 8.2) and checks the published files:
//   node english-test.mjs <url> <token> <sites dir>
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const [base, token, sites] = process.argv.slice(2);
const auth = { Authorization: `Bearer ${token}` };
const { presets } = await (
  await fetch(`${base}/presets`, { headers: auth })
).json();
const preset = presets.find((item) => item.key === "restaurante");
assert.ok(preset, "restaurante preset");

const menu = {
  title: "Carta",
  categories: [
    {
      name: "Arroces",
      items: [
        { name: "Paella valenciana", price: "17 €", allergens: ["celery"] },
        {
          name: "Arroz negro",
          description: "Con sepia y alioli.",
          price: "18 €",
        },
      ],
    },
  ],
};
const news = {
  posts: [
    {
      slug: "menu-de-otono",
      title: "Nuevo menú de otoño",
      summary: "Arroz de setas y calabaza.",
      body: "Desde este **viernes**.",
      publishedAt: "2026-11-10T09:00:00.000Z",
      updatedAt: "2026-11-10T09:00:00.000Z",
      en: { title: "New autumn menu", body: "From this **Friday**." },
    },
  ],
};
const booking = {
  url: "https://citas.codeqlick.com/es/casa-lola",
  label: "Reservar mesa",
};

async function build(slug, content) {
  const response = await fetch(`${base}/build`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      slug,
      preset: "restaurante",
      domains: [`${slug}.demo.codeqlick.com`],
      content: { ...content, url: `https://${slug}.demo.codeqlick.com` },
    }),
  });
  const result = await response.json();
  assert.equal(result.ok, true, JSON.stringify(result));
  // To the millisecond: two builds in one second must not share a folder.
  assert.match(result.release, /^\d{17}$/);
  return join(sites, slug, "current");
}

const read = (dir, file) => readFileSync(join(dir, file), "utf8");
const has = (text, pattern, what = String(pattern)) =>
  assert.ok(pattern.test(text), `missing ${what}`);
const hasNot = (text, pattern, what = String(pattern)) =>
  assert.ok(!pattern.test(text), `unexpected ${what}`);

// English on: the pages under /en, in English, linked both ways.
const en = await build("ci-english", {
  ...preset.content,
  menu,
  news,
  booking,
  english: true,
  en: {
    hero: {
      title: "Wood-fired paella, the way grandma Lola made it",
      facts: [{}, { label: "of orange wood" }],
    },
    services: { title: "Our menu", items: [{ name: "Valencian paella" }] },
    menu: {
      categories: [
        {
          name: "Rice dishes",
          items: [{}, { description: "With cuttlefish." }],
        },
      ],
    },
    booking: { label: "Book a table" },
  },
});
for (const file of [
  "en.html",
  "en/carta.html",
  "en/noticias.html",
  "en/noticias/menu-de-otono.html",
  "en/noticias/rss.xml",
  "en/aviso-legal.html",
  "en/privacidad.html",
  "en/cookies.html",
]) {
  assert.ok(existsSync(join(en, file)), `${file} is built`);
}
const home = read(en, "en.html");
has(home, /<html lang="en"/);
has(
  home,
  /<link rel="alternate" hreflang="es" href="https:\/\/ci-english\.demo\.codeqlick\.com\/"/,
);
has(
  home,
  /<link rel="alternate" hreflang="en" href="https:\/\/ci-english\.demo\.codeqlick\.com\/en"/,
);
has(
  home,
  /<link rel="alternate" hreflang="x-default" href="https:\/\/ci-english\.demo\.codeqlick\.com\/"/,
);
has(home, /Wood-fired paella, the way grandma Lola made it/);
// An English text left empty shows the Spanish one.
has(home, /Valencian paella/);
has(home, /Arroz negro/);
has(home, /of orange wood/);
has(home, /href="\/en\/carta"/);
has(home, /href="https:\/\/citas\.codeqlick\.com\/en\/casa-lola"/);
has(home, /Book a table/);
has(home, /<a class="lang" href="\/" hreflang="es" lang="es"/);
has(home, /Opening hours/);
const spanishHome = read(en, "index.html");
has(spanishHome, /<html lang="es"/);
has(spanishHome, /<a class="lang" href="\/en" hreflang="en" lang="en"/);
has(
  spanishHome,
  /hreflang="en" href="https:\/\/ci-english\.demo\.codeqlick\.com\/en"/,
);
has(spanishHome, /Paella a leña, como la hacía la abuela Lola/);
const carta = read(en, "en/carta.html");
has(carta, /Rice dishes/);
has(carta, /With cuttlefish\./);
has(carta, /Allergens:/);
has(carta, /Celery/);
const post = read(en, "en/noticias/menu-de-otono.html");
has(post, /New autumn menu/);
has(post, /From this <strong>Friday<\/strong>\./);
has(post, /Arroz de setas y calabaza\./);
has(post, /10 November 2026/);
has(read(en, "en/aviso-legal.html"), /Legal notice/);
has(read(en, "en/noticias/rss.xml"), /<language>en<\/language>/);
const sitemap = read(en, "sitemap-0.xml");
has(sitemap, /<loc>https:\/\/ci-english\.demo\.codeqlick\.com\/en<\/loc>/);
has(sitemap, /xhtml:link rel="alternate" hreflang="en"/);

// English off: the same content builds no English page and links none.
const es = await build("ci-spanish", {
  ...preset.content,
  menu,
  news,
  booking,
});
assert.equal(existsSync(join(es, "en.html")), false);
assert.equal(existsSync(join(es, "en")), false);
for (const file of readdirSync(es).filter((name) => name.endsWith(".html"))) {
  const html = read(es, file);
  hasNot(html, /hreflang/, `${file} has no hreflang`);
  hasNot(html, /href="\/en/, `${file} links no English page`);
  has(html, /<html lang="es"/);
}
hasNot(read(es, "sitemap-0.xml"), /\/en/);

// The editor's draft: English texts are marked for live editing under `en.`.
const draft = await fetch(`${base}/drafts`, {
  method: "POST",
  headers: { ...auth, "Content-Type": "application/json" },
  body: JSON.stringify({
    slug: "ci-english",
    preset: "restaurante",
    base: "/site-draft/ci-english-draft-key-01",
    content: {
      ...preset.content,
      url: "https://ci-english.demo.codeqlick.com",
      english: true,
      en: { hero: { title: "Wood-fired paella" } },
    },
  }),
});
assert.equal((await draft.json()).ok, true);
const draftHome = await (
  await fetch(`${base}/drafts/ci-english/en`, { headers: auth })
).text();
has(draftHome, /data-edit="en\.hero\.title"/);
has(draftHome, /data-edit="en\.hero\.text"/);
const draftSpanish = await (
  await fetch(`${base}/drafts/ci-english/`, { headers: auth })
).text();
has(draftSpanish, /data-edit="hero\.title"/);
await fetch(`${base}/drafts/ci-english`, { method: "DELETE", headers: auth });

// Old content shape: no kind, managed or soldOut builds as it always did.
hasNot(carta, /Agotado|Sold out/, "no sold-out tag");
hasNot(carta, /class="[^"]*sold-out/, "no sold-out item");
has(carta, /If you have any allergy or intolerance/);
const spanishCarta = read(es, "carta.html");
has(spanishCarta, /Ver la carta|Carta/);
hasNot(spanishCarta, /Agotado/);
has(spanishCarta, /Alérgenos:/);
has(spanishCarta, /Si tienes alguna alergia/);

// A menu kept in the Menu app (architecture 4.20): sold-out items, prices formatted by the API,
// an item without English, and nothing editable from the site editor.
const managed = {
  title: "Carta",
  managed: true,
  kind: "MENU",
  note: "Pan y aperitivo, 2,00 €",
  categories: [
    {
      name: "Arroces",
      items: [
        {
          name: "Paella valenciana",
          price: "17,00 €",
          allergens: ["celery"],
          soldOut: true,
        },
        { name: "Arroz negro", description: "Con sepia.", price: "18,00 €" },
        { name: "Fideuà", price: "16,00 €" },
      ],
    },
  ],
};
const managedEn = {
  menu: {
    title: "Menu",
    note: "Bread and starter, €2.00",
    categories: [
      {
        name: "Rice dishes",
        items: [
          { name: "Valencian paella", price: "€17.00" },
          {
            name: "Black rice",
            description: "With cuttlefish.",
            price: "€18.00",
          },
          {},
        ],
      },
    ],
  },
};
const managedSite = await build("ci-managed", {
  ...preset.content,
  menu: managed,
  english: true,
  en: managedEn,
});
const managedEs = read(managedSite, "carta.html");
has(managedEs, /class="[^"]*sold-out/, "sold-out item");
has(managedEs, /Agotado/);
has(managedEs, /Paella valenciana/);
has(managedEs, /Alérgenos:/);
has(managedEs, /Si tienes alguna alergia/);
has(managedEs, /Pan y aperitivo, 2,00 €/);
hasNot(managedEs, /data-edit/, "no data-edit on a managed menu");
hasNot(
  managedEs,
  /Made with Codeqlick|Hecho con Codeqlick/i,
  "no badge on /carta",
);
has(
  managedEs,
  /<link rel="canonical" href="https:\/\/ci-managed\.demo\.codeqlick\.com\/carta"/,
);
const managedEnPage = read(managedSite, "en/carta.html");
has(managedEnPage, /Sold out/);
has(managedEnPage, /Valencian paella/);
has(managedEnPage, /Black rice/);
has(managedEnPage, /€17\.00/);
has(managedEnPage, /Fideuà/, "an item without English keeps the original");
has(managedEnPage, /Bread and starter, €2\.00/);
has(managedEnPage, /Allergens:/);
has(managedEnPage, /If you have any allergy or intolerance/);
has(
  managedEnPage,
  /<link rel="canonical" href="https:\/\/ci-managed\.demo\.codeqlick\.com\/en\/carta"/,
);
has(read(managedSite, "index.html"), /Ver la carta/);
has(read(managedSite, "en.html"), /See the menu/);

// A catalogue: no allergens, no allergy note, "Ver el catálogo" on the teaser.
const catalogue = {
  title: "Productos",
  managed: true,
  kind: "CATALOGUE",
  categories: [
    {
      name: "Velas",
      items: [
        { name: "Vela de soja", price: "12,00 €", allergens: ["milk"] },
        { name: "Vela de cera", price: "9,00 €", soldOut: true },
      ],
    },
  ],
};
const catalogueSite = await build("ci-catalogue", {
  ...preset.content,
  menu: catalogue,
  english: true,
  en: {
    menu: {
      title: "Products",
      categories: [{ name: "Candles", items: [{ name: "Soy candle" }] }],
    },
  },
});
const catalogueEs = read(catalogueSite, "carta.html");
has(catalogueEs, /Vela de soja/);
has(catalogueEs, /Agotado/);
hasNot(catalogueEs, /Alérgenos|Milk|Leche/, "no allergens in a catalogue");
hasNot(catalogueEs, /alergia/, "no allergy note in a catalogue");
const catalogueEn = read(catalogueSite, "en/carta.html");
has(catalogueEn, /Soy candle/);
has(catalogueEn, /Sold out/);
hasNot(
  catalogueEn,
  /Allergens|allergy/,
  "no allergens in an English catalogue",
);
has(read(catalogueSite, "index.html"), /Ver el catálogo/);
has(read(catalogueSite, "en.html"), /See the catalogue/);

// Texts that exist only in English come with the Spanish key as an empty string: the Spanish
// page renders no empty element for them, and /en/carta shows the English.
const onlyEnglish = await build("ci-only-english", {
  ...preset.content,
  menu: {
    title: "Carta",
    managed: true,
    intro: "",
    note: "",
    categories: [
      {
        name: "Arroces",
        items: [
          { name: "Paella", description: "", price: "" },
          { name: "Arroz negro", description: "Con sepia.", price: "18,00 €" },
        ],
      },
    ],
  },
  english: true,
  en: {
    menu: {
      intro: "Only English intro",
      note: "Only English note",
      categories: [
        {
          items: [
            { description: "Only English description", price: "€17.00" },
            {},
          ],
        },
      ],
    },
  },
});
const onlyEs = read(onlyEnglish, "carta.html");
hasNot(onlyEs, /Only English/, "Spanish page shows no English text");
hasNot(onlyEs, /class="lead/, "no empty intro");
hasNot(onlyEs, /class="notes[^>]*>\s*<\/div>/, "notes block is not empty");
hasNot(onlyEs, /<p class="description[^>]*>\s*<\/p>/, "no empty description");
hasNot(onlyEs, /<span class="price[^>]*>\s*<\/span>/, "no empty price");
assert.equal((onlyEs.match(/class="description/g) ?? []).length, 1);
assert.equal((onlyEs.match(/<span class="price/g) ?? []).length, 1);
hasNot(
  onlyEs,
  /<meta (name|property)="(og:)?description" content=""/,
  "no empty meta description",
);
hasNot(onlyEs, /content=""/, "no empty content attribute");
has(
  onlyEs,
  /<meta name="description" content="[^"]+"/,
  "meta description falls back to the site",
);
has(
  onlyEs,
  /<meta property="og:description" content="[^"]+"/,
  "og description falls back",
);
const onlyEn = read(onlyEnglish, "en/carta.html");
has(onlyEn, /<meta name="description" content="Only English intro"/);
has(onlyEn, /<meta property="og:description" content="Only English intro"/);
has(onlyEn, /Only English intro/);
has(onlyEn, /Only English note/);
has(onlyEn, /Only English description/);
has(onlyEn, /€17\.00/);

// A menu that is paused (the API leaves it out): the same site built with and then without it.
await build("ci-paused", {
  ...preset.content,
  menu: managed,
  english: true,
  en: managedEn,
});
assert.ok(existsSync(join(sites, "ci-paused", "current", "carta.html")));
const paused = await build("ci-paused", {
  ...preset.content,
  english: true,
  en: managedEn,
});
assert.equal(existsSync(join(paused, "carta.html")), false);
assert.equal(existsSync(join(paused, "en", "carta.html")), false);
hasNot(read(paused, "index.html"), /id="carta"/, "no teaser");
hasNot(read(paused, "index.html"), /href="\/carta"/, "no link to /carta");
hasNot(
  read(paused, "en.html"),
  /href="\/en\/carta"/,
  "no English link to /carta",
);
hasNot(read(paused, "sitemap-0.xml"), /carta/, "not in the sitemap");

// A managed menu's draft preview marks nothing for live editing; a plain one still does.
async function draftCarta(slug, menuContent) {
  const response = await fetch(`${base}/drafts`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      slug,
      preset: "restaurante",
      base: `/site-draft/${slug}-draft-key-01`,
      content: {
        ...preset.content,
        url: `https://${slug}.demo.codeqlick.com`,
        menu: menuContent,
      },
    }),
  });
  assert.equal((await response.json()).ok, true);
  const html = await (
    await fetch(`${base}/drafts/${slug}/carta`, { headers: auth })
  ).text();
  await fetch(`${base}/drafts/${slug}`, { method: "DELETE", headers: auth });
  return html;
}
hasNot(
  await draftCarta("ci-managed-draft", managed),
  /data-edit="(en\.)?menu\./,
  "managed draft: no data-edit on the menu",
);
has(await draftCarta("ci-plain-draft", menu), /data-edit="menu\.title"/);
console.log("english ok");
