import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import { CLOUD_EMAIL_KINDS, EMAIL_KINDS, KIND_OF_TOKEN } from './email-kinds.js';
import type {
  EmailPreferencesRepository,
  PreferenceLead,
  PreferenceUser,
} from './email-preferences.repository.js';
import { EmailPreferencesService } from './email-preferences.service.js';
import { UNSUBSCRIBE_KINDS, makeUnsubscribeToken } from './unsubscribe-token.js';

const secret = 'test-secret-test-secret-test-secret-test-secret';
const config = {
  jwtAccessSecret: secret,
  siteUrl: 'https://codeqlick.com',
} as AppConfigService;
const userId = '7d3c3c1e-3c9b-4a43-9a43-2f0f2f8f1a01';

function makeUser(overrides: Partial<PreferenceUser> = {}): PreferenceUser {
  return {
    id: userId,
    email: 'lin@example.com',
    locale: 'ES',
    weeklyDigest: true,
    monthlyReport: true,
    ...overrides,
  };
}

const leadId = '2e8f5b1a-0c4d-4b7e-a1f3-6d9c0e2b4a77';
function makeLead(overrides: Partial<PreferenceLead> = {}): PreferenceLead {
  return {
    id: leadId,
    email: 'marta@example.com',
    locale: 'ES',
    followUpsOptedOutAt: null,
    ...overrides,
  };
}

describe('EmailPreferencesService', () => {
  let repository: {
    findUser: ReturnType<typeof vi.fn>;
    optOuts: ReturnType<typeof vi.fn>;
    optOutsOf: ReturnType<typeof vi.fn>;
    optedOut: ReturnType<typeof vi.fn>;
    columnOff: ReturnType<typeof vi.fn>;
    setColumns: ReturnType<typeof vi.fn>;
    addOptOut: ReturnType<typeof vi.fn>;
    removeOptOut: ReturnType<typeof vi.fn>;
    findLead: ReturnType<typeof vi.fn>;
    optLeadOut: ReturnType<typeof vi.fn>;
    optLeadIn: ReturnType<typeof vi.fn>;
  };
  let service: EmailPreferencesService;
  const digest = makeUnsubscribeToken({ userId, kind: 'digest' }, secret);
  const report = makeUnsubscribeToken({ userId, kind: 'report' }, secret);

  beforeEach(() => {
    repository = {
      findUser: vi.fn(async () => makeUser()),
      optOuts: vi.fn(async () => []),
      optOutsOf: vi.fn(async () => []),
      optedOut: vi.fn(async () => []),
      columnOff: vi.fn(async () => []),
      setColumns: vi.fn(async () => true),
      addOptOut: vi.fn(async () => true),
      removeOptOut: vi.fn(async () => undefined),
      findLead: vi.fn(async () => makeLead()),
      optLeadOut: vi.fn(async () => true),
      optLeadIn: vi.fn(async () => true),
    };
    service = new EmailPreferencesService(
      repository as unknown as EmailPreferencesRepository,
      config,
    );
  });

  describe('allows', () => {
    it('reads the column for the two old kinds and the opt-out table for the Cloud ones', async () => {
      repository.columnOff.mockResolvedValue(['b']);
      await expect(service.allows(['a', 'b', 'c'], 'weeklyDigest')).resolves.toEqual(['a', 'c']);
      expect(repository.columnOff).toHaveBeenCalledWith(['a', 'b', 'c'], 'weeklyDigest');
      expect(repository.optedOut).not.toHaveBeenCalled();

      repository.optedOut.mockResolvedValue(['a']);
      await expect(service.allows(['a', 'b', 'c'], 'cloudMonitors')).resolves.toEqual(['b', 'c']);
      expect(repository.optedOut).toHaveBeenCalledWith(['a', 'b', 'c'], 'cloudMonitors');
    });

    it('keeps everyone when nobody opted out, and asks nothing for nobody', async () => {
      await expect(service.allows(['a', 'b'], 'cloudUsage')).resolves.toEqual(['a', 'b']);
      repository.optedOut.mockClear();
      await expect(service.allows([], 'cloudUsage')).resolves.toEqual([]);
      expect(repository.optedOut).not.toHaveBeenCalled();
    });

    it('filters people, keeping their order and fields', async () => {
      repository.optedOut.mockResolvedValue(['b']);
      const people = [
        { id: 'a', email: 'a@x.dev' },
        { id: 'b', email: 'b@x.dev' },
        { id: 'c', email: 'c@x.dev' },
      ];
      await expect(service.filter(people, 'cloudForms')).resolves.toEqual([people[0], people[2]]);
    });
  });

  describe('settings', () => {
    it('lists every kind, on unless the column or an opt-out row says off', async () => {
      repository.findUser.mockResolvedValue(makeUser({ monthlyReport: false }));
      repository.optOuts.mockResolvedValue(['cloudMentions', 'cloudBuilds']);
      const { locale, emails } = await service.settings(userId);
      expect(locale).toBe('es');
      expect(Object.keys(emails)).toEqual([...EMAIL_KINDS]);
      expect(emails).toMatchObject({
        weeklyDigest: true,
        monthlyReport: false,
        cloudUsage: true,
        cloudMentions: false,
        cloudBuilds: false,
        cloudForms: true,
      });
    });

    it('is a 404 for an unknown user', async () => {
      repository.findUser.mockResolvedValue(null);
      await expect(service.settings(userId)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('update', () => {
    it('turns Cloud kinds off by inserting and on by deleting, columns by writing', async () => {
      await service.update(userId, { cloudUsage: false, cloudForms: true, weeklyDigest: false });
      expect(repository.addOptOut).toHaveBeenCalledWith(userId, 'cloudUsage');
      expect(repository.removeOptOut).toHaveBeenCalledWith(userId, 'cloudForms');
      expect(repository.setColumns).toHaveBeenCalledWith(userId, { weeklyDigest: false });
    });

    it('is idempotent: the same switch twice leaves the same state and no error', async () => {
      await service.update(userId, { cloudSurface: false });
      await service.update(userId, { cloudSurface: false });
      await service.update(userId, { cloudSurface: true });
      await service.update(userId, { cloudSurface: true });
      expect(repository.addOptOut).toHaveBeenCalledTimes(2);
      expect(repository.removeOptOut).toHaveBeenCalledTimes(2);
    });

    it('changes nothing for an empty object and ignores undefined values', async () => {
      await service.update(userId, {});
      await service.update(userId, { cloudUsage: undefined });
      expect(repository.addOptOut).not.toHaveBeenCalled();
      expect(repository.removeOptOut).not.toHaveBeenCalled();
      expect(repository.setColumns).not.toHaveBeenCalled();
    });
  });

  describe('offKinds', () => {
    it('groups the Cloud kinds each person turned off, sorted, and skips an empty list', async () => {
      repository.optOutsOf.mockResolvedValue([
        { userId: 'a', kind: 'cloudUsage' },
        { userId: 'b', kind: 'cloudForms' },
        { userId: 'a', kind: 'cloudBuilds' },
      ]);
      const off = await service.offKinds(['a', 'b', 'c']);
      expect(off.get('a')).toEqual(['cloudBuilds', 'cloudUsage']);
      expect(off.get('b')).toEqual(['cloudForms']);
      expect(off.has('c')).toBe(false);
      repository.optOutsOf.mockClear();
      expect((await service.offKinds([])).size).toBe(0);
      expect(repository.optOutsOf).not.toHaveBeenCalled();
    });
  });

  describe('unsubscribe tokens', () => {
    it('maps every token kind to a kind of the settings, and every kind has a token', () => {
      expect(Object.keys(KIND_OF_TOKEN).sort()).toEqual([...UNSUBSCRIBE_KINDS].sort());
      expect(Object.values(KIND_OF_TOKEN).sort()).toEqual([...EMAIL_KINDS].sort());
    });

    it('tells what a token is about, masked, without changing anything', async () => {
      await expect(service.get(report)).resolves.toEqual({
        kind: 'report',
        subscribed: true,
        email: 'l***@example.com',
      });
      expect(repository.findUser).toHaveBeenCalledWith(userId);
      expect(repository.setColumns).not.toHaveBeenCalled();
      expect(repository.addOptOut).not.toHaveBeenCalled();
    });

    it("turns off only the token's email", async () => {
      await service.unsubscribe(digest);
      expect(repository.setColumns).toHaveBeenCalledWith(userId, { weeklyDigest: false });
      repository.setColumns.mockClear();
      await service.unsubscribe(report);
      expect(repository.setColumns).toHaveBeenCalledWith(userId, { monthlyReport: false });
    });

    it('works for every Cloud token kind, off and back on', async () => {
      for (const kind of CLOUD_EMAIL_KINDS) {
        const token = makeUnsubscribeToken(
          {
            userId,
            kind: Object.entries(KIND_OF_TOKEN).find(([, value]) => value === kind)![0] as never,
          },
          secret,
        );
        repository.optOuts.mockResolvedValue([kind]);
        await expect(service.get(token)).resolves.toMatchObject({ subscribed: false });
        await expect(service.set(token, false)).resolves.toMatchObject({ subscribed: false });
        expect(repository.addOptOut).toHaveBeenLastCalledWith(userId, kind);
        repository.optOuts.mockResolvedValue([]);
        await expect(service.set(token, true)).resolves.toMatchObject({ subscribed: true });
        expect(repository.removeOptOut).toHaveBeenLastCalledWith(userId, kind);
      }
    });

    it('subscribes again (undo)', async () => {
      await expect(service.set(report, true)).resolves.toMatchObject({
        kind: 'report',
        subscribed: true,
      });
      expect(repository.setColumns).toHaveBeenCalledWith(userId, { monthlyReport: true });
    });

    it('answers the same 404 for a forged token and a deleted account', async () => {
      const forged = makeUnsubscribeToken({ userId, kind: 'digest' }, 'another-secret');
      const errors: unknown[] = [];
      for (const attempt of [() => service.get(forged), () => service.get('')]) {
        errors.push(await attempt().catch((error: unknown) => error));
      }
      expect(repository.findUser).not.toHaveBeenCalled();
      repository.findUser.mockResolvedValue(null);
      errors.push(await service.unsubscribe(digest).catch((error: unknown) => error));
      expect(repository.setColumns).not.toHaveBeenCalled();
      for (const error of errors) {
        expect(error).toBeInstanceOf(NotFoundException);
        expect((error as NotFoundException).message).toBe('Unsubscribe link not found');
      }
    });

    it('answers the same 404 when the account is deleted between reading and saving', async () => {
      repository.setColumns.mockResolvedValue(false);
      repository.addOptOut.mockResolvedValue(false);
      const cloud = makeUnsubscribeToken({ userId, kind: 'cloud-usage' }, secret);
      for (const token of [digest, cloud]) {
        const error = await service.unsubscribe(token).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(NotFoundException);
        expect((error as NotFoundException).message).toBe('Unsubscribe link not found');
      }
    });

    it("sends a browser to the website's page in the account's language, changing nothing", async () => {
      await expect(service.pageUrl(digest)).resolves.toBe(
        `https://codeqlick.com/es/email/unsubscribe?token=${digest}`,
      );
      repository.findUser.mockResolvedValue(null);
      await expect(service.pageUrl(digest)).resolves.toBe(
        `https://codeqlick.com/en/email/unsubscribe?token=${digest}`,
      );
      await expect(service.pageUrl('a b&c')).resolves.toBe(
        'https://codeqlick.com/en/email/unsubscribe?token=a%20b%26c',
      );
      expect(repository.setColumns).not.toHaveBeenCalled();
    });
  });

  describe('lead follow-up emails (decision 156)', () => {
    const token = makeUnsubscribeToken({ leadId, kind: 'lead-follow-up' }, secret);

    it('reads the state and masks the address', async () => {
      await expect(service.get(token)).resolves.toEqual({
        kind: 'lead-follow-up',
        subscribed: true,
        email: 'm***@example.com',
      });
      repository.findLead.mockResolvedValue(makeLead({ followUpsOptedOutAt: new Date() }));
      await expect(service.get(token)).resolves.toMatchObject({ subscribed: false });
      expect(repository.optLeadOut).not.toHaveBeenCalled();
      expect(repository.findUser).not.toHaveBeenCalled();
    });

    it('opts out (the repository keeps the first date), repeats, and undoes', async () => {
      await expect(service.set(token, false)).resolves.toEqual({
        kind: 'lead-follow-up',
        subscribed: false,
        email: 'm***@example.com',
      });
      await service.unsubscribe(token);
      expect(repository.optLeadOut).toHaveBeenCalledTimes(2);
      expect(repository.optLeadOut).toHaveBeenCalledWith(leadId, expect.any(Date));
      await expect(service.set(token, true)).resolves.toMatchObject({ subscribed: true });
      expect(repository.optLeadIn).toHaveBeenCalledWith(leadId);
    });

    it('answers 404 for a deleted lead, one without an address, or deleted meanwhile', async () => {
      repository.findLead.mockResolvedValue(null);
      await expect(service.get(token)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.unsubscribe(token)).rejects.toBeInstanceOf(NotFoundException);
      repository.findLead.mockResolvedValue(makeLead({ email: null }));
      await expect(service.get(token)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.set(token, false)).rejects.toBeInstanceOf(NotFoundException);
      repository.findLead.mockResolvedValue(makeLead());
      repository.optLeadOut.mockResolvedValue(false);
      await expect(service.set(token, false)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('never lets a lead token touch a user, nor a user token a lead', async () => {
      // A lead token whose id happens to be a user's id still only reads and writes leads.
      const sameId = makeUnsubscribeToken({ leadId: userId, kind: 'lead-follow-up' }, secret);
      await service.set(sameId, false);
      await service.set(sameId, true);
      await service.unsubscribe(sameId);
      await service.get(sameId);
      expect(repository.findUser).not.toHaveBeenCalled();
      expect(repository.setColumns).not.toHaveBeenCalled();
      expect(repository.addOptOut).not.toHaveBeenCalled();
      expect(repository.removeOptOut).not.toHaveBeenCalled();
      // And a user token (even for a lead's id) never opts a lead out.
      repository.findLead.mockClear();
      repository.optLeadOut.mockClear();
      repository.optLeadIn.mockClear();
      const asUser = makeUnsubscribeToken({ userId: leadId, kind: 'digest' }, secret);
      await service.set(asUser, false).catch(() => undefined);
      await service.get(asUser).catch(() => undefined);
      expect(repository.optLeadOut).not.toHaveBeenCalled();
      expect(repository.optLeadIn).not.toHaveBeenCalled();
      expect(repository.findLead).not.toHaveBeenCalled();
    });

    it("sends the browser to the page in the lead's language, English when unknown", async () => {
      await expect(service.pageUrl(token)).resolves.toBe(
        `https://codeqlick.com/es/email/unsubscribe?token=${encodeURIComponent(token)}`,
      );
      repository.findLead.mockResolvedValue(null);
      await expect(service.pageUrl(token)).resolves.toContain('/en/email/unsubscribe');
    });
  });
});
