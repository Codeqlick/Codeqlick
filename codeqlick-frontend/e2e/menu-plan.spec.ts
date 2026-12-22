import { execFileSync } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type BrowserContext } from '@playwright/test';
import { accountUrl, adminHeaders, API_URL, AXE_TAGS, runTag } from './helpers';
import { testPng } from './images';

/*
 * Menu's paid plan in the browser (architecture 4.20, 3e). The stack under test has no Stripe
 * keys, so the plan can't be bought: the paid account is made by writing its `menu_subscriptions`
 * row in the database, through the psql command in E2E_PSQL, e.g.
 *
 *   E2E_PSQL="psql postgresql://codeqlick:codeqlick@localhost:5432/codeqlick"
 *   E2E_PSQL="docker exec -i codeqlick-postgres psql -U codeqlick -d codeqlick"
 *
 * Without it that test is skipped, except in CI, where it must be set.
 */
const PSQL = process.env.E2E_PSQL;

function menuUrl(baseURL: string | undefined): string {
  const url = new URL(baseURL ?? 'http://localhost:3001');
  url.hostname = `menu.${url.hostname}`;
  return url.origin;
}

function sql(query: string) {
  const [command, ...args] = (PSQL ?? '').split(' ').filter(Boolean);
  execFileSync(command!, [...args, '-v', 'ON_ERROR_STOP=1', '-q'], { input: query });
}

/** Makes the account's plan what Stripe's webhook would have stored. */
function setPlan(userId: string, status: 'active' | 'canceled') {
  sql(`INSERT INTO menu_subscriptions
      (user_id, stripe_customer_id, status, current_period_end, updated_at)
    VALUES ('${userId}', 'cus_e2e_${userId}', '${status}', '2030-01-15T12:00:00Z', now())
    ON CONFLICT (user_id) DO UPDATE SET status = excluded.status;`);
}

/**
 * An address of its own for the calls made straight to the API, so this spec's sign-ins, menus
 * (5 an hour per address) and photos don't use up what the other specs share.
 */
function ownAddress() {
  const part = () => 1 + Math.floor(Math.random() * 250);
  return { 'X-Forwarded-For': `10.${part()}.${part()}.${part()}` };
}

/** A new client, signed in: their id and the headers of their API calls. */
async function newOwner(request: APIRequestContext, name: string) {
  const tag = runTag();
  const user = { email: `e2e-menu-${name}-${tag}@codeqlick.test`, password: `menu-pass-${tag}-0` };
  const created = await request.post(`${API_URL}/admin/users`, {
    headers: adminHeaders(),
    data: { ...user, name: `Eva ${tag}`, role: 'CLIENT', locale: 'es' },
  });
  expect(created.ok()).toBeTruthy();
  const { id } = (await created.json()) as { id: string };
  const address = ownAddress();
  const login = await request.post(`${API_URL}/auth/login`, { headers: address, data: user });
  expect(login.ok()).toBeTruthy();
  const { accessToken } = (await login.json()) as { accessToken: string };
  return {
    id,
    tag,
    token: accessToken,
    headers: { ...address, Authorization: `Bearer ${accessToken}` },
  };
}

async function signInContext(context: BrowserContext, token: string, urls: string[]) {
  await context.addCookies(
    urls.map((url) => ({ name: 'cq_at', value: token, url, httpOnly: true })),
  );
}

test('a free account sees both plans and that the paid one cannot be bought yet', async ({
  browser,
  request,
  baseURL,
}) => {
  const base = menuUrl(baseURL);
  const account = accountUrl('', baseURL);
  const owner = await newOwner(request, 'free');
  // A phone: the two plans side by side must fit.
  const context = await browser.newContext({
    baseURL: base,
    viewport: { width: 360, height: 780 },
  });
  try {
    const page = await context.newPage();
    await page.goto('/es/plan');
    await expect(page).toHaveURL(/\/es\/login\?/);

    await signInContext(context, owner.token, [base, account]);
    await page.goto('/es');
    await page.getByRole('banner').getByRole('button', { name: 'Menú' }).click();
    await page.getByRole('dialog').getByRole('link', { name: 'Plan', exact: true }).click();
    await expect(page).toHaveURL(`${base}/es/plan`);

    const words = {
      es: {
        title: 'Tu plan',
        state: 'Tienes el plan gratuito.',
        unavailable: 'El plan de pago todavía no está disponible.',
        menus: /Cartas por cuenta\s+1\s+5/,
        photos: /Fotos por carta\s+20\s+60/,
        buttons: /Mejorar el plan|Gestionar el plan/,
        deletion: 'Si tienes el plan de pago de Menu, se cancela en el momento, sin reembolso.',
      },
      en: {
        title: 'Your plan',
        state: 'You are on the free plan.',
        unavailable: "The paid plan isn't available yet.",
        menus: /Menus per account\s+1\s+5/,
        photos: /Photos per menu\s+20\s+60/,
        buttons: /Upgrade|Manage the plan/,
        deletion: "If you have Menu's paid plan, it is cancelled at once, without a refund.",
      },
    };
    for (const [locale, text] of Object.entries(words)) {
      await page.goto(`/${locale}/plan`);
      await expect(page.getByRole('heading', { level: 1, name: text.title })).toBeVisible();
      await expect(page.getByText(text.state)).toBeVisible();
      await expect(page.getByText(text.unavailable)).toBeVisible();
      await expect(page.getByRole('button', { name: text.buttons })).toHaveCount(0);
      await expect(page.getByRole('row', { name: text.menus })).toBeVisible();
      await expect(page.getByRole('row', { name: text.photos })).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${locale}: the plan page scrolls sideways`).toBeLessThanOrEqual(0);
      // The page itself: the header's menu button is every app's, not this page's.
      const scan = new AxeBuilder({ page }).include('main').withTags(AXE_TAGS);
      const { violations } = await scan.analyze();
      expect(
        violations.map((violation) => `${violation.id}: ${violation.help}`),
        `${locale}: accessibility violations on the plan page`,
      ).toEqual([]);

      // The delete form says what happens to the plan.
      await page.goto(`${account}/${locale}/privacy`);
      await expect(page.getByText(text.deletion)).toBeVisible();
    }

    // The app's own route can't be a menu's link.
    await page.goto('/es/editar/nueva');
    await page.getByLabel('Enlace de la página').fill('plan');
    await expect(page.getByText('Ese enlace está reservado.', { exact: false })).toBeVisible();
    // Through the browser: it resolves menu.localhost everywhere, Node doesn't.
    await page.goto('/robots.txt');
    await expect(page.locator('body')).toContainText('Disallow: /plan$');
  } finally {
    await context.close();
    await request.delete(`${API_URL}/admin/users/${owner.id}`, { headers: adminHeaders() });
  }
});

test('the paid plan gives 5 menus and no badge, and losing it keeps everything', async ({
  browser,
  request,
  baseURL,
}) => {
  test.skip(!PSQL && !process.env.CI, 'E2E_PSQL is not set: no way to make a paid account');
  expect(PSQL, 'E2E_PSQL must be set in CI').toBeTruthy();
  test.setTimeout(180_000);
  const base = menuUrl(baseURL);
  const owner = await newOwner(request, 'paid');
  const context = await browser.newContext({ baseURL: base });
  try {
    setPlan(owner.id, 'active');

    // Five menus, and no sixth.
    const listed = await request.get(`${API_URL}/menus`, { headers: owner.headers });
    const { termsVersion } = (await listed.json()) as { termsVersion: string };
    const create = (headers: Record<string, string>, n: number) =>
      request.post(`${API_URL}/menus`, {
        headers,
        data: {
          acceptTerms: true,
          termsVersion,
          slug: `plan-${n}-${owner.tag}`,
          kind: 'MENU',
          businessName: `Bar ${n} ${owner.tag}`,
          language: 'ES',
          currency: 'EUR',
          content: { categories: [{ name: 'Entrantes', items: [{ name: 'Pan', price: '2' }] }] },
        },
      });
    const ids: string[] = [];
    for (let n = 1; n <= 5; n++) {
      const made = await create(owner.headers, n);
      expect(made.status()).toBe(201);
      ids.push(((await made.json()) as { id: string }).id);
    }
    // From another address: the 6th must meet the plan's limit, not the hourly one.
    const elsewhere = () => ({ ...owner.headers, ...ownAddress() });
    expect((await create(elsewhere(), 6)).status()).toBe(409);

    // 21 photos in the first menu: one more than the free plan allows.
    const photos: string[] = [];
    for (let n = 1; n <= 21; n++) {
      const uploaded = await request.post(`${API_URL}/menus/${ids[0]}/photos`, {
        headers: owner.headers,
        multipart: {
          file: { name: `p${n}.png`, mimeType: 'image/png', buffer: testPng(n, 64, 64) },
        },
      });
      expect(uploaded.ok()).toBeTruthy();
      photos.push(((await uploaded.json()) as { photo: string }).photo);
    }
    const current = await request.get(`${API_URL}/menus/${ids[0]}`, { headers: owner.headers });
    const { revision } = (await current.json()) as { revision: number };
    const saved = await request.put(`${API_URL}/menus/${ids[0]}/content`, {
      headers: owner.headers,
      data: {
        revision,
        content: {
          categories: [
            {
              name: 'Entrantes',
              items: [
                ...photos.map((photo, i) => ({ name: `Plato ${i + 1}`, price: '8', photo })),
                { name: 'Sin foto', price: '2' },
              ],
            },
          ],
        },
      },
    });
    expect(saved.ok()).toBeTruthy();

    await signInContext(context, owner.token, [base]);
    // The home draws a QR per menu, and the API allows 30 a minute for the whole website (its
    // requests all come from the web server): stand in for the images, so the specs that follow
    // still have theirs. The poster's QR is drawn on the server and stays real.
    await context.route('**/menu/qr/**', (route) =>
      route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      }),
    );
    const page = await context.newPage();
    const badge = page.getByRole('link', { name: 'Hecho con Codeqlick' });
    const posterBadge = page
      .getByRole('article', { name: 'Cartel' })
      .getByText('Hecho con Codeqlick');
    const count = page.locator('#menu-photo-count');
    const cards = page.getByRole('link', { name: 'Editar', exact: true });
    const newMenu = page.getByRole('main').getByRole('link', { name: 'Nueva carta' });

    // Paid.
    await page.goto('/es/plan');
    await expect(page.getByText('Tienes el plan de pago. Se renueva el')).toBeVisible();
    await page.goto('/es');
    await expect(page.getByRole('heading', { name: 'Mis cartas' })).toBeVisible();
    await expect(cards).toHaveCount(5);
    await expect(newMenu).toHaveCount(0);
    await page.goto(`/es/editar/${ids[0]}`);
    await expect(count).toHaveText('21 de 60 fotos');
    await page.goto(`/es/cartel/${ids[0]}`);
    await expect(page.getByRole('article', { name: 'Cartel' })).toBeVisible();
    await expect(posterBadge).toHaveCount(0);
    // The public page is cached for some minutes: each plan is read on a menu not opened before.
    await page.goto(`/es/plan-2-${owner.tag}`);
    await expect(page.getByRole('heading', { level: 1, name: `Bar 2 ${owner.tag}` })).toBeVisible();
    await expect(badge).toHaveCount(0);

    // Cancelled: nothing goes, the free limits only stop additions.
    setPlan(owner.id, 'canceled');
    await page.goto('/es/plan');
    await expect(page.getByText('Tienes el plan gratuito.')).toBeVisible();
    await page.goto('/es');
    await expect(cards).toHaveCount(5);
    await expect(newMenu).toHaveCount(0);
    await page.goto('/es/editar/nueva');
    await expect(page.getByText('Has alcanzado el límite de cartas de tu plan.')).toBeVisible();
    expect((await create(elsewhere(), 7)).status()).toBe(409);
    await page.goto(`/es/cartel/${ids[0]}`);
    await expect(posterBadge).toBeVisible();
    await page.goto(`/es/plan-1-${owner.tag}`);
    await expect(badge).toBeVisible();
    await expect(page.locator('article img[src^="/menu-photo/"]')).toHaveCount(21);

    // Over the limit: a photo can be changed and the menu saved, but none added.
    await page.goto(`/es/editar/${ids[0]}`);
    await expect(count).toContainText('21 de 20 fotos');
    await expect(count).toContainText('puedes cambiar o quitar fotos, pero no añadir');
    await expect(page.getByLabel('Añadir foto — Sin foto')).toBeDisabled();
    await page.getByLabel('Cambiar foto — Plato 1', { exact: true }).setInputFiles({
      name: 'new.png',
      mimeType: 'image/png',
      buffer: testPng(30, 64, 64),
    });
    await expect(page.getByText('Foto añadida. Guarda para publicarla.')).toBeVisible();
    await page.getByRole('button', { name: 'Guardar' }).click();
    await expect(page.getByText('Guardado. La página está al día.')).toBeVisible();
    await expect(count).toContainText('21 de 20 fotos');

    // Down to the limit and saved: no room for another.
    await page.getByRole('button', { name: 'Quitar foto — Plato 2', exact: true }).click();
    await page.getByRole('button', { name: 'Guardar' }).click();
    await expect(count).toContainText('20 de 20 fotos');
    await expect(page.getByText('Guardado. La página está al día.')).toBeVisible();
    await expect(page.getByLabel('Añadir foto — Sin foto')).toBeDisabled();
  } finally {
    await context.close();
    // With the row still active the account can't be deleted without Stripe (503).
    if (PSQL) setPlan(owner.id, 'canceled');
    await request.delete(`${API_URL}/admin/users/${owner.id}`, { headers: adminHeaders() });
  }
});
