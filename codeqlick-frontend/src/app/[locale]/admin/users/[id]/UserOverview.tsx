import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { ActivityList } from '@/components/app/ActivityList';
import styles from '@/components/app/app.module.css';
import { Alert } from '@/components/ui/Alert';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Link } from '@/i18n/navigation';
import type { AppLocale } from '@/i18n/routing';
import type {
  AdminUser,
  AdminUserDetail,
  DetailSubscription,
  Listed,
  ProposalStatus,
  TicketStatus,
} from '@/lib/api/types';
import { formatBytes } from '@/lib/cloud';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { displayLinkUrl, safeHttpHref } from '@/lib/links';
import own from './UserOverview.module.css';

type Translate = Awaited<ReturnType<typeof getTranslations>>;

const PROPOSAL_TONES: Record<ProposalStatus, BadgeTone> = {
  DRAFT: 'neutral',
  SENT: 'info',
  ACCEPTED: 'success',
  DECLINED: 'danger',
  WITHDRAWN: 'neutral',
};

const TICKET_TONES: Record<TicketStatus, BadgeTone> = {
  OPEN: 'info',
  IN_PROGRESS: 'info',
  WAITING_CLIENT: 'warning',
  RESOLVED: 'success',
  CLOSED: 'neutral',
};

/** An address from the API: a link only when it is http(s); anything else is plain text. */
function External({ url, label }: { url: string | null; label?: string }) {
  if (!url) return null;
  const href = safeHttpHref(url);
  const text = label ?? displayLinkUrl(url);
  if (!href) return <span className={own.address}>{text}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={own.link}>
      <span className={own.address}>{text}</span>
    </a>
  );
}

/** "Showing the latest 20 of 37", only when the list has more than it shows. */
function More<T>({ list, t }: { list: Listed<T>; t: Translate }) {
  if (list.total <= list.items.length) return null;
  return (
    <p className={styles.muted}>{t('showing', { shown: list.items.length, total: list.total })}</p>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className={own.section} aria-labelledby={id}>
      <h2 id={id} className={own.sectionTitle}>
        {title}
      </h2>
      {children}
    </section>
  );
}

function subscriptionLine(
  subscription: DetailSubscription,
  t: Translate,
  locale: AppLocale,
): string {
  const parts = [t('teams.subscriptionStatus', { status: subscription.status })];
  if (subscription.currentPeriodEnd) {
    const date = formatDate(subscription.currentPeriodEnd, locale);
    parts.push(t(subscription.cancelAtPeriodEnd ? 'teams.ends' : 'teams.renews', { date }));
  }
  if (subscription.amountCents !== null) {
    parts.push(
      t('teams.perMonth', { amount: formatMoney(subscription.amountCents, 'EUR', locale) }),
    );
  }
  return parts.join(' · ');
}

/** What the person has on the platform, read from `GET /admin/users/:id/detail` (4.21). */
export async function UserOverview({
  detail,
  user,
  locale,
}: {
  /** Null when the detail couldn't be read. */
  detail: AdminUserDetail | null;
  user: AdminUser;
  locale: AppLocale;
}) {
  const t = await getTranslations({ locale, namespace: 'Admin.users.detail' });
  if (!detail) return <Alert tone="error">{t('unavailable')}</Alert>;

  const tr = await getTranslations({ locale, namespace: 'Roles' });
  const tl = await getTranslations({ locale, namespace: 'LocaleSwitcher' });
  const tp = await getTranslations({ locale, namespace: 'Phases' });
  const tq = await getTranslations({ locale, namespace: 'Proposals.statuses' });
  const ts = await getTranslations({ locale, namespace: 'Support.statuses' });

  const { account, teams, projects, proposals, tickets, menuPlan, menus } = detail;
  const { meetingRooms, bookingPages, activity } = detail;
  const appName = (app: string) =>
    t.has(`account.appNames.${app}` as never) ? t(`account.appNames.${app}` as never) : app;

  const facts: { label: string; value: ReactNode }[] = [
    { label: t('account.role'), value: tr(user.role) },
    { label: t('account.language'), value: tl(user.locale) },
    { label: t('account.created'), value: formatDate(account.createdAt, locale) },
    {
      label: t('account.registered'),
      value: account.registeredAt ? formatDate(account.registeredAt, locale) : t('account.invited'),
    },
    {
      label: t('account.signupApp'),
      value: account.signupApp ? appName(account.signupApp) : t('account.website'),
    },
    {
      label: t('account.apps'),
      value: account.apps.length > 0 ? account.apps.map(appName).join(', ') : t('none'),
    },
    { label: t('account.twoFactor'), value: account.twoFactor ? t('on') : t('off') },
    { label: t('account.passkeys'), value: account.passkeys },
    { label: t('account.sessions'), value: account.sessions },
    { label: t('account.lastActive'), value: formatDateTime(account.lastActiveAt, locale) },
  ];
  if (account.memberOf) {
    facts.push({
      label: t('account.company'),
      value: <Link href={`/admin/users/${account.memberOf.id}`}>{account.memberOf.name}</Link>,
    });
  }

  const hasWork = projects.total + proposals.total + tickets.total > 0;
  const hasTools = menuPlan !== null || menus.total + meetingRooms.total + bookingPages.total > 0;

  return (
    <div className={own.overview}>
      <Section id="overview-account" title={t('account.title')}>
        <div className={styles.panel}>
          <dl className={styles.facts}>
            {facts.map((fact) => (
              <div key={fact.label}>
                <dt>{fact.label}</dt>
                <dd>{fact.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </Section>

      <Section id="overview-teams" title={t('teams.title')}>
        {teams.items.length === 0 ? (
          <p className={styles.muted}>{t('teams.empty')}</p>
        ) : (
          <>
            {teams.items.map((team) => (
              <article key={team.id} className={`${styles.panel} ${own.team}`}>
                <div className={own.teamHead}>
                  <h3 className={own.teamName}>{team.name}</h3>
                  <div className={own.badges}>
                    <Badge tone="ink">{t(`teams.role.${team.role}`)}</Badge>
                    <Badge tone={team.plan === 'PRO' ? 'brand' : 'neutral'}>
                      {t(`teams.plan.${team.plan}`)}
                    </Badge>
                  </div>
                </div>
                <ul className={own.teamFacts}>
                  <li>
                    {team.subscription
                      ? subscriptionLine(team.subscription, t, locale)
                      : t('teams.noSubscription')}
                  </li>
                  <li>{t('teams.members', { count: team.members })}</li>
                  <li>{t('teams.storage', { size: formatBytes(team.storageBytes, locale) })}</li>
                </ul>
                {team.projects.items.length === 0 ? (
                  <p className={styles.muted}>{t('teams.noProjects')}</p>
                ) : (
                  <div className={own.group}>
                    <div className={styles.tableWrap}>
                      <table
                        className={`${styles.table} ${styles.tableCompact} ${styles.listTable}`}
                        aria-label={`${t('teams.projects')} · ${team.name}`}
                      >
                        <thead>
                          <tr>
                            <th scope="col">{t('teams.project')}</th>
                            <th scope="col">{t('teams.published')}</th>
                            <th scope="col">{t('teams.status')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {team.projects.items.map((project) => (
                            <tr key={project.id}>
                              <th scope="row">
                                {project.name}
                                <span className={styles.sub}>
                                  <External url={project.url} />
                                </span>
                                <span className={styles.sub}>
                                  <Link
                                    href={{ pathname: '/admin/cloud', query: { q: project.name } }}
                                  >
                                    {t('teams.inCloud')}
                                  </Link>
                                </span>
                              </th>
                              <td data-label={t('teams.published')}>
                                {project.lastDeployedAt
                                  ? formatDateTime(project.lastDeployedAt, locale)
                                  : t('teams.neverPublished')}
                              </td>
                              <td data-label={t('teams.status')} data-badge>
                                <Badge tone={project.suspendedAt ? 'danger' : 'success'}>
                                  {project.suspendedAt ? t('teams.suspended') : t('teams.active')}
                                </Badge>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <More list={team.projects} t={t} />
                  </div>
                )}
              </article>
            ))}
            <More list={teams} t={t} />
          </>
        )}
      </Section>

      {hasWork ? (
        <Section id="overview-work" title={t('work.title')}>
          {projects.items.length > 0 ? (
            <div className={own.group}>
              <h3 className={own.subTitle}>{t('work.projects')}</h3>
              <div className={styles.tableWrap}>
                <table
                  className={`${styles.table} ${styles.tableCompact} ${styles.listTable}`}
                  aria-label={t('work.projects')}
                >
                  <thead>
                    <tr>
                      <th scope="col">{t('work.project')}</th>
                      <th scope="col">{t('work.phase')}</th>
                      <th scope="col">{t('work.progress')}</th>
                      <th scope="col">{t('work.site')}</th>
                      <th scope="col">{t('work.maintenance')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {projects.items.map((project) => (
                      <tr key={project.id}>
                        <th scope="row">
                          <Link href={`/admin/projects/${project.id}`}>{project.name}</Link>
                        </th>
                        <td data-label={t('work.phase')} data-badge>
                          <Badge tone={project.phase === 'LAUNCHED' ? 'success' : 'neutral'}>
                            {tp(project.phase)}
                          </Badge>
                        </td>
                        <td data-label={t('work.progress')}>
                          {t('work.percent', { value: project.progress })}
                        </td>
                        <td
                          data-label={t('work.site')}
                          data-wide={project.siteUrl ? '' : undefined}
                        >
                          <External url={project.siteUrl} />
                        </td>
                        <td data-label={t('work.maintenance')}>
                          {project.maintenance === 'NONE'
                            ? null
                            : t(`work.maintenanceStates.${project.maintenance}`)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <More list={projects} t={t} />
            </div>
          ) : null}

          {proposals.items.length > 0 ? (
            <div className={own.group}>
              <h3 className={own.subTitle}>{t('work.proposals')}</h3>
              <div className={styles.tableWrap}>
                <table
                  className={`${styles.table} ${styles.tableCompact} ${styles.listTable}`}
                  aria-label={t('work.proposals')}
                >
                  <thead>
                    <tr>
                      <th scope="col">{t('work.proposal')}</th>
                      <th scope="col">{t('work.status')}</th>
                      <th scope="col">{t('work.total')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {proposals.items.map((proposal) => (
                      <tr key={proposal.id}>
                        <th scope="row">
                          <Link href={`/admin/proposals/${proposal.id}`}>
                            <span className={own.number}>#{proposal.number}</span> {proposal.title}
                          </Link>
                        </th>
                        <td data-label={t('work.status')} data-badge>
                          <Badge tone={PROPOSAL_TONES[proposal.status]}>
                            {tq(proposal.status)}
                          </Badge>
                        </td>
                        <td data-label={t('work.total')}>
                          {formatMoney(proposal.total, proposal.currency, locale)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <More list={proposals} t={t} />
            </div>
          ) : null}

          {tickets.items.length > 0 ? (
            <div className={own.group}>
              <h3 className={own.subTitle}>{t('work.tickets')}</h3>
              <div className={styles.tableWrap}>
                <table
                  className={`${styles.table} ${styles.tableCompact} ${styles.listTable}`}
                  aria-label={t('work.tickets')}
                >
                  <thead>
                    <tr>
                      <th scope="col">{t('work.request')}</th>
                      <th scope="col">{t('work.status')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tickets.items.map((ticket) => (
                      <tr key={ticket.id}>
                        <th scope="row">
                          <Link href={`/admin/support/${ticket.id}`}>
                            <span className={own.number}>#{ticket.number}</span> {ticket.title}
                          </Link>
                        </th>
                        <td data-label={t('work.status')} data-badge>
                          <Badge tone={TICKET_TONES[ticket.status]}>{ts(ticket.status)}</Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <More list={tickets} t={t} />
            </div>
          ) : null}
        </Section>
      ) : null}

      {hasTools ? (
        <Section id="overview-tools" title={t('tools.title')}>
          {menuPlan ? (
            <p>
              <strong>{t('tools.menuPlan')}:</strong> {subscriptionLine(menuPlan, t, locale)}
            </p>
          ) : null}

          {menus.items.length > 0 ? (
            <div className={own.group}>
              <h3 className={own.subTitle}>{t('tools.menus')}</h3>
              <div className={styles.tableWrap}>
                <table
                  className={`${styles.table} ${styles.tableCompact} ${styles.listTable}`}
                  aria-label={t('tools.menus')}
                >
                  <thead>
                    <tr>
                      <th scope="col">{t('tools.business')}</th>
                      <th scope="col">{t('tools.state')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {menus.items.map((menu) => (
                      <tr key={menu.id}>
                        <th scope="row">
                          {menu.businessName}
                          <span className={styles.sub}>
                            <External url={menu.url} />
                          </span>
                          <span className={styles.sub}>
                            <Link href={{ pathname: '/admin/menus', query: { q: menu.slug } }}>
                              {t('tools.findMenu')}
                            </Link>
                          </span>
                        </th>
                        <td data-label={t('tools.state')} data-badge>
                          <Badge
                            tone={
                              menu.suspendedAt ? 'danger' : menu.enabled ? 'success' : 'neutral'
                            }
                          >
                            {menu.suspendedAt
                              ? t('tools.suspended')
                              : menu.enabled
                                ? t('tools.published')
                                : t('tools.paused')}
                          </Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <More list={menus} t={t} />
            </div>
          ) : null}

          {meetingRooms.items.length > 0 ? (
            <div className={own.group}>
              <h3 className={own.subTitle}>{t('tools.rooms')}</h3>
              <ul className={`${styles.files} ${styles.panel}`}>
                {meetingRooms.items.map((room) => (
                  <li key={room.id} className={styles.fileRow}>
                    <span className={styles.fileName}>{room.title}</span>
                    <span className={styles.muted}>
                      {room.lastUsedAt
                        ? t('tools.lastUsed', { date: formatDate(room.lastUsedAt, locale) })
                        : t('tools.neverUsed')}
                    </span>
                  </li>
                ))}
              </ul>
              <More list={meetingRooms} t={t} />
            </div>
          ) : null}

          {bookingPages.items.length > 0 ? (
            <div className={own.group}>
              <h3 className={own.subTitle}>{t('tools.bookings')}</h3>
              <ul className={`${styles.files} ${styles.panel}`}>
                {bookingPages.items.map((page) => (
                  <li key={page.id} className={styles.fileRow}>
                    <div className={styles.fileInfo}>
                      <span className={styles.fileName}>{page.title}</span>
                      <External url={page.url} />
                    </div>
                    <Badge tone={page.enabled ? 'success' : 'neutral'}>
                      {page.enabled ? t('tools.enabled') : t('tools.disabled')}
                    </Badge>
                  </li>
                ))}
              </ul>
              <More list={bookingPages} t={t} />
            </div>
          ) : null}
        </Section>
      ) : null}

      {activity.length > 0 ? (
        <Section id="overview-activity" title={t('activity.title')}>
          <div className={styles.panel}>
            <ActivityList
              locale={locale}
              entries={activity.map((entry) => ({
                id: entry.id,
                action: entry.action,
                actor: { id: null, name: entry.actorName },
                target: { type: entry.targetType, id: null, label: entry.targetLabel },
                details: null,
                createdAt: entry.createdAt,
              }))}
            />
          </div>
        </Section>
      ) : null}
    </div>
  );
}
