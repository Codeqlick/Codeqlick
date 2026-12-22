'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { z } from 'zod';
import { SITE_LOCALES, type AppLocale } from '@/i18n/routing';
import { failedState, invalidState, savedState, unconfirmedDelete } from '@/lib/actions';
import {
  adminBuildSite,
  adminCheckSiteDomain,
  adminCreateSite,
  adminDeleteSite,
  adminGetSite,
  adminMigrateSiteMenu,
  adminRestoreSiteRevision,
  adminSaveSiteContent,
  adminSendSiteReport,
  adminSetSiteMenu,
  adminSetSiteMenuLink,
  adminUpdateSite,
} from '@/lib/api/managed-sites';
import { SITE_PRESETS } from '@/lib/api/types';
import { isApiError, isApiUnavailableAnswer } from '@/lib/api/errors';
import { formObject, formText, formValues, type FormState } from '@/lib/forms';

const optionalDomain = z
  .string()
  .trim()
  .toLowerCase()
  .transform((value) => value.replace(/^https?:\/\//, '').replace(/\/.*$/, '') || null);

const createSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/, 'slug'),
  preset: z.enum(SITE_PRESETS, 'choice'),
  domain: optionalDomain,
});

function revalidateSite(locale: AppLocale) {
  revalidatePath(`/${locale}/admin`, 'layout');
  revalidatePath(`/${locale}/portal`, 'layout');
}

/** A menu's link or move also changes what the Menu app says about its website. */
function revalidateMenuLink(locale: AppLocale) {
  revalidateSite(locale);
  for (const other of SITE_LOCALES) revalidatePath(`/${other}/menu`);
}

export async function createSiteAction(
  locale: AppLocale,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const parsed = createSchema.safeParse(formObject(formData, ['slug', 'preset', 'domain']));
  if (!parsed.success) return invalidState(parsed.error, locale, formData);
  try {
    await adminCreateSite(projectId, parsed.data);
  } catch (error) {
    return failedState(error, locale, formData);
  }
  revalidateSite(locale);
  return { status: 'idle' };
}

export async function updateSiteDomainAction(
  locale: AppLocale,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    await adminUpdateSite(projectId, {
      domain: optionalDomain.parse(formText(formData, 'domain')),
    });
  } catch (error) {
    return failedState(error, locale, formData);
  }
  revalidateSite(locale);
  return savedState(locale);
}

/** The content as JSON, checked by the API against the template's `Site` type. */
export async function saveSiteContentAction(
  locale: AppLocale,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const raw = formText(formData, 'content');
  let content: unknown;
  try {
    content = JSON.parse(raw);
  } catch {
    const t = await getTranslations({ locale, namespace: 'ManagedSite' });
    return {
      status: 'error',
      fieldErrors: { content: t('invalidJson') },
      values: { content: raw },
    };
  }
  try {
    await adminSaveSiteContent(projectId, content);
  } catch (error) {
    // The API names the field inside the message (`content.theme.primary: …`).
    return failedState(error, locale, formData, () => 'content');
  }
  revalidateSite(locale);
  return savedState(locale);
}

export async function buildSiteAction(
  locale: AppLocale,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    await adminBuildSite(projectId);
  } catch (error) {
    return failedState(error, locale, formData);
  }
  revalidateSite(locale);
  return { status: 'idle' };
}

/** Turns the menu extra on or off (`enabled` is the switch's new state). */
export async function setSiteMenuAction(
  locale: AppLocale,
  projectId: string,
  enabled: boolean,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    await adminSetSiteMenu(projectId, enabled);
  } catch (error) {
    return failedState(error, locale, formData);
  }
  revalidateSite(locale);
  return { status: 'idle' };
}

/** The API's refusals of a link or an unlink, in the team's language. */
async function menuLinkFailure(
  error: unknown,
  locale: AppLocale,
  formData: FormData,
): Promise<FormState> {
  if (isApiError(error)) {
    const t = await getTranslations({ locale, namespace: 'ManagedSite.menu.errors' });
    const values = formValues(formData);
    if (error.status === 409 && error.code === 'MENU_EXTRA_OFF')
      return { status: 'error', message: t('extraOff'), values };
    if (error.status === 409 && error.code === 'MENU_LINKED')
      return { status: 'error', message: t('taken'), values };
    if (error.status === 422) return { status: 'error', message: t('english'), values };
    if (error.status === 404) return { status: 'error', message: t('notFound'), values };
  }
  return failedState(error, locale, formData);
}

/** Shows the chosen menu of the client's account on `/carta`. An empty choice never unlinks. */
export async function setSiteMenuLinkAction(
  locale: AppLocale,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const chosen = formText(formData, 'menuId');
  if (chosen === '') {
    const tv = await getTranslations({ locale, namespace: 'Validation' });
    return { status: 'error', fieldErrors: { menuId: tv('required') } };
  }
  try {
    await adminSetSiteMenuLink(projectId, chosen);
  } catch (error) {
    return menuLinkFailure(error, locale, formData);
  }
  revalidateMenuLink(locale);
  return { status: 'idle' };
}

/** Stops showing the menu, once the box "Yes, stop showing it" is ticked. */
export async function unlinkSiteMenuAction(
  locale: AppLocale,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const unconfirmed = await unconfirmedDelete(locale, formData);
  if (unconfirmed) return unconfirmed;
  try {
    await adminSetSiteMenuLink(projectId, null);
  } catch (error) {
    return menuLinkFailure(error, locale, formData);
  }
  revalidateMenuLink(locale);
  return { status: 'idle' };
}

/** Moves the site's old menu into a menu of its client (the answer says what happened). */
export async function migrateSiteMenuAction(
  locale: AppLocale,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  let result;
  try {
    result = await adminMigrateSiteMenu(projectId);
  } catch (error) {
    return failedState(error, locale, formData);
  }
  revalidateMenuLink(locale);
  const t = await getTranslations({ locale, namespace: 'ManagedSite' });
  if (result.result === 'MIGRATED') return { status: 'success', message: t('menu.migrated') };
  if (result.result === 'SKIPPED') return { status: 'success', message: t('menu.skipped') };
  return {
    status: 'error',
    message: t('menu.needsAttention', { count: result.issues.length }),
  };
}

export async function checkSiteDomainAction(
  locale: AppLocale,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    await adminCheckSiteDomain(projectId);
  } catch (error) {
    return failedState(error, locale, formData);
  }
  revalidateSite(locale);
  return { status: 'idle' };
}

export async function restoreSiteRevisionAction(
  locale: AppLocale,
  projectId: string,
  revisionId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    await adminRestoreSiteRevision(projectId, revisionId);
  } catch (error) {
    return failedState(error, locale, formData);
  }
  revalidateSite(locale);
  return { status: 'idle' };
}

/** Sends last month's website report to the client now. */
export async function sendSiteReportAction(
  locale: AppLocale,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  let sent: number;
  try {
    ({ sent } = await adminSendSiteReport(projectId));
  } catch (error) {
    return failedState(error, locale, formData);
  }
  const t = await getTranslations({ locale, namespace: 'ManagedSite' });
  return {
    status: 'success',
    message: sent > 0 ? t('reportSent', { count: sent }) : t('reportNobody'),
  };
}

/** Takes the site down after its domain (or name, without one) was typed: unpublished, monitor off, content deleted. */
export async function deleteSiteAction(
  locale: AppLocale,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const site = await adminGetSite(projectId);
  if ('exists' in site) return { status: 'idle' };
  const unconfirmed = await unconfirmedDelete(locale, formData, site.domain ?? site.slug);
  if (unconfirmed) return unconfirmed;
  try {
    await adminDeleteSite(projectId);
  } catch (error) {
    // Refused while the client pays the maintenance plan, or Stripe couldn't be asked.
    const paying = isApiError(error) && error.status === 409;
    // The builder answers 503 too: only the plan's is told apart, by its words.
    const stripeDown =
      isApiUnavailableAnswer(error) &&
      isApiError(error) &&
      error.detail?.startsWith("We couldn't cancel");
    if (paying || stripeDown) {
      const t = await getTranslations({ locale, namespace: 'ManagedSite' });
      return { status: 'error', message: t(paying ? 'deletePaying' : 'deletePlanFailed') };
    }
    return failedState(error, locale, formData);
  }
  revalidateSite(locale);
  const t = await getTranslations({ locale, namespace: 'ManagedSite' });
  return { status: 'success', message: t('deleted') };
}
