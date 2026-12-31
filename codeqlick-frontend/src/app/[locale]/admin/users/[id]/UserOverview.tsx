import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { ActivityList } from '@/components/app/ActivityList';
import styles from '@/components/app/app.module.css';
import { Alert } from '@/components/ui/Alert';
import { ProposalStatusBadge } from '@/components/app/StatusBadges';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Link } from '@/i18n/navigation';
import type { AppLocale } from '@/i18n/routing';
import type {
  AdminUser,
  AdminUserDetail,
  DetailSubscription,
  Listed,
  TicketStatus,
} from '@/lib/api/types';
import { formatBytes } from '@/lib/cloud';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { displayLinkUrl, safeHttpHref } from '@/lib/links';
import own from './UserOverview.module.css';

type Translate = Awaited<ReturnType<typeof getTranslations>>;

/** How many rows of a list show at once; the rest wait in a "Show N more" disclosure. */
export const SHOWN = 5;

/** Statuses of a subscription that is still running (it renews, or ends on its date). */
const LIVE_STATUSES = ['active', 'trialing', 'past_due'];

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

/** The first rows, and the others inside a native "Show N more" disclosure. */
function Limited<T>({
  items,
  t,
  children,
}: {
  items: T[];
  t: Translate;
  children: (rows: T[]) => ReactNode;
}) {
  const rest = items.slice(SHOWN);
  return (
    <>
      {children(items.slice(0, SHOWN))}
      {rest.length > 0 ? (
        <details className={`${styles.commentForm} ${own.rest}`}>
          <summary>{t('showMore', { count: rest.length })}</summary>
          {children(rest)}
        </details>
      ) : null}
    </>
  );
}

function DataTable({
  label,
  columns,
  children,
}: {
  label: string;
  columns: string[];
  children: ReactNode;
}) {
  return (
    <div className={styles.tableWrap}>
      <table
        className={`${styles.table} ${styles.tableCompact} ${styles.listTable}`}
        aria-label={label}
      >
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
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

/** "Subscription: active · renews on 15 Jan 2027 · €9.00 a month" (`key`: which plan's wording). */
function planLine(
  key: 'teams.subscription' | 'tools.menuPlan',
  plan: DetailSubscription,
  t: Translate,
  locale: AppLocale,
): string {
  const parts = [t(key, { status: plan.status })];
  // A cancelled or unpaid plan renews nothing and charges nothing: no date, no amount.
  const running = LIVE_STATUSES.includes(plan.status);
  if (running && plan.currentPeriodEnd) {
    const date = formatDate(plan.currentPeriodEnd, locale);
    parts.push(t(plan.cancelAtPeriodEnd ? 'teams.ends' : 'teams.renews', { date }));
  }
  if (running && plan.amountCents !== null) {
    parts.push(t('teams.perMonth', { amount: formatMoney(plan.amountCents, 'EUR', locale) }));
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
  const tpe = await getTranslations({ locale, namespace: 'Proposals' });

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
      value: (
        <Link href={`/admin/users/${account.memberOf.id}`} className={own.touch}>
          {account.memberOf.name}
        </Link>
      ),
    });
  }

  const hasWork = projects.total + proposals.total + tickets.total > 0;
  const hasTools = menuPlan !== null || menus.total + meetingRooms.total + bookingPages.total > 0;

  return (
    <div className={own.overview}>
      <Section id="overview-account" title={t('account.title')}>
        <div className={styles.panel}>
          <dl className={own.facts}>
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
            <Limited items={teams.items} t={t}>
              {(rows) =>
                rows.map((team) => (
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
                          ? planLine('teams.subscription', team.subscription, t, locale)
                          : t('teams.noSubscription')}
                      </li>
                      <li>{t('teams.members', { count: team.members })}</li>
                      <li>
                        {t('teams.storage', { size: formatBytes(team.storageBytes, locale) })}
                      </li>
                    </ul>
                    {team.projects.items.length === 0 ? (
                      <p className={styles.muted}>{t('teams.noProjects')}</p>
                    ) : (
                      <div className={own.group}>
                        <Limited items={team.projects.items} t={t}>
                          {(projectRows) => (
                            <DataTable
                              label={`${t('teams.projects')} · ${team.name}`}
                              columns={[
                                t('teams.project'),
                                t('teams.published'),
                                t('teams.status'),
                              ]}
                            >
                              {projectRows.map((project) => (
                                <tr key={project.id}>
                                  <th scope="row">
                                    <Link
                                      href={{
                                        pathname: '/admin/cloud',
                                        query: { q: project.name },
                                      }}
                                      aria-label={t('teams.findInCloud', { name: project.name })}
                                    >
                                      {project.name}
                                    </Link>
                                    <span className={styles.sub}>
                                      <External url={project.url} />
                                    </span>
                                  </th>
                                  <td data-label={t('teams.published')}>
                                    {formatDateTime(project.lastDeployedAt, locale)}
                                  </td>
                                  <td data-label={t('teams.status')} data-badge>
                                    {project.suspendedAt ? (
                                      <Badge tone="danger">{t('teams.suspended')}</Badge>
                                    ) : project.lastDeployedAt ? (
                                      <Badge tone="success">{t('teams.online')}</Badge>
                                    ) : (
                                      <Badge tone="neutral">{t('teams.notPublished')}</Badge>
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </DataTable>
                          )}
                        </Limited>
                        <More list={team.projects} t={t} />
                      </div>
                    )}
                  </article>
                ))
              }
            </Limited>
            <More list={teams} t={t} />
          </>
        )}
      </Section>

      {hasWork ? (
        <Section id="overview-work" title={t('work.title')}>
          {projects.items.length > 0 ? (
            <div className={own.group}>
              <h3 className={own.subTitle}>{t('work.projects')}</h3>
              <Limited items={projects.items} t={t}>
                {(rows) => (
                  <DataTable
                    label={t('work.projects')}
                    columns={[
                      t('work.project'),
                      t('work.phase'),
                      t('work.progress'),
                      t('work.site'),
                      t('work.maintenance'),
                    ]}
                  >
                    {rows.map((project) => (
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
                  </DataTable>
                )}
              </Limited>
              <More list={projects} t={t} />
            </div>
          ) : null}

          {proposals.items.length > 0 ? (
            <div className={own.group}>
              <h3 className={own.subTitle}>{t('work.proposals')}</h3>
              <Limited items={proposals.items} t={t}>
                {(rows) => (
                  <DataTable
                    label={t('work.proposals')}
                    columns={[t('work.proposal'), t('work.status'), t('work.total')]}
                  >
                    {rows.map((proposal) => (
                      <tr key={proposal.id}>
                        <th scope="row">
                          <Link href={`/admin/proposals/${proposal.id}`}>
                            <span className={own.number}>#{proposal.number}</span> {proposal.title}
                          </Link>
                        </th>
                        <td data-label={t('work.status')} data-badge>
                          <ProposalStatusBadge
                            status={proposal.status}
                            expired={proposal.expired}
                            label={proposal.expired ? tpe('expired') : tq(proposal.status)}
                          />
                        </td>
                        <td data-label={t('work.total')}>
                          {formatMoney(proposal.total, proposal.currency, locale)}
                        </td>
                      </tr>
                    ))}
                  </DataTable>
                )}
              </Limited>
              <More list={proposals} t={t} />
            </div>
          ) : null}

          {tickets.items.length > 0 ? (
            <div className={own.group}>
              <h3 className={own.subTitle}>{t('work.tickets')}</h3>
              <Limited items={tickets.items} t={t}>
                {(rows) => (
                  <DataTable
                    label={t('work.tickets')}
                    columns={[t('work.request'), t('work.status')]}
                  >
                    {rows.map((ticket) => (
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
                  </DataTable>
                )}
              </Limited>
              <More list={tickets} t={t} />
            </div>
          ) : null}
        </Section>
      ) : null}

      {hasTools ? (
        <Section id="overview-tools" title={t('tools.title')}>
          {menuPlan ? <p>{planLine('tools.menuPlan', menuPlan, t, locale)}</p> : null}

          {menus.items.length > 0 ? (
            <div className={own.group}>
              <h3 className={own.subTitle}>{t('tools.menus')}</h3>
              <Limited items={menus.items} t={t}>
                {(rows) => (
                  <DataTable
                    label={t('tools.menus')}
                    columns={[t('tools.business'), t('tools.state')]}
                  >
                    {rows.map((menu) => (
                      <tr key={menu.id}>
                        <th scope="row">
                          <Link
                            href={{ pathname: '/admin/menus', query: { q: menu.slug } }}
                            aria-label={t('tools.findMenu', { name: menu.businessName })}
                          >
                            {menu.businessName}
                          </Link>
                          <span className={styles.sub}>
                            <External url={menu.url} />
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
                  </DataTable>
                )}
              </Limited>
              <More list={menus} t={t} />
            </div>
          ) : null}

          {meetingRooms.items.length > 0 ? (
            <div className={own.group}>
              <h3 className={own.subTitle}>{t('tools.rooms')}</h3>
              <Limited items={meetingRooms.items} t={t}>
                {(rows) => (
                  <DataTable
                    label={t('tools.rooms')}
                    columns={[t('tools.room'), t('tools.lastUsed')]}
                  >
                    {rows.map((room) => (
                      <tr key={room.id}>
                        <th scope="row">{room.title}</th>
                        <td data-label={t('tools.lastUsed')}>
                          {room.lastUsedAt
                            ? formatDate(room.lastUsedAt, locale)
                            : t('tools.neverUsed')}
                        </td>
                      </tr>
                    ))}
                  </DataTable>
                )}
              </Limited>
              <More list={meetingRooms} t={t} />
            </div>
          ) : null}

          {bookingPages.items.length > 0 ? (
            <div className={own.group}>
              <h3 className={own.subTitle}>{t('tools.bookings')}</h3>
              <Limited items={bookingPages.items} t={t}>
                {(rows) => (
                  <DataTable
                    label={t('tools.bookings')}
                    columns={[t('tools.bookingPage'), t('tools.state')]}
                  >
                    {rows.map((page) => (
                      <tr key={page.id}>
                        <th scope="row">
                          {page.title}
                          <span className={styles.sub}>
                            <External url={page.url} />
                          </span>
                        </th>
                        <td data-label={t('tools.state')} data-badge>
                          <Badge tone={page.enabled ? 'success' : 'neutral'}>
                            {page.enabled ? t('tools.enabled') : t('tools.disabled')}
                          </Badge>
                        </td>
                      </tr>
                    ))}
                  </DataTable>
                )}
              </Limited>
              <More list={bookingPages} t={t} />
            </div>
          ) : null}
        </Section>
      ) : null}

      {activity.length > 0 ? (
        <Section id="overview-activity" title={t('activity.title')}>
          <Limited items={activity} t={t}>
            {(rows) => (
              <div className={styles.panel}>
                <ActivityList
                  locale={locale}
                  entries={rows.map((entry) => ({
                    id: entry.id,
                    action: entry.action,
                    actor: { id: null, name: entry.actorName },
                    target: { type: entry.targetType, id: null, label: entry.targetLabel },
                    details: null,
                    createdAt: entry.createdAt,
                  }))}
                />
              </div>
            )}
          </Limited>
        </Section>
      ) : null}
    </div>
  );
}
