/**
 * Types from the API contract — docs/architecture.md, section 5 (v1).
 * Keep in sync with the backend; the HTTP API is the only contract between the two apps.
 */
import type { Webapp } from '@/lib/webapps';

export type Locale = 'en' | 'es';

/** An account's language: the website's two. */
export type AccountLocale = 'en' | 'es';

export type Role = 'ADMIN' | 'CLIENT';

export type AuthUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  /** Unique username (shown as @name); only from `GET /auth/me` and account changes. */
  username?: string | null;
  /** Profile photo's file name (`/avatar/<file>`); same sources as `username`. */
  avatar?: string | null;
};

export type AuthTokens = {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: AuthUser;
};

export type Paginated<T> = {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};

export type PublishStatus = 'DRAFT' | 'PUBLISHED';

/** A blog tag as the public site shows it, named in the requested language. */
export type PublicTag = { slug: string; name: string };

export type PostSummary = {
  slug: string;
  title: string;
  excerpt: string;
  coverImageUrl: string | null;
  publishedAt: string;
  /** Minutes to read, computed by the API from the shown translation. */
  readingMinutes: number;
  /** When the text last really changed; null unless ≥ 24 h after `publishedAt` (4.2). */
  contentUpdatedAt: string | null;
  tags: PublicTag[];
};

/** `GET /admin/tags`. */
export type AdminTag = {
  id: string;
  slug: string;
  nameEn: string;
  nameEs: string;
  postCount: number;
};

export type TagInput = { slug: string; nameEn: string; nameEs: string };

export type PostDetail = PostSummary & { content: string; locales: Locale[] };

export type Translation<T> = { locale: Locale } & T;

export type PostTranslationFields = { title: string; excerpt: string; content: string };

export type PostInput = {
  slug: string;
  status: PublishStatus;
  /** ISO instant; in the future it schedules the post. `null`: now when published. */
  publishedAt?: string | null;
  tagIds?: string[];
  coverImageUrl?: string | null;
  translations: Translation<PostTranslationFields>[]; // at least 'en'
  /** Email it to the newsletter's subscribers when it goes live (default true, section 4.14). */
  newsletter?: boolean;
};

export type AdminPost = Omit<PostInput, 'coverImageUrl' | 'tagIds' | 'newsletter'> & {
  id: string;
  tagIds: string[];
  coverImageUrl: string | null;
  publishedAt: string | null;
  newsletter: boolean;
  /** When its email went out (or was skipped); null until the post is live and the job saw it. */
  newsletterSentAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Old slugs that redirect to this post, newest first (decision 71). */
  oldSlugs: string[];
};

export const NEWSLETTER_STATUSES = ['PENDING', 'ACTIVE', 'UNSUBSCRIBED'] as const;
export type NewsletterStatus = (typeof NEWSLETTER_STATUSES)[number];

/** `GET /admin/newsletter` items (architecture 4.14). */
export type NewsletterSubscriberView = {
  id: string;
  email: string;
  locale: Locale;
  status: NewsletterStatus;
  createdAt: string;
  confirmedAt: string | null;
  unsubscribedAt: string | null;
};

/** `GET /admin/newsletter`: the page plus the counts of all subscribers per status. */
export type NewsletterList = Paginated<NewsletterSubscriberView> & {
  counts: { active: number; pending: number; unsubscribed: number };
};

/** `GET /posts/redirects/:slug` and `GET /portfolio/redirects/:slug`: the item's current slug. */
export type SlugRedirect = { slug: string };

export type Testimonial = { quote: string; author: string; role: string | null };

export type PortfolioSummary = {
  slug: string;
  title: string;
  summary: string;
  clientName: string | null;
  coverImageUrl: string | null;
  technologies: string[];
  /** Service lines the work covered (keys of components/content/services). */
  services: ServiceKey[];
  testimonial: Testimonial | null;
  /** As `PostSummary.contentUpdatedAt`; only the sitemap uses it. */
  contentUpdatedAt: string | null;
};

export type ServiceKey = 'web' | 'custom' | 'mobile' | 'design' | 'consulting' | 'support';

/** `GET /portfolio/filters`: what the case study list can be filtered by, with counts. */
export type PortfolioFilters = {
  technologies: { name: string; count: number }[];
  services: { key: ServiceKey; count: number }[];
};

export type PortfolioDetail = PortfolioSummary & {
  content: string;
  projectUrl: string | null;
  locales: Locale[];
};

export type PortfolioTranslationFields = {
  title: string;
  summary: string;
  content: string;
  testimonialQuote?: string | null;
  testimonialRole?: string | null;
};

export type PortfolioInput = {
  slug: string;
  status: PublishStatus;
  /** ISO instant; in the future it schedules the case study. `null`: now when published. */
  publishedAt?: string | null;
  clientName?: string | null;
  /** Who gave the testimonial; its quote and role are per translation. */
  testimonialAuthor?: string | null;
  projectUrl?: string | null;
  coverImageUrl?: string | null;
  technologies: string[];
  services: ServiceKey[];
  sortOrder: number;
  translations: Translation<PortfolioTranslationFields>[];
};

/**
 * Admin view of a portfolio item. Section 5 does not spell this shape out; it mirrors AdminPost
 * (the stored input plus id and timestamps).
 */
export type AdminPortfolioItem = Omit<
  PortfolioInput,
  'clientName' | 'testimonialAuthor' | 'projectUrl' | 'coverImageUrl'
> & {
  id: string;
  clientName: string | null;
  testimonialAuthor: string | null;
  projectUrl: string | null;
  coverImageUrl: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Old slugs that redirect to this case study, newest first (decision 71). */
  oldSlugs: string[];
};

/**
 * A replaced version of a post or case study (decision 72). `createdAt`: when it was replaced;
 * `author`: who replaced it (null once that user is deleted).
 */
export type ContentRevision = {
  id: string;
  createdAt: string;
  author: { name: string } | null;
};

/** A post's content as it was in a revision. */
export type PostSnapshot = {
  coverImageUrl: string | null;
  tagIds: string[];
  translations: Translation<PostTranslationFields>[];
};

/** A case study's content as it was in a revision. */
export type PortfolioSnapshot = {
  coverImageUrl: string | null;
  clientName: string | null;
  projectUrl: string | null;
  technologies: string[];
  services: ServiceKey[];
  testimonialAuthor: string | null;
  translations: Translation<PortfolioTranslationFields>[];
};

export type PostRevision = ContentRevision & { snapshot: PostSnapshot };
export type PortfolioRevision = ContentRevision & { snapshot: PortfolioSnapshot };

export const PROJECT_PHASES = [
  'DISCOVERY',
  'DESIGN',
  'DEVELOPMENT',
  'QA',
  'LAUNCHED',
  'SUPPORT',
  'ON_HOLD',
] as const;

export type ProjectPhase = (typeof PROJECT_PHASES)[number];

export type UpdateComment = {
  id: string;
  body: string;
  createdAt: string;
  /** `team`: written by Codeqlick; otherwise by the client. */
  author: { name: string; team: boolean };
};

export type ProjectUpdate = {
  id: string;
  title: string;
  body: string;
  createdAt: string;
  author: { name: string };
  approvalRequested: boolean;
  approvedAt: string | null;
  approvedBy: { name: string } | null;
  comments: UpdateComment[];
  /** Set on releases: the version, where it went and its address. */
  release: { version: string; environment: ReleaseEnvironment; url: string | null } | null;
};

export const RELEASE_ENVIRONMENTS = ['STAGING', 'PRODUCTION'] as const;
export type ReleaseEnvironment = (typeof RELEASE_ENVIRONMENTS)[number];

export type ProjectMilestone = {
  id: string;
  title: string;
  description: string | null;
  dueDate: string | null;
  completedAt: string | null;
};

export type MilestoneInput = {
  title: string;
  description: string | null;
  dueDate: string | null;
};

export type ProjectFile = {
  id: string;
  name: string;
  contentType: string;
  size: number;
  createdAt: string;
};

export type ClientProject = {
  id: string;
  name: string;
  description: string | null;
  phase: ProjectPhase;
  progress: number;
  startDate: string | null;
  dueDate: string | null;
  stagingUrl: string | null;
  productionUrl: string | null;
  /** The client sees the hours logged on it. */
  showHours: boolean;
  /** When the current release key (for deploy pipelines) was made; null without one. */
  releaseKeyCreatedAt: string | null;
  /** The watched domain and its expiry (`yyyy-mm-dd`). */
  domainName?: string | null;
  domainExpiresAt?: string | null;
  client: { id: string; name: string; email: string };
  updates?: ProjectUpdate[];
  files?: ProjectFile[];
  milestones?: ProjectMilestone[];
  createdAt: string;
  updatedAt: string;
};

export type ProjectInput = {
  clientId: string;
  name: string;
  description?: string | null;
  phase: ProjectPhase;
  progress: number;
  startDate?: string | null;
  dueDate?: string | null;
  stagingUrl?: string | null;
  productionUrl?: string | null;
  showHours?: boolean;
};

/** The sales process: first contact, talking, discovery call, proposal, then won or lost. */
export const LEAD_STATUSES = ['NEW', 'TALKING', 'CALL', 'PROPOSAL', 'WON', 'LOST', 'SPAM'] as const;

export const LOST_REASONS = [
  'PRICE',
  'NO_RESPONSE',
  'NOT_A_FIT',
  'CHOSE_OTHER',
  'TIMING',
  'OTHER',
] as const;
export type LostReason = (typeof LOST_REASONS)[number];

export type LeadStatus = (typeof LEAD_STATUSES)[number];

export type Lead = {
  id: string;
  name: string;
  /** Null only for a prospect the team added without one. */
  email: string | null;
  company: string | null;
  budget: string | null;
  /** What they need (PROJECT_TYPES); older leads have a budget instead. */
  projectType: string | null;
  message: string;
  locale: Locale;
  status: LeadStatus;
  notes: string | null;
  lostReason: LostReason | null;
  /** `yyyy-mm-dd`: when to get back to them. */
  followUpOn: string | null;
  /** When the person turned the follow-up emails off from their link (decision 156); read only. */
  followUpsOptedOutAt: string | null;
  /** The client account it became ("Convert to client"). */
  clientId: string | null;
  /** From the basic-website request form (or a prospect): the style and business details. */
  siteRequest: SiteRequest | null;
  /** The request's instant preview, when one was made. */
  preview: {
    url: string;
    status: 'BUILDING' | 'READY' | 'FAILED' | 'REMOVED';
    builtAt: string | null;
    /** When the requester was asked what they think of it (once, a few days after). */
    followUpAt: string | null;
  } | null;
  /** The proposal drafted from the request ("Preparar propuesta"). */
  proposalId: string | null;
  /** Added by the team (a prospect): never emailed automatically. */
  prospect: boolean;
  createdAt: string;
  updatedAt: string;
};

/** A basic-website request as a lead keeps it (and the team edits it). */
export type SiteRequest = {
  preset: string;
  business: {
    name: string;
    kind: string;
    city: string;
    address?: string;
    phone?: string;
    whatsapp?: string;
    email?: string;
    hours?: string;
    services?: string;
    about?: string;
    wishes?: string;
  };
  domain?: { name: string; owned: boolean };
};

/** A row of Admin → Vistas previas. */
export type PreviewListItem = {
  leadId: string;
  name: string;
  email: string | null;
  business: string | null;
  preset: string | null;
  slug: string;
  url: string;
  status: 'BUILDING' | 'READY' | 'FAILED' | 'REMOVED' | null;
  builtAt: string | null;
  createdAt: string;
  prospect: boolean;
  /** Bought online (decision 20). */
  purchased: boolean;
};

/** A request's preview bought online (architecture 8.2, decision 20), on the lead page. */
export type SitePurchase = {
  id: string;
  status: 'PENDING' | 'PAID' | 'EXPIRED';
  business: string | null;
  siteUrl: string | null;
  delayed: boolean;
  stripeSessionId: string;
  amountCents: number;
  currency: string;
  email: string | null;
  paidAt: string | null;
  projectId: string | null;
  stripeInvoiceId: string | null;
  error: string | null;
  createdAt: string;
};

/** An email answer sent to a lead from the admin panel. */
export type LeadReply = {
  id: string;
  subject: string;
  body: string;
  author: { name: string };
  createdAt: string;
};

export type LeadInput = {
  name: string;
  email: string;
  company?: string;
  budget?: string;
  projectType?: string;
  message: string;
  locale: Locale;
  website?: string;
};

/** Who an account is for the team (decision 29). */
export const ACCOUNT_KINDS = ['client', 'app', 'none'] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

/** `locale`: language of the emails the platform sends the user. */
export type AdminUser = AuthUser & {
  isActive: boolean;
  /** A person of a client company: the company's main client account. */
  memberOfId: string | null;
  locale: 'en' | 'es';
  /** Clients: the Monday summary of their projects. */
  weeklyDigest: boolean;
  /** Clients: the monthly report of their managed website. */
  monthlyReport: boolean;
  /** False for a client account the team prepared that its owner hasn't made theirs yet. */
  registered: boolean;
  /** Client, user of our web apps or neither yet (decision 29); null for admins. */
  kind: AccountKind | null;
  /** The web apps it signed up from or uses. */
  apps: Webapp[];
  /** The web app it signed up from; null on codeqlick.com or created by the team. */
  signupApp: Webapp | null;
  createdAt: string;
  /** What hangs from the account (`GET /admin/users/:id` only). */
  owns?: { projects: number; members: number; proposals: number; tickets: number };
};

/** What the admin search finds, in the order the API groups them (section 4.14). */
export const ADMIN_SEARCH_KINDS = [
  'lead',
  'user',
  'project',
  'ticket',
  'proposal',
  'post',
  'caseStudy',
] as const;
export type AdminSearchKind = (typeof ADMIN_SEARCH_KINDS)[number];

/** `GET /admin/search`: up to 5 matches per kind, only kinds with matches. */
export type AdminSearch = {
  /** As searched (trimmed). */
  q: string;
  groups: {
    kind: AdminSearchKind;
    /** `sublabel` holds data only (names, emails, numbers, slugs), never words to translate. */
    items: { id: string; label: string; sublabel: string | null }[];
  }[];
};

/** A list the API cuts at 20, newest first, with how many there really are (section 4.21). */
export type Listed<T> = { total: number; items: T[] };

/** The state of a project's maintenance plan (the plan itself isn't in this answer). */
export type MaintenanceStatus = 'NONE' | 'PENDING' | 'ACTIVE' | 'PAST_DUE' | 'CANCELED';

/** A paid plan's subscription as the detail shows it; the amount is a month's, in euros. */
export type DetailSubscription = {
  status: string;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  amountCents: number | null;
};

/** `GET /admin/users/:id/detail`: everything a person has, for the admin's profile (section 4.21). */
export type AdminUserDetail = {
  account: {
    createdAt: string;
    registeredAt: string | null;
    signupApp: string | null;
    apps: string[];
    twoFactor: boolean;
    passkeys: number;
    /** Open ones. */
    sessions: number;
    /** Null when no session is kept. */
    lastActiveAt: string | null;
    memberOf: { id: string; name: string } | null;
  };
  teams: Listed<{
    id: string;
    slug: string;
    name: string;
    role: 'OWNER' | 'ADMIN' | 'MEMBER';
    plan: 'FREE' | 'PRO';
    subscription: DetailSubscription | null;
    members: number;
    storageBytes: number;
    projects: Listed<{
      id: string;
      slug: string;
      name: string;
      url: string;
      suspendedAt: string | null;
      lastDeployedAt: string | null;
    }>;
  }>;
  projects: Listed<{
    id: string;
    name: string;
    phase: ProjectPhase;
    progress: number;
    siteUrl: string | null;
    maintenance: MaintenanceStatus;
    createdAt: string;
  }>;
  proposals: Listed<{
    id: string;
    number: number;
    title: string;
    status: ProposalStatus;
    /** A sent proposal past its valid-until date. */
    expired: boolean;
    total: number;
    currency: string;
    createdAt: string;
  }>;
  tickets: Listed<{
    id: string;
    number: number;
    title: string;
    status: TicketStatus;
    createdAt: string;
  }>;
  menuPlan: DetailSubscription | null;
  menus: Listed<{
    id: string;
    slug: string;
    businessName: string;
    url: string;
    enabled: boolean;
    suspendedAt: string | null;
    createdAt: string;
  }>;
  meetingRooms: Listed<{
    id: string;
    title: string;
    lastUsedAt: string | null;
    createdAt: string;
  }>;
  bookingPages: Listed<{
    id: string;
    title: string;
    slug: string;
    url: string;
    enabled: boolean;
    createdAt: string;
  }>;
  /** The last 10. */
  activity: {
    id: string;
    action: string;
    actorName: string;
    targetType: string;
    targetLabel: string | null;
    createdAt: string;
  }[];
};

/** The optional emails a person can switch (architecture 4.3, "Email settings", decision 152). */
export type EmailSettingKind =
  | 'weeklyDigest'
  | 'monthlyReport'
  | 'cloudUsage'
  | 'cloudProductionChecks'
  | 'cloudSurface'
  | 'cloudMentions'
  | 'cloudMonitors'
  | 'cloudBuilds'
  | 'cloudForms';

/** `GET /auth/preferences`: the caller's email language and every optional email, true when on. */
export type Preferences = {
  /** The language of the emails (read only: `PATCH /auth/me` changes it). */
  locale?: 'en' | 'es';
  emails: Record<EmailSettingKind, boolean>;
};

/** Without `password`, the user is emailed a link to choose one. `locale`: language of their emails. */
export type UserInput = {
  email: string;
  name: string;
  password?: string;
  role: Role;
  locale: 'en' | 'es';
  /** A person of a client company: the company's main client account. */
  memberOfId?: string;
};

/** `invitationSent` is only there when a welcome email was due (no password given). */
export type CreatedUser = AdminUser & { invitationSent?: boolean };

export type UserPatch = {
  name?: string;
  password?: string;
  isActive?: boolean;
  role?: Role;
  locale?: 'en' | 'es';
  weeklyDigest?: boolean;
  monthlyReport?: boolean;
};

export type AdminStats = {
  leads: {
    new: number;
    total: number;
    /** Why lost leads didn't go ahead (`null`: no reason given). */
    lostReasons: { reason: LostReason | null; count: number }[];
  };
  posts: { published: number; drafts: number; scheduled: number };
  portfolio: { published: number };
  projects: { active: number };
  clients: number;
  /** Support requests not resolved or closed yet. */
  support: { active: number };
  /** Proposals sent and waiting for the client's answer. */
  proposals: { sent: number };
  /** Draft updates waiting for the team's review. */
  drafts: { pending: number };
  /** Calls booked from the website, still to happen. */
  bookings: { upcoming: number };
  /** Links of published posts and case studies found broken by the weekly check (4.6). */
  links: { broken: number };
};

export type LinkCheckStatus = 'OK' | 'BROKEN';
export type LinkSourceType = 'POST' | 'PORTFOLIO';

/** Where a checked link was found: the post or case study, in one of its languages. */
export type LinkSource = {
  type: LinkSourceType;
  id: string;
  slug: string;
  title: string;
  locale: Locale;
};

/** `GET /admin/links` item: a link of published content and its last check (4.6, Broken links). */
export type LinkCheck = {
  id: string;
  /** As written, absolute (relative links resolved against the site's URL). */
  url: string;
  internal: boolean;
  status: LinkCheckStatus;
  statusCode: number | null;
  /** Network failure (timeout, DNS, refused, private address…), in English. */
  error: string | null;
  /** Checks failed in a row. */
  failures: number;
  brokenSince: string | null;
  checkedAt: string;
  source: LinkSource;
};

/** `GET /admin/links`: broken first, then by URL (up to 500); `lastRunAt` null before the first run. */
export type LinkCheckList = { items: LinkCheck[]; lastRunAt: string | null };

/** `GET /admin/stats/timeline`: one entry per month, oldest first, months as `yyyy-mm`. */
export type AdminTimeline = {
  months: {
    month: string;
    leads: number;
    leadsWon: number;
    posts: number;
    caseStudies: number;
  }[];
};

/** One entry of the RFC 9457 `errors` extension used by the API for validation failures. */
export type ProblemFieldError = {
  path: string;
  message: string;
  /** A `.env` import's line (`POST /cloud/projects/:id/env/import`). */
  line?: number;
  /** The variable's name on that line, when known. */
  key?: string;
};

export type ProblemDetails = {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  instance?: string;
  errors?: ProblemFieldError[];
  requestId?: string;
  /** A stable machine-readable reason (`STALE_REVISION`, `MENU_LIMIT`…), when the API gives one. */
  code?: string;
};

/** Result of `POST /admin/media`. The image is served by the website at `/media/<filename>`. */
export type UploadedMedia = { filename: string; contentType: string; size: number };

/** Content that uses an uploaded image, as a cover or inside its Markdown. */
/** For a managed site, `id` is its project's. */
export type MediaUsage = { type: 'post' | 'portfolio' | 'site'; id: string; slug: string };

/** One row of `GET /admin/media`. */
export type MediaItem = UploadedMedia & { createdAt: string; usedBy: MediaUsage[] };

/** `POST /auth/login` when the account has two-step verification on: the code comes next. */
export type TwoFactorChallenge = { twoFactorRequired: true; challengeToken: string };

export type LoginResult = AuthTokens | TwoFactorChallenge;

export type TwoFactorStatus = {
  enabled: boolean;
  recoveryCodesLeft: number;
  /** The account can't use its area without it (admins, when the server requires it). */
  required: boolean;
};

/** A signed-in device (`GET /auth/sessions`). `id` is stable across token refreshes. */
export type ActiveSession = {
  id: string;
  userAgent: string | null;
  ip: string | null;
  lastActiveAt: string;
  current: boolean;
  /** Single sign-on (decision 108): the website (`site`) or app it belongs to; null on the account host. */
  client: string | null;
  /** The account session it came from. */
  parentId: string | null;
};

/** An entry of the caller's own account activity (`GET /auth/activity`). */
export type AccountActivity = {
  action: string;
  at: string;
  details: Record<string, unknown> | null;
};

/** A part of the platform the caller uses (`GET /auth/apps`). */
export type AccountApp = {
  app: 'admin' | 'portal' | 'cloud' | 'meetings' | 'citas' | 'menu';
  count: number;
};

/** One of the account's passkeys (`GET /auth/passkeys`, decision 104). Never the key. */
export type Passkey = {
  id: string;
  name: string;
  /** `multiDevice`: synced by a password manager; `singleDevice`: only on that device. */
  deviceType: string;
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
};

/** WebAuthn options and responses as JSON: passed through between the browser and the API. */
export type WebAuthnJson = Record<string, unknown>;

/** `POST /auth/passkeys/login/options`. */
export type PasskeyLoginOptions = { options: WebAuthnJson; challengeId: string };

export type TwoFactorSetup = { secret: string; otpauthUrl: string };

/** What an activity log entry can be about (`GET /admin/activity?targetType=`). */
export const ACTIVITY_TARGETS = [
  'post',
  'portfolio',
  'project',
  'lead',
  'user',
  'media',
  'tag',
  'support',
  'proposal',
  'settings',
  'booking',
  'account',
  'site_news',
  'newsletter',
  'menu',
] as const;
export type ActivityTarget = (typeof ACTIVITY_TARGETS)[number];

/** One change in the activity log. `action` is `<target>.<verb>`, e.g. `post.published`. */
export type ActivityEntry = {
  id: string;
  action: string;
  actor: { id: string | null; name: string };
  target: { type: string; id: string | null; label: string | null };
  details: Record<string, unknown> | null;
  createdAt: string;
};

/** `GET /admin/stats/visits`: the public site's numbers from Umami. */
export type SiteVisits = {
  /** False when analytics isn't set up (development). */
  enabled: boolean;
  /** False when Umami didn't answer. */
  available: boolean;
  days: number;
  totals: {
    visitors: number;
    visits: number;
    pageviews: number;
    /** 0–1 */
    bounceRate: number;
    avgVisitSeconds: number;
  };
  previousVisitors: number;
  daily: { date: string; pageviews: number; visitors: number }[];
  topPages: { path: string; visitors: number }[];
  referrers: { source: string; visitors: number }[];
  countries: { code: string; visitors: number }[];
  contactsSent: number;
  /** Every tracked event (requests sent, calls booked, button clicks), most counted first. */
  events: { name: string; count: number }[];
};

/** `GET /admin/saved-replies`: a reusable text; `{name}` and `{project}` are filled in on insert. */
export type SavedReply = { id: string; title: string; body: string; updatedAt: string };

export const TICKET_TYPES = ['BUG', 'CHANGE', 'QUESTION'] as const;
export const TICKET_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export const TICKET_STATUSES = [
  'OPEN',
  'IN_PROGRESS',
  'WAITING_CLIENT',
  'RESOLVED',
  'CLOSED',
] as const;
export type TicketType = (typeof TICKET_TYPES)[number];
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];
export type TicketStatus = (typeof TICKET_STATUSES)[number];

/** A support request (`/portal/tickets`, `/admin/tickets`). */
export type Ticket = {
  id: string;
  number: number;
  type: TicketType;
  priority: TicketPriority;
  status: TicketStatus;
  title: string;
  client: { id: string; name: string; email: string };
  project: { id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  /** A change request under the site maintenance plan: one of the month's 3 or past them. */
  maintenanceIncluded?: boolean | null;
};

export type TicketMessage = {
  id: string;
  body: string;
  createdAt: string;
  /** `team`: written by Codeqlick; otherwise by the client. */
  author: { name: string; team: boolean };
};

export type TicketFile = ProjectFile & { author: { name: string; team: boolean } };

export type TicketDetail = Ticket & {
  messages: TicketMessage[];
  files: TicketFile[];
  /** Project tasks made from the request. */
  tasks: { id: string; title: string; status: TaskStatus; project: { id: string; name: string } }[];
};

export const PROPOSAL_STATUSES = ['DRAFT', 'SENT', 'ACCEPTED', 'DECLINED', 'WITHDRAWN'] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

/** A line of a proposal; amounts in cents. */
export type ProposalItem = {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
  amount: number;
};

/** A proposal or quote (`/portal/proposals`, `/admin/proposals`); amounts in cents. */
export type Proposal = {
  id: string;
  number: number;
  title: string;
  summary: string;
  terms: string | null;
  currency: string;
  validUntil: string | null;
  status: ProposalStatus;
  /** Sent and past its last valid day: it can't be accepted any more. */
  expired: boolean;
  sentAt: string | null;
  respondedAt: string | null;
  acceptedName: string | null;
  declineReason: string | null;
  client: { id: string; name: string; email: string };
  project: { id: string; name: string } | null;
  items: ProposalItem[];
  total: number;
  createdAt: string;
  updatedAt: string;
};

export type ProposalInput = {
  title: string;
  summary: string;
  terms: string | null;
  validUntil: string | null;
  projectId: string | null;
  items: { description: string; quantity: number; unitPrice: number }[];
};

/** Time logged on a client project (`/admin/projects/:id/time`). */
export type TimeEntry = {
  id: string;
  /** `yyyy-mm-dd`. */
  date: string;
  minutes: number;
  description: string;
  author: { name: string };
  project: { id: string; name: string; client: { id: string; name: string } };
};

/** A project's hours: total, per month (newest first) and the entries (newest first). */
export type ProjectTime = {
  totalMinutes: number;
  months: { month: string; minutes: number }[];
  entries: TimeEntry[];
};

/** Every project's hours in one month (`/admin/time`). */
export type MonthTime = {
  month: string;
  totalMinutes: number;
  projects: { id: string; name: string; client: { id: string; name: string }; minutes: number }[];
  entries: TimeEntry[];
};

/** An update sent with a project's release key, waiting for the team's review. */
export type UpdateDraft = {
  id: string;
  project: { id: string; name: string };
  title: string;
  body: string;
  version: string | null;
  environment: ReleaseEnvironment | null;
  url: string | null;
  createdAt: string;
};

export const TASK_STATUSES = ['TODO', 'IN_PROGRESS', 'DONE'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Work on a client project (`/admin/projects/:id/tasks`); open first, done last. */
export type ProjectTask = {
  id: string;
  title: string;
  /** For the team; absent in the client's view. */
  description?: string | null;
  status: TaskStatus;
  /** The support request it came from. */
  ticket: { id: string; number: number } | null;
  doneAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** The contact form of a client's static site, relayed by the API to the client's inbox. */
export type SiteForm = {
  enabled: boolean;
  /** Public: it goes in the site's HTML. */
  key: string;
  recipients: string[];
  /** Origins the form accepts posts from (the project's production and staging URLs). */
  origins: string[];
  submissions: number;
  lastSubmissionAt: string | null;
};

/** Uptime monitoring of a client project's production site. */
export type SiteMonitor = {
  projectId: string;
  project: string;
  client: string;
  url: string | null;
  enabled: boolean;
  status: 'UNKNOWN' | 'UP' | 'DOWN';
  statusSince: string;
  lastCheckedAt: string | null;
  lastError: string | null;
  certExpiresAt: string | null;
  /** 0–1 over the last 30 days, or null without checks. */
  uptime30: number | null;
  /** The last 30 Madrid days, oldest first. */
  days: { day: string; checks: number; ratio: number | null }[];
};

/** Access a client shared for a project (never with its secret). */
export type SharedAccess = {
  id: string;
  label: string;
  url: string | null;
  username: string | null;
  createdBy: { name: string };
  createdAt: string;
  /** When the team last opened it. */
  viewedAt: string | null;
};

/** The client's review of a project (`/portal/projects/:id/review`). */
export type ClientReview = {
  /** NONE: not asked for. */
  status: 'NONE' | 'REQUESTED' | 'SUBMITTED' | 'PUBLISHED' | 'HIDDEN';
  rating: number | null;
  quote: string | null;
  authorName: string | null;
  authorRole: string | null;
  consent: boolean;
  locale: 'en' | 'es';
  submittedAt: string | null;
  publishedAt: string | null;
};

/** A published review, as the website shows it. */
export type PublicReview = Testimonial & { rating: number };

/** A project's monthly hour allowance and this month's use. */
export type MaintenancePlan = {
  active: boolean;
  name: string;
  monthlyMinutes: number;
  alertPercent: number;
  /** `yyyy-mm` (Madrid). */
  month: string;
  usedMinutes: number;
  remainingMinutes: number;
  /** Whole percent; can pass 100. */
  percent: number;
  /** The last 4 months, newest first. */
  months: { month: string; minutes: number }[];
};

export type PlanSummary = {
  project: { id: string; name: string };
  client: { id: string; name: string };
  name: string;
  monthlyMinutes: number;
  usedMinutes: number;
  percent: number;
};

/** A starting point for new proposals (amounts in cents). */
export type ProposalTemplate = {
  id: string;
  name: string;
  title: string;
  summary: string;
  terms: string | null;
  /** Days a proposal made from it stays open. */
  validDays: number | null;
  items: { description: string; quantity: number; unitPrice: number }[];
  updatedAt: string;
};

/** A basic website built from the platform's content (architecture 8.2). */
export type ManagedSite = {
  projectId: string;
  project: { id: string; name: string };
  client: { id: string; name: string };
  slug: string;
  preset: string;
  domain: string | null;
  /** Where the domain stands; null without one or before its first check (architecture 8.2). */
  domainState: SiteDomainState | null;
  domainCheckedAt: string | null;
  /** Where the domain's email goes (its MX records); null without a registered domain. */
  mailState: SiteMailState | null;
  previewUrl: string;
  /** The domain once it serves the site, the preview until then. */
  url: string;
  status: 'NONE' | 'BUILDING' | 'LIVE' | 'FAILED';
  lastBuildAt: string | null;
  lastBuildError: string | null;
  release: string | null;
  /** The template's `Site` object without url, form and demo. */
  content: Record<string, unknown>;
  /** The menu extra is on (architecture 8.2). */
  menuEnabled: boolean;
  /** The menu of the website; only the single-site read has it. */
  menu?: SiteMenu;
  /** The client switched the news section on (architecture 8.2). */
  newsEnabled: boolean;
  updatedAt: string;
};

/**
 * The menu of a website (architecture 4.20, part 2b): the paid extra, whether `/carta` exists,
 * the linked menu of the Menu app and the account's menus that could be linked.
 */
export type SiteMenu = {
  enabled: boolean;
  /** The site's `/carta` exists. */
  published: boolean;
  /** Not linked, never moved into the Menu app, and the content still has its old menu. */
  legacy: boolean;
  /** A build for a menu change is due or running. */
  updating: boolean;
  /** The last build failed and one is still due: the site keeps showing the previous menu. */
  failed: boolean;
  /** The linked menu has something to show (not hidden entirely or empty). */
  visible: boolean;
  link: {
    id: string;
    slug: string;
    businessName: string;
    enabled: boolean;
    suspended: boolean;
    hasEnglish: boolean;
    updatedAt: string;
  } | null;
  available: { id: string; slug: string; businessName: string; language: 'EN' | 'ES' }[];
  /** Admin only: the one-off move of the old menu. */
  migration?: { migratedAt: string | null; note: string | null };
};

export type SiteMenuMigration = {
  result: 'MIGRATED' | 'SKIPPED' | 'NEEDS_ATTENTION';
  menuId?: string;
  issues: { path: string; message: string }[];
};

export const SITE_DOMAIN_STATES = ['UNREGISTERED', 'ELSEWHERE', 'LIVE'] as const;
export type SiteDomainState = (typeof SITE_DOMAIN_STATES)[number];
export type SiteMailState = 'NONE' | 'OVH' | 'OTHER';

/** Whether a domain is free (architecture 8.2); null when nobody says. */
export type DomainAvailability = { domain: string; available: boolean | null };

export type ManagedSiteRevision = {
  id: string;
  createdAt: string;
  author: { name: string } | null;
};

export const SITE_PRESETS = [
  'peluqueria',
  'restaurante',
  'fisioterapia',
  'portfolio',
  'despacho',
  'comercio',
  'reformas',
  'general',
] as const;

/** The part of a managed site its client edits (architecture 8.2). */
export type EditableSite = {
  tagline?: string;
  contact: {
    phone?: string;
    whatsapp?: string;
    email?: string;
    address?: { street: string; postalCode?: string; city: string; region: string };
    mapsUrl?: string;
    /** The business's "write a review" link on Google. */
    reviewUrl?: string;
  };
  hours?: { days: string; hours: string }[];
  hero: { title: string; text: string };
  services?: {
    title: string;
    intro?: string;
    items: { name: string; description?: string; price?: string }[];
    note?: string;
  };
  about?: { title: string; paragraphs: string[] };
  gallery?: { title: string; intro?: string; images: { file: string; alt: string }[] };
  testimonials?: { title: string; items: { quote: string; author: string; detail?: string }[] };
};

export type PortalSite = {
  status: 'NONE' | 'BUILDING' | 'LIVE' | 'FAILED';
  /** The demo it started from; its photos are in public/presets/<preset>/. */
  preset: string;
  url: string;
  previewUrl: string;
  domain: {
    name: string | null;
    state: SiteDomainState | null;
    checkedAt: string | null;
    mail: SiteMailState | null;
    /** The team's OVH ID, to make the technical contact; and the server IP for other registrars. */
    nicHandle: string | null;
    serverIp: string | null;
  };
  lastBuildAt: string | null;
  /** The business's name and the site's main colours (the review poster). */
  businessName: string;
  colors: { primary: string; primaryText: string };
  editable: EditableSite;
  /** When the editor's draft was saved, if it is not online yet. */
  unpublishedSince: string | null;
  /** Legal data the online site lacks (its legal notice needs them). */
  legalMissing: ('taxId' | 'address')[];
  /** The menu extra: turned on by the team; published once the online site has it. */
  menu: SiteMenu;
  /** The online site has its English version (decision 106). */
  english: boolean;
};

/** Visits of a managed client site, with its form's messages (architecture 8.2). */
/** A message a managed site's form kept for the portal (decision 31). */
export type SiteFormMessage = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  message: string;
  createdAt: string;
};

export type ProjectVisits = {
  enabled: boolean;
  available: boolean;
  days: number;
  visitors: number;
  pageviews: number;
  messages: number;
  daily: { date: string; visitors: number; pageviews: number; messages: number }[];
  referrers: { source: string; visitors: number }[];
};

/** A project's domain renewal (architecture 8.2). */
export type ProjectDomain = {
  name: string | null;
  source: 'RDAP' | 'MANUAL' | 'OVH';
  expiresAt: string | null;
  daysLeft: number | null;
  checkedAt: string | null;
};

/** The website editor (`GET /portal/projects/:id/site/draft`, architecture 8.2). */
export type SiteEditorView = {
  /** The whole content: the draft's, or the published one without a draft. */
  content: { [key: string]: unknown };
  preset: string;
  presets: Array<{
    key: string;
    theme: { primary: string; background: string; text: string; headingFont: string };
  }>;
  published: { content: { [key: string]: unknown }; preset: string };
  draft: {
    updatedAt: string;
    previewUrl: string;
    previewStatus: 'READY' | 'FAILED' | 'MISSING';
    previewError?: string;
  } | null;
  /** The Citas pages of the people of the client account, for the "Pedir cita" button. */
  bookingPages: Array<{ slug: string; title: string; url: string; enabled: boolean }>;
  /** The menu extra is on: the client can edit and publish it (architecture 8.2). */
  menuEnabled: boolean;
  /** The website's menu: the extra, the linked menu and the ones that could be linked. */
  menu: SiteMenu;
  /** The news section is switched on (architecture 8.2). */
  newsEnabled: boolean;
};

export type SiteNewsStatus = 'DRAFT' | 'PUBLISHED' | 'EXPIRED';

/** A news item or offer of a managed site (architecture 4.2 and 8.2). */
export type SiteNewsPost = {
  id: string;
  slug: string;
  title: string;
  summary: string;
  /** Plain text in a Markdown subset (architecture 8.2). */
  body: string;
  /** English twins (decision 106); null shows the Spanish text on the English pages. */
  titleEn: string | null;
  summaryEn: string | null;
  bodyEn: string | null;
  /** `file` is `media/<name>`, from the site's photo uploads. */
  photo: { file: string; url: string } | null;
  status: SiteNewsStatus;
  publishedAt: string | null;
  /** The end of the Madrid day the post is shown through. */
  expiresAt: string | null;
  /** The live address while the post is published. */
  url: string | null;
  createdAt: string;
  updatedAt: string;
};

/** `GET …/site/news`: a page of posts with the section's switch beside it. */
export type SiteNewsList = Paginated<SiteNewsPost> & { enabled: boolean };

/** How the build a change triggered ended (the post is saved either way). */
export type SiteNewsBuild = 'OK' | 'FAILED';

/** The post a publish or unpublish answers with, and the build's result. */
export type SiteNewsPostResult = SiteNewsPost & { build?: SiteNewsBuild };
