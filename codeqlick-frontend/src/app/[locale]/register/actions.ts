'use server';

import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { localeOrDefault } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import {
  acceptInvitation,
  checkSignupUsername,
  confirmSignup,
  register,
  type UsernameCheck,
} from '@/lib/api/auth';
import {
  isApiError,
  isBreachedPasswordError,
  isCaptchaError,
  isDisposableEmailError,
} from '@/lib/api/errors';
import type { AuthTokens } from '@/lib/api/types';
import { safeNextPath, setAuthCookies } from '@/lib/auth/session';
import { siteLocale } from '@/i18n/routing';
import { webappUrl } from '@/lib/webapp-seo';
import { WEBAPPS, type Webapp } from '@/lib/webapps';
import { homeAfterSignIn, requestWebapp, shortNext } from '@/lib/webapp-request';
import { formString, zodFieldErrors, type FormState } from '@/lib/forms';
import { registerSchema } from '@/lib/schemas/auth';
import { isValidUsername, normalizeUsername, usernameReason } from '@/lib/username';

/** What the form keeps after an error: never the passwords. */
function kept(formData: FormData) {
  return {
    name: formString(formData, 'name'),
    username: formString(formData, 'username'),
    email: formString(formData, 'email'),
  };
}

/**
 * The API's answer about the username, as the field's error: taken (409), or invalid or reserved
 * (400). `afterSignup`: the confirmation link, where "taken" means someone took it meanwhile.
 */
async function usernameFailure(
  locale: AppLocale,
  error: unknown,
  formData: FormData,
  afterSignup = false,
): Promise<FormState | null> {
  if (!isApiError(error) || (error.status !== 400 && error.status !== 409)) return null;
  const reason = usernameReason(error.fieldErrors.username);
  if (!reason) return null;
  const tu = await getTranslations({ locale, namespace: 'Account.username' });
  const t = await getTranslations({ locale, namespace: 'Register' });
  const message = reason === 'taken' && afterSignup ? t('usernameTakenSinceSignup') : tu(reason);
  return { status: 'error', fieldErrors: { username: message }, values: kept(formData) };
}

async function failure(locale: AppLocale, error: unknown, formData: FormData): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'Register' });
  const username = await usernameFailure(locale, error, formData);
  if (username) return username;
  if (isCaptchaError(error))
    return { status: 'error', message: t('captcha'), values: kept(formData) };
  if (isBreachedPasswordError(error)) {
    const tv = await getTranslations({ locale, namespace: 'Validation' });
    return {
      status: 'error',
      fieldErrors: { password: tv('breachedPassword') },
      values: kept(formData),
    };
  }
  if (isDisposableEmailError(error)) {
    return {
      status: 'error',
      fieldErrors: { email: t('disposableEmail') },
      values: kept(formData),
    };
  }
  const status = isApiError(error) ? error.status : 0;
  const message =
    status === 400 ? t('invalidLink') : status === 429 ? t('rateLimited') : t('error');
  return { status: 'error', message, values: kept(formData) };
}

/**
 * The sign-up form. With an invitation (its token proves the email) the account is theirs and
 * they are signed in at once; otherwise the API emails the link that confirms it.
 */
export async function registerAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const locale = localeOrDefault(formData.get('locale'));
  const invitation = formString(formData, 'invitation');
  const parsed = registerSchema.safeParse({
    name: formString(formData, 'name'),
    username: normalizeUsername(formString(formData, 'username')),
    email: formString(formData, 'email'),
    password: formData.get('password') ?? '',
    confirmPassword: formData.get('confirmPassword') ?? '',
    acceptPrivacy: formData.get('acceptPrivacy') === 'on',
  });
  if (!parsed.success) {
    const tv = await getTranslations({ locale, namespace: 'Validation' });
    return {
      status: 'error',
      fieldErrors: zodFieldErrors(parsed.error, (key) => tv(key)),
      values: kept(formData),
    };
  }
  const { name, username, email, password } = parsed.data;
  if (!isValidUsername(username)) {
    const tu = await getTranslations({ locale, namespace: 'Account.username' });
    return { status: 'error', fieldErrors: { username: tu('invalid') }, values: kept(formData) };
  }

  if (invitation) {
    let tokens: AuthTokens;
    try {
      tokens = await acceptInvitation({
        token: invitation,
        name,
        username,
        password,
        locale,
        acceptPrivacy: true,
      });
    } catch (error) {
      return failure(locale, error, formData);
    }
    await setAuthCookies(tokens);
    redirect(
      (await shortNext(safeNextPath(formData.get('next'), locale), locale)) ??
        (await homeAfterSignIn(locale, tokens.user.role)),
    );
  }

  try {
    await register({
      name,
      username,
      email,
      password,
      locale,
      acceptPrivacy: true,
      website: formString(formData, 'website'),
      // From an app's host, or on the account host the app the sign-up started from (decision 108).
      app: (await requestWebapp()) ?? formApp(formData),
      captcha: formString(formData, 'captcha') || undefined,
    });
  } catch (error) {
    return failure(locale, error, formData);
  }
  redirect(`/${locale}/register?sent=${encodeURIComponent(email)}`);
}

/**
 * Live check while typing on the sign-up forms (nobody is signed in): free, taken, reserved or not
 * valid. Null when the API can't be asked.
 */
export async function checkSignupUsernameAction(raw: string): Promise<UsernameCheck | null> {
  const username = normalizeUsername(raw);
  if (!isValidUsername(username)) return { username, available: false, reason: 'invalid' };
  try {
    return await checkSignupUsername(username);
  } catch {
    return null;
  }
}

/** The app a form names (`app`), when it is one of ours. */
function formApp(formData: FormData): Webapp | undefined {
  const value = formString(formData, 'app');
  return WEBAPPS.find((app) => app === value);
}

/**
 * The button on the confirmation page: spends the emailed token and signs in. A sign-up that
 * started in an app goes on to it: its sign-in, which the account host's new session passes
 * through at once (single sign-on, decision 108). When someone took the chosen username before the
 * email was confirmed, the page asks for another and sends it with the same token.
 */
export async function confirmSignupAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const locale = localeOrDefault(formData.get('locale'));
  const asked = formData.has('username');
  const username = normalizeUsername(formString(formData, 'username'));
  if (asked && !isValidUsername(username)) {
    const tu = await getTranslations({ locale, namespace: 'Account.username' });
    return { status: 'error', fieldErrors: { username: tu('invalid') }, values: kept(formData) };
  }
  let tokens: AuthTokens;
  try {
    tokens = await confirmSignup(formString(formData, 'token'), asked ? username : undefined);
  } catch (error) {
    return (
      (await usernameFailure(locale, error, formData, true)) ?? failure(locale, error, formData)
    );
  }
  await setAuthCookies(tokens);
  const app = formApp(formData);
  if (app) {
    const language = siteLocale(locale);
    // On the platform a new account goes straight to work; the other apps start at their home.
    const next = app === 'cloud' ? `?next=${encodeURIComponent(`/${language}/cloud/console`)}` : '';
    redirect(webappUrl(app, language, `/login${next}`));
  }
  redirect(await homeAfterSignIn(locale, tokens.user.role));
}
