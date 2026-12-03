'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { updateMe, updatePreferences } from '@/lib/api/auth';
import { isApiError } from '@/lib/api/errors';
import { EMAIL_SETTING_KINDS } from '@/lib/email-settings';
import type { FormState } from '@/lib/forms';

/**
 * The account site's own actions (architecture 6.5, decision 108): the language of the emails
 * and the optional emails (one switch at a time).
 */

async function done(locale: AppLocale, work: () => Promise<unknown>): Promise<FormState> {
  const tc = await getTranslations({ locale, namespace: 'Common' });
  try {
    await work();
  } catch (error) {
    if (isApiError(error) && error.status === 401) redirect(`/${locale}/login`);
    return { status: 'error', message: tc('genericError') };
  }
  revalidatePath(`/${locale}`, 'layout');
  return { status: 'success', message: tc('saved') };
}

/** The language the platform writes to the person in (English or Spanish). */
export async function emailLanguageAction(
  locale: AppLocale,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const value = formData.get('emailLocale') === 'es' ? 'es' : 'en';
  return done(locale, () => updateMe({ locale: value }));
}

/** The answer of one switch: `ok`, or the message to show next to it. */
export type EmailSwitchResult = { ok: true } | { ok: false; message: string };

/**
 * One switch of the notifications page (architecture 6.5, decision 152): saves at once with
 * `PATCH /v1/auth/preferences`. Only the kind that changed is sent, so two tabs don't undo each
 * other's switches. An unknown kind never reaches the API.
 */
export async function setEmailKindAction(
  locale: AppLocale,
  kind: string,
  enabled: boolean,
): Promise<EmailSwitchResult> {
  const tc = await getTranslations({ locale, namespace: 'Common' });
  if (!(EMAIL_SETTING_KINDS as string[]).includes(kind)) {
    return { ok: false, message: tc('genericError') };
  }
  try {
    await updatePreferences({ emails: { [kind]: enabled } });
  } catch (error) {
    if (isApiError(error) && error.status === 401) redirect(`/${locale}/login`);
    return { ok: false, message: tc('genericError') };
  }
  revalidatePath(`/${locale}`, 'layout');
  return { ok: true };
}
