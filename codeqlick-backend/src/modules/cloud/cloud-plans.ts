import { WEBAPPS } from '../../common/webapps.js';

/**
 * The Cloud terms' current version: people accept it to create or join a team. With a new one, the
 * website's `Cloud.termsGate.lead` must say what changed: it is what members read before accepting.
 */
export const CLOUD_TERMS_VERSION = '2026-12-29';

export interface CloudLimits {
  teamsOwned: number;
  teamsJoined: number;
  projectsPerTeam: number;
  storageBytesPerTeam: number;
  deploymentBytes: number;
  deploymentFiles: number;
  uploadBytes: number;
  deploymentsPerHour: number;
  domainsPerProject: number;
  membersPerTeam: number;
  tokensPerPerson: number;
  formsPerProject: number;
  formSubmissionsPerMonth: number;
  monitorsPerTeam: number;
  auditsPerHour: number;
  buildsPerMonth: number;
  buildMinutes: number;
  envVarsPerProject: number;
  /** Build notification channels per project (decision 43). */
  notifyChannelsPerProject: number;
  /** Deploy hooks per project (decision 51). */
  deployHooksPerProject: number;
  /** Web analytics events a Madrid calendar month (decision 44). */
  analyticsEventsPerMonth: number;
  /** Key-value store (decision 45). */
  kvKeysPerProject: number;
  kvBytesPerProject: number;
  /** Managed databases (decision 47). */
  databasesPerProject: number;
  databaseBytes: number;
  databaseConnections: number;
  /** Object storage (decision 48). */
  bucketsPerProject: number;
  bucketBytes: number;
  bucketObjects: number;
  /** Public read buckets per project (decision 111). */
  publicBucketsPerProject: number;
  /** `codeqlick.json` (decision 52): redirects plus rewrites, header rules and the file's size. */
  configRules: number;
  configHeaderRules: number;
  configBytes: number;
  /** Status page email subscribers, pending and active (decision 105). */
  statusSubscribers: number;
  /** Emails to status page subscribers an hour (decision 105). */
  statusEmailsPerHour: number;
  /** Domains with the Surface monitor on per team (decision 147). */
  surfaceDomains: number;
}

const MB = 1024 * 1024;

/** Limits of each plan (architecture 4.13). Only FREE exists until paid plans (phase 2). */
export const CLOUD_PLANS: Record<'FREE' | 'PRO', CloudLimits> = {
  // The landing's free plan card repeats some of these by hand (messages, Cloud.landing.plan).
  FREE: {
    teamsOwned: 3,
    teamsJoined: 10,
    projectsPerTeam: 10,
    storageBytesPerTeam: 1024 * MB,
    deploymentBytes: 100 * MB,
    deploymentFiles: 10_000,
    uploadBytes: 50 * MB,
    deploymentsPerHour: 30,
    domainsPerProject: 5,
    membersPerTeam: 10,
    tokensPerPerson: 20,
    formsPerProject: 3,
    formSubmissionsPerMonth: 1000,
    monitorsPerTeam: 10,
    auditsPerHour: 20,
    buildsPerMonth: 200,
    buildMinutes: 15,
    envVarsPerProject: 50,
    notifyChannelsPerProject: 5,
    deployHooksPerProject: 5,
    analyticsEventsPerMonth: 50_000,
    kvKeysPerProject: 1000,
    kvBytesPerProject: 10 * MB,
    databasesPerProject: 1,
    databaseBytes: 256 * MB,
    databaseConnections: 5,
    bucketsPerProject: 2,
    bucketBytes: 1024 * MB,
    bucketObjects: 100_000,
    publicBucketsPerProject: 1,
    configRules: 100,
    configHeaderRules: 30,
    configBytes: 64 * 1024,
    statusSubscribers: 500,
    statusEmailsPerHour: 1000,
    surfaceDomains: 5,
  },
  PRO: {
    teamsOwned: 3,
    teamsJoined: 10,
    projectsPerTeam: 50,
    storageBytesPerTeam: 20 * 1024 * MB,
    deploymentBytes: 500 * MB,
    deploymentFiles: 50_000,
    uploadBytes: 50 * MB,
    deploymentsPerHour: 120,
    domainsPerProject: 20,
    membersPerTeam: 50,
    tokensPerPerson: 20,
    formsPerProject: 20,
    formSubmissionsPerMonth: 20000,
    monitorsPerTeam: 50,
    auditsPerHour: 200,
    buildsPerMonth: 3000,
    buildMinutes: 30,
    envVarsPerProject: 200,
    notifyChannelsPerProject: 20,
    deployHooksPerProject: 5,
    analyticsEventsPerMonth: 1_000_000,
    kvKeysPerProject: 100_000,
    kvBytesPerProject: 1024 * MB,
    databasesPerProject: 5,
    databaseBytes: 10 * 1024 * MB,
    databaseConnections: 20,
    bucketsPerProject: 10,
    bucketBytes: 50 * 1024 * MB,
    bucketObjects: 1_000_000,
    publicBucketsPerProject: 10,
    configRules: 2000,
    configHeaderRules: 200,
    configBytes: 256 * 1024,
    statusSubscribers: 5000,
    statusEmailsPerHour: 10_000,
    surfaceDomains: 25,
  },
};

/** Limits that don't depend on a team (the person's, and the upload the API accepts at all). */
export const FREE = CLOUD_PLANS.FREE;
/** The largest bundle any plan uploads: what the upload interceptor accepts. */
export const MAX_UPLOAD_BYTES = Math.max(...Object.values(CLOUD_PLANS).map((p) => p.uploadBytes));

/** Deployments kept per project besides production. */
export const KEPT_DEPLOYMENTS = 20;
/** Deployment downloads an hour per team, counted from its events (decision 60). */
export const DOWNLOADS_PER_HOUR = 10;
/** Deployments a project keeps by hand (`keptAt`), out of the cleanup and the 20 above. */
export const KEPT_BY_HAND = 5;
/** A deleted project's address stays taken this long. */
export const DELETED_PROJECT_DAYS = 30;
export const EVENTS_DAYS = 365;
export const INVITE_DAYS = 7;
export const DEVICE_CODE_MINUTES = 10;
export const DEVICE_POLL_SECONDS = 5;
export const CLI_TOKEN_DAYS = 90;
/** Form submissions are kept this long (decision 37). */
export const FORM_SUBMISSION_DAYS = 180;
/** Spam submissions are kept this long, apart (decision 66). */
export const FORM_SPAM_DAYS = 30;
/** At most this much spam is kept per form; past it, new spam is dropped (decision 66). */
export const FORM_SPAM_PER_FORM = 1000;
/** Analytics events are kept this long (decision 44). */
export const ANALYTICS_DAYS = 365;
/** The largest value of the key-value store, serialised (decision 45). */
export const KV_VALUE_BYTES = 64 * 1024;
/** Access keys per bucket (decision 48). */
export const KEYS_PER_BUCKET = 10;

/** Project addresses nobody may take. */
export const RESERVED_SLUGS = new Set<string>([
  'www',
  'api',
  'app',
  'admin',
  'cloud',
  'console',
  'docs',
  'status',
  'mail',
  'cdn',
  'static',
  'assets',
  'codeqlick',
  // Managed databases and object storage answer at pg.<domain> and s3.<domain> (decisions 47, 48).
  'pg',
  's3',
  ...WEBAPPS,
]);
