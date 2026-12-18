import { describe, expect, it } from 'vitest';
import { cloudSurfaceChangesEmail } from './cloud-emails.js';
import { surfaceChangedEvent, surfaceChangedPayload } from './cloud-notify.js';
import { changeText, type SurfaceChange } from './cloud-surface.js';

const changes: SurfaceChange[] = [
  { kind: 'defacement', signatures: ['hacked-by'] },
  { kind: 'blocklisted', resolver: 'quad9' },
  { kind: 'title', from: 'Old', to: 'Hacked https://evil.test' },
  { kind: 'scripts', added: Array.from({ length: 12 }, (_, i) => `h${i}.net`) },
];

const ref = { id: 's1', score: 50, grade: 'D', createdAt: '2026-12-18T03:00:00.000Z' };
const event = () =>
  surfaceChangedEvent({
    project: { slug: 'acme', name: 'Acme' },
    domain: { name: 'a.com' },
    scan: ref,
    previous: { ...ref, id: 's0' },
    changes,
    consoleUrl: 'https://cloud.test/en/console/t/acme/domains/d1/security?scan=s1',
  });

describe('surface alerts: new kinds', () => {
  it('puts a line per change in the email, in each language, with the URL scheme broken', () => {
    for (const locale of ['en', 'es'] as const) {
      const mail = cloudSurfaceChangesEmail({
        to: 'ada@test.dev',
        locale,
        domain: 'a.com',
        project: 'Acme',
        lines: changes.map((change) => changeText(change, locale)),
        grade: 'D',
        previousGrade: 'A',
        scanUrl: 'https://cloud.test/scan',
        siteUrl: 'https://codeqlick.com',
      });
      expect(mail.text).toContain(changeText(changes[0]!, locale));
      expect(mail.text).toContain(changeText(changes[1]!, locale));
      expect(mail.text).not.toContain('https://evil.test');
      expect(mail.text).toContain('https:​//evil.test');
      expect(mail.html).toContain(locale === 'es' ? '«hacked by»' : '&quot;hacked by&quot;');
    }
  });

  it('bounds the webhook changes: 10 hosts then more, ids and values only', () => {
    const body = JSON.parse(surfaceChangedPayload('WEBHOOK', event(), 'en')) as {
      event: string;
      changes: SurfaceChange[];
    };
    expect(body.event).toBe('surface.changed');
    expect(body.changes[0]).toEqual({ kind: 'defacement', signatures: ['hacked-by'] });
    expect(body.changes[1]).toEqual({ kind: 'blocklisted', resolver: 'quad9' });
    const scripts = body.changes[3] as Extract<SurfaceChange, { kind: 'scripts' }>;
    expect(scripts.added).toHaveLength(10);
    expect(scripts.more).toBe(2);
  });

  it('writes Slack and Discord lines with the serious ones first', () => {
    const slack = JSON.parse(surfaceChangedPayload('SLACK', event(), 'en')) as { text: string };
    expect(slack.text).toContain('(4)');
    expect(slack.text.indexOf('Signs of defacement')).toBeLessThan(
      slack.text.indexOf('Blocked by Quad9'),
    );
    const discord = JSON.parse(surfaceChangedPayload('DISCORD', event(), 'es')) as {
      embeds: Array<{ description: string }>;
    };
    expect(discord.embeds[0]!.description).toContain('Señales de defacement');
    expect(discord.embeds[0]!.description).toContain('Bloqueado por Quad9');
  });
});
