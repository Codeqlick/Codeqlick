import { getTranslations } from 'next-intl/server';
import { SiteNews } from '@/components/editor/SiteNews';
import { APP_NAMESPACES, ClientMessages } from '@/i18n/ClientMessages';
import {
  ActionForm,
  FormCheckbox,
  FormInput,
  FormSelect,
  FormTextarea,
} from '@/components/app/ActionForm';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { AppLocale } from '@/i18n/routing';
import {
  SITE_PRESETS,
  type ManagedSite,
  type ManagedSiteRevision,
  type SiteNewsList,
} from '@/lib/api/types';
import { formatDateTime } from '@/lib/format';
import { siteMenuState } from '@/lib/site-menu';
import { webappUrl } from '@/lib/webapp-seo';
import {
  buildSiteAction,
  checkSiteDomainAction,
  createSiteAction,
  deleteSiteAction,
  migrateSiteMenuAction,
  restoreSiteRevisionAction,
  saveSiteContentAction,
  setSiteMenuAction,
  setSiteMenuLinkAction,
  unlinkSiteMenuAction,
  updateSiteDomainAction,
} from '@/app/[locale]/admin/projects/site-actions';
import styles from './app.module.css';
import { DeleteForm } from './DeleteForm';

const TONES = { NONE: 'neutral', BUILDING: 'warning', LIVE: 'success', FAILED: 'danger' } as const;
const DOMAIN_TONES = { UNREGISTERED: 'neutral', ELSEWHERE: 'warning', LIVE: 'success' } as const;

/** Admin → project: the project's managed website (create it, its status, domain, content). */
export async function ManagedSitePanel({
  locale,
  projectId,
  projectName,
  site,
  revisions,
  news,
}: {
  locale: AppLocale;
  projectId: string;
  projectName: string;
  site: ManagedSite | null;
  revisions: ManagedSiteRevision[];
  /** The site's news (switch and first posts); null when they could not be loaded. */
  news: SiteNewsList | null;
}) {
  const t = await getTranslations({ locale, namespace: 'ManagedSite' });
  const tk = (key: string) => t(key as never);

  if (!site) {
    const suggested = projectName
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
    return (
      <div className={styles.stack}>
        <p className={styles.muted}>{t('none')}</p>
        <ActionForm action={createSiteAction.bind(null, locale, projectId)} className={styles.form}>
          <div className={styles.row}>
            <FormInput
              id="site-slug"
              name="slug"
              label={t('slug')}
              hint={t('slugHint')}
              defaultValue={suggested}
              required
              maxLength={40}
            />
            <FormSelect
              name="preset"
              label={t('preset')}
              options={SITE_PRESETS.map((value) => ({ value, label: tk(`presets.${value}`) }))}
              defaultValue="peluqueria"
              required
            />
          </div>
          <FormInput id="site-domain" name="domain" label={t('domain')} hint={t('domainHint')} />
          <div className={styles.actions}>
            <SubmitButton size="sm" pendingLabel={t('creating')}>
              {t('create')}
            </SubmitButton>
          </div>
        </ActionForm>
      </div>
    );
  }

  return (
    <div className={styles.stack}>
      <p>
        <Badge tone={TONES[site.status]}>{tk(`statuses.${site.status}`)}</Badge>{' '}
        {site.lastBuildAt
          ? t('lastBuild', { date: formatDateTime(site.lastBuildAt, locale) })
          : null}
      </p>
      <ul className={styles.simpleList}>
        <li>
          <span>{t('preview')}</span>
          <a href={site.previewUrl} target="_blank" rel="noopener noreferrer">
            {site.previewUrl}
          </a>
        </li>
        {site.domain ? (
          <li>
            <span>{t('live')}</span>
            <a href={`https://${site.domain}`} target="_blank" rel="noopener noreferrer">
              {site.domain}
            </a>{' '}
            <Badge tone={site.domainState ? DOMAIN_TONES[site.domainState] : 'neutral'}>
              {tk(`domainStates.${site.domainState ?? 'UNCHECKED'}`)}
            </Badge>{' '}
            {site.mailState ? (
              <Badge tone={site.mailState === 'NONE' ? 'neutral' : 'success'}>
                {tk(`mailStates.${site.mailState}`)}
              </Badge>
            ) : null}
          </li>
        ) : null}
      </ul>
      {site.domain ? (
        <ActionForm action={checkSiteDomainAction.bind(null, locale, projectId)}>
          <p className={styles.muted}>
            {site.domainCheckedAt
              ? t('domainChecked', { date: formatDateTime(site.domainCheckedAt, locale) })
              : t('domainNotChecked')}{' '}
            <SubmitButton variant="outline" size="sm" pendingLabel={t('checkingDomain')}>
              {t('checkDomain')}
            </SubmitButton>
          </p>
        </ActionForm>
      ) : null}
      {site.status === 'FAILED' && site.lastBuildError ? (
        <>
          <p className={styles.muted}>{t('buildError')}</p>
          <pre className={styles.code}>{site.lastBuildError}</pre>
        </>
      ) : null}
      <ActionForm action={buildSiteAction.bind(null, locale, projectId)}>
        <SubmitButton variant="outline" size="sm" pendingLabel={t('building')}>
          {t('build')}
        </SubmitButton>
      </ActionForm>

      <div className={styles.form}>
        <h3>{t('menu.title')}</h3>
        <p className={styles.muted}>
          {site.menuEnabled ? t('menu.on') : t('menu.off')}{' '}
          <Badge tone={site.menuEnabled ? 'success' : 'neutral'}>
            {site.menuEnabled ? t('menu.enabled') : t('menu.disabled')}
          </Badge>
        </p>
        <ActionForm action={setSiteMenuAction.bind(null, locale, projectId, !site.menuEnabled)}>
          <SubmitButton variant="outline" size="sm" pendingLabel={t('building')}>
            {site.menuEnabled ? t('menu.turnOff') : t('menu.turnOn')}
          </SubmitButton>
        </ActionForm>
        {site.menu ? (
          <MenuLink
            locale={locale}
            projectId={projectId}
            menu={site.menu}
            extraOn={site.menuEnabled}
          />
        ) : null}
      </div>

      {news ? (
        <ClientMessages extra={APP_NAMESPACES.admin}>
          <SiteNews locale={locale} scope="admin" projectId={projectId} initial={news} />
        </ClientMessages>
      ) : null}

      <ActionForm
        key={`domain-${site.domain ?? ''}`}
        action={updateSiteDomainAction.bind(null, locale, projectId)}
        className={styles.form}
      >
        <FormInput
          id="site-domain"
          name="domain"
          label={t('domain')}
          hint={t('domainHint')}
          defaultValue={site.domain ?? ''}
        />
        <div className={styles.actions}>
          <SubmitButton variant="outline" size="sm" pendingLabel={t('savingDomain')}>
            {t('saveDomain')}
          </SubmitButton>
        </div>
      </ActionForm>

      <ActionForm
        key={`content-${site.updatedAt}`}
        action={saveSiteContentAction.bind(null, locale, projectId)}
        className={styles.form}
      >
        <FormTextarea
          id="site-content"
          name="content"
          label={t('content')}
          hint={t('contentHint')}
          rows={24}
          spellCheck={false}
          className={styles.codeInput}
          defaultValue={JSON.stringify(site.content, null, 2)}
          required
        />
        <div className={styles.actions}>
          <SubmitButton size="sm" pendingLabel={t('savingContent')}>
            {t('saveContent')}
          </SubmitButton>
        </div>
      </ActionForm>

      <h3 className={styles.panelTitle}>{t('revisions')}</h3>
      {revisions.length === 0 ? (
        <p className={styles.muted}>{t('noRevisions')}</p>
      ) : (
        <ul className={styles.simpleList}>
          {revisions.map((revision) => (
            <li key={revision.id}>
              <span>
                {t('revisionBy', {
                  date: formatDateTime(revision.createdAt, locale),
                  author: revision.author?.name ?? '—',
                })}
              </span>
              <ActionForm
                action={restoreSiteRevisionAction.bind(null, locale, projectId, revision.id)}
              >
                <SubmitButton variant="ghost" size="sm" pendingLabel={t('restoring')}>
                  {t('restore')}
                </SubmitButton>
              </ActionForm>
            </li>
          ))}
        </ul>
      )}
      <DeleteForm
        action={deleteSiteAction.bind(null, locale, projectId)}
        title={t('deleteTitle')}
        body={t('deleteBody')}
        confirmText={site.domain ?? site.slug}
        label={t('deleteButton')}
      />
    </div>
  );
}

/**
 * Admin → project → website: where the site's `/carta` gets its menu from (architecture 4.20,
 * part 2b): the linked menu of the Menu app and its state, the one-off move of the old menu with
 * its note, and the choice of another menu of the client.
 */
async function MenuLink({
  locale,
  projectId,
  menu,
  extraOn,
}: {
  locale: AppLocale;
  projectId: string;
  menu: NonNullable<ManagedSite['menu']>;
  /** The paid extra is on (a link cannot be made while it is off). */
  extraOn: boolean;
}) {
  const t = await getTranslations({ locale, namespace: 'ManagedSite.menu' });
  const { link, migration } = menu;
  const state = siteMenuState({ ...menu, enabled: extraOn });
  return (
    <div className={styles.stack}>
      <h4>{t('source')}</h4>
      {link ? (
        <p>
          <a
            href={webappUrl('menu', locale, `/editar/${link.id}`)}
            target="_blank"
            rel="noopener noreferrer"
          >
            {link.businessName}
          </a>{' '}
          <code>{link.slug}</code>{' '}
          <Badge
            tone={
              state === 'shown'
                ? 'success'
                : state === 'suspended' || state === 'failed'
                  ? 'danger'
                  : 'warning'
            }
          >
            {t(`state.${state ?? 'shown'}` as never)}
          </Badge>
        </p>
      ) : menu.legacy ? (
        <p className={styles.muted}>{t('legacy')}</p>
      ) : (
        <p className={styles.muted}>{t('notLinked')}</p>
      )}
      {!link && (state === 'updating' || state === 'failed') ? (
        <p className={styles.muted}>
          <Badge tone={state === 'failed' ? 'danger' : 'warning'}>
            {t(`state.${state}` as never)}
          </Badge>{' '}
          {t('unlinkedPending')}
        </p>
      ) : null}
      {state === 'extraOff' ? <Alert tone="warning">{t('extraOffNote')}</Alert> : null}
      {state === 'empty' ? <Alert tone="warning">{t('emptyNote')}</Alert> : null}
      {state === 'failed' ? <Alert tone="warning">{t('failedNote')}</Alert> : null}
      {migration?.migratedAt ? (
        <p className={styles.muted}>
          {t('migratedOn', { date: formatDateTime(migration.migratedAt, locale) })}
        </p>
      ) : null}
      {migration?.note ? (
        <>
          <Alert tone={menu.legacy ? 'warning' : 'info'}>
            {menu.legacy ? t('issuesTitle') : t('noteTitle')}
          </Alert>
          <pre className={styles.code}>{migration.note}</pre>
        </>
      ) : null}
      {menu.legacy ? (
        <ActionForm action={migrateSiteMenuAction.bind(null, locale, projectId)}>
          <p className={styles.muted}>{t('migrateHint')}</p>
          <SubmitButton variant="outline" size="sm" pendingLabel={t('migrating')}>
            {t('migrate')}
          </SubmitButton>
        </ActionForm>
      ) : null}
      {!extraOn ? (
        <p className={styles.muted}>{t('extraOffHint')}</p>
      ) : menu.available.length > 0 ? (
        <ActionForm
          action={setSiteMenuLinkAction.bind(null, locale, projectId)}
          className={styles.form}
        >
          <FormSelect
            name="menuId"
            label={t('linkLabel')}
            hint={t('linkHint')}
            options={menu.available.map((option) => ({
              value: option.id,
              label: `${option.businessName} (${option.slug})`,
            }))}
            required
          />
          <div className={styles.actions}>
            <SubmitButton variant="outline" size="sm" pendingLabel={t('linking')}>
              {t('link')}
            </SubmitButton>
          </div>
        </ActionForm>
      ) : (
        <p className={styles.muted}>{t('noMenus')}</p>
      )}
      {link ? (
        <ActionForm
          action={unlinkSiteMenuAction.bind(null, locale, projectId)}
          className={styles.form}
        >
          <FormCheckbox name="confirm" label={t('unlinkConfirm')} />
          <div className={styles.actions}>
            <SubmitButton variant="outline" size="sm" pendingLabel={t('unlinking')}>
              {t('unlink')}
            </SubmitButton>
          </div>
        </ActionForm>
      ) : null}
    </div>
  );
}
