import { expect, test } from '@playwright/test';
import { adminHeaders, API_URL, apiLogin, asAdmin, runTag, signIn } from './helpers';
import { testPng } from './images';

/*
 * Menu on its own host (menu.localhost): the owner signs in and creates a menu with an item and
 * its allergens, edits the item, adds its photo, a logo, an accent colour and opening hours,
 * downloads the QR as a PNG and marks the item sold out; a visitor opens the short link, sees the page (allergens in words, the price for the
 * language), sends a report and meets the neutral 404 of a link that doesn't exist.
 */
/** The box every new menu needs (decision 149): its label, the same for owners asked on a save. */
const TERMS = 'Acepto las condiciones de Menu';

function menuUrl(baseURL: string | undefined): string {
  const url = new URL(baseURL ?? 'http://localhost:3001');
  url.hostname = `menu.${url.hostname}`;
  return url.origin;
}

test('an owner publishes a menu and a visitor reads it, reports it and meets the 404', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const tag = runTag();
  const base = menuUrl(baseURL);
  const owner = { email: `e2e-menu-${tag}@codeqlick.test`, password: `menu-pass-${tag}-0` };
  const created = await request.post(`${API_URL}/admin/users`, {
    headers: adminHeaders(),
    data: { ...owner, name: `Eva ${tag}`, role: 'CLIENT', locale: 'es' },
  });
  expect(created.ok()).toBeTruthy();
  const ownerId = ((await created.json()) as { id: string }).id;
  const slug = `bar-${tag}`;

  const ownerContext = await browser.newContext({ baseURL: base });
  const visitorContext = await browser.newContext({ baseURL: base });
  // Whatever the visitor's pages break of the Content Security Policy (a production build sends
  // one; `csp.spec.ts` has no published menu to open).
  const violations: string[] = [];
  await visitorContext.exposeFunction('reportCspViolation', (text: string) =>
    violations.push(text),
  );
  await visitorContext.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      (window as unknown as { reportCspViolation: (text: string) => void }).reportCspViolation(
        `${event.effectiveDirective} ${event.blockedURI} (${event.disposition})`,
      );
    });
  });
  try {
    const host = await ownerContext.newPage();
    await signIn(host, owner, '/es/menu');
    await expect(host).toHaveURL(`${base}/es`);

    // Signed in with no menu yet: one "Nueva carta" (the empty state's).
    await expect(host.getByRole('link', { name: 'Nueva carta' })).toHaveCount(1);
    await host.getByRole('link', { name: 'Nueva carta' }).click();
    await expect(host).toHaveURL(`${base}/es/editar/nueva`);

    // The link is suggested from the name; the content is written next to its live preview.
    await host.getByLabel('Nombre del negocio').fill(`Bar ${tag}`);
    await expect(host.getByLabel('Enlace de la página')).toHaveValue(slug);
    await host.getByLabel('Nombre de la categoría').fill('Entrantes');
    await host.getByLabel('Nombre', { exact: true }).fill('Croquetas');
    await host.getByLabel('Precio').fill('8,50');
    await host.getByText('Alérgenos (0)').click();
    await host.getByLabel('Gluten').check();
    await expect(host.getByText('Alérgenos (1)')).toBeVisible();
    await expect(host.getByText('Contiene: gluten')).toBeVisible();
    // Without accepting the terms of Menu nothing is created, and nothing typed is lost.
    await host.getByRole('button', { name: 'Crear la carta' }).click();
    await expect(
      host.getByText('Acepta las condiciones de Menu para crear tu carta.'),
    ).toBeVisible();
    await expect(host.getByLabel(TERMS)).toBeFocused();
    await expect(host).toHaveURL(`${base}/es/editar/nueva`);
    await expect(host.getByLabel('Nombre del negocio')).toHaveValue(`Bar ${tag}`);
    await expect(host.getByLabel('Precio')).toHaveValue('8,50');
    // The link opens the website's terms (in the website's language) in a new tab; the legal
    // pages exist only where the owner is set, so the link may be missing in a bare setup.
    const terms = host.getByRole('link', { name: /condiciones de Menu/ });
    if ((await terms.count()) > 0) {
      await expect(terms).toHaveAttribute('target', '_blank');
      await expect(terms).toHaveAttribute(
        'href',
        /^https?:\/\/.+\/es\/terms#menu-cartas-y-catalogos$/,
      );
    }
    await host.getByLabel(TERMS).check();
    await host.getByRole('button', { name: 'Crear la carta' }).click();
    await expect(host).toHaveURL(/\/es\/editar\/[^/]+\?created=1$/);
    await expect(host.getByText('Tu carta ya está en línea')).toBeVisible();
    // Creating redirects: the editor must not report it as a failed save.
    await expect(host.getByText('No hemos podido guardar')).toHaveCount(0);
    await expect(host.getByRole('alert').filter({ hasText: /No hemos podido/ })).toHaveCount(0);
    // A menu created with the terms accepted never asks again.
    await expect(host.getByLabel(TERMS)).toHaveCount(0);

    // Editing an item: the preview follows what is typed; saving says so.
    await host.getByLabel('Nombre', { exact: true }).fill('Croquetas caseras');
    await expect(host.getByText('Croquetas caseras').first()).toBeVisible();
    // A setting (the title) and the content change in one save.
    await host.getByLabel('Título de la página').fill(`Carta de ${tag}`);
    await host.getByRole('button', { name: 'Guardar' }).click();
    await expect(host.getByText('Guardado. La página está al día.')).toBeVisible();
    const menuId = host.url().match(/\/editar\/([^/?]+)/)?.[1];
    expect(menuId).toBeTruthy();

    // A photo for the item: sent as soon as it is picked, published by "Guardar".
    await expect(host.getByText('0 de 20 fotos')).toBeVisible();
    await host.getByLabel('Añadir foto — Croquetas caseras').setInputFiles({
      name: 'croquetas.png',
      mimeType: 'image/png',
      buffer: testPng(1),
    });
    await expect(host.getByText('Foto añadida. Guarda para publicarla.')).toBeVisible();
    await expect(host.getByRole('img', { name: 'Foto de Croquetas caseras' })).toBeVisible();
    await expect(host.getByText('1 de 20 fotos')).toBeVisible();

    // A logo and an accent colour, published by the same "Guardar".
    await host.getByLabel('Añadir logotipo').setInputFiles({
      name: 'logo.png',
      mimeType: 'image/png',
      buffer: testPng(2, 600, 200),
    });
    await expect(host.getByText('Logotipo añadido. Guarda para publicarlo.')).toBeVisible();
    await host.getByLabel('Color de acento (#rrggbb)').fill('#0a6b4f');
    await expect(host.getByText(/Contraste con el blanco/)).toBeVisible();
    // Weekly hours, one of them past midnight.
    for (const day of ['Lunes', 'Martes']) {
      await host.getByLabel(day, { exact: true }).fill('13:00-16:00, 20:00-23:30');
    }
    await host.getByLabel('Sábado', { exact: true }).fill('20:00-02:00');
    await host.getByRole('button', { name: 'Guardar' }).click();
    await expect(host.getByText('Guardado. La página está al día.')).toBeVisible();

    // The QR as an image, through the website.
    const png = await host.evaluate(async (url) => {
      const response = await fetch(url);
      return [response.status, response.headers.get('content-type')];
    }, `/es/menu/qr/${menuId}?format=png&download=1`);
    expect(png).toEqual([200, 'image/png']);

    // A visitor opens the short link (what the QR carries): the menu's language, the price in
    // the menu's currency, the allergens in words and the allergen note.
    const visitor = await visitorContext.newPage();
    await visitor.goto(`/${slug}`);
    await expect(visitor).toHaveURL(`${base}/es/${slug}`);
    await expect(visitor.getByRole('heading', { level: 1, name: `Bar ${tag}` })).toBeVisible();
    await expect(visitor.getByText('Croquetas caseras')).toBeVisible();
    await expect(visitor.getByText(`Carta de ${tag}`, { exact: true })).toBeVisible();
    await expect(visitor.getByText('8,50', { exact: false })).toBeVisible();
    await expect(visitor.getByText('Contiene: gluten')).toBeVisible();
    await expect(
      visitor.getByText('Si tienes alguna alergia o intolerancia, pregúntanos.'),
    ).toBeVisible();
    await expect(visitor.getByRole('link', { name: 'Hecho con Codeqlick' })).toBeVisible();
    // The photo: served by the menu host, inside a link to it, and it really loads.
    const photo = visitor.getByRole('img', { name: 'Croquetas caseras' });
    await expect(photo).toHaveAttribute('src', new RegExp(`^/menu-photo/${menuId}/[^/]+\\.webp$`));
    await expect(visitor.getByRole('link', { name: 'Croquetas caseras' })).toHaveAttribute(
      'href',
      (await photo.getAttribute('src')) ?? '',
    );
    await photo.scrollIntoViewIfNeeded();
    await expect
      .poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);

    // The hours, consecutive days together, and the markup search engines read.
    const header = visitor.locator('article header');
    await expect(header.getByText('Horario', { exact: true })).toBeVisible();
    await expect(header.getByText('Lunes-Martes')).toBeVisible();
    await expect(header.getByText('20:00-02:00')).toBeVisible();
    await expect(header.getByText('Miércoles-Viernes')).toBeVisible();
    const markup = JSON.parse(
      (await visitor.locator('script[type="application/ld+json"]').textContent()) ?? '{}',
    ) as { '@type'?: string; openingHoursSpecification?: unknown[] };
    expect(markup['@type']).toBe('Restaurant');
    expect(markup.openingHoursSpecification).toHaveLength(5);
    expect(violations, 'CSP violations on the public page').toEqual([]);

    // The logo above the name, really loading, and the colour on the category's name.
    const logo = visitor.locator('article header img');
    await expect(logo).toHaveAttribute('src', new RegExp(`^/menu-photo/${menuId}/[^/]+\\.webp$`));
    await expect
      .poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
    await expect(visitor.getByRole('heading', { level: 2, name: 'Entrantes' })).toHaveCSS(
      'color',
      'rgb(10, 107, 79)',
    );

    // The poster: the same logo, its heading in the colour.
    await host.goto(`/es/cartel/${menuId}`);
    const poster = host.getByRole('article', { name: 'Cartel' });
    await expect(poster.locator('img')).toHaveAttribute(
      'src',
      (await logo.getAttribute('src')) ?? '',
    );
    await expect(poster.getByText('Escanea para ver la carta')).toHaveCSS(
      'color',
      'rgb(10, 107, 79)',
    );

    // The quick availability page: one tap and the page says "Agotado".
    await host.goto(`/es/disponibilidad/${menuId}`);
    await host.getByRole('switch', { name: /Agotado/ }).click();
    await expect(host.getByRole('switch', { name: /Agotado/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(async () => {
      await visitor.reload();
      await expect(visitor.getByText('Agotado')).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });

    // The report form (no sign-in): the 3-second rule of the public forms, then a thank you.
    await visitor.getByRole('link', { name: 'Denunciar esta carta' }).click();
    await expect(visitor).toHaveURL(`${base}/es/reportar?menu=${slug}`);
    await visitor.getByLabel('Qué ocurre').fill('Este negocio no existe y copia a otro.');
    await visitor.waitForTimeout(3000);
    await visitor.getByRole('button', { name: 'Enviar denuncia' }).click();
    await expect(visitor.getByText('Gracias. Hemos recibido tu denuncia')).toBeVisible();

    // A link that doesn't exist: one neutral 404.
    const missing = await visitor.goto(`/es/no-existe-${tag}`);
    expect(missing?.status()).toBe(404);
    await expect(
      visitor.getByRole('heading', { name: 'Esta carta no está disponible' }),
    ).toBeVisible();
    // Next.js adds its own noindex to a not-found page next to the layout's: every one says noindex.
    const robots = await visitor
      .locator('meta[name="robots"]')
      .evaluateAll((metas) => metas.map((meta) => meta.getAttribute('content') ?? ''));
    expect(robots.length).toBeGreaterThan(0);
    for (const content of robots) expect(content).toMatch(/noindex/);

    // Pausing the page makes it answer like a missing one.
    await host.goto('/es');
    await host.getByRole('button', { name: 'Pausar' }).click();
    await expect(host.getByText('En pausa')).toBeVisible();
    await expect(async () => {
      const paused = await visitor.goto(`/es/${slug}`);
      expect(paused?.status()).toBe(404);
    }).toPass({ timeout: 15_000 });
  } finally {
    await ownerContext.close();
    await visitorContext.close();
    await request.delete(`${API_URL}/admin/users/${ownerId}`, { headers: adminHeaders() });
  }
});

test('robots.txt of the menu host allows the public pages and hides the app', async ({
  page,
  baseURL,
}) => {
  const base = menuUrl(baseURL);
  const robots = await page.goto(`${base}/robots.txt`);
  expect(robots?.ok()).toBeTruthy();
  const text = (await page.textContent('body')) ?? '';
  expect(text).toContain('Disallow: /editar/');
  expect(text).toContain('Disallow: /cartel/');
  expect(text).toContain('Disallow: /disponibilidad/');
  expect(text).toContain('Disallow: /reportar');
  expect(text).toContain('menu.');
  expect(text).toContain('/sitemap.xml');
  const sitemap = await page.goto(`${base}/sitemap.xml`);
  expect(sitemap?.ok()).toBeTruthy();
});

test('an owner adds English texts and the page answers in both languages', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const tag = runTag();
  const base = menuUrl(baseURL);
  const owner = { email: `e2e-menu-en-${tag}@codeqlick.test`, password: `menu-pass-${tag}-0` };
  const created = await request.post(`${API_URL}/admin/users`, {
    headers: adminHeaders(),
    data: { ...owner, name: `Eva ${tag}`, role: 'CLIENT', locale: 'es' },
  });
  expect(created.ok()).toBeTruthy();
  const ownerId = ((await created.json()) as { id: string }).id;
  const slug = `bar-en-${tag}`;

  const ownerContext = await browser.newContext({ baseURL: base });
  const visitorContext = await browser.newContext({ baseURL: base });
  try {
    const host = await ownerContext.newPage();
    await signIn(host, owner, '/es/menu');
    await host.goto('/es/editar/nueva');
    await host.getByLabel('Nombre del negocio').fill(`Bar ${tag}`);
    await expect(host.getByLabel('Enlace de la página')).toHaveValue(slug.replace('-en', ''));
    await host.getByLabel('Enlace de la página').fill(slug);
    await host.getByLabel('Nombre de la categoría').fill('Entrantes');
    await host.getByLabel('Nombre', { exact: true }).fill('Croquetas');
    await host.getByLabel('Precio').fill('desde 9');
    await host.getByRole('button', { name: 'Añadir plato o producto' }).click();
    await host.getByLabel('Nombre', { exact: true }).nth(1).fill('Pan');
    await host.getByLabel(TERMS).check();
    await host.getByRole('button', { name: 'Crear la carta' }).click();
    await expect(host).toHaveURL(/\/es\/editar\/[^/]+\?created=1$/);

    // Without English the page has one address: the English URL points to the Spanish page.
    const visitor = await visitorContext.newPage();
    await visitor.goto(`/en/${slug}`);
    await expect(visitor.getByText('Croquetas')).toBeVisible();
    await expect(visitor.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      new RegExp(`/es/${slug}$`),
    );
    await expect(visitor.locator('link[rel="alternate"][hreflang]')).toHaveCount(0);

    // The toggle is a tablist; a translation nobody has started is not counted in the own tab,
    // its own tab counts it, and its fields keep the original as hint.
    await expect(host.getByText(/textos? en inglés: se/)).toHaveCount(0);
    await host.getByRole('tab', { name: 'English' }).click();
    await expect(host.getByRole('tab', { name: 'English' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(host.getByText(/Faltan \d+ textos en inglés/)).toBeVisible();
    await expect(host.getByText('En español: Croquetas')).toBeVisible();
    await host.getByLabel('Título de la página (inglés)').fill(`Menu of ${tag}`);
    await host.getByLabel('Nombre de la categoría (inglés)').fill('Starters');
    await host.getByLabel('Nombre (inglés)').first().fill('Croquettes');
    await host.getByLabel('Precio (inglés)').fill('from 9');
    await expect(host.getByText('Croquettes').first()).toBeVisible();
    await host.getByRole('button', { name: 'Guardar' }).click();
    await expect(host.getByText('Guardado. La página está al día.')).toBeVisible();

    // English page: twins in English, the untranslated "Pan" falls back to the original, both
    // pages name each other and the short link still goes to the menu's own language.
    await expect(async () => {
      await visitor.goto(`/en/${slug}`);
      await expect(visitor.getByText('Croquettes')).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await expect(visitor.getByText('from 9')).toBeVisible();
    await expect(visitor.getByText('Starters')).toBeVisible();
    await expect(visitor.getByText('Pan', { exact: true })).toBeVisible();
    await expect(visitor.getByText(`Menu of ${tag}`, { exact: true })).toBeVisible();
    await expect(visitor.locator('article')).toHaveAttribute('lang', 'en');
    await expect(visitor.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      new RegExp(`/en/${slug}$`),
    );
    for (const hreflang of ['es', 'en', 'x-default']) {
      await expect(visitor.locator(`link[rel="alternate"][hreflang="${hreflang}"]`)).toHaveCount(1);
    }
    await visitor.goto(`/es/${slug}`);
    await expect(visitor.getByText('Croquetas')).toBeVisible();
    await expect(visitor.locator('article')).toHaveAttribute('lang', 'es');
    await visitor.goto(`/${slug}`);
    await expect(visitor).toHaveURL(`${base}/es/${slug}`);

    // The twins persisted: a reload of the editor shows them in English mode.
    await host.reload();
    await host.getByRole('tab', { name: 'English' }).click();
    await expect(host.getByLabel('Título de la página (inglés)')).toHaveValue(`Menu of ${tag}`);
    await expect(host.getByLabel('Nombre de la categoría (inglés)')).toHaveValue('Starters');
    await expect(host.getByLabel('Nombre (inglés)').first()).toHaveValue('Croquettes');
    await expect(host.getByLabel('Precio (inglés)')).toHaveValue('from 9');

    // French and German: written in their tabs, published by the same "Guardar".
    await host.getByRole('tab', { name: 'Français' }).click();
    await host.getByLabel('Nombre de la categoría (francés)').fill('Entrées');
    await host.getByLabel('Nombre (francés)').first().fill('Croquettes maison');
    await host.getByRole('tab', { name: 'Deutsch' }).click();
    await host.getByLabel('Nombre (alemán)').first().fill('Kroketten');
    await host.getByRole('button', { name: 'Guardar' }).click();
    await expect(host.getByText('Guardado. La página está al día.')).toBeVisible();

    // The public page switches between them with plain links, and the document says which.
    await expect(async () => {
      await visitor.goto(`/en/${slug}?lang=fr`);
      await expect(visitor.getByText('Croquettes maison')).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await expect(visitor.locator('html')).toHaveAttribute('lang', 'fr');
    await expect(visitor.getByText('Entrées')).toBeVisible();
    await expect(visitor.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      new RegExp(`/en/${slug}\\?lang=fr$`),
    );
    const switcher = visitor.getByRole('navigation', { name: 'Langues' });
    await expect(switcher.getByRole('link')).toHaveText([
      'Español',
      'English',
      'Français',
      'Deutsch',
    ]);
    await switcher.getByRole('link', { name: 'Deutsch' }).click();
    await expect(visitor).toHaveURL(`${base}/en/${slug}?lang=de`);
    await expect(visitor.locator('html')).toHaveAttribute('lang', 'de');
    await expect(visitor.getByText('Kroketten')).toBeVisible();
    await expect(visitor.getByRole('link', { name: 'Diese Karte melden' })).toBeVisible();
    // The short link (what the QR carries) still opens the menu's own language, or keeps `lang`.
    await visitor.goto(`/${slug}`);
    await expect(visitor).toHaveURL(`${base}/es/${slug}`);
    await expect(visitor.locator('html')).toHaveAttribute('lang', 'es');
    await visitor.goto(`/${slug}?lang=fr`);
    await expect(visitor).toHaveURL(`${base}/en/${slug}?lang=fr`);

    // Choosing English for a menu that has English texts: said at the language field, with the
    // explicit way out, and nothing is dropped.
    await host.getByRole('tab', { name: 'Español' }).click();
    await host.getByLabel('Idioma de la página').selectOption('EN');
    await expect(
      host.getByText('Quita los textos en inglés de esta carta antes de cambiar su idioma'),
    ).toBeVisible();
    // A menu in English has no Spanish tab; French and German stay.
    await expect(host.getByRole('tab', { name: 'Español' })).toHaveCount(0);
    await expect(host.getByRole('tab')).toHaveText(['English', 'Français', 'Deutsch']);
    await host.getByRole('button', { name: 'Guardar' }).click();
    await expect(host.getByText('Algunos campos necesitan tu atención')).toBeVisible();
    await expect(host.getByRole('button', { name: 'Quitar los textos en inglés' })).toBeVisible();

    // The explicit way out: remove the English texts, then save the menu as English.
    await host.getByRole('button', { name: 'Quitar los textos en inglés' }).click();
    await expect(host.getByText('Quita los textos en inglés de esta carta')).toHaveCount(0);
    await host.getByRole('button', { name: 'Guardar' }).click();
    await expect(host.getByText('Guardado. La página está al día.')).toBeVisible();
    await expect(async () => {
      await visitor.goto(`/en/${slug}`);
      await expect(visitor.getByText('Croquetas')).toBeVisible({ timeout: 1000 });
      await expect(visitor.getByText('Croquettes')).toHaveCount(0);
    }).toPass({ timeout: 15_000 });
  } finally {
    await ownerContext.close();
    await visitorContext.close();
    await request.delete(`${API_URL}/admin/users/${ownerId}`, { headers: adminHeaders() });
  }
});

test('the new-menu editor gives every row its own id, however often the page is loaded', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const tag = runTag();
  const base = menuUrl(baseURL);
  const owner = { email: `e2e-menu-ids-${tag}@codeqlick.test`, password: `menu-pass-${tag}-0` };
  const created = await request.post(`${API_URL}/admin/users`, {
    headers: adminHeaders(),
    data: { ...owner, name: `Eva ${tag}`, role: 'CLIENT', locale: 'es' },
  });
  expect(created.ok()).toBeTruthy();
  const ownerId = ((await created.json()) as { id: string }).id;
  const context = await browser.newContext({ baseURL: base });
  try {
    const page = await context.newPage();
    await signIn(page, owner, '/es/menu');
    // Twice: the server's counter used to grow between loads while the browser's restarted.
    for (let load = 0; load < 2; load++) {
      await page.goto('/es/editar/nueva');
      // Enough rows for the browser's own ids to reach the ones the server rendered.
      for (let row = 0; row < 8; row++) {
        await page
          .getByRole('button', { name: /Añadir plato o producto/ })
          .first()
          .click();
      }
      await page.getByRole('button', { name: 'Añadir categoría' }).click();
      await page
        .getByRole('button', { name: /Añadir plato o producto/ })
        .last()
        .click();
      await expect(page.locator('input[id^="item-"][id$="-name"]')).toHaveCount(11);
      const ids = await page.locator('form [id]').evaluateAll((nodes) => nodes.map((n) => n.id));
      const repeated = ids.filter((id, i) => ids.indexOf(id) !== i);
      expect(repeated, 'repeated ids').toEqual([]);

      // A click on an allergen label of the second row ticks that row's box and no other.
      const second = page
        .locator('input[id^="item-"][id$="-name"]')
        .nth(1)
        .locator('xpath=ancestor::li[1]');
      await second.getByText('Alérgenos (0)').click();
      await second.getByText('Gluten', { exact: true }).click();
      await expect(second.getByLabel('Gluten')).toBeChecked();
      await expect(
        page.getByRole('checkbox', { name: 'Gluten', checked: true, includeHidden: true }),
      ).toHaveCount(1);
    }
  } finally {
    await context.close();
    await request.delete(`${API_URL}/admin/users/${ownerId}`, { headers: adminHeaders() });
  }
});

/*
 * The basic website's /carta shows a menu of the Menu app (architecture 4.20, part 2b): the
 * client links it from the website editor, the Menu app says it is shown there (and takes the
 * English option away and warns before deleting), the team sees the link in Admin, and unlinking
 * brings the choice back. The site is not on its own domain, so the app's page keeps its own
 * canonical. Needs the site builder, like the website editor's spec.
 */
test('a client shows their menu on the website and the Menu app says so', async ({
  browser,
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const tag = runTag();
  const base = menuUrl(baseURL);
  const admin = adminHeaders();
  const client = { email: `e2e-menu-link-${tag}@codeqlick.test`, password: `menu-pass-${tag}-0` };
  const user = await request.post(`${API_URL}/admin/users`, {
    headers: admin,
    data: { ...client, name: `Lucía ${tag}`, role: 'CLIENT', locale: 'es' },
  });
  expect(user.ok()).toBeTruthy();
  const onboarded = await request.post(`${API_URL}/admin/sites/onboard`, {
    headers: admin,
    data: {
      name: `Lucía ${tag}`,
      email: client.email,
      businessName: `Bar ${tag}`,
      slug: `e2e-link-${tag}`,
      preset: 'peluqueria',
    },
  });
  expect(onboarded.ok()).toBeTruthy();
  const { projectId } = (await onboarded.json()) as { projectId: string };
  const extra = await request.put(`${API_URL}/admin/projects/${projectId}/site/menu`, {
    headers: admin,
    data: { enabled: true },
  });
  expect(extra.ok()).toBeTruthy();

  const slug = `bar-link-${tag}`;
  const token = await apiLogin(request, client);
  const listed = await request.get(`${API_URL}/menus`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const { termsVersion } = (await listed.json()) as { termsVersion: string };
  const made = await request.post(`${API_URL}/menus`, {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      acceptTerms: true,
      termsVersion,
      slug,
      kind: 'MENU',
      businessName: `Bar ${tag}`,
      language: 'ES',
      currency: 'EUR',
      content: { categories: [{ name: 'Entrantes', items: [{ name: 'Croquetas', price: '8' }] }] },
    },
  });
  expect(made.ok()).toBeTruthy();
  const menuId = ((await made.json()) as { id: string }).id;

  // The website editor: choose the menu, show it, then stop showing it and show it again.
  await signIn(page, client);
  await page.goto(`/es/portal/projects/${projectId}/site/editor`);
  await page.locator('summary', { hasText: 'Carta o catálogo' }).click();
  const choose = page.getByLabel('Carta que mostrar en tu web');
  await expect(choose.locator('option')).toHaveCount(1);
  await expect(page.getByRole('link', { name: /Crear mi carta/ })).toHaveAttribute(
    'href',
    /\/es\/editar\/nueva$/,
  );
  await page.getByRole('button', { name: 'Mostrarla en mi web' }).click();
  // The API answers at once; the site is rebuilt in the background.
  await expect(page.getByText(/Se muestra en tu web|Actualizando/).first()).toBeVisible();
  await expect(page.getByRole('link', { name: /Editar la carta/ })).toHaveAttribute(
    'href',
    new RegExp(`/es/editar/${menuId}$`),
  );
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Dejar de mostrarla en mi web' }).click();
  await expect(page.getByLabel('Carta que mostrar en tu web')).toBeVisible();
  await page.getByRole('button', { name: 'Mostrarla en mi web' }).click();
  await expect(page.getByRole('link', { name: /Editar la carta/ })).toBeVisible();

  // Admin sees the link and the move of the old menu is not offered (nothing old to move).
  const adminContext = await browser.newContext();
  try {
    await asAdmin(adminContext, baseURL ?? 'http://localhost:3001');
    const team = await adminContext.newPage();
    await team.goto(`${baseURL}/es/admin/projects/${projectId}`);
    await expect(team.getByText('De dónde saca /carta su carta')).toBeVisible();
    await expect(team.getByRole('link', { name: `Bar ${tag}` })).toBeVisible();
    await expect(team.getByRole('button', { name: 'Pasar la carta antigua' })).toHaveCount(0);
  } finally {
    await adminContext.close();
  }

  // The Menu app: the list and the editor say the menu is on the website.
  const ownerContext = await browser.newContext({ baseURL: base });
  const visitorContext = await browser.newContext({ baseURL: base });
  try {
    const host = await ownerContext.newPage();
    await signIn(host, client, '/es/menu');
    await expect(host.getByTestId('menu-site')).toContainText('Se muestra en la web');
    await host.goto(`/es/editar/${menuId}`);
    await expect(host.getByRole('heading', { name: 'Se muestra en tu web' })).toBeVisible();
    await expect(host.getByTestId('site-updating')).toContainText(/uno o dos minutos/);
    // A menu shown on the Spanish website cannot be set to English.
    await expect(
      host.getByLabel('Idioma de la página').locator('option[value="EN"]'),
    ).toBeDisabled();
    // Deleting says what happens to /carta.
    await host.getByText('Eliminar carta', { exact: true }).click();
    await expect(host.getByText(/Al borrarla, \/carta desaparece de esa web/)).toBeVisible();

    // Not live (the site has no domain of its own): the app's page keeps its own canonical.
    const visitor = await visitorContext.newPage();
    await visitor.goto(`/es/${slug}`);
    await expect(visitor.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      new RegExp(`/es/${slug}$`),
    );
  } finally {
    await ownerContext.close();
    await visitorContext.close();
  }
});
