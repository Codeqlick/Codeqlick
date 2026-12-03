import { describe, expect, it } from 'vitest';
import {
  anyEmailOff,
  EMAIL_SETTING_KINDS,
  hasSwitches,
  memberOptionLabel,
  visibleEmailGroups,
} from './email-settings';

const ids = (apps: Array<'admin' | 'portal' | 'cloud' | 'meetings' | 'citas' | 'menu'>) =>
  visibleEmailGroups(apps.map((app) => ({ app }))).map((group) => group.id);

describe('visibleEmailGroups', () => {
  it('lists the nine kinds, each in one group', () => {
    expect(EMAIL_SETTING_KINDS).toHaveLength(9);
    expect(new Set(EMAIL_SETTING_KINDS).size).toBe(9);
  });

  it('shows the Client portal for the portal or the admin panel, once', () => {
    expect(ids(['portal'])).toEqual(['portal']);
    expect(ids(['admin'])).toEqual(['portal']);
    expect(ids(['admin', 'portal'])).toEqual(['portal']);
  });

  it('shows only the apps the person uses, in the page order', () => {
    expect(ids(['cloud'])).toEqual(['cloud']);
    expect(ids(['cloud', 'portal'])).toEqual(['portal', 'cloud']);
  });

  it('has no group for Meetings or for someone who uses nothing', () => {
    expect(ids(['meetings'])).toEqual([]);
    expect(ids([])).toEqual([]);
  });

  it('gives Citas and Menu only their always-sent list', () => {
    const groups = visibleEmailGroups([{ app: 'citas' }, { app: 'menu' }]);
    expect(groups.map((group) => group.kinds)).toEqual([[], []]);
    expect(hasSwitches(groups)).toBe(false);
    expect(groups[0]?.always).toContain('citas');
  });

  it('repeats the every-app always-sent items under each group', () => {
    for (const group of visibleEmailGroups([{ app: 'portal' }, { app: 'cloud' }])) {
      expect(group.always).toEqual(expect.arrayContaining(['security', 'account', 'welcome']));
    }
    expect(hasSwitches(visibleEmailGroups([{ app: 'cloud' }]))).toBe(true);
  });
});

describe('recipient pickers', () => {
  const ada = { name: 'Ada', email: 'ada@x.com', emailOff: ['cloudForms'] };
  const bob: { name: string; email: string; emailOff?: string[] } = {
    name: 'Bob',
    email: 'bob@x.com',
  };

  it('marks a member who turned the kind off', () => {
    expect(memberOptionLabel(ada, 'cloudForms', 'emails off')).toBe('Ada · ada@x.com (emails off)');
  });

  it('does not mark another kind, or a member without emailOff', () => {
    expect(memberOptionLabel(ada, 'cloudBuilds', 'emails off')).toBe('Ada · ada@x.com');
    expect(memberOptionLabel(bob, 'cloudForms', 'emails off')).toBe('Bob · bob@x.com');
  });

  it('tells whether any member has the kind off', () => {
    expect(anyEmailOff([ada, bob], 'cloudForms')).toBe(true);
    expect(anyEmailOff([ada, bob], 'cloudMonitors')).toBe(false);
    expect(anyEmailOff([], 'cloudForms')).toBe(false);
  });
});
