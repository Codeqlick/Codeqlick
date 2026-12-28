'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { localeOrDefault } from '@/i18n/locale';
import { SITE_LOCALES, type SiteLocale } from '@/i18n/routing';
import {
  acceptCloudInvite,
  acceptCloudTerms,
  deleteAllCloudStatusSubscribers,
  deleteCloudStatusSubscriber,
  addCloudDomain,
  addCloudStatusNoticeUpdate,
  checkCloudDomain,
  createCloudForm,
  createCloudHook,
  deleteCloudHook,
  createCloudMonitor,
  createCloudStatusNotice,
  createCloudNotification,
  createCloudBucket,
  createCloudBucketKey,
  deleteCloudBucket,
  deleteCloudBucketKey,
  createCloudDatabase,
  deleteCloudDatabase,
  resetCloudDatabase,
  cloudBillingLink,
  deleteCloudKv,
  putCloudKv,
  setCloudAnalytics,
  shareCloudAnalytics,
  unshareCloudAnalytics,
  deleteCloudNotification,
  testCloudNotification,
  updateCloudNotification,
  type CloudNotifyKind,
  createCloudProject,
  createCloudTeam,
  createCloudProtectionBypass,
  createCloudToken,
  decideCloudDevice,
  deleteCloudDeployment,
  keepCloudDeployment,
  deleteCloudForm,
  deleteCloudMonitor,
  deleteCloudStatusNotice,
  deleteCloudProject,
  deleteCloudSubmission,
  deleteCloudTeam,
  inviteCloudMember,
  promoteCloudDeployment,
  unkeepCloudDeployment,
  removeCloudDomain,
  removeCloudMember,
  markCloudSubmissionSpam,
  replaceCloudFormKey,
  renameCloudProject,
  setCloudProductionChecks,
  setCloudSurfaceMonitor,
  renameCloudTeam,
  reportCloudPage,
  revokeCloudInvite,
  revokeCloudProtectionBypass,
  revokeCloudToken,
  runCloudAudit,
  saveCloudStatusPage,
  setCloudMemberRole,
  setCloudProtection,
  setCloudTeamTwoFactor,
  transferCloudProject,
  updateCloudForm,
  updateCloudMonitor,
  type CloudEnvImportResult,
  updateCloudStatusNotice,
  type CloudNoticeKind,
  type CloudReportReason,
  type CloudRole,
  cancelCloudBuild,
  deleteCloudEnv,
  detectCloudGithub,
  disconnectCloudGit,
  getCloudGithubInstallUrl,
  importCloudEnv,
  type CloudDetect,
  setCloudEnv,
  setCloudGit,
  setCloudRebuildSchedule,
  startCloudBuild,
  unlockCloudProduction,
  updateCloudBucket,
  replyCloudComment,
  resolveCloudCommentThread,
  deleteCloudComment,
} from '@/lib/api/cloud';
import {
  hookBranchValid,
  hookName,
  isGitBranchName,
  protectionInput,
  ENV_IMPORT_MAX_BYTES,
  envImportErrors,
  type EnvImportState,
  cloudTokenOptions,
  monitorKeyword,
  monitorKeywordMode,
  parseRebuildForm,
  parseSlowMs,
  parseCorsForm,
  type CorsRuleInput,
} from '@/lib/cloud';
import { isApiError, isApiUnavailableAnswer } from '@/lib/api/errors';
import { detectQuery } from '@/lib/cloud-detect';
import { parseNoticeWindow, parseUpdateState } from '@/lib/cloud-notices';
import { formBoolean, formString, formValues, type FormState, initialFormState } from '@/lib/forms';
import { toDateTimeInput } from '@/lib/format';
import { appPath } from '@/lib/webapp-request';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** The console's paths, as the short address (`appPath` never gives the route folder's). */
async function go(locale: string, path: string): Promise<never> {
  redirect(await appPath(`/${locale}/cloud${path}`, locale));
}

const refresh = (locale: string, path = '') => revalidatePath(`/${locale}/cloud/console${path}`);

/** A failed API call as the form's message: permission, limits, not found, or generic. */
async function failure(
  locale: SiteLocale,
  error: unknown,
  values?: Record<string, string>,
): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'Cloud.common' });
  if (isApiError(error)) {
    if (error.status === 403) return { status: 'error', message: t('noPermission'), values };
    if (error.status === 404) return { status: 'error', message: t('notFound'), values };
    if (error.status === 409 || error.status === 429) {
      return { status: 'error', message: error.detail ?? t('tooMany'), values };
    }
    if (error.status === 400 && error.detail)
      return { status: 'error', message: error.detail, values };
  }
  return { status: 'error', message: t('failed'), values };
}

// ── Teams ─────────────────────────────────────────────────────────────────────────────────────

export async function createTeamAction(
  locale: string,
  termsVersion: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.console' });
  const values = formValues(formData);
  const name = formString(formData, 'name');
  const slug = formString(formData, 'slug').toLowerCase();
  const fieldErrors: Record<string, string> = {};
  if (name.length < 1 || name.length > 60) fieldErrors.name = t('invalid');
  if (slug.length < 3 || slug.length > 30 || !SLUG.test(slug)) fieldErrors.slug = t('slugHint');
  if (!formBoolean(formData, 'terms')) fieldErrors.terms = t('terms');
  if (Object.keys(fieldErrors).length > 0) {
    return { status: 'error', message: t('invalid'), fieldErrors, values };
  }
  try {
    await createCloudTeam({ name, slug, acceptTerms: true, termsVersion });
  } catch (error) {
    if (isApiError(error) && error.status === 409 && /address/i.test(error.message)) {
      return { status: 'error', fieldErrors: { slug: t('slugTaken') }, values };
    }
    if (isApiError(error) && error.status === 409 && /terms/i.test(error.message)) {
      return { status: 'error', message: t('termsChanged'), values };
    }
    return failure(lang, error, values);
  }
  refresh(lang);
  return go(lang, `/console/${slug}`);
}

export async function renameTeamAction(
  locale: string,
  team: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.team' });
  const name = formString(formData, 'name');
  if (name.length < 1 || name.length > 60) return { status: 'error', values: formValues(formData) };
  try {
    await renameCloudTeam(team, name);
  } catch (error) {
    return failure(lang, error);
  }
  refresh(lang, `/${team}`);
  return { status: 'success', message: t('renamed') };
}

/** Owners require (or stop requiring) two-step verification of every member. */
export async function setTeamTwoFactorAction(
  locale: string,
  team: string,
  enabled: boolean,
  _previous: FormState,
  _formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.twoFactor' });
  try {
    await setCloudTeamTwoFactor(team, enabled);
  } catch (error) {
    // The only conflict: the owner's own account has no two-step verification yet.
    if (isApiError(error) && error.status === 409) {
      return { status: 'error', message: t('ownFirst') };
    }
    return failure(lang, error);
  }
  refresh(lang, `/${team}/members`);
  return { status: 'success', message: enabled ? t('turnedOn') : t('turnedOff') };
}

export async function deleteTeamAction(
  locale: string,
  team: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  if (formString(formData, 'confirm') !== team) {
    const t = await getTranslations({ locale: lang, namespace: 'Common' });
    return { status: 'error', fieldErrors: { confirm: t('confirmType', { text: team }) } };
  }
  try {
    await deleteCloudTeam(team);
  } catch (error) {
    // The team's PRO couldn't be cancelled, so nothing was deleted.
    if (isApiUnavailableAnswer(error)) {
      const t = await getTranslations({ locale: lang, namespace: 'Cloud.team' });
      return { status: 'error', message: t('deletePlanFailed') };
    }
    return failure(lang, error);
  }
  refresh(lang);
  return go(lang, '/console');
}

// ── Members ───────────────────────────────────────────────────────────────────────────────────

export async function inviteAction(
  locale: string,
  team: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.members' });
  const values = formValues(formData);
  const email = formString(formData, 'email').toLowerCase();
  const role = formString(formData, 'role') === 'ADMIN' ? 'ADMIN' : 'MEMBER';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    const tv = await getTranslations({ locale: lang, namespace: 'Validation' });
    return { status: 'error', fieldErrors: { email: tv('email') }, values };
  }
  try {
    await inviteCloudMember(team, { email, role, locale: lang });
  } catch (error) {
    if (isApiError(error) && error.status === 409) {
      return { status: 'error', message: t('already'), values };
    }
    return failure(lang, error, values);
  }
  refresh(lang, `/${team}/members`);
  return { status: 'success', message: t('sent') };
}

export async function revokeInviteAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  const team = formString(formData, 'team');
  await revokeCloudInvite(team, formString(formData, 'id')).catch(() => undefined);
  refresh(locale, `/${team}/members`);
}

export async function setRoleAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  const team = formString(formData, 'team');
  const role = formString(formData, 'role') as CloudRole;
  if (['OWNER', 'ADMIN', 'MEMBER'].includes(role)) {
    await setCloudMemberRole(team, formString(formData, 'userId'), role).catch(() => undefined);
  }
  refresh(locale, `/${team}/members`);
}

export async function removeMemberAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  const team = formString(formData, 'team');
  const self = formBoolean(formData, 'self');
  await removeCloudMember(team, formString(formData, 'userId')).catch(() => undefined);
  if (self) {
    refresh(locale);
    await go(locale, '/console');
  }
  refresh(locale, `/${team}/members`);
}

export async function acceptInviteAction(
  locale: string,
  token: string,
  termsVersion: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  if (!formBoolean(formData, 'terms')) {
    const t = await getTranslations({ locale: lang, namespace: 'Cloud.console' });
    return { status: 'error', fieldErrors: { terms: t('terms') } };
  }
  let team: string;
  try {
    team = (await acceptCloudInvite(token, termsVersion)).team.slug;
  } catch (error) {
    return failure(lang, error);
  }
  refresh(lang);
  return go(lang, `/console/${team}`);
}

// ── Projects ──────────────────────────────────────────────────────────────────────────────────

export async function createProjectAction(
  locale: string,
  team: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.team' });
  const tc = await getTranslations({ locale: lang, namespace: 'Cloud.console' });
  const values = formValues(formData);
  const name = formString(formData, 'name');
  const slug = formString(formData, 'slug').toLowerCase();
  const fieldErrors: Record<string, string> = {};
  if (name.length < 1 || name.length > 60) fieldErrors.name = tc('invalid');
  if (slug.length < 3 || slug.length > 40 || !SLUG.test(slug)) fieldErrors.slug = tc('invalid');
  if (Object.keys(fieldErrors).length > 0) return { status: 'error', fieldErrors, values };
  try {
    await createCloudProject(team, { name, slug });
  } catch (error) {
    if (isApiError(error) && error.status === 409 && /address/i.test(error.message)) {
      return { status: 'error', fieldErrors: { slug: t('slugTaken') }, values };
    }
    return failure(lang, error, values);
  }
  refresh(lang, `/${team}`);
  return go(lang, `/console/${team}/${slug}`);
}

export async function renameProjectAction(
  locale: string,
  path: string,
  id: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.project' });
  const name = formString(formData, 'name');
  if (name.length < 1 || name.length > 60) return { status: 'error', values: formValues(formData) };
  try {
    await renameCloudProject(id, name);
  } catch (error) {
    return failure(lang, error);
  }
  refresh(lang, path);
  return { status: 'success', message: t('saved') };
}

/** Switches the weekly website check of production on or off (admins; decision 81). */
export async function saveProductionChecksAction(
  locale: string,
  path: string,
  id: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.productionChecks' });
  try {
    await setCloudProductionChecks(id, formBoolean(formData, 'productionChecks'));
  } catch (error) {
    return failure(lang, error);
  }
  refresh(lang, path);
  return { status: 'success', message: t('saved') };
}

export async function deleteProjectAction(
  locale: string,
  team: string,
  id: string,
  slug: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  if (formString(formData, 'confirm') !== slug) {
    const t = await getTranslations({ locale: lang, namespace: 'Common' });
    return { status: 'error', fieldErrors: { confirm: t('confirmType', { text: slug }) } };
  }
  try {
    await deleteCloudProject(id);
  } catch (error) {
    return failure(lang, error);
  }
  refresh(lang, `/${team}`);
  return go(lang, `/console/${team}`);
}

/** Moves the project to another team the caller runs, then opens it there (decision 58). */
export async function transferProjectAction(
  locale: string,
  team: string,
  id: string,
  slug: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.project.transfer' });
  const values = formValues(formData);
  const target = formString(formData, 'team');
  if (!SLUG.test(target) || target === team) {
    return { status: 'error', fieldErrors: { team: t('chooseTeam') }, values };
  }
  if (formString(formData, 'confirm') !== slug) {
    const tc = await getTranslations({ locale: lang, namespace: 'Common' });
    return { status: 'error', fieldErrors: { confirm: tc('confirmType', { text: slug }) }, values };
  }
  let git: string;
  try {
    ({ git } = await transferCloudProject(id, target));
  } catch (error) {
    if (isApiError(error)) {
      const detail = error.detail ?? '';
      if (error.status === 403 && /suspended/i.test(detail)) {
        return { status: 'error', message: t('suspended'), values };
      }
      if (error.status === 409 && /builds/i.test(detail)) {
        return { status: 'error', message: t('builds'), values };
      }
      if (error.status === 409 && /changed/i.test(detail)) {
        return { status: 'error', message: t('changed'), values };
      }
    }
    return failure(lang, error, values);
  }
  refresh(lang, `/${team}`);
  refresh(lang, `/${target}`);
  const notice = git === 'dropped' ? 'moved=1&git=dropped' : 'moved=1';
  return go(lang, `/console/${target}/${slug}?${notice}`);
}

export async function promoteAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await promoteCloudDeployment(formString(formData, 'project'), formString(formData, 'id')).catch(
    () => undefined,
  );
  refresh(locale, formString(formData, 'path'));
}

/** Unlocks production after a rollback (ADMIN): the next production build goes live again. */
export async function unlockProductionAction(
  locale: string,
  path: string,
  id: string,
  _previous: FormState,
  _formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  try {
    await unlockCloudProduction(id);
  } catch (error) {
    return failure(lang, error);
  }
  refresh(lang, path);
  // The banner (and this form) goes away with the lock: no message to show.
  return { status: 'idle' };
}

export async function keepDeploymentAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const locale = localeOrDefault(formData.get('locale'));
  try {
    await keepCloudDeployment(formString(formData, 'project'), formString(formData, 'id'));
  } catch (error) {
    if (isApiError(error) && error.status === 409) {
      const t = await getTranslations({ locale, namespace: 'Cloud' });
      return { status: 'error', message: t('project.keptFull') };
    }
    return failure(locale, error);
  }
  refresh(locale, formString(formData, 'path'));
  return initialFormState;
}

export async function unkeepDeploymentAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await unkeepCloudDeployment(formString(formData, 'project'), formString(formData, 'id')).catch(
    () => undefined,
  );
  refresh(locale, formString(formData, 'path'));
}

export async function deleteDeploymentAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await deleteCloudDeployment(formString(formData, 'project'), formString(formData, 'id')).catch(
    () => undefined,
  );
  refresh(locale, formString(formData, 'path'));
}

/**
 * Saves the project's password protection (architecture 4.13). The password is write-only: it is
 * never echoed back in the form's values, and empty keeps the current one.
 */
export async function saveProtectionAction(
  locale: string,
  path: string,
  id: string,
  hasPassword: boolean,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.protection' });
  const values = formValues(formData, ['password']);
  const password = formData.get('password');
  const parsed = protectionInput(
    {
      mode: formString(formData, 'mode'),
      password: typeof password === 'string' ? password : '',
      days: formString(formData, 'days'),
    },
    hasPassword,
  );
  if (!parsed.ok) {
    const message =
      parsed.field === 'password'
        ? t(parsed.reason === 'required' ? 'passwordRequired' : 'passwordInvalid')
        : t('invalid');
    return { status: 'error', fieldErrors: { [parsed.field]: message }, values };
  }
  try {
    await setCloudProtection(id, parsed.input);
  } catch (error) {
    if (isApiError(error) && error.status === 400) {
      return {
        status: 'error',
        message: error.fieldErrors._form ?? error.detail ?? t('invalid'),
        fieldErrors: error.fieldErrors,
        values,
      };
    }
    if (isApiError(error) && error.status === 503) {
      return { status: 'error', message: t('unavailable'), values };
    }
    return failure(lang, error, values);
  }
  refresh(lang, path);
  // The team's page shows the lock next to each project's address too.
  refresh(lang, path.slice(0, path.lastIndexOf('/')));
  return { status: 'success', message: t('saved') };
}

/**
 * Creates or replaces the project's bypass token for automation (architecture 4.13). Replacing
 * needs the confirmation box; the token goes back once in the form's values (`token`).
 */
export async function generateBypassAction(
  locale: string,
  path: string,
  id: string,
  replacing: boolean,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.protection.bypass' });
  if (replacing && formString(formData, 'confirm') !== 'on') {
    return { status: 'error', fieldErrors: { confirm: t('confirmNeeded') } };
  }
  let token: string;
  try {
    token = (await createCloudProtectionBypass(id)).token;
  } catch (error) {
    if (isApiError(error) && error.status === 503) {
      return { status: 'error', message: t('unavailable') };
    }
    return failure(lang, error);
  }
  refresh(lang, path);
  return { status: 'success', message: t('generated'), values: { token } };
}

/** Revokes the project's bypass token, once the confirmation box is ticked. */
export async function revokeBypassAction(
  locale: string,
  path: string,
  id: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.protection.bypass' });
  if (formString(formData, 'confirm') !== 'on') {
    return { status: 'error', fieldErrors: { confirm: t('confirmNeeded') } };
  }
  try {
    await revokeCloudProtectionBypass(id);
  } catch (error) {
    return failure(lang, error);
  }
  refresh(lang, path);
  return { status: 'success', message: t('revoked') };
}

// ── Domains ───────────────────────────────────────────────────────────────────────────────────

export async function addDomainAction(
  locale: string,
  path: string,
  id: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.project' });
  const values = formValues(formData);
  const name = formString(formData, 'name').toLowerCase().replace(/\.+$/, '');
  if (!DOMAIN.test(name) || name.length > 253) {
    const tv = await getTranslations({ locale: lang, namespace: 'Validation' });
    return { status: 'error', fieldErrors: { name: tv('domain') }, values };
  }
  try {
    await addCloudDomain(id, name);
  } catch (error) {
    if (isApiError(error) && error.status === 400) {
      return { status: 'error', fieldErrors: { name: t('domainNotAllowed') }, values };
    }
    if (isApiError(error) && error.status === 409) {
      return { status: 'error', fieldErrors: { name: t('domainTaken') }, values };
    }
    return failure(lang, error, values);
  }
  refresh(lang, path);
  return { status: 'success' };
}

/** Switches the Surface monitor of a domain on or off (admins; decision 147). */
export async function saveSurfaceMonitorAction(
  locale: string,
  path: string,
  id: string,
  domainId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.surface' });
  try {
    await setCloudSurfaceMonitor(id, domainId, formBoolean(formData, 'surfaceMonitor'));
  } catch (error) {
    // 409: the domain is not verified yet, or the team's limit is reached (the API says which).
    if (isApiError(error) && error.status === 409) {
      const verify = /verify/i.test(error.detail ?? '');
      return { status: 'error', message: t(verify ? 'verifyFirst' : 'limitReached') };
    }
    return failure(lang, error);
  }
  refresh(lang, path);
  return { status: 'success', message: t('saved') };
}

export async function checkDomainAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await checkCloudDomain(formString(formData, 'project'), formString(formData, 'id')).catch(
    () => undefined,
  );
  refresh(locale, formString(formData, 'path'));
}

export async function removeDomainAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await removeCloudDomain(formString(formData, 'project'), formString(formData, 'id')).catch(
    () => undefined,
  );
  refresh(locale, formString(formData, 'path'));
}

// ── Tokens ────────────────────────────────────────────────────────────────────────────────────

/** Creates a token; the secret goes back once in the form's values (`token`) to be copied. */
export async function createTokenAction(
  locale: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.tokens' });
  const values = formValues(formData);
  const name = formString(formData, 'name');
  if (name.length < 1 || name.length > 80) {
    const tv = await getTranslations({ locale: lang, namespace: 'Validation' });
    return { status: 'error', fieldErrors: { name: tv('required') }, values };
  }
  const options = cloudTokenOptions({
    team: formString(formData, 'team'),
    expiry: formString(formData, 'expiry'),
    access: formString(formData, 'access'),
  });
  let token: string;
  try {
    token = (await createCloudToken({ name, ...options })).token;
  } catch (error) {
    if (isApiError(error) && error.status === 409) {
      return { status: 'error', message: t('tooMany'), values };
    }
    return failure(lang, error, values);
  }
  refresh(lang, '/tokens');
  return { status: 'success', message: t('newToken'), values: { token } };
}

export async function revokeTokenAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await revokeCloudToken(formString(formData, 'id')).catch(() => undefined);
  refresh(locale, '/tokens');
}

// ── CLI sign-in ───────────────────────────────────────────────────────────────────────────────

export async function decideDeviceAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  const code = formString(formData, 'code');
  const approve = formString(formData, 'decision') === 'approve';
  let outcome = approve ? 'approved' : 'denied';
  await decideCloudDevice(code, approve).catch(() => {
    outcome = 'expired';
  });
  await go(locale, `/cli?code=${encodeURIComponent(code)}&done=${outcome}`);
}

// ── Abuse reports ─────────────────────────────────────────────────────────────────────────────

const REASONS: readonly CloudReportReason[] = [
  'PHISHING',
  'MALWARE',
  'ILLEGAL',
  'COPYRIGHT',
  'SEXUAL',
  'SPAM',
  'OTHER',
];

export async function reportAction(
  locale: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.report' });
  const tv = await getTranslations({ locale: lang, namespace: 'Validation' });
  const values = formValues(formData);
  const url = formString(formData, 'url');
  const reason = formString(formData, 'reason') as CloudReportReason;
  const details = formString(formData, 'details');
  const email = formString(formData, 'email');
  const fieldErrors: Record<string, string> = {};
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('protocol');
  } catch {
    fieldErrors.url = tv('url');
  }
  if (!REASONS.includes(reason)) fieldErrors.reason = tv('choice');
  if (details.length < 10 || details.length > 2000) fieldErrors.details = t('detailsHint');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fieldErrors.email = tv('email');
  if (Object.keys(fieldErrors).length > 0) {
    return { status: 'error', message: t('invalid'), fieldErrors, values };
  }
  try {
    await reportCloudPage({
      url,
      reason,
      details,
      email,
      website: formString(formData, 'website'),
    });
  } catch (error) {
    return failure(lang, error, values);
  }
  return { status: 'success', message: t('sent') };
}

// ── Forms (phase 1b) ──────────────────────────────────────────────────────────────────────────

export async function createFormAction(
  locale: string,
  path: string,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.forms' });
  const values = formValues(formData);
  const name = formString(formData, 'name');
  const recipientIds = formData.getAll('recipients').map(String).filter(Boolean);
  const fieldErrors: Record<string, string> = {};
  if (name.length < 1 || name.length > 60) fieldErrors.name = t('nameInvalid');
  if (recipientIds.length < 1 || recipientIds.length > 5)
    fieldErrors.recipients = t('recipientsInvalid');
  if (Object.keys(fieldErrors).length > 0) return { status: 'error', fieldErrors, values };
  try {
    await createCloudForm(projectId, {
      name,
      notify: formBoolean(formData, 'notify'),
      recipientIds,
      spamFilter: formBoolean(formData, 'spamFilter'),
    });
  } catch (error) {
    return failure(lang, error, values);
  }
  refresh(lang, path);
  return { status: 'success', message: t('created') };
}

export async function toggleFormAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await updateCloudForm(formString(formData, 'project'), formString(formData, 'id'), {
    enabled: formString(formData, 'enabled') === 'on',
  }).catch(() => undefined);
  refresh(locale, formString(formData, 'path'));
}

export async function toggleSpamFilterAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await updateCloudForm(formString(formData, 'project'), formString(formData, 'id'), {
    spamFilter: formString(formData, 'spamFilter') === 'on',
  }).catch(() => undefined);
  refresh(locale, formString(formData, 'path'));
}

export async function replaceFormKeyAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await replaceCloudFormKey(formString(formData, 'project'), formString(formData, 'id')).catch(
    () => undefined,
  );
  refresh(locale, formString(formData, 'path'));
}

export async function deleteFormAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await deleteCloudForm(formString(formData, 'project'), formString(formData, 'id')).catch(
    () => undefined,
  );
  refresh(locale, formString(formData, 'path'));
}

export async function deleteSubmissionAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await deleteCloudSubmission(
    formString(formData, 'project'),
    formString(formData, 'form'),
    formString(formData, 'id'),
  ).catch(() => undefined);
  refresh(locale, formString(formData, 'path'));
}

/** "Spam" / "Not spam" on a submission (`spam` = on or off); "Not spam" delivers it if needed. */
export async function markSubmissionSpamAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await markCloudSubmissionSpam(
    formString(formData, 'project'),
    formString(formData, 'form'),
    formString(formData, 'id'),
    formString(formData, 'spam') === 'on',
  ).catch(() => undefined);
  refresh(locale, formString(formData, 'path'));
}

// ── Monitors and status page (phase 1b) ───────────────────────────────────────────────────────

export async function createMonitorAction(
  locale: string,
  team: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.monitors' });
  const values = formValues(formData);
  const name = formString(formData, 'name');
  const kind = formString(formData, 'kind') === 'HEARTBEAT' ? 'HEARTBEAT' : 'HTTP';
  const alertIds = formData.getAll('alerts').map(String).filter(Boolean);
  const fieldErrors: Record<string, string> = {};
  if (name.length < 1 || name.length > 60) fieldErrors.name = t('nameInvalid');
  if (alertIds.length < 1 || alertIds.length > 10) fieldErrors.alerts = t('alertsInvalid');
  const url = formString(formData, 'url');
  const period = Math.round(Number(formString(formData, 'period')));
  const grace = Math.round(Number(formString(formData, 'grace')));
  if (kind === 'HTTP' && !/^https?:\/\/\S+$/i.test(url)) fieldErrors.url = t('urlInvalid');
  const keyword = monitorKeyword(formString(formData, 'keyword'));
  const keywordMode = monitorKeywordMode(formString(formData, 'keywordMode'));
  if (kind === 'HTTP' && keyword === undefined) fieldErrors.keyword = t('textInvalid');
  if (kind === 'HEARTBEAT' && !(period >= 1 && period <= 10080))
    fieldErrors.period = t('periodInvalid');
  if (kind === 'HEARTBEAT' && !(grace >= 1 && grace <= 1440)) fieldErrors.grace = t('graceInvalid');
  const slow = parseSlowMs(formString(formData, 'slowMs'));
  if (kind === 'HTTP' && !slow.ok) fieldErrors.slowMs = t('slowInvalid');
  if (Object.keys(fieldErrors).length > 0) return { status: 'error', fieldErrors, values };
  let id: string;
  try {
    id = (
      await createCloudMonitor(
        team,
        kind === 'HTTP'
          ? {
              kind,
              name,
              url,
              ...(keyword ? { keyword, keywordMode } : {}),
              alertIds,
              slowMs: slow.ok ? slow.value : null,
            }
          : { kind, name, periodMinutes: period, graceMinutes: grace, alertIds },
      )
    ).id;
  } catch (error) {
    if (isApiError(error) && error.status === 400 && kind === 'HTTP') {
      return { status: 'error', fieldErrors: { url: t('urlUnsafe') }, values };
    }
    return failure(lang, error, values);
  }
  refresh(lang, `/${team}/monitors`);
  return go(lang, `/console/${team}/monitors/${id}`);
}

/** An HTTP monitor's text check: set, changed, or switched off (left empty). */
export async function saveMonitorTextAction(
  locale: string,
  team: string,
  id: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.monitors' });
  const values = formValues(formData);
  const keyword = monitorKeyword(formString(formData, 'keyword'));
  if (keyword === undefined) {
    return { status: 'error', fieldErrors: { keyword: t('textInvalid') }, values };
  }
  try {
    await updateCloudMonitor(id, {
      keyword,
      keywordMode: monitorKeywordMode(formString(formData, 'keywordMode')),
    });
  } catch (error) {
    return failure(lang, error, values);
  }
  refresh(lang, `/${team}/monitors/${id}`);
  return { status: 'success', message: t('textSaved') };
}

/** Saves (or clears, when empty) an HTTP monitor's slow-response threshold. */
export async function updateMonitorSlowAction(
  locale: string,
  team: string,
  id: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.monitors' });
  const values = formValues(formData);
  const slow = parseSlowMs(formString(formData, 'slowMs'));
  if (!slow.ok) return { status: 'error', fieldErrors: { slowMs: t('slowInvalid') }, values };
  try {
    await updateCloudMonitor(id, { slowMs: slow.value });
  } catch (error) {
    return failure(lang, error, values);
  }
  refresh(lang, `/${team}/monitors/${id}`);
  return { status: 'success', message: t('slowSaved') };
}

export async function toggleMonitorAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  const team = formString(formData, 'team');
  const id = formString(formData, 'id');
  await updateCloudMonitor(id, { enabled: formString(formData, 'enabled') === 'on' }).catch(
    () => undefined,
  );
  refresh(locale, `/${team}/monitors/${id}`);
}

export async function deleteMonitorAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  const team = formString(formData, 'team');
  await deleteCloudMonitor(formString(formData, 'id')).catch(() => undefined);
  refresh(locale, `/${team}/monitors`);
  await go(locale, `/console/${team}/monitors`);
}

export async function saveStatusPageAction(
  locale: string,
  team: string,
  monitorIds: string[],
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.statusPage' });
  const title = formString(formData, 'title');
  if (title.length < 1 || title.length > 80) {
    return {
      status: 'error',
      fieldErrors: { title: t('titleInvalid') },
      values: formValues(formData),
    };
  }
  const items = monitorIds
    .filter((id) => formBoolean(formData, `show.${id}`))
    .map((id) => ({
      monitorId: id,
      label: (formString(formData, `label.${id}`) || id).slice(0, 60),
    }));
  try {
    await saveCloudStatusPage(team, {
      enabled: formBoolean(formData, 'enabled'),
      title,
      intro: formString(formData, 'intro').slice(0, 500) || null,
      items,
      subscriptions: formBoolean(formData, 'subscriptions'),
    });
  } catch (error) {
    return failure(lang, error, formValues(formData));
  }
  refresh(lang, `/${team}/status-page`);
  revalidatePath(`/${lang}/cloud/status/${team}`);
  return { status: 'success', message: t('saved') };
}

// ── Status page subscribers (architecture 4.13, Email subscriptions; decision 105) ─────────────

/** Erases one subscriber of the team (ADMIN); the person can sign up again. */
export async function deleteSubscriberAction(
  locale: string,
  team: string,
  id: string,
  _previous: FormState,
  _formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  try {
    await deleteCloudStatusSubscriber(team, id);
  } catch (error) {
    return failure(lang, error);
  }
  refreshNotices(team);
  return { status: 'success' };
}

/** Erases every subscriber of the team (ADMIN), after ticking the confirmation. */
export async function deleteAllSubscribersAction(
  locale: string,
  team: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.subscribers' });
  if (!formBoolean(formData, 'confirm')) {
    return { status: 'error', fieldErrors: { confirm: t('confirmRequired') } };
  }
  let deleted: number;
  try {
    ({ deleted } = await deleteAllCloudStatusSubscribers(team));
  } catch (error) {
    return failure(lang, error);
  }
  refreshNotices(team);
  return { status: 'success', message: t('deletedAll', { count: deleted }) };
}

/** "The Cloud terms changed": accepting them for all my teams (decision 105). */
export async function acceptTermsAction(
  locale: string,
  termsVersion: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.termsGate' });
  if (!formBoolean(formData, 'accept')) {
    return { status: 'error', fieldErrors: { accept: t('required') } };
  }
  try {
    await acceptCloudTerms(termsVersion);
  } catch (error) {
    return failure(lang, error);
  }
  revalidatePath(`/${lang}/cloud/console`, 'layout');
  return { status: 'success' };
}

// ── Status page notices (architecture 4.13, Notices; decision 62) ──────────────────────────────

/** After a notice changes: the console's tab and the public page, in every language. */
function refreshNotices(team: string) {
  for (const locale of SITE_LOCALES) {
    refresh(locale, `/${team}/status-page`);
    revalidatePath(`/${locale}/cloud/status/${team}`);
  }
}

/** Title (1–120), monitors (1–20) and message (1–2,000): the checks every notice form shares. */
function noticeFields(
  formData: FormData,
  t: (key: 'titleInvalid' | 'monitorsInvalid' | 'bodyInvalid') => string,
  withBody: boolean,
) {
  const title = formString(formData, 'title');
  const monitorIds = [...new Set(formData.getAll('monitors').map(String).filter(Boolean))];
  const body = formString(formData, 'body');
  const fieldErrors: Record<string, string> = {};
  if (title.length < 1 || title.length > 120) fieldErrors.title = t('titleInvalid');
  if (monitorIds.length < 1 || monitorIds.length > 20) fieldErrors.monitors = t('monitorsInvalid');
  if (withBody && (body.length < 1 || body.length > 2000)) fieldErrors.body = t('bodyInvalid');
  return { title, monitorIds, body, fieldErrors };
}

/** "New incident" or "Schedule maintenance" (its window typed in Madrid time). */
export async function createNoticeAction(
  locale: string,
  team: string,
  kind: CloudNoticeKind,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.notices' });
  const values = formValues(formData);
  const { title, monitorIds, body, fieldErrors } = noticeFields(formData, (key) => t(key), true);
  try {
    if (kind === 'INCIDENT') {
      const state = parseUpdateState('INCIDENT', formString(formData, 'state'));
      if (!state) fieldErrors.state = t('stateInvalid');
      if (Object.keys(fieldErrors).length > 0 || !state) {
        return { status: 'error', fieldErrors, values };
      }
      await createCloudStatusNotice(team, { kind, title, monitorIds, body, state });
    } else {
      const parsed = parseNoticeWindow(
        formString(formData, 'startsAt'),
        formString(formData, 'endsAt'),
      );
      if (!parsed.ok) {
        fieldErrors[parsed.field] =
          parsed.problem === 'date' ? t('dateInvalid') : t('windowInvalid');
      }
      if (Object.keys(fieldErrors).length > 0 || !parsed.ok) {
        return { status: 'error', fieldErrors, values };
      }
      await createCloudStatusNotice(team, { kind, title, monitorIds, body, ...parsed.window });
    }
  } catch (error) {
    return failure(lang, error, values);
  }
  refreshNotices(team);
  return { status: 'success', message: t('created') };
}

/** "Post an update": an incident's new state, or a maintenance's note or early completion. */
export async function addNoticeUpdateAction(
  locale: string,
  team: string,
  noticeId: string,
  kind: CloudNoticeKind,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.notices' });
  const values = formValues(formData);
  const body = formString(formData, 'body');
  const state = parseUpdateState(kind, formString(formData, 'state'));
  const fieldErrors: Record<string, string> = {};
  if (body.length < 1 || body.length > 2000) fieldErrors.body = t('bodyInvalid');
  if (state === null) fieldErrors.state = t('stateInvalid');
  if (Object.keys(fieldErrors).length > 0 || state === null) {
    return { status: 'error', fieldErrors, values };
  }
  try {
    await addCloudStatusNoticeUpdate(noticeId, state ? { body, state } : { body });
  } catch (error) {
    return failure(lang, error, values);
  }
  refreshNotices(team);
  return { status: 'success', message: t('updated') };
}

/**
 * "Edit window" of a maintenance not completed: title, monitors and times. A time left as it was
 * isn't sent, so a maintenance in progress keeps its (past) start.
 */
export async function editNoticeAction(
  locale: string,
  team: string,
  noticeId: string,
  current: { startsAt: string | null; endsAt: string | null },
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.notices' });
  const values = formValues(formData);
  const { title, monitorIds, fieldErrors } = noticeFields(formData, (key) => t(key), false);
  const start = formString(formData, 'startsAt');
  const end = formString(formData, 'endsAt');
  const parsed = parseNoticeWindow(start, end);
  if (!parsed.ok) {
    fieldErrors[parsed.field] = parsed.problem === 'date' ? t('dateInvalid') : t('windowInvalid');
  }
  const endChanged = end !== toDateTimeInput(current.endsAt);
  if (parsed.ok && endChanged && Date.parse(parsed.window.endsAt) <= Date.now()) {
    fieldErrors.endsAt = t('endPast');
  }
  if (Object.keys(fieldErrors).length > 0 || !parsed.ok) {
    return { status: 'error', fieldErrors, values };
  }
  try {
    await updateCloudStatusNotice(noticeId, {
      title,
      monitorIds,
      ...(start === toDateTimeInput(current.startsAt) ? {} : { startsAt: parsed.window.startsAt }),
      ...(endChanged ? { endsAt: parsed.window.endsAt } : {}),
    });
  } catch (error) {
    return failure(lang, error, values);
  }
  refreshNotices(team);
  return { status: 'success', message: t('saved') };
}

/** Deletes a notice and its timeline, once the box confirming it is ticked. */
export async function deleteNoticeAction(
  locale: string,
  team: string,
  noticeId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.notices' });
  if (!formBoolean(formData, 'confirm')) {
    return { status: 'error', fieldErrors: { confirm: t('confirmRequired') } };
  }
  try {
    await deleteCloudStatusNotice(noticeId);
  } catch (error) {
    return failure(lang, error);
  }
  refreshNotices(team);
  return { status: 'success' };
}

// ── Website check (phase 1b) ──────────────────────────────────────────────────────────────────

export async function runAuditAction(
  locale: string,
  team: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.audits' });
  const values = formValues(formData);
  const url = formString(formData, 'url');
  if (!/^https?:\/\/\S+$/i.test(url))
    return { status: 'error', fieldErrors: { url: t('urlInvalid') }, values };
  let id: string;
  try {
    id = (await runCloudAudit({ url, teamSlug: team, locale: lang })).id;
  } catch (error) {
    if (isApiError(error) && (error.status === 400 || error.status === 422)) {
      return { status: 'error', fieldErrors: { url: error.detail ?? t('urlInvalid') }, values };
    }
    return failure(lang, error, values);
  }
  refresh(lang, `/${team}/audits`);
  return go(lang, `/console/${team}/audits/${id}`);
}

// ── Builds from Git (phase 2) ─────────────────────────────────────────────────────────────────

/** Sends the admin to GitHub to install the app (and come back to this project). */
export async function connectGithubAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  let url: string;
  try {
    url = (
      await getCloudGithubInstallUrl(
        formString(formData, 'team'),
        formString(formData, 'project') || undefined,
      )
    ).url;
  } catch {
    await go(
      locale,
      `/console/${formString(formData, 'team')}/${formString(formData, 'project')}?tab=git&github=error`,
    );
    return;
  }
  redirect(url);
}

/**
 * Suggested build settings for the connect form (4.13, Suggested settings). Null when they can't
 * be had (an unknown branch or folder, GitHub down, too many asks): the form then stays as it is.
 */
export async function detectGitAction(
  team: string,
  repo: string,
  branch: string,
  rootDir: string,
): Promise<CloudDetect | null> {
  const query = detectQuery(repo, branch, rootDir);
  if (!query) return null;
  try {
    return await detectCloudGithub(team, query);
  } catch {
    return null;
  }
}

export async function saveGitAction(
  locale: string,
  path: string,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.git' });
  const values = formValues(formData);
  const [installation, repo] = formString(formData, 'repo').split(':').map(Number);
  const branch = formString(formData, 'branch');
  if (!installation || !repo)
    return { status: 'error', fieldErrors: { repo: t('repoRequired') }, values };
  if (!/^[\w./-]{1,200}$/.test(branch))
    return { status: 'error', fieldErrors: { branch: t('branchInvalid') }, values };
  const node = formString(formData, 'nodeVersion');
  try {
    await setCloudGit(projectId, {
      installationId: installation,
      repoId: repo,
      branch,
      rootDir: formString(formData, 'rootDir'),
      installCommand: formString(formData, 'installCommand') || 'npm ci',
      buildCommand: formString(formData, 'buildCommand') || 'npm run build',
      outputDir: formString(formData, 'outputDir'),
      nodeVersion: ['20', '22', '24'].includes(node) ? node : '24',
      buildBranches: formBoolean(formData, 'buildBranches'),
      buildPullRequests: formBoolean(formData, 'buildPullRequests'),
      previewChecks: formBoolean(formData, 'previewChecks'),
      onlyRootChanges: formBoolean(formData, 'onlyRootChanges'),
    });
  } catch (error) {
    if (isApiError(error) && error.status === 400) {
      return {
        status: 'error',
        message: error.fieldErrors._form ?? error.detail ?? t('invalid'),
        fieldErrors: error.fieldErrors,
        values,
      };
    }
    return failure(lang, error, values);
  }
  refresh(lang, path);
  return { status: 'success', message: t('saved') };
}

export async function disconnectGitAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await disconnectCloudGit(formString(formData, 'project')).catch(() => undefined);
  refresh(locale, formString(formData, 'path'));
}

/** Scheduled rebuilds of the production branch (architecture 4.13 "Builds from Git"). */
export async function saveRebuildAction(
  locale: string,
  path: string,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.git.rebuild' });
  const values = formValues(formData);
  const parsed = parseRebuildForm({
    frequency: formString(formData, 'frequency'),
    minute: formString(formData, 'minute'),
    hour: formString(formData, 'hour'),
    weekday: formString(formData, 'weekday'),
  });
  if (!parsed.ok) {
    const fieldErrors: Record<string, string> = {};
    if (parsed.errors.frequency) fieldErrors.frequency = t('frequencyInvalid');
    if (parsed.errors.minute) {
      fieldErrors.minute = parsed.errors.minute === 'required' ? t('required') : t('minuteInvalid');
    }
    if (parsed.errors.hour) {
      fieldErrors.hour = parsed.errors.hour === 'required' ? t('required') : t('hourInvalid');
    }
    if (parsed.errors.weekday) fieldErrors.weekday = t('weekdayInvalid');
    return { status: 'error', fieldErrors, values };
  }
  try {
    await setCloudRebuildSchedule(projectId, parsed.body);
  } catch (error) {
    if (isApiError(error) && error.status === 400) {
      const tg = await getTranslations({ locale: lang, namespace: 'Cloud.git' });
      return {
        status: 'error',
        message: error.fieldErrors._form ?? error.detail ?? tg('invalid'),
        fieldErrors: error.fieldErrors,
        values,
      };
    }
    return failure(lang, error, values);
  }
  refresh(lang, path);
  return { status: 'success', message: t('saved') };
}

export async function saveEnvAction(
  locale: string,
  path: string,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.git' });
  const key = formString(formData, 'key').toUpperCase();
  const value = String(formData.get('value') ?? '');
  const preview = formBoolean(formData, 'preview');
  // The branch field only shows with Previews ticked: a variable of one branch is preview-only.
  const branch = preview ? formString(formData, 'branch') : '';
  const production = formBoolean(formData, 'production');
  const values = { ...formValues(formData, ['value']), key };
  if (!/^[A-Z_][A-Z0-9_]{0,63}$/.test(key))
    return { status: 'error', fieldErrors: { key: t('keyInvalid') }, values };
  if (!production && !preview)
    return { status: 'error', fieldErrors: { production: t('targetRequired') }, values };
  if (branch && !isGitBranchName(branch))
    return { status: 'error', fieldErrors: { branch: t('envBranchInvalid') }, values };
  // Like the API and the CLI: a branch variable is preview-only, never switched off silently.
  if (branch && production)
    return { status: 'error', fieldErrors: { branch: t('envBranchProduction') }, values };
  try {
    await setCloudEnv(projectId, {
      key,
      value: value.slice(0, 4096),
      production,
      preview,
      ...(branch ? { branch } : {}),
    });
  } catch (error) {
    if (isApiError(error) && error.status === 400 && error.fieldErrors.branch) {
      return { status: 'error', fieldErrors: { branch: t('envBranchInvalid') }, values };
    }
    return failure(lang, error, values);
  }
  refresh(lang, path);
  return { status: 'success', message: t('envSaved') };
}

/** "Import .env" (architecture 4.13): all or nothing; answers keys or line errors, never values. */
export async function importEnvAction(
  locale: string,
  path: string,
  projectId: string,
  _previous: EnvImportState,
  formData: FormData,
): Promise<EnvImportState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.git.import' });
  const content = String(formData.get('content') ?? '');
  const production = formBoolean(formData, 'production');
  const preview = formBoolean(formData, 'preview');
  const overwrite = formBoolean(formData, 'overwrite');
  if (!content.trim()) return { status: 'error', fieldErrors: { content: t('empty') } };
  if (new TextEncoder().encode(content).length > ENV_IMPORT_MAX_BYTES)
    return { status: 'error', fieldErrors: { content: t('tooBig') } };
  if (!production && !preview)
    return { status: 'error', fieldErrors: { production: t('targetRequired') } };
  let result: CloudEnvImportResult;
  try {
    result = await importCloudEnv(projectId, { content, production, preview, overwrite });
  } catch (error) {
    if (isApiError(error) && error.status === 400) {
      const lineErrors = envImportErrors(error.errors);
      if (lineErrors.length > 0) return { status: 'error', message: t('refused'), lineErrors };
    }
    return failure(lang, error);
  }
  refresh(lang, path);
  return { status: 'success', message: t('done'), ...result };
}

export async function deleteEnvAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await deleteCloudEnv(
    formString(formData, 'project'),
    formString(formData, 'key'),
    formString(formData, 'branch') || undefined,
  ).catch(() => undefined);
  refresh(locale, formString(formData, 'path'));
}

export async function startBuildAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  const team = formString(formData, 'team');
  const slug = formString(formData, 'slug');
  let number: number | null = null;
  try {
    number = (
      await startCloudBuild(
        formString(formData, 'project'),
        formString(formData, 'branch') || undefined,
        formBoolean(formData, 'noCache'),
      )
    ).number;
  } catch {
    // The page shows the builds as they are.
  }
  refresh(locale, `/${team}/${slug}`);
  await go(
    locale,
    number ? `/console/${team}/${slug}/builds/${number}` : `/console/${team}/${slug}?tab=builds`,
  );
}

export async function cancelBuildAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  const team = formString(formData, 'team');
  const slug = formString(formData, 'slug');
  const number = Number(formString(formData, 'number'));
  await cancelCloudBuild(formString(formData, 'project'), number).catch(() => undefined);
  refresh(locale, `/${team}/${slug}/builds/${number}`);
}

// ── Build notifications (decision 43) ─────────────────────────────────────────────────────────

const NOTIFY_KINDS: CloudNotifyKind[] = ['EMAIL', 'SLACK', 'DISCORD', 'WEBHOOK'];

/** Why `url` can't be a channel of `kind`, as a key of Cloud.notify, or null. */
function notifyUrlProblem(
  kind: CloudNotifyKind,
  raw: string,
): 'urlInvalid' | 'urlHttps' | 'urlSlack' | 'urlDiscord' | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'urlInvalid';
  }
  if (url.protocol !== 'https:') return 'urlHttps';
  if (
    kind === 'SLACK' &&
    !(url.hostname === 'hooks.slack.com' && url.pathname.startsWith('/services/'))
  )
    return 'urlSlack';
  if (
    kind === 'DISCORD' &&
    !(
      /^(?:(?:ptb|canary)\.)?discord(?:app)?\.com$/.test(url.hostname) &&
      url.pathname.startsWith('/api/webhooks/')
    )
  )
    return 'urlDiscord';
  return null;
}

/** The ticked forms of a channel's form submissions (none: all forms). */
function notifyFormIds(formData: FormData): string[] {
  return formData.getAll('forms').map(String).filter(Boolean);
}

/** The events a channel is told about; form submissions only for Slack, Discord and webhooks. */
function notifyEvents(formData: FormData, locale: SiteLocale, kind: CloudNotifyKind) {
  return {
    buildFailed: formBoolean(formData, 'buildFailed'),
    buildSucceeded: formBoolean(formData, 'buildSucceeded'),
    previews: formBoolean(formData, 'previews'),
    ...(kind === 'EMAIL'
      ? {}
      : {
          formSubmitted: formBoolean(formData, 'formSubmitted'),
          // The console couldn't load the forms: keep the channel's list (none sent).
          ...(formBoolean(formData, 'formsUnknown') ? {} : { formIds: notifyFormIds(formData) }),
        }),
    locale,
  };
}

/** Form submissions go to Slack, Discord and webhooks only (decision 63), up to 20 forms. */
function notifyFormsProblem(
  formData: FormData,
  kind: CloudNotifyKind,
): 'formsEmail' | 'formsTooMany' | null {
  if (kind === 'EMAIL')
    return formBoolean(formData, 'formSubmitted') || notifyFormIds(formData).length > 0
      ? 'formsEmail'
      : null;
  return notifyFormIds(formData).length > 20 ? 'formsTooMany' : null;
}

/** Adds a channel; a webhook's signing secret goes back once in the values (`token`). */
export async function createNotifyAction(
  locale: string,
  path: string,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.notify' });
  const values = formValues(formData);
  const name = formString(formData, 'name');
  const kind = formString(formData, 'kind') as CloudNotifyKind;
  const url = formString(formData, 'url');
  const recipientIds = formData.getAll('recipients').map(String).filter(Boolean);
  const monitorAlerts = formBoolean(formData, 'monitorAlerts');
  const fieldErrors: Record<string, string> = {};
  if (name.length < 1 || name.length > 60) fieldErrors.name = t('nameInvalid');
  if (!NOTIFY_KINDS.includes(kind)) fieldErrors.kind = t('kindInvalid');
  else if (kind === 'EMAIL') {
    if (recipientIds.length < 1 || recipientIds.length > 10)
      fieldErrors.recipients = t('recipientsInvalid');
    // Monitors already email their own chosen people (decision 64).
    if (monitorAlerts) fieldErrors.monitorAlerts = t('monitorAlertsEmail');
  } else {
    const problem = notifyUrlProblem(kind, url);
    if (problem) fieldErrors.url = t(problem);
  }
  if (NOTIFY_KINDS.includes(kind)) {
    const formsProblem = notifyFormsProblem(formData, kind);
    if (formsProblem) fieldErrors.formSubmitted = t(formsProblem);
  }
  if (Object.keys(fieldErrors).length > 0) return { status: 'error', fieldErrors, values };
  const events = notifyEvents(formData, lang, kind);
  let secret: string | undefined;
  try {
    const created = await createCloudNotification(
      projectId,
      kind === 'EMAIL'
        ? { kind, name, recipientIds, ...events }
        : { kind, name, url, ...events, monitorAlerts },
    );
    secret = created.secret;
  } catch (error) {
    return failure(lang, error, values);
  }
  refresh(lang, path);
  return secret
    ? {
        status: 'success',
        message: t('createdSecret'),
        // The secret to copy, and the form's defaults back (any echoed value replaces them all).
        values: { token: secret, buildFailed: 'on', recipients: recipientIds.join('\n') },
      }
    : { status: 'success', message: t('created') };
}

/** Saves a channel's name, events (monitor alerts only off email) and a new URL or recipients. */
export async function updateNotifyAction(
  locale: string,
  path: string,
  projectId: string,
  channelId: string,
  kind: CloudNotifyKind,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.notify' });
  const values = formValues(formData);
  const name = formString(formData, 'name');
  const url = formString(formData, 'url');
  const recipientIds = formData.getAll('recipients').map(String).filter(Boolean);
  const fieldErrors: Record<string, string> = {};
  if (name.length < 1 || name.length > 60) fieldErrors.name = t('nameInvalid');
  if (kind === 'EMAIL' && (recipientIds.length < 1 || recipientIds.length > 10))
    fieldErrors.recipients = t('recipientsInvalid');
  if (kind !== 'EMAIL' && url) {
    const problem = notifyUrlProblem(kind, url);
    if (problem) fieldErrors.url = t(problem);
  }
  const formsProblem = notifyFormsProblem(formData, kind);
  if (formsProblem) fieldErrors.formSubmitted = t(formsProblem);
  if (Object.keys(fieldErrors).length > 0) return { status: 'error', fieldErrors, values };
  try {
    await updateCloudNotification(projectId, channelId, {
      name,
      ...notifyEvents(formData, lang, kind),
      ...(kind === 'EMAIL'
        ? { recipientIds }
        : { monitorAlerts: formBoolean(formData, 'monitorAlerts'), ...(url ? { url } : {}) }),
    });
  } catch (error) {
    return failure(lang, error, values);
  }
  refresh(lang, path);
  return { status: 'success', message: t('saved') };
}

/** "Send a test" (a sample build, or a sample form submission): the result as the form's message. */
export async function testNotifyAction(
  locale: string,
  path: string,
  projectId: string,
  channelId: string,
  event: 'build' | 'form',
  _previous: FormState,
  _formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.notify' });
  try {
    const result = await testCloudNotification(
      projectId,
      channelId,
      event === 'form' ? 'form' : 'build',
    );
    refresh(lang, path);
    return result.ok
      ? { status: 'success', message: t('testSent') }
      : { status: 'error', message: t('testFailed', { error: result.error ?? '' }) };
  } catch (error) {
    return failure(lang, error);
  }
}

export async function toggleNotifyAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await updateCloudNotification(formString(formData, 'project'), formString(formData, 'id'), {
    enabled: formString(formData, 'enabled') === 'on',
  }).catch(() => undefined);
  refresh(locale, formString(formData, 'path'));
}

export async function deleteNotifyAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await deleteCloudNotification(formString(formData, 'project'), formString(formData, 'id')).catch(
    () => undefined,
  );
  refresh(locale, formString(formData, 'path'));
}

// ── Web analytics and key-value store (architecture 4.13, decisions 44 and 45) ──────────────

export async function toggleAnalyticsAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await setCloudAnalytics(
    formString(formData, 'project'),
    formString(formData, 'enabled') === 'on',
  ).catch(() => undefined);
  refresh(locale, formString(formData, 'path'));
}

export async function shareAnalyticsAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await shareCloudAnalytics(formString(formData, 'project')).catch(() => undefined);
  refresh(locale, formString(formData, 'path'));
}

/** Replaces the public link; the old one stops working, so it needs the ticked confirmation. */
export async function renewAnalyticsLinkAction(
  locale: string,
  path: string,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  if (!formBoolean(formData, 'confirm')) {
    const t = await getTranslations({ locale: lang, namespace: 'Cloud.analytics.share' });
    return { status: 'error', fieldErrors: { confirm: t('confirmNew') } };
  }
  try {
    await shareCloudAnalytics(projectId);
  } catch (error) {
    return failure(lang, error);
  }
  refresh(lang, path);
  return { status: 'success' };
}

export async function unshareAnalyticsAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await unshareCloudAnalytics(formString(formData, 'project')).catch(() => undefined);
  refresh(locale, formString(formData, 'path'));
}

const KV_KEY = /^[A-Za-z0-9._:-]{1,256}$/;

/** Writes one key of a project's store; the value is JSON (or plain text, kept as a string). */
export async function putKvAction(
  locale: string,
  path: string,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.kv' });
  const values = formValues(formData);
  const key = formString(formData, 'key');
  const raw = String(formData.get('value') ?? '');
  const ttlText = formString(formData, 'ttl');
  const fieldErrors: Record<string, string> = {};
  if (!KV_KEY.test(key)) fieldErrors.key = t('keyInvalid');
  let value: unknown = raw;
  if (formString(formData, 'asText') !== 'on') {
    try {
      value = JSON.parse(raw);
    } catch {
      fieldErrors.value = t('valueInvalid');
    }
  }
  const ttl = ttlText ? Number(ttlText) : undefined;
  if (ttl !== undefined && (!Number.isInteger(ttl) || ttl < 1 || ttl > 365 * 86_400)) {
    fieldErrors.ttl = t('ttlInvalid');
  }
  if (Object.keys(fieldErrors).length > 0) return { status: 'error', fieldErrors, values };
  try {
    await putCloudKv(projectId, key, value, ttl);
  } catch (error) {
    if (isApiError(error) && error.status === 413) {
      return { status: 'error', fieldErrors: { value: t('tooBig') }, values };
    }
    return failure(lang, error, values);
  }
  refresh(lang, path);
  return { status: 'success', message: t('saved', { key }) };
}

export async function deleteKvAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await deleteCloudKv(formString(formData, 'project'), formString(formData, 'key')).catch(
    () => undefined,
  );
  refresh(locale, formString(formData, 'path'));
}

/** Sends an owner to Stripe: Checkout to upgrade, or the customer portal (decision 46). */
export async function billingAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  const team = formString(formData, 'team');
  const kind = formString(formData, 'kind') === 'portal' ? 'portal' : 'checkout';
  let url: string;
  try {
    url = (await cloudBillingLink(team, kind, locale)).url;
  } catch {
    await go(locale, `/console/${team}/plan?billing=error`);
    return;
  }
  redirect(url);
}

// ── Managed databases (architecture 4.13 "Databases", decision 47) ──────────────────────────

/** Creates a database; its connection string with the password is shown once. */
export async function createDatabaseAction(
  locale: string,
  path: string,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.databases' });
  const values = formValues(formData);
  const name = formString(formData, 'name');
  if (name.length < 1 || name.length > 40) {
    return { status: 'error', fieldErrors: { name: t('nameInvalid') }, values };
  }
  let url: string;
  try {
    url = (await createCloudDatabase(projectId, name)).connectionUrl;
  } catch (error) {
    return failure(lang, error, values);
  }
  refresh(lang, path);
  return { status: 'success', message: t('created'), values: { token: url } };
}

/** A new password: the old one stops working and its connections are closed. */
export async function resetDatabaseAction(
  locale: string,
  path: string,
  projectId: string,
  databaseId: string,
  _previous: FormState,
  _formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.databases' });
  let url: string;
  try {
    url = (await resetCloudDatabase(projectId, databaseId)).connectionUrl;
  } catch (error) {
    return failure(lang, error);
  }
  refresh(lang, path);
  return { status: 'success', message: t('reset'), values: { token: url } };
}

export async function deleteDatabaseAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await deleteCloudDatabase(formString(formData, 'project'), formString(formData, 'id')).catch(
    () => undefined,
  );
  refresh(locale, formString(formData, 'path'));
}

// ── Object storage (architecture 4.13 "Object storage", decision 48) ────────────────────────

const BUCKET = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/;

export async function createBucketAction(
  locale: string,
  path: string,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.storage' });
  const values = formValues(formData);
  const name = formString(formData, 'name').toLowerCase();
  if (!BUCKET.test(name))
    return { status: 'error', fieldErrors: { name: t('nameInvalid') }, values };
  try {
    await createCloudBucket(projectId, name);
  } catch (error) {
    return failure(lang, error, values);
  }
  refresh(lang, path);
  return { status: 'success', message: t('created', { name }) };
}

/** A key of one bucket; its secret is shown once (as "id secret" to copy together). */
export async function createBucketKeyAction(
  locale: string,
  path: string,
  projectId: string,
  bucketId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.storage' });
  const values = formValues(formData);
  const name = formString(formData, 'name');
  if (name.length < 1 || name.length > 60) {
    return { status: 'error', fieldErrors: { name: t('keyNameInvalid') }, values };
  }
  let secret: string;
  let id: string;
  try {
    const key = await createCloudBucketKey(projectId, bucketId, {
      name,
      write: formBoolean(formData, 'write'),
    });
    secret = key.secretAccessKey;
    id = key.accessKeyId;
  } catch (error) {
    return failure(lang, error, values);
  }
  refresh(lang, path);
  return {
    status: 'success',
    message: t('keyCreated', { id }),
    values: { token: secret },
  };
}

/** Deletes an empty bucket; one with objects answers why it can't. */
export async function deleteBucketAction(
  locale: string,
  path: string,
  projectId: string,
  bucketId: string,
  _previous: FormState,
  _formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  try {
    await deleteCloudBucket(projectId, bucketId);
  } catch (error) {
    return failure(lang, error);
  }
  refresh(lang, path);
  return { status: 'success' };
}

export async function deleteBucketKeyAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await deleteCloudBucketKey(
    formString(formData, 'project'),
    formString(formData, 'bucket'),
    formString(formData, 'id'),
  ).catch(() => undefined);
  refresh(locale, formString(formData, 'path'));
}

/** Public read on or off (decision 111); the console asks for confirmation before turning it on. */
export async function setBucketPublicAction(
  locale: string,
  path: string,
  projectId: string,
  bucketId: string,
  enabled: boolean,
  _previous: FormState,
  _formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.storage.public' });
  try {
    await updateCloudBucket(projectId, bucketId, { public: enabled });
  } catch (error) {
    return failure(lang, error);
  }
  refresh(lang, path);
  return { status: 'success', message: enabled ? t('enabled') : t('disabled') };
}

/** Saves the bucket's CORS rule, or clears it (the Clear button sends `intent=clear`). */
export async function saveBucketCorsAction(
  locale: string,
  path: string,
  projectId: string,
  bucketId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.storage.cors' });
  const values = formValues(formData, ['intent']);
  const clear = formString(formData, 'intent') === 'clear';
  let cors: CorsRuleInput | null = null;
  if (!clear) {
    const parsed = parseCorsForm({
      origins: formString(formData, 'origins'),
      methods: formData.getAll('methods').filter((value) => typeof value === 'string'),
      headers: formString(formData, 'headers'),
      exposeHeaders: formString(formData, 'exposeHeaders'),
      maxAge: formString(formData, 'maxAge'),
    });
    if (!parsed.ok) {
      const fieldErrors: Record<string, string> = {};
      for (const [field, key] of Object.entries(parsed.errors)) {
        fieldErrors[field] = t(`errors.${key}`);
      }
      return { status: 'error', fieldErrors, values };
    }
    cors = parsed.value;
  }
  try {
    await updateCloudBucket(projectId, bucketId, { cors });
  } catch (error) {
    return failure(lang, error, values);
  }
  refresh(lang, path);
  return { status: 'success', message: clear ? t('cleared') : t('saved') };
}

// ── Preview comments (architecture 4.13 "Preview comments", decision 111) ─────────────────

/** A reply to a thread, with the members ticked in the mention picker (up to 10). */
export async function replyCommentAction(
  locale: string,
  path: string,
  projectId: string,
  threadId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.comments' });
  const values = formValues(formData);
  const body = formString(formData, 'body');
  if (body.length < 1 || body.length > 2000) {
    return { status: 'error', fieldErrors: { body: t('bodyInvalid') }, values };
  }
  const mentions = [
    ...new Set(formData.getAll('mentions').filter((value) => typeof value === 'string')),
  ].slice(0, 10);
  try {
    await replyCloudComment(projectId, threadId, {
      body,
      ...(mentions.length > 0 ? { mentions } : {}),
    });
  } catch (error) {
    return failure(lang, error, values);
  }
  refresh(lang, path);
  return { status: 'success' };
}

export async function resolveCommentThreadAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await resolveCloudCommentThread(
    formString(formData, 'project'),
    formString(formData, 'id'),
    formString(formData, 'resolved') === '1',
  ).catch(() => undefined);
  refresh(locale, formString(formData, 'path'));
}

export async function deleteCommentAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await deleteCloudComment(
    formString(formData, 'project'),
    formString(formData, 'thread'),
    formString(formData, 'id'),
  ).catch(() => undefined);
  refresh(locale, formString(formData, 'path'));
}

// ── Deploy hooks (architecture 4.13, decision 51) ───────────────────────────────────────────────

/** Makes a hook; its URL goes back once in the values (`token`), to copy. */
export async function createHookAction(
  locale: string,
  path: string,
  projectId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.hooks' });
  const values = formValues(formData);
  const name = hookName(formString(formData, 'name'));
  const branch = formString(formData, 'branch').trim();
  const fieldErrors: Record<string, string> = {};
  if (!name) fieldErrors.name = t('nameInvalid');
  if (branch && !hookBranchValid(branch)) fieldErrors.branch = t('branchInvalid');
  if (!name || Object.keys(fieldErrors).length > 0) {
    return { status: 'error', fieldErrors, values };
  }
  let url: string | undefined;
  try {
    const created = await createCloudHook(projectId, { name, ...(branch ? { branch } : {}) });
    url = created.url;
  } catch (error) {
    return failure(lang, error, values);
  }
  refresh(lang, path);
  return url
    ? {
        status: 'success',
        message: t('created'),
        // The URL to copy, and the branch kept for the next one.
        values: { token: url, branch },
      }
    : { status: 'success', message: t('createdNoUrl') };
}

/** Deletes a hook after the confirmation box; its URL stops working at once. */
export async function deleteHookAction(
  locale: string,
  path: string,
  projectId: string,
  hookId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const lang = localeOrDefault(locale);
  const t = await getTranslations({ locale: lang, namespace: 'Cloud.hooks' });
  const values = formValues(formData);
  if (formString(formData, 'confirm') !== 'on') {
    return { status: 'error', fieldErrors: { confirm: t('confirmNeeded') }, values };
  }
  try {
    await deleteCloudHook(projectId, hookId);
  } catch (error) {
    return failure(lang, error, values);
  }
  refresh(lang, path);
  return { status: 'success', message: t('deleted') };
}
