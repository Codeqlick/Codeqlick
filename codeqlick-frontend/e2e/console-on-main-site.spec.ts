import { expect, test } from './fixtures';
import { accountUrl, adminHeaders, API_URL, apiLogin, runTag, signIn } from './helpers';

/**
 * The console on codeqlick.com (architecture 6.3.1, slice 2): the same pages as on the cloud host,
 * at the short addresses of the main host, with the website's session (client `site`). The
 * browser suite runs against a production build with the strict policy enforced, so a script
 * the console shouldn't run would show up here as a failure.
 */
test.describe('the console on the main host', () => {
  test('signed out, /es/console asks for sign-in and comes back to it', async ({ page }) => {
    const tag = runTag();
    const user = { email: `e2e-main-${tag}@codeqlick.test`, password: `console-main-${tag}-0` };
    const created = await page.request.post(`${API_URL}/admin/users`, {
      headers: adminHeaders(),
      data: { ...user, name: `Console ${tag}`, role: 'CLIENT', locale: 'es' },
    });
    expect(created.ok()).toBeTruthy();
    const userId = ((await created.json()) as { id: string }).id;

    try {
      await page.goto('/es/console/some-team?tab=git');
      // Single sign-on: the account host's sign-in, never a page of the console.
      await expect(page).toHaveURL(/account\.[^/]+\/es\/login/);

      await page.getByLabel('Correo electrónico').fill(user.email);
      await page.getByLabel('Contraseña', { exact: true }).fill(user.password);
      await page.getByRole('button', { name: 'Entrar', exact: true }).click();

      // Back at the address asked for, on the main host and in its short form.
      await page.waitForURL(/\/es\/console\/some-team\?tab=git$/);
      expect(new URL(page.url()).hostname).not.toMatch(/^(account|cloud)\./);
      expect(page.url()).not.toContain('/cloud/');
    } finally {
      await page.request.patch(`${API_URL}/admin/users/${userId}`, {
        headers: adminHeaders(),
        data: { isActive: false },
      });
    }
  });

  test('signed in: open the console, create a team, open a project and sign out', async ({
    page,
    request,
  }) => {
    const tag = runTag();
    const user = { email: `e2e-console-${tag}@codeqlick.test`, password: `console-${tag}-pass-0` };
    const created = await request.post(`${API_URL}/admin/users`, {
      headers: adminHeaders(),
      data: { ...user, name: `Console ${tag}`, role: 'CLIENT', locale: 'es' },
    });
    expect(created.ok()).toBeTruthy();
    const userId = ((await created.json()) as { id: string }).id;
    const slug = `e2e-main-${tag}`;
    // Project slugs are unique across Cloud: a retry must not meet the first run's.
    const shop = `tienda-${tag}`;

    try {
      await signIn(page, user, '/es/console');
      await expect(page).toHaveURL(/\/es\/console$/);
      await expect(page.getByRole('heading', { level: 1, name: 'Consola' })).toBeVisible();

      // A team, through the form: the redirect lands on the short address.
      await page.getByLabel('Nombre', { exact: true }).fill(`Equipo ${tag}`);
      await page.getByLabel(/^Dirección/).fill(slug);
      await page.getByLabel('Acepto las condiciones de Codeqlick Cloud').check();
      await page.getByRole('button', { name: 'Crear equipo' }).click();
      await expect(page).toHaveURL(new RegExp(`/es/console/${slug}$`));

      // A project (made through the API) opens from the team's page, at the short address too.
      const token = await apiLogin(request, user);
      const project = await request.post(`${API_URL}/cloud/teams/${slug}/projects`, {
        headers: { Authorization: `Bearer ${token}` },
        data: { name: 'Tienda', slug: shop },
      });
      expect(project.status()).toBe(201);
      await page.reload();
      await page
        .getByRole('link', { name: /Tienda/ })
        .first()
        .click();
      await expect(page).toHaveURL(new RegExp(`/es/console/${slug}/${shop}$`));
      await expect(page.getByRole('heading', { level: 1, name: 'Tienda' })).toBeVisible();
      // No link of the console points at the route's folder or at the old host.
      const hrefs = await page
        .locator('main a[href]')
        .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
      for (const href of hrefs) {
        expect(href).not.toContain('/cloud/');
        expect(href).not.toMatch(/\/\/cloud\./);
      }

      // Sign out from the menu. It ends this host's session only (the account host's stays),
      // so wait for the action to finish before looking at anything else.
      await page
        .getByRole('banner')
        .getByRole('button', { name: /^Menú — / })
        .click();
      await page
        .getByRole('dialog', { name: 'Menú' })
        .getByRole('button', { name: 'Cerrar sesión' })
        .click();
      await page.waitForURL(/\/es$/);
      const mainCookies = await page.context().cookies(page.url());
      expect(mainCookies.map((cookie) => cookie.name)).not.toContain('cq_at');
      expect(mainCookies.map((cookie) => cookie.name)).not.toContain('cq_rt');

      // With the account host's session still there, the console would sign in again by itself;
      // clear it to see the sign-in page.
      await page.context().clearCookies({ domain: new URL(accountUrl()).hostname });
      await page.goto(`/es/console/${slug}`);
      await expect(page).toHaveURL(/account\.[^/]+\/es\/login/);
    } finally {
      await request.patch(`${API_URL}/admin/users/${userId}`, {
        headers: adminHeaders(),
        data: { isActive: false },
      });
    }
  });

  test('the public pages of the platform open on the main host, with their canonical there too', async ({
    page,
  }) => {
    for (const path of ['/es/docs', '/es/terms-of-use', '/en/report']) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(200);
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      const canonical = await page.locator('link[rel="canonical"]').getAttribute('href');
      expect(canonical, path).toBe(`${new URL(page.url()).origin}${path}`);
    }
    // The rest must not call themselves the home page: they have none.
    await page.goto('/en/invite');
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
    const robots = await page.request.get('/robots.txt');
    const text = await robots.text();
    for (const name of ['console', 'cli', 'invite', 'github']) {
      for (const prefix of ['', '/en', '/es']) {
        expect(text).toContain(`Disallow: ${prefix}/${name}$`);
      }
    }
    // Exact forms: blog posts called like them stay listed.
    expect(text).not.toContain('Disallow: /*/cli');
    expect(text).not.toContain('Disallow: /*/github');
  });

  test('the old cloud host redirects to the same address on the main host', async ({
    page,
    baseURL,
  }) => {
    const cloud = (baseURL ?? '').replace('://', '://cloud.');
    const main = new URL(baseURL ?? 'http://localhost:3000');
    await page.goto(`${cloud}/es/docs?x=1`);
    await expect(page).toHaveURL(`${main.origin}/es/docs?x=1`);
    // Without a language, and the home page.
    await page.goto(`${cloud}/es`);
    await expect(page).toHaveURL(`${main.origin}/es`);
    // The old address with the folder's name goes to the short one in one hop, never through the
    // old host (its landing is the home page).
    const hops: string[] = [];
    page.on('response', (response) => {
      if (response.status() >= 300 && response.status() < 400) hops.push(response.url());
    });
    await page.goto(`${main.origin}/es/cloud/docs`);
    await expect(page).toHaveURL(`${main.origin}/es/docs`);
    expect(hops).toHaveLength(1);
    await page.goto(`${main.origin}/es/cloud`);
    await expect(page).toHaveURL(`${main.origin}/es`);
    // robots.txt lets search engines follow the redirects.
    const robots = await page.request.get(`${cloud}/robots.txt`);
    expect(await robots.text()).not.toContain('Disallow: /');
  });
});
