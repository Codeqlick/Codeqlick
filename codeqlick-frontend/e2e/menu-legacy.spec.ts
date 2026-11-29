import { expect, test, type APIRequestContext } from '@playwright/test';
import { adminHeaders, API_URL, asAdmin, runTag, signIn } from './helpers';

/*
 * Part 2b, the old menu inside a website's own content (architecture 4.20): while a site is
 * "legacy" the client's editor shows the old form and the team sees "Move the old menu"; once it
 * is moved the form is gone and the menu lives in the Menu app, where the team can edit it but
 * not delete it, until the site stops showing it. A menu that does not fit stays on the site with
 * the problems in a note. Needs the site builder, like the website editor's spec.
 */
function menuUrl(baseURL: string | undefined): string {
  const url = new URL(baseURL ?? 'http://localhost:3001');
  url.hostname = `menu.${url.hostname}`;
  return url.origin;
}

async function legacySite(request: APIRequestContext, tag: string, name: string, intro: string) {
  const admin = adminHeaders();
  const client = { email: `e2e-${name}-${tag}@codeqlick.test`, password: `legacy-pass-${tag}-0` };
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
      businessName: `Bar ${name} ${tag}`,
      slug: `e2e-${name}-${tag}`,
      preset: 'peluqueria',
    },
  });
  expect(onboarded.ok()).toBeTruthy();
  const { projectId } = (await onboarded.json()) as { projectId: string };
  const current = await request.get(`${API_URL}/admin/projects/${projectId}/site`, {
    headers: admin,
  });
  const { content } = (await current.json()) as { content: Record<string, unknown> };
  const saved = await request.put(`${API_URL}/admin/projects/${projectId}/site/content`, {
    headers: admin,
    data: {
      content: {
        ...content,
        menu: {
          title: 'Carta antigua',
          intro,
          categories: [{ name: 'Entrantes', items: [{ name: 'Croquetas', price: '8' }] }],
        },
      },
    },
  });
  expect(saved.ok()).toBeTruthy();
  const extra = await request.put(`${API_URL}/admin/projects/${projectId}/site/menu`, {
    headers: admin,
    data: { enabled: true },
  });
  expect(extra.ok()).toBeTruthy();
  return { client, projectId };
}

test('the old menu form shows only while legacy, and the team moves it and edits it without deleting', async ({
  browser,
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const tag = runTag();
  const { client, projectId } = await legacySite(request, tag, 'old', 'Cocina de casa');

  // The client's editor still has the old form: the toggle, not the Menu app's block.
  await signIn(page, client);
  await page.goto(`/es/portal/projects/${projectId}/site/editor`);
  await page.locator('summary', { hasText: 'Carta o catálogo' }).click();
  await expect(page.getByLabel('Mostrar la carta en mi web')).toBeVisible();
  await expect(page.getByLabel('Carta que mostrar en tu web')).toHaveCount(0);

  const adminContext = await browser.newContext();
  try {
    await asAdmin(adminContext, baseURL ?? 'http://localhost:3001');
    const team = await adminContext.newPage();
    await team.goto(`${baseURL}/es/admin/projects/${projectId}`);
    await expect(team.getByText('De dónde saca /carta su carta')).toBeVisible();
    await expect(
      team.getByText(/Sin enlazar: la web sigue mostrando la carta de su propio/),
    ).toBeVisible();
    await team.getByRole('button', { name: 'Pasar la carta antigua' }).click();
    // The answer is at once and the page refreshes with the moved state (the button is gone).
    await expect(team.getByText(/La carta antigua se pasó a la app Carta el/)).toBeVisible();

    // Moved: nothing left to move, the menu is linked and can be unlinked.
    await team.reload();
    await expect(team.getByRole('button', { name: 'Pasar la carta antigua' })).toHaveCount(0);
    await expect(team.getByText(/La carta antigua se pasó a la app Carta el/)).toBeVisible();
    await expect(team.getByRole('link', { name: `Bar old ${tag}` })).toBeVisible();
    await expect(team.getByRole('button', { name: 'Dejar de mostrar la carta' })).toBeVisible();
  } finally {
    await adminContext.close();
  }

  // The client's editor no longer has the old form.
  await page.goto(`/es/portal/projects/${projectId}/site/editor`);
  await page.locator('summary', { hasText: 'Carta o catálogo' }).click();
  await expect(page.getByRole('link', { name: /Editar la carta/ })).toBeVisible();
  await expect(page.getByLabel('Mostrar la carta en mi web')).toHaveCount(0);
  const href = await page.getByRole('link', { name: /Editar la carta/ }).getAttribute('href');
  const menuId = href?.split('/').pop() ?? '';
  expect(menuId).not.toBe('');

  // The team edits the linked menu in the Menu app but cannot delete it.
  const base = menuUrl(baseURL);
  const teamContext = await browser.newContext({ baseURL: base });
  try {
    await asAdmin(teamContext, base);
    const editor = await teamContext.newPage();
    await editor.goto(`/es/editar/${menuId}`);
    await expect(editor.getByRole('heading', { name: 'Se muestra en tu web' })).toBeVisible();
    await expect(editor.getByLabel('Nombre del negocio')).toBeVisible();
    await expect(editor.getByText('Eliminar carta', { exact: true })).toHaveCount(0);
    // The team cannot accept the terms of Menu for the owner: no box for them (decision 149).
    await expect(editor.getByLabel('Acepto las condiciones de Menu')).toHaveCount(0);

    // After the site stops showing it, the team loses access (the menu stays its owner's).
    const unlink = await request.put(`${API_URL}/admin/projects/${projectId}/site/menu-link`, {
      headers: adminHeaders(),
      data: { menuId: null },
    });
    expect(unlink.ok()).toBeTruthy();
    const gone = await editor.goto(`/es/editar/${menuId}`);
    expect(gone?.status()).toBe(404);
  } finally {
    await teamContext.close();
  }

  // The migrated menu has no accepted terms: its owner is asked on the next save, and what they
  // typed stays while the box is empty (decision 149).
  const ownerContext = await browser.newContext({ baseURL: base });
  try {
    const owner = await ownerContext.newPage();
    await signIn(owner, client, '/es');
    // Pausing never asks for the terms; putting it back online does, so the switch sends the
    // owner to the editor with the reason instead of failing silently.
    await owner.getByRole('button', { name: 'Pausar' }).click();
    await owner.getByRole('button', { name: 'Poner en línea' }).click();
    await expect(owner).toHaveURL(new RegExp(`/es/editar/${menuId}[?]terms=1$`));
    await expect(
      owner.getByText('Acepta las condiciones para volver a mostrar esta carta'),
    ).toBeVisible();
    await expect(owner.getByLabel('Nombre del negocio')).toBeVisible();
    // The reason is also at the top of the page, with a link down to the box.
    await expect(owner.getByRole('link', { name: 'Ir a las condiciones' })).toBeVisible();
    const terms = owner.getByLabel('Acepto las condiciones de Menu');
    await expect(terms).toBeVisible();
    await expect(terms).not.toBeChecked();
    // Saving with nothing changed and the box unticked never says "Saved".
    await owner.getByRole('button', { name: 'Guardar' }).click();
    await expect(owner.getByText('Guardado. La página está al día.')).toHaveCount(0);
    await expect(terms).toBeFocused();
    await owner.getByLabel('Título de la página').fill('Carta nueva');
    await owner.getByRole('button', { name: 'Guardar' }).click();
    await expect(
      owner.getByText('Acepta las condiciones de Menu para guardar tus cambios.'),
    ).toBeVisible();
    await expect(terms).toBeFocused();
    await expect(owner.getByLabel('Título de la página')).toHaveValue('Carta nueva');
    await terms.check();
    await owner.getByRole('button', { name: 'Guardar' }).click();
    await expect(owner.getByText('Guardado. La página está al día.')).toBeVisible();
    // Accepted: the box is gone and a later save goes through without it.
    await expect(owner.getByLabel('Acepto las condiciones de Menu')).toHaveCount(0);
    await owner.getByLabel('Título de la página').fill('Carta de otoño');
    await owner.getByRole('button', { name: 'Guardar' }).click();
    await expect(owner.getByText('Guardado. La página está al día.')).toBeVisible();
  } finally {
    await ownerContext.close();
  }
});

test('a menu that does not fit stays on the site, and the team sees why', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const tag = runTag();
  const { projectId } = await legacySite(request, tag, 'bad', 'Mira www.bar.example');

  const adminContext = await browser.newContext();
  try {
    await asAdmin(adminContext, baseURL ?? 'http://localhost:3001');
    const team = await adminContext.newPage();
    await team.goto(`${baseURL}/es/admin/projects/${projectId}`);
    await team.getByRole('button', { name: 'Pasar la carta antigua' }).click();
    await expect(team.getByText(/problema impide pasarla/)).toBeVisible();

    await team.reload();
    // Still legacy: the move is offered again, with the note of what did not fit.
    await expect(team.getByRole('button', { name: 'Pasar la carta antigua' })).toBeVisible();
    await expect(team.getByText(/La carta antigua no se pudo pasar/)).toBeVisible();
    await expect(team.locator('pre').filter({ hasText: 'menu.intro' })).toBeVisible();
    await expect(team.getByText(/La carta antigua se pasó a la app Carta el/)).toHaveCount(0);
  } finally {
    await adminContext.close();
  }
});
