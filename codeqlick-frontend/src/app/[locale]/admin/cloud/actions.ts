'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { localeOrDefault } from '@/i18n/locale';
import {
  closeCloudReport,
  adminCloudRunners,
  createCloudRunner,
  deleteCloudRunner,
  startCloudTestApp,
  stopCloudTestApp,
  suspendCloudProject,
  unsuspendCloudProject,
  updateCloudRunner,
} from '@/lib/api/cloud';
import { isApiError } from '@/lib/api/errors';
import {
  normaliseFingerprint,
  RUNNER_MACHINES,
  RUNNER_NAME_MAX,
  runnerClash,
  refusedRunnerFields,
  runnerFieldErrorKey,
  runnerErrorKey,
} from '@/lib/cloud-runners';
import { type FormState, formString, formValues } from '@/lib/forms';

/** Suspends a Cloud project (its owners are emailed the reason). */
export async function suspendAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  const reason = formString(formData, 'reason');
  if (reason.length >= 5) {
    await suspendCloudProject(formString(formData, 'id'), reason.slice(0, 500)).catch(
      () => undefined,
    );
  }
  revalidatePath(`/${locale}/admin/cloud`);
}

export async function unsuspendAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  await unsuspendCloudProject(formString(formData, 'id')).catch(() => undefined);
  revalidatePath(`/${locale}/admin/cloud`);
}

export async function closeReportAction(formData: FormData): Promise<void> {
  const locale = localeOrDefault(formData.get('locale'));
  const note = formString(formData, 'note').slice(0, 1000);
  await closeCloudReport(formString(formData, 'id'), note || undefined).catch(() => undefined);
  revalidatePath(`/${locale}/admin/cloud`);
}

/**
 * Runs one change of an apps' machine and answers in the page's language. A change that worked
 * goes back to the list with its result above it (the form that made it may be gone by then).
 */
async function runnerChange(
  formData: FormData,
  change: () => Promise<unknown>,
  success: 'added' | 'updated' | 'untrusted' | 'deleted' | null,
  echo = false,
): Promise<FormState> {
  const locale = localeOrDefault(formData.get('locale'));
  const t = await getTranslations({ locale, namespace: 'AdminCloud.machines' });
  let result: unknown;
  try {
    result = await change();
  } catch (error) {
    const api = isApiError(error) ? error : null;
    // What the page showed is out of date (the machine or the app is gone, or changed).
    if (api && (api.status === 404 || api.status === 409)) {
      revalidatePath(`/${locale}/admin/cloud`);
    }
    const key = api ? runnerErrorKey(api.status, api.message) : 'failed';
    const fields = refusedRunnerFields(api?.errors ?? []);
    return {
      status: 'error',
      message: t(`errors.${key}`),
      fieldErrors: Object.fromEntries(
        fields.map((field) => [field, t(`errors.${runnerFieldErrorKey(field)}`)]),
      ),
      values: echo ? formValues(formData, ['locale']) : undefined,
    };
  }
  revalidatePath(`/${locale}/admin/cloud`);
  // The test app's progress is in the table: a message would go stale once it settles.
  if (success) {
    const id = formString(formData, 'id') || (result as { id?: string } | undefined)?.id || '';
    redirect(
      `/${locale}/admin/cloud?tab=machines&done=${success}&machine=${encodeURIComponent(id)}&at=${Date.now()}`,
    );
  }
  return { status: 'success' };
}

/** A value of the add form that the API would refuse: caught here to say which field. */
async function invalidRunner(
  formData: FormData,
  field: string,
  reason: 'required' | 'tooLong' | 'badFingerprint' | 'machineTaken' | 'addressTaken' = 'required',
): Promise<FormState> {
  const locale = localeOrDefault(formData.get('locale'));
  const t = await getTranslations({ locale, namespace: 'AdminCloud.machines' });
  return {
    status: 'error',
    message: t('errors.invalid'),
    fieldErrors: {
      [field]: t(`errors.${reason}`),
    },
    values: formValues(formData, ['locale']),
  };
}

export async function addRunnerAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const name = formString(formData, 'name');
  const machine = formString(formData, 'machine');
  const address = formString(formData, 'address');
  const fingerprint = normaliseFingerprint(formString(formData, 'fingerprint'));
  if (!name) return invalidRunner(formData, 'name');
  if (name.length > RUNNER_NAME_MAX) return invalidRunner(formData, 'name', 'tooLong');
  if (!address) return invalidRunner(formData, 'address');
  if (!fingerprint) return invalidRunner(formData, 'fingerprint', 'badFingerprint');
  const chosen = RUNNER_MACHINES.find((value) => value === machine);
  if (!chosen) return invalidRunner(formData, 'machine');
  // The API answers one text for a repeated machine, address or fingerprint: the first two are
  // told apart here, from what is already added (the API still decides).
  const clash = runnerClash(await adminCloudRunners().catch(() => []), {
    machine: chosen,
    address,
  });
  if (clash) {
    revalidatePath(`/${localeOrDefault(formData.get('locale'))}/admin/cloud`);
    return invalidRunner(formData, clash, clash === 'machine' ? 'machineTaken' : 'addressTaken');
  }
  return runnerChange(
    formData,
    () => createCloudRunner({ name, machine: chosen, address, fingerprint }),
    'added',
    true,
  );
}

/** Replaces the fingerprint: the machine's new key, printed by its installation. */
export async function replaceFingerprintAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const fingerprint = normaliseFingerprint(formString(formData, 'fingerprint'));
  if (!fingerprint) return invalidRunner(formData, 'fingerprint', 'badFingerprint');
  return runnerChange(
    formData,
    () => updateCloudRunner(formString(formData, 'id'), { fingerprint }),
    'updated',
  );
}

/** Stops trusting the machine: its calls are refused at once, what it runs keeps running. */
export async function untrustRunnerAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  return runnerChange(
    formData,
    () => updateCloudRunner(formString(formData, 'id'), { fingerprint: null }),
    'untrusted',
  );
}

export async function deleteRunnerAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  return runnerChange(formData, () => deleteCloudRunner(formString(formData, 'id')), 'deleted');
}

export async function startTestAppAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  return runnerChange(formData, () => startCloudTestApp(formString(formData, 'id')), null);
}

export async function stopTestAppAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  return runnerChange(formData, () => stopCloudTestApp(formString(formData, 'id')), null);
}
