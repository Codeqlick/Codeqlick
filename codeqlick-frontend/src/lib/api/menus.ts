import 'server-only';
import { cookies } from 'next/headers';
import { env } from '@/lib/env';
import { ACCESS_COOKIE } from '@/lib/auth/constants';
import type {
  MenuAppearance,
  MenuContent,
  MenuHours,
  MenuLimits,
  MenuPageLang,
  MenuPlanName,
  MenuPlanOffer,
  MenuPlanView,
  MenuReportReason,
  MenuSettings,
  MenuSummary,
  MenuTranslation,
  MenuView,
  PublicMenu,
} from '@/lib/menu';
import { apiFetch, visitorHeaders } from './client';
import { ApiError } from './errors';
import type { Paginated } from './types';

/** Menu: QR menus and catalogues (architecture 4.20). Shapes mirror the API's menus module. */

// The API limits requests per IP: what a person does in the editor sends theirs along, or
// everyone would share the web server's limit.

/** Accepting the terms of Menu (decision 149): the version shown to the person goes with it. */
export type MenuTermsInput = { acceptTerms?: true; termsVersion?: string };
export type MenuSettingsInput = Partial<MenuSettings> &
  Partial<MenuAppearance> & {
    content?: MenuContent;
    openingHours?: MenuHours | null;
  } & MenuTermsInput;
export type MenuCreateInput = MenuSettings & { content?: MenuContent } & MenuTermsInput;

export async function listMenus(): Promise<{
  items: MenuSummary[];
  limits: MenuLimits;
  /** The caller's plan (3e): `limits` are its own. */
  plan: MenuPlanName;
  /** The current version of the terms of Menu. */
  termsVersion: string;
}> {
  return apiFetch('/menus', { auth: 'required' });
}

/** The caller's plan: price, subscription and both plans' limits (architecture 4.20, 3e). */
export function getMenuPlan() {
  return apiFetch<MenuPlanView>('/menus/plan', { auth: 'required', forwardClientIp: true });
}

/**
 * The plan, when the app may offer it to this person: they are on the free one and it can be
 * bought. Null otherwise, and when it can't be read: an offer is never worth breaking a page.
 */
export async function getMenuPlanOffer(plan: MenuPlanName | undefined) {
  if (plan !== 'FREE') return null;
  const view = await getMenuPlan().catch(() => null);
  return view?.available ? view : null;
}

/**
 * The plan for the signed-out landing; cached like public content. Null while it isn't sold, and
 * when it doesn't answer soon: the landing never waits long for it.
 */
export async function getPublicMenuPlan() {
  const offer = await apiFetch<MenuPlanOffer>('/menus/plan/offer', {
    revalidate: 300,
    signal: AbortSignal.timeout(3000),
  }).catch(() => null);
  return offer?.available ? offer : null;
}

/** A link to Stripe: Checkout to subscribe, or the customer portal. */
export function menuPlanLink(kind: 'checkout' | 'portal', locale: string) {
  return apiFetch<{ url: string }>(`/menus/plan/${kind}`, {
    method: 'POST',
    auth: 'required',
    body: { locale },
    forwardClientIp: true,
  });
}

export function getMenu(id: string) {
  return apiFetch<MenuView>(`/menus/${encodeURIComponent(id)}`, { auth: 'required' });
}

export function createMenu(input: MenuCreateInput) {
  return apiFetch<MenuView>('/menus', {
    method: 'POST',
    auth: 'required',
    body: input,
    forwardClientIp: true,
  });
}

/** Saves the settings (everything but the content); `revision` is the one the person loaded. */
export function updateMenuSettings(id: string, input: MenuSettingsInput & { revision: number }) {
  return apiFetch<MenuView>(`/menus/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    auth: 'required',
    body: input,
    forwardClientIp: true,
  });
}

/**
 * Sends a photo for one of the menu's items (already shrunk in the browser). It only stores the
 * file: the menu changes when the item that names it is saved. The API limits uploads per IP, so
 * the visitor's goes along.
 */
export function uploadMenuPhoto(id: string, file: File) {
  const body = new FormData();
  body.set('file', file, 'photo.jpg');
  return apiFetch<{ photo: string }>(`/menus/${encodeURIComponent(id)}/photos`, {
    method: 'POST',
    body,
    auth: 'required',
    forwardClientIp: true,
    signal: AbortSignal.timeout(30_000),
  });
}

/** Sends the menu's logo, a PNG (architecture 4.20, 3b): stored only, like a photo. */
export function uploadMenuLogo(id: string, file: File) {
  const body = new FormData();
  body.set('file', file, 'logo.png');
  return apiFetch<{ logo: string }>(`/menus/${encodeURIComponent(id)}/logo`, {
    method: 'POST',
    body,
    auth: 'required',
    forwardClientIp: true,
    signal: AbortSignal.timeout(30_000),
  });
}

/** The quick availability switches: hide an item or mark it sold out. */
export function setMenuItemFlags(
  id: string,
  key: string,
  flags: { hidden?: boolean; soldOut?: boolean },
) {
  return apiFetch<{ revision: number }>(
    `/menus/${encodeURIComponent(id)}/items/${encodeURIComponent(key)}`,
    { method: 'PATCH', auth: 'required', body: flags, forwardClientIp: true },
  );
}

export function checkMenuSlug(slug: string, menuId?: string) {
  return apiFetch<{ available: boolean; reason?: 'taken' | 'reserved' | 'invalid' }>(
    '/menus/slug-check',
    { auth: 'required', query: { slug, menuId }, forwardClientIp: true },
  );
}

export function deleteMenu(id: string) {
  return apiFetch<void>(`/menus/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    auth: 'required',
    forwardClientIp: true,
  });
}

/** A file of the menu's QR from the API (the owner's), or null when it has none. */
async function requestMenuQr(id: string, file: 'qr.svg' | 'qr.png', type: string) {
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  if (!token) throw new ApiError(401, { title: 'Unauthorized', detail: 'Not signed in' });
  const response = await fetch(`${env.API_URL}/menus/${encodeURIComponent(id)}/${file}`, {
    // The visitor's IP, or the API's limit would be one for every owner (the web server's).
    headers: {
      ...(await visitorHeaders()),
      Authorization: `Bearer ${token}`,
      Accept: type,
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new ApiError(response.status, { title: response.statusText });
  return response;
}

/** The menu's QR as an SVG document. */
export async function fetchMenuQr(id: string): Promise<string | null> {
  return (await requestMenuQr(id, 'qr.svg', 'image/svg+xml'))?.text() ?? null;
}

/** The same QR as a 2048 px PNG (architecture 4.20, 3c). */
export async function fetchMenuQrPng(id: string): Promise<ArrayBuffer | null> {
  return (await requestMenuQr(id, 'qr.png', 'image/png'))?.arrayBuffer() ?? null;
}

export type PublicMenuResult =
  { status: 'found'; menu: PublicMenu } | { status: 'moved'; slug: string } | { status: 'missing' };

/**
 * The public page's menu. A renamed slug answers `308` with the new one in the body: read, not
 * followed, so the visitor is sent to the new address. Missing, paused and suspended are one
 * thing (the page doesn't say why).
 */
export async function getPublicMenu(
  slug: string,
  /** The page's language (`?lang=`): that translation if the menu has it. Omitted: its own. */
  lang?: MenuPageLang,
): Promise<PublicMenuResult> {
  let response: Response;
  const query = lang ? `?lang=${lang}` : '';
  try {
    response = await fetch(`${env.API_URL}/menus/p/${encodeURIComponent(slug)}${query}`, {
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      next: { revalidate: 300 },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new ApiError(503, { title: 'Service Unavailable', detail: 'API unreachable' });
  }
  if (response.status === 308 || response.status === 301 || response.status === 302) {
    try {
      const body = (await response.json()) as { slug?: string };
      if (body.slug) return { status: 'moved', slug: body.slug };
    } catch {
      const location = response.headers.get('location') ?? '';
      const slugOfLocation = location.split('/').pop();
      if (slugOfLocation) return { status: 'moved', slug: decodeURIComponent(slugOfLocation) };
    }
    return { status: 'missing' };
  }
  if (response.status === 404 || response.status === 400) return { status: 'missing' };
  if (!response.ok) throw new ApiError(response.status, { title: response.statusText });
  return { status: 'found', menu: (await response.json()) as PublicMenu };
}

export type MenuSitemapItem = {
  slug: string;
  language: 'EN' | 'ES';
  updatedAt: string;
  hasEnglish: boolean;
  /** Its translations (3d): each has an address of its own. */
  translations?: MenuTranslation[];
};

/** Every menu that may be listed in the host's sitemap. */
export async function listMenuSitemap(): Promise<MenuSitemapItem[]> {
  try {
    return (await apiFetch<{ items: MenuSitemapItem[] }>('/menus/sitemap', { revalidate: 3600 }))
      .items;
  } catch {
    // An unreachable API must not break the sitemap (or the build).
    return [];
  }
}

export function reportMenu(input: {
  slug: string;
  reason: MenuReportReason;
  details: string;
  email?: string;
  website?: string;
}) {
  return apiFetch<void>('/menus/reports', { method: 'POST', body: input, forwardClientIp: true });
}

// ── Admin ────────────────────────────────────────────────────────────────────────────────────

export type AdminMenu = {
  id: string;
  slug: string;
  businessName: string;
  kind: 'MENU' | 'CATALOGUE';
  owner: {
    id: string;
    name: string;
    email: string;
    plan: MenuPlanName;
    /** Stripe's word; null without a subscription. */
    subscriptionStatus: string | null;
  };
  enabled: boolean;
  indexable: boolean;
  suspendedAt: string | null;
  reports: number;
  updatedAt: string;
};

export type MenuReportStatus = 'OPEN' | 'CLOSED';

export type AdminMenuReport = {
  id: string;
  slug: string;
  businessName: string;
  reason: MenuReportReason;
  details: string;
  email: string | null;
  status: MenuReportStatus;
  note: string | null;
  menu: { id: string; slug: string; suspended: boolean } | null;
  createdAt: string;
  closedAt: string | null;
};

export function adminListMenus(query: { q?: string; suspended?: boolean; page?: number }) {
  return apiFetch<Paginated<AdminMenu>>('/admin/menus', {
    auth: 'required',
    query: { q: query.q, suspended: query.suspended, page: query.page, pageSize: 20 },
  });
}

export function adminListMenuReports(query: { status: MenuReportStatus; page?: number }) {
  return apiFetch<Paginated<AdminMenuReport>>('/admin/menus/reports', {
    auth: 'required',
    query: { status: query.status, page: query.page, pageSize: 20 },
  });
}

export function adminCloseMenuReport(id: string, note?: string) {
  return apiFetch<void>(`/admin/menus/reports/${encodeURIComponent(id)}/close`, {
    method: 'POST',
    auth: 'required',
    body: note ? { note } : {},
  });
}

export function adminSuspendMenu(id: string, reason: string) {
  return apiFetch<void>(`/admin/menus/${encodeURIComponent(id)}/suspend`, {
    method: 'POST',
    auth: 'required',
    body: { reason },
  });
}

export function adminUnsuspendMenu(id: string) {
  return apiFetch<void>(`/admin/menus/${encodeURIComponent(id)}/suspension`, {
    method: 'DELETE',
    auth: 'required',
  });
}
