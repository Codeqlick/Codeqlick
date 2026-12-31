/**
 * What the runner never exceeds, whatever the API says (architecture 8.5, slice 2). They are
 * written here, in the runner's own code, because a taken-over API must not be able to raise them.
 */

export const MB = 1024 * 1024;

/** One image per Node version, pinned by digest: the stock `node:<version>-bookworm-slim`. */
export const NODE_IMAGES: Readonly<Record<number, string>> = {
  20: 'node:20-bookworm-slim@sha256:2cf067cfed83d5ea958367df9f966191a942351a2df77d6f0193e162b5febfc0',
  22: 'node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e',
  24: 'node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202',
};

export const LIMITS = {
  /** The API's answer, in bytes. */
  answerBytes: 1 * MB,
  /** Instances in a list, and containers that may exist at once, those stopping included. */
  instances: 8,
  /** Memory between all of them. */
  totalMemoryMb: 4096,
  /** One instance. */
  memoryMb: { min: 64, max: 2048 },
  cpus: { min: 0.1, max: 2 },
  /**
   * Processes. Under gVisor this counts the sandbox's own threads, so it is far above what the app
   * itself runs. Measured under gVisor (CI, test/pids.test.ts): a Node app peaks at 98 processes and
   * a limit of 32 never starts it, so the least accepted is 64.
   */
  pids: { min: 64, max: 1024 },
  startCommandChars: 300,
  healthPathChars: 200,
  envBytes: 64 * 1024,
  /** What the runner reports about itself. */
  reportedInstances: 16,
  errorChars: 500,
  outputChars: 4000,
  versionChars: 40,
  /** The artifact, packed. */
  artifactBytes: 250 * MB,
  /** Hosts and ids, as the API sends them. */
  hostChars: 253,
} as const;

export const TIMING = {
  syncMs: 5_000,
  /** Pulling an image: all of it, however long Docker takes. */
  pullWithinMs: 10 * 60_000,
  /** After a route goes out nothing starts for this long: longer than Caddy's dial timeout. */
  addressQuarantineMs: 3_000,
  /** A `401` is tried again once a minute. */
  unauthorizedRetryMs: 60_000,
  syncRequestMs: 30_000,
  downloadMs: 10 * 60_000,
  healthEveryMs: 2_000,
  healthRequestMs: 5_000,
  healthWithinMs: 60_000,
  healthAnswersNeeded: 3,
  healthReadBytes: 64 * 1024,
  stopGraceSeconds: 30,
  backoffFirstMs: 1_000,
  backoffMaxMs: 60_000,
  /** Running this long forgives the crashes before it. */
  backoffResetMs: 10 * 60_000,
  /** Three crashes within ten minutes: the route comes back only after a whole minute running. */
  flapCrashes: 3,
  flapWindowMs: 10 * 60_000,
  flapRunningMs: 60_000,
  /** Caddy loads happen at most this often, except a route going out. */
  caddyLoadEveryMs: 5_000,
  /** Docker's own log reading. */
  logReadBytes: 64 * 1024,
  logKeepBytes: 20 * MB,
} as const;

/** What an app gets. The port is inside its own network namespace. */
export const APP = {
  port: 3000,
  uid: 10001,
  gid: 10001,
  tmpMb: 128,
  /** The apps' share of the machine: `codeqlick-apps.slice` with `MemoryMax=4G`, no swap. */
  sliceMemoryMaxBytes: 4096 * MB,
} as const;
