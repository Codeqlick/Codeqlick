import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The platform is called Codeqlick, not "Codeqlick Cloud" (architecture 6.3.1, "The name"). This
 * fails when the old name comes back into anything a person reads: the messages, the legal pages
 * and documentation, the API's emails, comments and statuses, the
 * documentation site and the public pages of hosted sites. Names kept on purpose are listed here
 * with the reason; each one must still exist, so the list cannot rot. */
const ROOT = join(import.meta.dirname, '..', '..', '..');

/** A file's line that may carry the old name, and why. */
const EXCEPTIONS: { file: string; line: string; why: string }[] = [
  {
    file: 'codeqlick-backend/src/modules/cloud/github.client.ts',
    line: "context: 'Codeqlick Cloud'",
    why: "the commit status' context: customers may require it in branch protection",
  },
  {
    file: 'codeqlick-frontend/src/messages/en.json',
    line: 'it is called “Codeqlick Cloud” there',
    why: "the GitHub App's name, which GitHub shows (the owner renames it by hand)",
  },
  {
    file: 'codeqlick-frontend/src/messages/es.json',
    line: 'allí se llama «Codeqlick Cloud»',
    why: "the GitHub App's name, which GitHub shows",
  },
  {
    file: 'codeqlick-frontend/src/content/cloud-docs.ts',
    line: 'que allí se llama *Codeqlick Cloud*',
    why: "the GitHub App's name, which GitHub shows",
  },
  {
    file: 'codeqlick-frontend/src/content/cloud-docs.ts',
    line: 'con el nombre *Codeqlick Cloud*',
    why: "the commit status' name (its context)",
  },
  {
    file: 'codeqlick-frontend/src/content/cloud-docs.ts',
    line: 'called *Codeqlick Cloud* there',
    why: "the GitHub App's name, which GitHub shows",
  },
  {
    file: 'codeqlick-frontend/src/content/cloud-docs.ts',
    line: '(named *Codeqlick Cloud*)',
    why: "the commit status' name (its context)",
  },
  {
    file: 'codeqlick-frontend/src/content/legal/cloud.ts',
    line: '"Codeqlick Cloud"\'s',
    why: 'the code comment on the terms says what they were called before',
  },
  {
    file: 'codeqlick-frontend/src/content/legal/cloud.ts',
    line: 'antes «Codeqlick Cloud»',
    why: 'the terms say once that the service changed its name, so people recognise it',
  },
  {
    file: 'codeqlick-frontend/src/content/legal/cloud.ts',
    line: 'before, “Codeqlick Cloud”',
    why: 'the terms say once that the service changed its name, so people recognise it',
  },
  {
    file: 'codeqlick-frontend/src/content/legal/index.ts',
    line: '"Codeqlick Cloud" is now just',
    why: 'the code comment on the privacy policy says what changed',
  },
  {
    file: 'codeqlick-docs/src/content/docs/en/builds-from-git.md',
    line: '_Codeqlick Cloud_ on GitHub',
    why: "the GitHub App's name, which GitHub shows",
  },
  {
    file: 'codeqlick-docs/src/content/docs/en/builds-from-git.md',
    line: 'a commit status named `Codeqlick Cloud`',
    why: "the commit status' context",
  },
  {
    file: 'codeqlick-docs/src/content/docs/es/builds-from-git.md',
    line: 'se llama _Codeqlick Cloud_',
    why: "the GitHub App's name, which GitHub shows",
  },
  {
    file: 'codeqlick-docs/src/content/docs/es/builds-from-git.md',
    line: 'un estado llamado `Codeqlick Cloud`',
    why: "the commit status' context",
  },
];

const OLD_NAME = /Codeqlick Cloud/i;
const SKIPPED = new Set(['node_modules', '.next', 'dist', 'generated', '.astro']);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIPPED.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

/** The files a person may read, as repository paths with forward slashes. */
function readable(): string[] {
  const roots = [
    'codeqlick-frontend/src',
    'codeqlick-backend/src',
    'codeqlick-docs/src',
    'codeqlick-builder/src',
    'codeqlick-runner/src',
    'codeqlick-cli/src',
    'deploy/cloud/pages',
  ];
  const files = [
    'codeqlick-docs/README.md',
    'codeqlick-builder/package.json',
    'codeqlick-runner/package.json',
    'codeqlick-runner/README.md',
    'codeqlick-cli/README.md',
    'codeqlick-cli/package.json',
  ];
  for (const root of roots) {
    for (const path of walk(join(ROOT, root)))
      files.push(relative(ROOT, path).split(sep).join('/'));
  }
  return files.filter(
    (file) =>
      /\.(ts|tsx|json|md|astro|html|css|sh)$/.test(file) &&
      !/\.(test|spec)\.(ts|tsx)$/.test(file) &&
      !file.endsWith('one-name.test.ts'),
  );
}

/**
 * The guard reads the whole repository. The development container mounts the frontend alone, so
 * there it is skipped; in CI (where `CI` is set) it never is: a missing repository fails it.
 */
const SKIP = !existsSync(join(ROOT, 'codeqlick-backend')) && !process.env.CI;

/** A bare "Cloud" in a message is the old wordmark; OVH's own product name is the only exception. */
const BARE_CLOUD_EXCEPTIONS = ['Web Cloud'];

function messageValues(value: unknown, path = ''): { path: string; text: string }[] {
  if (typeof value === 'string') return [{ path, text: value }];
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, child]) =>
      messageValues(child, path ? `${path}.${key}` : key),
    );
  }
  return [];
}

describe.skipIf(SKIP)('the platform is called Codeqlick', () => {
  it('has no bare "Cloud" in the messages, except third-party product names', () => {
    for (const locale of ['en', 'es']) {
      const messages: unknown = JSON.parse(
        readFileSync(join(ROOT, `codeqlick-frontend/src/messages/${locale}.json`), 'utf8'),
      );
      const stray = messageValues(messages)
        .filter(({ text }) => {
          let rest = text;
          for (const allowed of BARE_CLOUD_EXCEPTIONS) rest = rest.split(allowed).join('');
          // The GitHub App's name is listed above; OVHcloud, Cloudflare and the like are other words.
          return /\bCloud\b/.test(rest.split('Codeqlick Cloud').join(''));
        })
        .map(({ path, text }) => `${locale} ${path}: ${text.slice(0, 100)}`);
      expect(stray).toEqual([]);
    }
  });

  const found: { file: string; line: string }[] = [];
  if (!SKIP) {
    for (const file of readable()) {
      for (const line of readFileSync(join(ROOT, file), 'utf8').split('\n')) {
        if (OLD_NAME.test(line)) found.push({ file, line });
      }
    }
  }

  it('does not say "Codeqlick Cloud" anywhere but in the listed exceptions', () => {
    const stray = found.filter(
      ({ file, line }) => !EXCEPTIONS.some((e) => e.file === file && line.includes(e.line)),
    );
    expect(stray.map(({ file, line }) => `${file}: ${line.trim().slice(0, 140)}`)).toEqual([]);
  });

  it.each(EXCEPTIONS)('still needs the exception: $file ($line)', ({ file, line, why }) => {
    expect(why.length).toBeGreaterThan(10);
    expect(found.some((f) => f.file === file && f.line.includes(line))).toBe(true);
  });
});
