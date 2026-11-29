import 'server-only';
import { apiFetch } from './client';
import type { ManagedSite, ManagedSiteRevision, SiteMenuMigration } from './types';

const path = (projectId: string) => `/admin/projects/${encodeURIComponent(projectId)}/site`;

export function adminListSites() {
  return apiFetch<ManagedSite[]>('/admin/sites', { auth: 'required' });
}

/** `{ exists: false }` when the project has no managed site. */
export function adminGetSite(projectId: string) {
  return apiFetch<ManagedSite | { exists: false }>(path(projectId), { auth: 'required' });
}

export function adminCreateSite(
  projectId: string,
  input: { slug: string; preset: string; domain?: string | null },
) {
  return apiFetch<ManagedSite>(path(projectId), { method: 'POST', body: input, auth: 'required' });
}

export function adminUpdateSite(projectId: string, input: { domain: string | null }) {
  return apiFetch<ManagedSite>(path(projectId), { method: 'PATCH', body: input, auth: 'required' });
}

export function adminSaveSiteContent(projectId: string, content: unknown) {
  return apiFetch<ManagedSite>(`${path(projectId)}/content`, {
    method: 'PUT',
    body: { content },
    auth: 'required',
  });
}

/** Takes the site down: unpublished, monitor off, content deleted. */
export function adminDeleteSite(projectId: string) {
  return apiFetch<void>(path(projectId), { method: 'DELETE', auth: 'required' });
}

export function adminBuildSite(projectId: string) {
  return apiFetch<ManagedSite>(`${path(projectId)}/build`, { method: 'POST', auth: 'required' });
}

/** Turns the menu extra on or off (architecture 8.2); the site is rebuilt. */
export function adminSetSiteMenu(projectId: string, enabled: boolean) {
  return apiFetch<ManagedSite>(`${path(projectId)}/menu`, {
    method: 'PUT',
    auth: 'required',
    body: { enabled },
  });
}

/** Shows a menu of the client's account on the site's `/carta`, or stops (`null`); rebuilds it. */
export function adminSetSiteMenuLink(projectId: string, menuId: string | null) {
  return apiFetch<ManagedSite>(`${path(projectId)}/menu-link`, {
    method: 'PUT',
    auth: 'required',
    body: { menuId },
    forwardClientIp: true,
  });
}

/** Moves the site's old `content.menu` into a menu of its client and links it (4.20). */
export function adminMigrateSiteMenu(projectId: string) {
  return apiFetch<SiteMenuMigration>(`${path(projectId)}/menu/migrate`, {
    method: 'POST',
    auth: 'required',
  });
}

/** Emails last month's website report now; how many people got it. */
export function adminSendSiteReport(projectId: string) {
  return apiFetch<{ sent: number }>(`${path(projectId)}/report`, {
    method: 'POST',
    auth: 'required',
  });
}

/** Checks the site's domain now (and connects it through OVH when it can). */
export function adminCheckSiteDomain(projectId: string) {
  return apiFetch<ManagedSite>(`${path(projectId)}/domain/check`, {
    method: 'POST',
    auth: 'required',
  });
}

export function adminSiteRevisions(projectId: string) {
  return apiFetch<ManagedSiteRevision[]>(`${path(projectId)}/revisions`, { auth: 'required' });
}

export function adminRestoreSiteRevision(projectId: string, revisionId: string) {
  return apiFetch<ManagedSite>(
    `${path(projectId)}/revisions/${encodeURIComponent(revisionId)}/restore`,
    { method: 'POST', auth: 'required' },
  );
}

export type OnboardResult = {
  projectId: string;
  client: { id: string; created: boolean; invitationSent?: boolean };
  site: ManagedSite;
  monitoring: boolean;
};

export function adminOnboardSite(input: {
  name: string;
  email: string;
  locale: 'es' | 'en';
  businessName: string;
  slug: string;
  preset: string;
  domain?: string | null;
  leadId?: string;
}) {
  return apiFetch<OnboardResult>('/admin/sites/onboard', {
    method: 'POST',
    body: input,
    auth: 'required',
  });
}
