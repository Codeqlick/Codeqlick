import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

/**
 * The console's route folder (`/{locale}/cloud/…`) is a 404 on every host (architecture 6.3.1,
 * owner's decision of 2026-12-29), so nothing of ours may point there. A link, a redirect, a way
 * back or an email has to carry the short address (`/{locale}/console/…`). Allowed: the paths
 * `revalidatePath` needs (it takes the route's own path) and the ones handed to `appPath`, which
 * always answers the short address. The apps' link components shorten `/cloud/…` hrefs inside the
 * console's own layout, the only place that renders them.
 */
const SRC = join(import.meta.dirname, '..');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

describe('nothing of ours points to the console’s route folder', () => {
  it('builds no /{locale}/cloud/… address except for revalidatePath and appPath', () => {
    const stray: string[] = [];
    for (const file of walk(SRC)) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, index) => {
        if (!/`\/\$\{[A-Za-z.]+\}\/cloud(?:[/`?])/.test(line)) return;
        const context = `${lines[index - 1] ?? ''}\n${line}`;
        if (/revalidatePath\(|appPath\(/.test(context)) return;
        // `appPath` itself and its own comment.
        if (file.endsWith('webapp-request.ts')) return;
        stray.push(`${file.slice(SRC.length + 1)}:${index + 1}: ${line.trim()}`);
      });
    }
    expect(stray).toEqual([]);
  });

  it('hands no internal path to a plain form or link, which nothing shortens', () => {
    const stray: string[] = [];
    for (const file of walk(SRC)) {
      const source = readFileSync(file, 'utf8');
      // `base`, `pathname` and `path` hold `/cloud/console/…` in the console's pages.
      const native =
        /<(?:form|a)\b[^>]*?\b(?:action|href)=(?:\{(?:props\.)?(?:base|pathname|path)\b|\{`\$\{(?:props\.)?(?:base|pathname|path)\b|["'{`]+\/cloud\b)[^>]*/g;
      for (const [found] of source.matchAll(native)) {
        stray.push(`${file.slice(SRC.length + 1)}: ${found.replace(/\s+/g, ' ')}`);
      }
    }
    expect(stray).toEqual([]);
  });

  it('gives the short address for any path of the folder, on every host', async () => {
    vi.resetModules();
    vi.doMock('next/headers', () => ({
      headers: async () => new Headers({ host: 'account.codeqlick.com' }),
    }));
    const { appPath } = await import('./webapp-request');
    expect(await appPath('/es/cloud/console/acme?tab=git', 'es')).toBe('/es/console/acme?tab=git');
    expect(await appPath('/en/cloud/terms-of-use', 'en')).toBe('/en/terms-of-use');
    expect(await appPath('/es/cloud', 'es')).toBe('/es');
    expect(await appPath('/es/cloudy', 'es')).toBe('/es/cloudy');
    vi.doUnmock('next/headers');
  });
});
