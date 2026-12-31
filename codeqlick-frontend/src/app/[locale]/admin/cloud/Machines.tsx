import { Fragment } from 'react';
import { getTranslations } from 'next-intl/server';
import { ActionForm, FormInput, FormSelect } from '@/components/app/ActionForm';
import { BoundedRefresh } from '@/components/app/BoundedRefresh';
import styles from '@/components/app/app.module.css';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { Stat, StatGrid } from '@/components/ui/Stat';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { buttonClassName } from '@/components/ui/buttonStyles';
import type { AppLocale } from '@/i18n/routing';
import { adminCloudRunners, type CloudRunner } from '@/lib/api/cloud';
import { formatBytes } from '@/lib/cloud';
import {
  doneAgrees,
  freeMachines,
  instanceTone,
  isSettling,
  megabytesToBytes,
  oneLine,
  RUNNER_NAME_MAX,
  settlingKey,
  showsReason,
} from '@/lib/cloud-runners';
import { formatDateTime } from '@/lib/format';
import { MachineNotice } from './MachineNotice';
import {
  addRunnerAction,
  deleteRunnerAction,
  replaceFingerprintAction,
  startTestAppAction,
  stopTestAppAction,
  untrustRunnerAction,
} from './actions';

const STATE_TONES = {
  untrusted: 'warning',
  never: 'neutral',
  ok: 'success',
  silent: 'danger',
} as const;

/** Admin → Cloud → "Apps' machines" (architecture 8.5, slice 2). */
export async function Machines({
  locale,
  done,
  machine,
  at,
}: {
  locale: AppLocale;
  done?: string;
  machine?: string;
  /** When the change was made: the same result twice in a row is a new notice, with focus. */
  at?: string;
}) {
  const t = await getTranslations({ locale, namespace: 'AdminCloud.machines' });
  const runners = await adminCloudRunners();
  const free = freeMachines(runners);
  return (
    <div className={styles.stack}>
      <p className={styles.muted}>{t('lead')}</p>
      {doneAgrees(runners, done, machine) ? (
        <MachineNotice key={`${done}-${machine}-${at}`}>{t(`done.${done}`)}</MachineNotice>
      ) : null}
      <BoundedRefresh
        active={isSettling(runners)}
        restartKey={settlingKey(runners)}
        maxTotalMs={10 * 60_000}
        everyMs={3_000}
        slowText={t('slow')}
      />
      {runners.length === 0 ? <EmptyState title={t('empty')} /> : null}
      {runners.map((runner) => (
        <Machine key={runner.id} runner={runner} locale={locale} />
      ))}
      <AddMachine locale={locale} free={free} />
    </div>
  );
}

async function AddMachine({
  locale,
  free,
}: {
  locale: AppLocale;
  free: ReturnType<typeof freeMachines>;
}) {
  const t = await getTranslations({ locale, namespace: 'AdminCloud.machines' });
  return (
    <section className={styles.panel} aria-labelledby="add-machine-title">
      <h2 id="add-machine-title" className={styles.panelTitle}>
        {t('add.title')}
      </h2>
      {free.length === 0 ? (
        <p className={styles.muted}>{t('add.none')}</p>
      ) : (
        <ActionForm action={addRunnerAction} className={styles.form}>
          <input type="hidden" name="locale" value={locale} />
          <FormInput
            name="name"
            label={t('add.name')}
            maxLength={RUNNER_NAME_MAX}
            required
            autoComplete="off"
          />
          <FormSelect
            name="machine"
            label={t('add.machine')}
            defaultValue={free[0]}
            options={free.map((machine) => ({ value: machine, label: t(`machines.${machine}`) }))}
          />
          <FormInput
            name="address"
            label={t('add.address')}
            hint={t('add.addressHint')}
            maxLength={60}
            required
            autoComplete="off"
            spellCheck={false}
            mono
          />
          <FormInput
            name="fingerprint"
            label={t('add.fingerprint')}
            hint={t('fingerprintHint')}
            required
            autoComplete="off"
            spellCheck={false}
            mono
          />
          <div className={styles.actions}>
            <SubmitButton pendingLabel={t('add.pending')}>{t('add.submit')}</SubmitButton>
          </div>
        </ActionForm>
      )}
    </section>
  );
}

function text(value: number | string | null, empty: string): string {
  return value === null ? empty : String(value);
}

async function Machine({ runner, locale }: { runner: CloudRunner; locale: AppLocale }) {
  const t = await getTranslations({ locale, namespace: 'AdminCloud.machines' });
  const none = t('none');
  const memory = megabytesToBytes(runner.memoryFreeMb);
  const disk = megabytesToBytes(runner.diskFreeMb);
  const testApp = runner.instances.some((instance) => instance.testApp);
  const titleId = `machine-${runner.id}`;
  return (
    <section className={styles.panel} aria-labelledby={titleId}>
      <div className={styles.stack}>
        <h2 id={titleId} className={styles.panelTitle}>
          {runner.name} <Badge tone="neutral">{t(`machines.${runner.machine}`)}</Badge>{' '}
          <Badge tone={STATE_TONES[runner.state]}>{t(`states.${runner.state}`)}</Badge>
        </h2>
        <p className={styles.muted}>
          {t('contact', {
            address: runner.address,
            when: runner.lastSeenAt ? formatDateTime(runner.lastSeenAt, locale) : none,
            version: text(runner.version, none),
          })}
        </p>
        {runner.state === 'silent' ? <p className={styles.muted}>{t('lastContactData')}</p> : null}
        <StatGrid label={runner.name}>
          <Stat
            value={memory === null ? none : formatBytes(memory, locale)}
            label={t('memoryFree')}
          />
          <Stat value={disk === null ? none : formatBytes(disk, locale)} label={t('diskFree')} />
          <Stat
            value={runner.instances.length}
            label={t('placesTaken')}
            note={t('placesLeft', { count: runner.places })}
          />
        </StatGrid>
        {runner.error ? (
          <Alert tone="error">
            <span className={styles.prewrap}>
              {t('machineError', { error: oneLine(runner.error) })}
            </span>
          </Alert>
        ) : null}
        {runner.strayInstances > 0 ? (
          <Alert tone="warning">
            {t('stray', { count: runner.strayInstances })}
            {runner.state === 'ok' ? `. ${t('strayStopping')}` : ''}
          </Alert>
        ) : null}

        {runner.instances.length > 0 ? (
          <div className={styles.tableWrap}>
            <table className={`${styles.table} ${styles.tableCompact} ${styles.listTable}`}>
              <caption className="visually-hidden">{t('apps', { name: runner.name })}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('columns.app')}</th>
                  <th scope="col">{t('columns.state')}</th>
                  <th scope="col">{t('columns.restarts')}</th>
                  <th scope="col">{t('columns.memory')}</th>
                  <th scope="col">{t('columns.since')}</th>
                </tr>
              </thead>
              <tbody>
                {runner.instances.map((instance) => (
                  <Fragment key={instance.id}>
                    <tr>
                      <th scope="row">
                        {instance.testApp ? t('testAppName') : t('app')}
                        <span className={styles.sub}>{instance.id.slice(0, 8)}</span>
                      </th>
                      <td data-label={t('columns.state')} data-badge="">
                        <Badge tone={instanceTone(instance.state)}>
                          {instance.state
                            ? t(`instanceStates.${instance.state}`)
                            : t('notReported')}
                        </Badge>
                      </td>
                      <td data-label={t('columns.restarts')}>
                        {t('restartsCount', { count: instance.restarts ?? 0 })}
                      </td>
                      <td data-label={t('columns.memory')}>
                        {instance.memoryBytes === null
                          ? none
                          : formatBytes(instance.memoryBytes, locale)}
                      </td>
                      <td data-label={t('columns.since')}>
                        {instance.state === 'running' && instance.startedAt
                          ? formatDateTime(instance.startedAt, locale)
                          : none}
                      </td>
                    </tr>
                    {showsReason(instance.state) && (instance.error || instance.output) ? (
                      <tr>
                        <td colSpan={5} data-wide="" data-label={t('reason')}>
                          {instance.error ? (
                            <p className={styles.prewrap}>
                              {t('reasonLine', {
                                error: oneLine(instance.error),
                                code: instance.exitCode ?? none,
                              })}
                            </p>
                          ) : null}
                          {instance.output ? (
                            <OutputBlock label={t('lastOutput')} output={instance.output} />
                          ) : null}
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        <div className={styles.stack}>
          <p className={styles.muted}>{t('testAppHelp')}</p>
          <ActionForm
            action={testApp ? stopTestAppAction : startTestAppAction}
            className={styles.form}
          >
            <input type="hidden" name="locale" value={locale} />
            <input type="hidden" name="id" value={runner.id} />
            <div className={styles.actions}>
              {testApp ? (
                <SubmitButton size="sm" variant="outline" pendingLabel={t('testApp.pendingStop')}>
                  {t('testApp.stop')}
                </SubmitButton>
              ) : (
                <SubmitButton
                  size="sm"
                  variant="outline"
                  disabled={runner.places < 1}
                  pendingLabel={t('testApp.pendingStart')}
                >
                  {t('testApp.start')}
                </SubmitButton>
              )}
            </div>
          </ActionForm>
        </div>

        <div className={styles.actions}>
          <details className={styles.confirmAction}>
            <summary className={buttonClassName({ variant: 'outline', size: 'sm' })}>
              {runner.trusted ? t('fingerprint.replace') : t('fingerprint.set')}
            </summary>
            <ActionForm action={replaceFingerprintAction} className={styles.form}>
              <input type="hidden" name="locale" value={locale} />
              <input type="hidden" name="id" value={runner.id} />
              <FormInput
                id={`fingerprint-${runner.id}`}
                name="fingerprint"
                label={t('add.fingerprint')}
                hint={`${t('fingerprint.newKey')} ${t('fingerprintHint')}`}
                required
                autoComplete="off"
                spellCheck={false}
                mono
              />
              <SubmitButton size="sm" pendingLabel={t('fingerprint.pending')}>
                {t('fingerprint.submit')}
              </SubmitButton>
            </ActionForm>
          </details>

          {runner.trusted ? (
            <details className={styles.confirmAction}>
              <summary className={buttonClassName({ variant: 'danger', size: 'sm' })}>
                {t('untrust.open')}
              </summary>
              <ActionForm action={untrustRunnerAction} className={styles.form}>
                <input type="hidden" name="locale" value={locale} />
                <input type="hidden" name="id" value={runner.id} />
                <p>{t('untrust.warning')}</p>
                <SubmitButton size="sm" variant="danger" pendingLabel={t('untrust.pending')}>
                  {t('untrust.submit')}
                </SubmitButton>
              </ActionForm>
            </details>
          ) : null}

          {runner.instances.length === 0 ? (
            <details className={styles.confirmAction}>
              <summary className={buttonClassName({ variant: 'danger', size: 'sm' })}>
                {t('delete.open')}
              </summary>
              <ActionForm action={deleteRunnerAction} className={styles.form}>
                <input type="hidden" name="locale" value={locale} />
                <input type="hidden" name="id" value={runner.id} />
                <p>{t('delete.warning', { name: runner.name })}</p>
                <SubmitButton size="sm" variant="danger" pendingLabel={t('delete.pending')}>
                  {t('delete.submit')}
                </SubmitButton>
              </ActionForm>
            </details>
          ) : (
            <p className={styles.muted}>{t('delete.hasApps')}</p>
          )}
        </div>
      </div>
    </section>
  );
}

/** The last lines an app printed: text, never HTML or a link. Focusable to scroll with the keys. */
function OutputBlock({ label, output }: { label: string; output: string }) {
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    <section className={styles.outputBlock} tabIndex={0} aria-label={label}>
      <pre>{output}</pre>
    </section>
  );
}
