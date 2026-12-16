import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { EMAIL_KINDS } from './email-preferences';
import { EMAIL_SETTING_KINDS, visibleEmailGroups } from './email-settings';

function keysOf(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null) return [prefix];
  return Object.entries(value).flatMap(([key, child]) => keysOf(child, `${prefix}.${key}`));
}

describe('the notifications page text', () => {
  it('has the same keys in English and Spanish', () => {
    expect(keysOf(es.AccountSite.notifications).sort()).toEqual(
      keysOf(en.AccountSite.notifications).sort(),
    );
    expect(keysOf(es.Unsubscribe).sort()).toEqual(keysOf(en.Unsubscribe).sort());
  });

  it('has a label, a hint and a group for every kind, and a line for every always-sent item', () => {
    const groups = visibleEmailGroups([
      { app: 'portal' },
      { app: 'cloud' },
      { app: 'citas' },
      { app: 'menu' },
    ]);
    expect(groups.map((group) => group.id)).toEqual(['portal', 'cloud', 'citas', 'menu']);
    for (const messages of [en, es]) {
      const page = messages.AccountSite.notifications as unknown as Record<
        string,
        Record<string, unknown>
      >;
      for (const kind of EMAIL_SETTING_KINDS) {
        const entry = page.kinds![kind] as { label: string; hint: string };
        expect(entry.label).toBeTruthy();
        expect(entry.hint).toBeTruthy();
      }
      for (const group of groups) {
        expect(page.groups![group.id]).toBeTruthy();
        for (const item of group.always) expect(page.always![item]).toBeTruthy();
      }
    }
  });

  it('lists exactly the always-sent items of the spec for each app', () => {
    const groups = Object.fromEntries(
      visibleEmailGroups([
        { app: 'portal' },
        { app: 'cloud' },
        { app: 'citas' },
        { app: 'menu' },
      ]).map((group) => [group.id, group.always]),
    );
    expect(groups).toEqual({
      portal: ['security', 'account', 'welcome', 'portal'],
      cloud: ['security', 'account', 'welcome', 'cloud'],
      citas: ['security', 'account', 'welcome', 'citas'],
      menu: ['security', 'account', 'welcome', 'menu'],
    });
    // The Cloud line names every always-sent email of the spec.
    for (const word of [
      'invitations',
      'billing',
      'suspensions',
      'token',
      'read-only',
      'transferred',
    ]) {
      expect(en.AccountSite.notifications.always.cloud.toLowerCase()).toContain(word);
    }
  });

  it('has one unsubscribe token kind for each of the nine settings, plus the lead follow-up', () => {
    // `lead-follow-up` (decision 156) belongs to a lead, who has no account and so no setting.
    expect(EMAIL_KINDS.filter((kind) => kind !== 'lead-follow-up')).toHaveLength(
      EMAIL_SETTING_KINDS.length,
    );
  });
});

describe('the old /auth/preferences shape', () => {
  const root = join(import.meta.dirname, '..');
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return sources(path);
      return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
    });
  }

  it('is only used by the admin user page (weeklyDigest / monthlyReport as flat fields)', () => {
    const users = sources(root)
      .filter((file) => /weeklyDigest|monthlyReport/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(root, file).replaceAll('\\', '/'))
      .sort();
    expect(users).toEqual([
      'app/[locale]/admin/users/[id]/page.tsx',
      'app/[locale]/admin/users/actions.ts',
      'lib/api/types.ts',
      'lib/email-settings.ts',
      'lib/schemas/admin.ts',
    ]);
  });
});
