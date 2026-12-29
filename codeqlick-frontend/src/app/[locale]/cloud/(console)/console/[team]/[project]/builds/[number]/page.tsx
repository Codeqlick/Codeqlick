import { PageHeader } from '@/components/ui/PageHeader';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { AutoRefresh } from '@/components/app/AutoRefresh';
import { Badge } from '@/components/ui/Badge';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Link } from '@/i18n/navigation';
import { resolveLocale } from '@/i18n/locale';
import { getCloudBuild, getCloudDeployment, listCloudProjects } from '@/lib/api/cloud';
import { isApiError } from '@/lib/api/errors';
import { addressHref, formatWhen, isProtected, parseBuildNumber } from '@/lib/cloud';
import { appPath } from '@/lib/webapp-request';
import { cancelBuildAction, startBuildAction } from '../../../../../../actions';
import appUi from '@/components/layout/AppPage.module.css';
import styles from '../../../../../../cloud.module.css';
import { BUILD_TONE, duration } from '../../BuildsTab';
import { ProtectionLock } from '../../ProtectionCard';
import { CopyLogButton } from './CopyLogButton';

type PageProps = {
  params: Promise<{ locale: string; team: string; project: string; number: string }>;
};

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { number } = await params;
  return { title: `Build #${number}` };
}

/** One build: its state, the commit, the deployment it made, and the log (live while it runs). */
export default async function CloudBuildPage({ params }: PageProps) {
  const { locale: raw, team, project: slug, number: rawNumber } = await params;
  const locale = resolveLocale(raw);
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: 'Cloud' });
  const number = parseBuildNumber(rawNumber);
  if (number === null) notFound();
  let project;
  let build;
  try {
    project = (await listCloudProjects(team)).items.find((item) => item.slug === slug);
    if (!project) notFound();
    build = await getCloudBuild(project.id, number);
  } catch (error) {
    if (isApiError(error) && error.status === 404) notFound();
    throw error;
  }
  const live = build.status === 'QUEUED' || build.status === 'RUNNING';
  const deployment = build.deploymentId
    ? await getCloudDeployment(project.id, build.deploymentId).catch(() => undefined)
    : undefined;
  const open = await appPath(`/${locale}/cloud/console/${team}/${slug}/open`, locale);
  const logHref = await appPath(
    `/${locale}/cloud/console/${team}/${slug}/builds/${build.number}/log`,
    locale,
  );

  return (
    <div className={styles.landing}>
      {live ? <AutoRefresh seconds={3} /> : null}
      <PageHeader
        back={{ href: `/cloud/console/${team}/${slug}?tab=builds`, label: project.name }}
        title={<>Build #{build.number}</>}
      >
        <p className={styles.rowTitle}>
          <Badge tone={BUILD_TONE[build.status]}>{t(`builds.status.${build.status}`)}</Badge>
          <Badge>{build.target === 'production' ? t('git.production') : t('git.preview')}</Badge>
          {build.noCache ? <Badge>{t('builds.noCache')}</Badge> : null}
          {build.keptAsPreview ? <Badge tone="warning">{t('builds.keptByLock')}</Badge> : null}
          {build.trigger === 'schedule' ? <Badge>{t('builds.scheduled')}</Badge> : null}
          <span className={styles.small}>
            <span className={styles.mono}>{build.branch}</span> ·{' '}
            <span className={styles.mono}>{build.commit.slice(0, 7)}</span>
            {build.pullRequest ? ` · PR #${build.pullRequest}` : ''}
            {build.trigger === 'hook'
              ? ` · ${t('builds.byHook', { name: build.hookName ?? '—' })}`
              : ''}{' '}
            · {formatWhen(build.queuedAt, locale)} · {duration(build.durationMs)}
          </span>
        </p>
        {build.commitMessage ? (
          <p className={styles.muted}>{build.commitMessage.split('\n')[0]}</p>
        ) : null}
        {build.error ? <p className={styles.small}>{build.error}</p> : null}
        {build.audit ? (
          <p className={styles.spacedSmall}>
            <Link href={`/cloud/console/${team}/audits/${build.audit.id}`}>
              {t('builds.check', { score: build.audit.score })}
            </Link>
          </p>
        ) : null}
        {build.keptAsPreview ? <p className={styles.small}>{t('builds.keptByLockHelp')}</p> : null}
        {deployment ? (
          <p className={styles.spacedSmall}>
            <span className={styles.address}>
              <a
                href={addressHref(project.protection, 'previews', deployment.url, open)}
                target="_blank"
                rel="noreferrer"
              >
                {deployment.url.replace('https://', '')}
              </a>
              {isProtected(project.protection, 'previews') ? (
                <ProtectionLock label={t('protection.locked')} />
              ) : null}
            </span>
            {deployment.branchUrl ? (
              <>
                <br />
                {t('project.branchAddress')}:{' '}
                <span className={styles.address}>
                  <a
                    href={addressHref(project.protection, 'previews', deployment.branchUrl, open)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {deployment.branchUrl.replace('https://', '')}
                  </a>
                  {isProtected(project.protection, 'previews') ? (
                    <ProtectionLock label={t('protection.locked')} />
                  ) : null}
                </span>
              </>
            ) : null}
          </p>
        ) : null}
      </PageHeader>
      {live ? (
        <form action={cancelBuildAction}>
          <input type="hidden" name="locale" value={locale} />
          <input type="hidden" name="team" value={team} />
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="project" value={project.id} />
          <input type="hidden" name="number" value={build.number} />
          <SubmitButton size="sm" variant="outline">
            {t('builds.cancel')}
          </SubmitButton>
        </form>
      ) : null}
      {build.status === 'FAILED' ? (
        <form action={startBuildAction}>
          <input type="hidden" name="locale" value={locale} />
          <input type="hidden" name="team" value={team} />
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="project" value={project.id} />
          <input type="hidden" name="branch" value={build.branch} />
          <input type="hidden" name="noCache" value="on" />
          <SubmitButton size="sm" variant="outline">
            {t('builds.retryNoCache')}
          </SubmitButton>
        </form>
      ) : null}
      <section aria-labelledby="log-title">
        <h2 id="log-title" className={appUi.sectionTitle}>
          {t('builds.log')}
        </h2>
        {build.log ? (
          <div className={appUi.actions}>
            <a href={logHref} className={styles.small}>
              {t('builds.downloadLog')}
            </a>
            <CopyLogButton
              text={build.log}
              labels={{ copy: t('builds.copyLog'), copied: t('builds.logCopied') }}
            />
          </div>
        ) : null}
        <pre className={`${styles.terminal} ${styles.log}`}>
          {build.log || (build.status === 'QUEUED' ? t('builds.waiting') : t('builds.noLog'))}
        </pre>
      </section>
    </div>
  );
}
