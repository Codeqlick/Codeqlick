import { expect, test } from '@playwright/test';
import { accountUrl, linkIn, mailTo, runTag } from './helpers';
import { testPng } from './images';

test('"Start for free" on the home page ends in the console, on codeqlick.com', async ({
  page,
  baseURL,
}) => {
  const tag = runTag();
  const email = `e2e-start-${tag}@codeqlick.test`;

  await page.goto('/es');
  await page.locator('#main').getByRole('link', { name: 'Empieza gratis' }).first().click();
  await page.getByLabel('Nombre', { exact: true }).fill(`Grace ${tag}`);
  await page.getByLabel('Nombre de usuario').fill(`grace_${tag}`);
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(`signup-pass-${tag}-0`);
  await page.getByLabel('Repite la contraseña').fill(`signup-pass-${tag}-0`);
  await page.getByLabel(/He leído y acepto/).check();
  await page.getByRole('button', { name: 'Crear mi cuenta' }).click();
  await expect(page.getByRole('heading', { name: 'Revisa tu correo' })).toBeVisible();

  const mail = await mailTo(email, /Confirma/);
  await page.goto(linkIn(mail, accountUrl('/es/register/confirm')));
  await page.getByRole('button', { name: 'Confirmar y entrar' }).click();
  // Not the client portal (the website's usual landing): the sign-up carried on to the console,
  // as the website's own client, and on the main host (architecture 6.3.1).
  const main = new URL(baseURL ?? 'http://localhost:3000');
  await page.waitForURL((url) => url.host === main.host && url.pathname === '/es/console');
  await expect(page).not.toHaveURL(/\/portal/);
});

test('a visitor signs up, confirms their email and lands in the portal', async ({ page }) => {
  const tag = runTag();
  const email = `e2e-signup-${tag}@codeqlick.test`;

  await page.goto('/es/register');
  await page.getByLabel('Nombre', { exact: true }).fill(`Ada ${tag}`);
  // Every new account chooses its username: the page says whether it is free, capitals kept.
  const chosen = page.getByLabel('Nombre de usuario');
  await chosen.fill('Admin');
  await expect(page.getByText('Ese nombre está reservado. Prueba con otro.')).toBeVisible();
  await chosen.fill(`Ada_${tag}`);
  await expect(page.getByText(`@Ada_${tag} está libre.`)).toBeVisible();
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(`signup-pass-${tag}-0`);
  await page.getByLabel('Repite la contraseña').fill(`signup-pass-${tag}-0`);
  await page.getByLabel(/He leído y acepto/).check();
  await page.getByRole('button', { name: 'Crear mi cuenta' }).click();
  await expect(page.getByRole('heading', { name: 'Revisa tu correo' })).toBeVisible();

  // The confirmation email's link (on the account host, decision 108) finishes the account and
  // signs the person in there.
  const mail = await mailTo(email, /Confirma/);
  await page.goto(linkIn(mail, accountUrl('/es/register/confirm')));
  await page.getByRole('button', { name: 'Confirmar y entrar' }).click();
  await page.waitForURL(/account\.[^/]+\/es$/);
  await expect(page.getByText(`Sesión iniciada como Ada ${tag}`)).toBeVisible();
  await expect(page.getByText(`@Ada_${tag} · Sesión iniciada como ${email}`)).toBeVisible();

  // The website's portal signs them in through the account host, without asking.
  await page.goto('/es/portal');
  await expect(page).toHaveURL(/\/es\/portal$/);
  await expect(page.getByText(`Sesión iniciada como Ada ${tag}`)).toBeVisible();

  // Changing it: reserved names are refused, and only changing its capitals is allowed.
  await page.goto(accountUrl('/es/profile'));
  const username = page.getByLabel('Nombre de usuario');
  await username.fill('admin');
  await expect(page.getByText('Ese nombre está reservado. Prueba con otro.')).toBeVisible();
  await username.fill(`ada_${tag}`);
  await expect(page.getByText(`@ada_${tag} está libre.`)).toBeVisible();
  await page.getByRole('button', { name: 'Guardar nombre de usuario' }).click();
  await expect(page.getByText(`Listo: ahora eres @ada_${tag}.`)).toBeVisible();
  await page.goto(accountUrl('/es'));
  await expect(page.getByText(`@ada_${tag} · Sesión iniciada como ${email}`)).toBeVisible();
  await page.goto(accountUrl('/es/profile'));

  // A profile photo: it replaces the initials in the account and in the header.
  await page.getByLabel('Elegir foto').setInputFiles({
    name: 'me.png',
    mimeType: 'image/png',
    buffer: testPng(900),
  });
  await expect(page.getByText('Foto de perfil guardada.')).toBeVisible();
  await expect(page.locator('img[src^="/avatar/"]').first()).toBeVisible();
  await page.getByRole('button', { name: 'Quitar foto' }).click();
  await expect(page.locator('img[src^="/avatar/"]')).toHaveCount(0);
});
