import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EMAIL_KINDS } from './email-kinds.js';

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'generated' ? [] : sources(path);
    return name.endsWith('.ts') && !name.endsWith('.spec.ts') ? [path] : [];
  });
}

const root = join(import.meta.dirname, '..', '..');
const CALL = /emailPreferences\s*\.(?:filter|allows)\(/;

/**
 * Guards "one filter for every sender" and "always sent" (architecture 4.3, decision 152): only
 * the optional emails call the opt-out filter, each with exactly its kind; invitations, billing,
 * suspensions, channel-off, rebuild-off, token expiry, read-only database and transfer never do.
 */
describe('who filters recipients through EmailPreferencesService', () => {
  const callers = new Map<string, string[]>();
  for (const file of sources(root)) {
    const text = readFileSync(file, 'utf8');
    if (!CALL.test(text)) continue;
    const kinds = [...text.matchAll(/emailPreferences\s*\.(?:filter|allows)\(([\s\S]{0,300})/g)]
      .flatMap((call) => [...call[1]!.matchAll(/'(\w+)'/g)].map((m) => m[1]!))
      .filter((kind) => (EMAIL_KINDS as readonly string[]).includes(kind));
    callers.set(relative(root, file).replaceAll('\\', '/'), [...new Set(kinds)].sort());
  }

  it('is called by exactly the optional-email senders, each with its own kind', () => {
    expect(Object.fromEntries(callers)).toEqual({
      'modules/cloud/cloud-analytics.service.ts': ['cloudUsage'],
      'modules/cloud/cloud-comments.service.ts': ['cloudMentions'],
      'modules/cloud/cloud-forms.service.ts': ['cloudForms', 'cloudUsage'],
      'modules/cloud/cloud-monitors.service.ts': ['cloudMonitors'],
      'modules/cloud/cloud-notifications.service.ts': ['cloudBuilds'],
      'modules/cloud/cloud-production-checks.service.ts': ['cloudProductionChecks'],
      'modules/cloud/cloud-surface.service.ts': ['cloudSurface'],
      'modules/cloud/cloud-usage-alerts.service.ts': ['cloudUsage'],
    });
  });

  it('is never used by the always-sent emails', () => {
    const always = [
      'modules/cloud/cloud-teams.service.ts',
      'modules/cloud/cloud-transfer.service.ts',
      'modules/cloud/cloud-billing.service.ts',
      'modules/cloud/cloud-tokens.service.ts',
      'modules/cloud/cloud-databases.service.ts',
      'modules/auth/auth.service.ts',
    ];
    expect(always.filter((file) => callers.has(file))).toEqual([]);
  });
});
