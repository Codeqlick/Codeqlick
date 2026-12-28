import { expect, test } from './fixtures';
import { adminHeaders, API_URL, apiLogin, linkIn, mailTo, runTag, signIn } from './helpers';

/**
 * A link the API writes in an email goes to the console on codeqlick.com (architecture 6.3.1):
 * `CLOUD_URL` is the website's own address. A team's invitation is followed as a person would,
 * signed out first, then signed in, and ends on the invitation page of the main host.
 */
test('a team invitation’s email link opens on the main host and survives signing in', async ({
  page,
  request,
  baseURL,
}) => {
  const tag = runTag();
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  const owner = { email: `e2e-owner-${tag}@codeqlick.test`, password: `owner-${tag}-pass-0` };
  const mate = { email: `e2e-mate-${tag}@codeqlick.test`, password: `mate-${tag}-pass-00` };
  const ids: string[] = [];
  for (const [user, name] of [
    [owner, 'Owner'],
    [mate, 'Mate'],
  ] as const) {
    const created = await request.post(`${API_URL}/admin/users`, {
      headers: adminHeaders(),
      data: { ...user, name: `${name} ${tag}`, role: 'CLIENT', locale: 'en' },
    });
    expect(created.ok()).toBeTruthy();
    ids.push(((await created.json()) as { id: string }).id);
  }

  try {
    const auth = { Authorization: `Bearer ${await apiLogin(request, owner)}` };
    const slug = `e2e-invite-${tag}`;
    const team = await request.post(`${API_URL}/cloud/teams`, {
      headers: auth,
      data: { name: `Invite ${tag}`, slug, acceptTerms: true, termsVersion: '2026-12-22' },
    });
    expect(team.status()).toBe(201);
    const invited = await request.post(`${API_URL}/cloud/teams/${slug}/invites`, {
      headers: auth,
      data: { email: mate.email, role: 'MEMBER', locale: 'en' },
    });
    expect(invited.status()).toBe(201);

    const link = linkIn(await mailTo(mate.email, /invited you/), origin);
    const url = new URL(link);
    expect(url.pathname).toBe('/en/invite');
    expect(url.hostname).not.toMatch(/^cloud\./);

    // Signed out: the link asks for sign-in and comes back to the invitation.
    await page.goto(link);
    await expect(page).toHaveURL(/\/en\/login/);
    const next = new URL(page.url()).searchParams.get('next');
    expect(next).toBe(`/en/invite${url.search}`);

    await signIn(page, mate, next!);
    await expect(page).toHaveURL(new RegExp(`^${origin}/en/invite\\?token=`));
    await expect(page.getByRole('heading', { level: 1, name: 'Join a team' })).toBeVisible();
  } finally {
    for (const id of ids) {
      await request.patch(`${API_URL}/admin/users/${id}`, {
        headers: adminHeaders(),
        data: { isActive: false },
      });
    }
  }
});
