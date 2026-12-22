// Builds the first preset through a running builder:
//   node smoke-test.mjs <url> <token> <uploads dir> <sites dir> <drafts dir>
import { existsSync } from 'node:fs';
import { mkdir, readdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const [base, token, uploads, sites, drafts] = process.argv.slice(2);
const auth = { Authorization: `Bearer ${token}` };
const { presets } = await (await fetch(`${base}/presets`, { headers: auth })).json();
const content = { ...presets[0].content, url: 'https://ci-demo.demo.codeqlick.com' };
const response = await fetch(`${base}/build`, {
  method: 'POST',
  headers: { ...auth, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    slug: 'ci-demo',
    preset: presets[0].key,
    domains: ['ci-demo.demo.codeqlick.com'],
    content,
  }),
});
const result = await response.json();
console.log(response.status, result);
if (!result.ok) process.exit(1);

// A menu of the Menu app (architecture 4.20) builds /carta with its sold-out tag.
const menuContent = {
  ...content,
  menu: {
    title: 'Carta',
    managed: true,
    kind: 'MENU',
    categories: [{ name: 'Platos', items: [{ name: 'Paella', price: '17,00 €', soldOut: true }] }],
  },
};
const withMenu = await fetch(`${base}/build`, {
  method: 'POST',
  headers: { ...auth, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    slug: 'ci-demo-menu',
    preset: presets[0].key,
    domains: ['ci-demo-menu.demo.codeqlick.com'],
    content: { ...menuContent, url: 'https://ci-demo-menu.demo.codeqlick.com' },
  }),
});
const menuResult = await withMenu.json();
console.log(withMenu.status, menuResult);
if (!menuResult.ok) process.exit(1);

// A menu item's photo (architecture 4.20, 3a) is copied from the Menu app's folder in the uploads
// and shown on /carta as a thumbnail that links to it. A 64x48 WebP stands in for it.
const menuId = '11111111-1111-4111-8111-111111111111';
const photo = '22222222-2222-4222-8222-222222222222.webp';
await mkdir(join(uploads, 'menus', menuId), { recursive: true });
await writeFile(
  join(uploads, 'menus', menuId, photo),
  Buffer.from(
    'UklGRkoAAABXRUJQVlA4ID4AAACQAwCdASpAADAAPm02mEkkIyKhIqgAgA2JZwB2AAAqNMY4fBmAAP7uCmf8jIbdHP//tof/rQ//Wh/0oAAAAA==',
    'base64',
  ),
);
const withPhoto = (file) => ({
  ...menuContent,
  menu: {
    ...menuContent.menu,
    categories: [{ name: 'Platos', items: [{ name: 'Paella', photo: { file, alt: 'Paella' } }] }],
  },
});
const draftPhoto = (file) =>
  fetch(`${base}/drafts`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      slug: 'ci-demo-photo',
      preset: presets[0].key,
      content: withPhoto(file),
      base: '/site-draft/ci-demo-photo-key-001',
    }),
  });

// Anything that is not exactly `menu-photos/<menuId>/<file>` of an existing photo fails the build.
for (const file of [
  `menu-photos/${menuId}/../${menuId}/${photo}`,
  `menu-photos/../menus/${menuId}/${photo}`,
  `menu-photos/${menuId}/..%2F${photo}`,
  `menu-photos/${menuId}/33333333-3333-4333-8333-333333333333.webp`,
]) {
  const refused = await draftPhoto(file);
  if (refused.status !== 422) {
    console.error('A photo that should be refused was not', file, refused.status);
    process.exit(1);
  }
}

const photographed = await (await draftPhoto(`menu-photos/${menuId}/${photo}`)).json();
console.log(photographed);
if (!photographed.ok) process.exit(1);
const carta = await (await fetch(`${base}/drafts/ci-demo-photo/carta`, { headers: auth })).text();
const source =
  /<img src="\/site-draft\/ci-demo-photo-key-001\/(_astro\/[^"]+\.webp)" alt="Paella"/.exec(
    carta,
  )?.[1];
if (!source || !carta.includes(`href="/site-draft/ci-demo-photo-key-001/${source}"`)) {
  console.error('The photo is not on /carta as expected');
  process.exit(1);
}
const served = await fetch(`${base}/drafts/ci-demo-photo/${source}`, { headers: auth });
if (!served.ok || served.headers.get('content-type') !== 'image/webp') {
  console.error('The photo was not copied into the build', served.status);
  process.exit(1);
}
await fetch(`${base}/drafts/ci-demo-photo`, { method: 'DELETE', headers: auth });
console.log('menu photo ok');

// Old releases are kept, except by a site that has shown menu photos.
const releasesOf = async (slug, contents) => {
  for (const next of contents) {
    const published = await fetch(`${base}/build`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug,
        preset: presets[0].key,
        domains: [`${slug}.demo.codeqlick.com`],
        content: next,
      }),
    });
    if (!published.ok) {
      console.error('Build failed', await published.text());
      process.exit(1);
    }
    // Releases are named by the second.
    await new Promise((resolve) => setTimeout(resolve, 1100));
  }
  return (await readdir(join(sites, slug, 'releases'))).length;
};
const photoless = withPhoto(undefined);
delete photoless.menu.categories[0].items[0].photo;
const photoed = withPhoto(`menu-photos/${menuId}/${photo}`);
for (const [slug, contents, expected] of [
  ['ci-releases', [photoless, photoless], 2],
  ['ci-releases', [photoed], 1],
  ['ci-releases', [photoless], 1],
]) {
  const count = await releasesOf(slug, contents);
  if (count !== expected) {
    console.error(`${slug} kept ${count} releases, not ${expected}`);
    process.exit(1);
  }
}
console.log('releases ok');

// A draft's preview: built under its base path and served by the builder.
const draft = await fetch(`${base}/drafts`, {
  method: 'POST',
  headers: { ...auth, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    slug: 'ci-demo',
    preset: presets[0].key,
    content,
    base: '/site-draft/ci-demo-draft-key-0001',
  }),
});
const drafted = await draft.json();
console.log(draft.status, drafted);
if (!drafted.ok) process.exit(1);
const page = await fetch(`${base}/drafts/ci-demo/`, { headers: auth });
const html = await page.text();
if (
  !page.ok ||
  !html.includes('data-edit="hero.title"') ||
  !html.includes('/site-draft/ci-demo-draft-key-0001/_astro/')
) {
  console.error('Draft preview not served as expected', page.status);
  process.exit(1);
}
const outside = await fetch(`${base}/drafts/ci-demo/..%2F..%2Fpackage.json`, { headers: auth });
if (outside.status !== 404) process.exit(1);
// A preview past its time is gone: it holds copies of the site's photos.
const past = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
await utimes(join(drafts, 'ci-demo'), past, past);
const late = await fetch(`${base}/drafts/ci-demo/`, { headers: auth });
if (late.status !== 404 || existsSync(join(drafts, 'ci-demo'))) {
  console.error('An old draft preview was still there', late.status);
  process.exit(1);
}
await fetch(`${base}/drafts/ci-demo`, { method: 'DELETE', headers: auth });
console.log('draft ok');
