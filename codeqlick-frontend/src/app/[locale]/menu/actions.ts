'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { localeOrDefault } from '@/i18n/locale';
import { SITE_LOCALES } from '@/i18n/routing';
import { isApiError } from '@/lib/api/errors';
import { MAX_IMAGE_BYTES } from '@/lib/api/media';
import {
  checkMenuSlug,
  createMenu,
  deleteMenu,
  getMenu,
  listMenus,
  menuPlanLink,
  reportMenu,
  setMenuItemFlags,
  updateMenuSettings,
  uploadMenuLogo,
  uploadMenuPhoto,
  type MenuTermsInput,
} from '@/lib/api/menus';
import { formString, formValues, type FormState } from '@/lib/forms';
import {
  contentForApi,
  hasWrittenContent,
  issueKind,
  mapIssuePaths,
  MENU_REPORT_REASONS,
  type MenuAppearance,
  type MenuContent,
  type MenuHours,
  type MenuReportReason,
  type MenuSettings,
  type MenuView,
} from '@/lib/menu';
import { appPath } from '@/lib/webapp-request';

/** What the editor sends to be saved. `revision` is the one it loaded (none for a new menu). */
export type SaveMenuInput = {
  id: string | null;
  revision: number;
  settings: MenuSettings;
  content: MenuContent;
  /** The logo and accent colour that changed (null removes one); only an existing menu has them. */
  appearance?: Partial<MenuAppearance>;
  /** The weekly hours, only when they changed (null removes them). */
  openingHours?: MenuHours | null;
  /** What changed since it was loaded: only that is sent. */
  changed: { settings: boolean; content: boolean };
  /** The terms box (decision 149): ticked, and the version the person was shown. */
  terms?: { accepted: boolean; version: string };
  /** The only change is pausing: sent alone, so the terms are not asked for it. */
  pauseOnly?: boolean;
};

export type SaveMenuResult =
  | { ok: true; menu: MenuView }
  | {
      ok: false;
      reason:
        | 'invalid'
        | 'stale'
        | 'limit'
        | 'slugLimit'
        | 'suspended'
        | 'notFound'
        | 'failed'
        // The terms of Menu must be accepted (a menu without the current version), or changed
        // since the page loaded: the editor shows the box again, with what was typed.
        | 'termsRequired'
        | 'termsChanged';
      /** Field errors by path, already in the person's language. */
      errors: Record<string, string>;
      /** With `termsChanged`: the current version, when it could be read. */
      termsVersion?: string;
    };

/**
 * Pages that show a menu: its public page in both languages, the app's own list and, when a
 * website shows the menu, the portal and admin pages that tell its state (architecture 4.20, 2b).
 */
function revalidateMenu(slugs: readonly string[], shownOnSite = false) {
  for (const locale of SITE_LOCALES) {
    revalidatePath(`/${locale}/menu`);
    if (shownOnSite) {
      revalidatePath(`/${locale}/portal`, 'layout');
      revalidatePath(`/${locale}/admin`, 'layout');
    }
    for (const slug of slugs) revalidatePath(`/${locale}/menu/${slug}`);
  }
}

type EditorT = (key: string) => string;

/** An API field error in the person's language. */
function friendly(message: string, t: EditorT): string {
  const kind = issueKind(message);
  return kind === 'other' ? message : t(`issues.${kind}`);
}

/** Turns what the API refused into the editor's result. */
function failure(error: unknown, t: EditorT): Extract<SaveMenuResult, { ok: false }> {
  if (!isApiError(error)) return { ok: false, reason: 'failed', errors: {} };
  if (error.status === 422 || error.status === 400) {
    const errors = Object.fromEntries(
      Object.entries(mapIssuePaths(error.errors)).map(([path, message]) => [
        path,
        // Said by where it is: one message for whatever the API refuses in a day's hours.
        path.startsWith('openingHours') ? t('issues.hours') : friendly(message, t),
      ]),
    );
    return { ok: false, reason: 'invalid', errors };
  }
  if (error.status === 409) {
    if (error.code === 'STALE_REVISION') return { ok: false, reason: 'stale', errors: {} };
    if (error.code === 'MENU_LIMIT') return { ok: false, reason: 'limit', errors: {} };
    if (error.code === 'SLUG_CHANGE_LIMIT') return { ok: false, reason: 'slugLimit', errors: {} };
    if (error.code === 'MENU_TERMS_REQUIRED') {
      return { ok: false, reason: 'termsRequired', errors: {} };
    }
    if (error.code === 'MENU_TERMS_CHANGED')
      return { ok: false, reason: 'termsChanged', errors: {} };
    return { ok: false, reason: 'invalid', errors: { slug: t('issues.taken') } };
  }
  if (error.status === 403) return { ok: false, reason: 'suspended', errors: {} };
  if (error.status === 404) return { ok: false, reason: 'notFound', errors: {} };
  return { ok: false, reason: 'failed', errors: {} };
}

function settingsBody(settings: MenuSettings): MenuSettings {
  const { slug, kind, businessName, language, currency } = settings;
  return {
    slug: slug.trim(),
    kind,
    businessName: businessName.trim(),
    language,
    currency,
    title: settings.title.trim(),
    intro: settings.intro.trim(),
    address: settings.address.trim(),
    openingNote: settings.openingNote.trim(),
    note: settings.note.trim(),
    enabled: Boolean(settings.enabled),
    indexable: Boolean(settings.indexable),
  };
}

/** Only what the editor says changed: a missing field leaves the menu's as it is. */
function appearanceBody(changed: Partial<MenuAppearance> = {}): Partial<MenuAppearance> {
  const body: Partial<MenuAppearance> = {};
  if (changed.logo !== undefined) body.logo = changed.logo;
  if (changed.accentColor !== undefined) body.accentColor = changed.accentColor;
  return body;
}

/**
 * Creates a menu (then opens it) or saves the changes of one: a single `PATCH` with the settings,
 * the content when it changed and the revision the editor loaded, written together by the API.
 */
export async function saveMenuAction(
  locale: string,
  input: SaveMenuInput,
): Promise<SaveMenuResult> {
  const lang = localeOrDefault(locale);
  const translate = await getTranslations({ locale: lang, namespace: 'Menu.editor' });
  const t: EditorT = (key) => translate(key as never);
  const settings = settingsBody(input.settings);
  const content = contentForApi(input.content, settings.kind);
  const appearance = appearanceBody(input.appearance);
  // Only when changed: a missing field leaves them as they are.
  const hours = input.openingHours === undefined ? {} : { openingHours: input.openingHours };
  const settingsExtras = Object.keys(appearance).length > 0 || input.openingHours !== undefined;
  // The terms go only when ticked, with the version the person saw (the API checks it).
  const terms: MenuTermsInput = input.terms?.accepted
    ? { acceptTerms: true, termsVersion: input.terms.version }
    : {};
  try {
    if (!input.id) {
      // A menu nobody has written in yet starts from the API's own empty content.
      // English texts count too: typed before the original, the API answers 422 for it.
      const written = hasWrittenContent(content);
      const created = await createMenu({ ...settings, ...(written ? { content } : {}), ...terms });
      revalidateMenu([created.slug]);
      redirect(await appPath(`/${lang}/menu/editar/${created.id}?created=1`, lang));
    }
    // One call: settings and content are written together, in one transaction. A failure
    // writes nothing, so the revision the editor holds stays the right one.
    const menu: MenuView =
      input.pauseOnly && !terms.acceptTerms && !settingsExtras
        ? await updateMenuSettings(input.id, { revision: input.revision, enabled: false })
        : input.changed.settings || input.changed.content || settingsExtras || terms.acceptTerms
          ? await updateMenuSettings(input.id, {
              ...settings,
              ...appearance,
              ...hours,
              revision: input.revision,
              ...(input.changed.content ? { content } : {}),
              ...terms,
            })
          : await getMenu(input.id);
    // A renamed menu's old link now redirects: refresh it too (newest first, from the API).
    const old = menu.redirects?.[0]?.slug;
    revalidateMenu(old && old !== menu.slug ? [menu.slug, old] : [menu.slug], Boolean(menu.site));
    return { ok: true, menu };
  } catch (error) {
    // `redirect` throws its own signal: let it through.
    if (!isApiError(error)) throw error;
    const result = failure(error, t);
    if (result.reason === 'termsChanged') {
      // The page was loaded before a new version: tell the editor which one to ask for now.
      const current = await listMenus().then(
        (list) => list.termsVersion,
        () => undefined,
      );
      if (current) result.termsVersion = current;
    }
    return result;
  }
}

/** The slug field's live check. */
export async function checkSlugAction(
  slug: string,
  menuId: string | null,
): Promise<{ available: boolean; reason?: 'taken' | 'reserved' | 'invalid' } | null> {
  try {
    return await checkMenuSlug(slug.slice(0, 80), menuId ?? undefined);
  } catch {
    return null;
  }
}

export type UploadMenuPhotoResult = { ok: true; photo: string } | { ok: false; message: string };
export type UploadMenuLogoResult = { ok: true; logo: string } | { ok: false; message: string };

/** Why the API refused an image, as the key of its message (the same ones for photos and logo). */
function uploadProblem(error: unknown) {
  const status = isApiError(error) ? error.status : 0;
  if (status === 400) return 'notImage';
  if (status === 413) return 'tooBig';
  if (status === 404) return 'notFound';
  if (status === 429) return 'rateLimited';
  if (isApiError(error) && error.code === 'MENU_PHOTO_LIMIT') return 'storedLimit';
  return 'failed';
}

/**
 * Sends an image as soon as it is picked. Nothing is published and nothing is revalidated: the
 * menu changes when it is saved. Every failure is an answer (never a redirect), so what was typed
 * in the editor stays.
 */
async function sendImage<T>(
  locale: string,
  namespace: 'Menu.editor.photo' | 'Menu.editor.logo',
  formData: FormData,
  send: (file: File) => Promise<T>,
): Promise<({ ok: true } & T) | { ok: false; message: string }> {
  const t = await getTranslations({ locale: localeOrDefault(locale), namespace });
  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: t('notImage') };
  if (file.size > MAX_IMAGE_BYTES) return { ok: false, message: t('tooBig') };
  try {
    return { ok: true, ...(await send(file)) };
  } catch (error) {
    return { ok: false, message: t(uploadProblem(error)) };
  }
}

/** The photo of an item. */
export async function uploadMenuPhotoAction(
  locale: string,
  menuId: string,
  formData: FormData,
): Promise<UploadMenuPhotoResult> {
  return sendImage(locale, 'Menu.editor.photo', formData, async (file) => {
    const { photo } = await uploadMenuPhoto(menuId, file);
    return { photo };
  });
}

/** The menu's logo (architecture 4.20, 3b). */
export async function uploadMenuLogoAction(
  locale: string,
  menuId: string,
  formData: FormData,
): Promise<UploadMenuLogoResult> {
  return sendImage(locale, 'Menu.editor.logo', formData, async (file) => {
    const { logo } = await uploadMenuLogo(menuId, file);
    return { logo };
  });
}

/** Pauses a menu or puts it online again (the revision is read first: the list has none). */
export async function toggleMenuAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  const id = formString(formData, 'id');
  const enabled = formString(formData, 'enabled') === 'on';
  let problem: 'terms' | 'failed' | null = null;
  try {
    const menu = await getMenu(id);
    await updateMenuSettings(id, { enabled, revision: menu.revision });
    revalidateMenu([menu.slug], Boolean(menu.site));
  } catch (error) {
    revalidatePath(`/${locale}/menu`);
    // Putting a menu back online asks its owner for the terms of Menu (decision 149).
    problem = isApiError(error) && error.code === 'MENU_TERMS_REQUIRED' ? 'terms' : 'failed';
  }
  // `redirect` throws: outside the try. Every answer lands on a clean list URL, so a message of
  // an earlier try never stays next to a later success.
  if (problem === null) redirect(await appPath(`/${locale}/menu`, locale));
  if (problem === 'terms') {
    redirect(await appPath(`/${locale}/menu/editar/${encodeURIComponent(id)}?terms=1`, locale));
  }
  if (problem) redirect(await appPath(`/${locale}/menu?error=toggle`, locale));
}

/** Sends the person to Stripe: Checkout to take the paid plan, or the customer portal (3e). */
export async function menuBillingAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  const kind = formString(formData, 'kind') === 'portal' ? 'portal' : 'checkout';
  let url: string;
  try {
    url = (await menuPlanLink(kind, locale)).url;
  } catch (error) {
    // Stripe already has a subscription (another tab, or one the page doesn't know of yet), or it
    // didn't open.
    const open = isApiError(error) && error.code === 'MENU_PLAN_ON';
    redirect(await appPath(`/${locale}/menu/plan?billing=${open ? 'open' : 'error'}`, locale));
  }
  redirect(url);
}

/** Deletes a menu: its content and old links go with it. Back to the app's home. */
export async function deleteMenuAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  const id = formString(formData, 'id');
  // The slug comes from the API, never from the form.
  const menu = await getMenu(id).catch(() => null);
  await deleteMenu(id).catch(() => undefined);
  revalidateMenu(
    menu ? [menu.slug, ...(menu.redirects ?? []).map((r) => r.slug)] : [],
    Boolean(menu?.site),
  );
  redirect(await appPath(`/${locale}/menu`, locale));
}

/** The availability page's two switches: sold out and hidden, saved at once. */
export async function setItemFlagAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  const id = formString(formData, 'id');
  const key = formString(formData, 'key');
  const field = formString(formData, 'field');
  const value = formString(formData, 'value') === 'on';
  if (field !== 'soldOut' && field !== 'hidden') return;
  try {
    await setMenuItemFlags(id, key, { [field]: value });
    const menu = await getMenu(id).catch(() => null);
    revalidateMenu(menu ? [menu.slug] : [], Boolean(menu?.site));
  } catch {
    // The page reloads with what the API has.
  }
  revalidatePath(`/${locale}/menu/disponibilidad/${id}`);
}

/** Nobody fills in a report form this fast (see the contact form). */
const MIN_FILL_MS = 3000;

/** The public report form: stored for the team, who decide (nothing happens by itself). */
export async function reportMenuAction(
  locale: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Menu.report' });
  const tv = await getTranslations({ locale: lang, namespace: 'Validation' });
  const values = formValues(formData, ['website', 'renderedAt']);
  const slug = formString(formData, 'slug').toLowerCase().replace(/^\/+/, '');
  const reason = formString(formData, 'reason') as MenuReportReason;
  const details = formString(formData, 'details');
  const email = formString(formData, 'email');
  const renderedAt = Number(formString(formData, 'renderedAt'));
  const fieldErrors: Record<string, string> = {};
  if (slug.length < 3) fieldErrors.slug = tv('required');
  if (!MENU_REPORT_REASONS.includes(reason)) fieldErrors.reason = tv('choice');
  if (details.length < 10 || details.length > 1000) fieldErrors.details = t('detailsHint');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fieldErrors.email = tv('email');
  if (Object.keys(fieldErrors).length > 0) {
    return { status: 'error', message: t('invalid'), fieldErrors, values };
  }
  const tooFast = !Number.isFinite(renderedAt) || Date.now() - renderedAt < MIN_FILL_MS;
  try {
    await reportMenu({
      slug,
      reason,
      details,
      email: email || undefined,
      // A form filled in faster than a person could goes to the API's honeypot.
      website: tooFast ? 'fast' : formString(formData, 'website') || undefined,
    });
  } catch (error) {
    const status = isApiError(error) ? error.status : 0;
    if (status === 404) {
      return {
        status: 'error',
        message: t('notFound'),
        fieldErrors: { slug: t('notFound') },
        values,
      };
    }
    if (status === 429) return { status: 'error', message: t('tooMany'), values };
    if (status === 400 || status === 422) {
      return { status: 'error', message: t('invalid'), values };
    }
    return { status: 'error', message: t('failed'), values };
  }
  return { status: 'success', message: t('sent') };
}
