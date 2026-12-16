import { describe, expect, it } from 'vitest';
import { preferencesProblem, tokenKind, unsubscribeView } from './email-preferences';

describe('unsubscribe page', () => {
  it('tells a dead link from a call worth retrying', () => {
    expect(preferencesProblem(404)).toBe('invalidLink');
    expect(preferencesProblem(400)).toBe('invalidLink');
    expect(preferencesProblem(429)).toBe('retry');
    expect(preferencesProblem(500)).toBe('retry');
    expect(preferencesProblem(503)).toBe('retry');
    expect(preferencesProblem(0)).toBe('retry');
  });

  it('says what the link found, or the change just made', () => {
    expect(unsubscribeView({ subscribed: true, changed: false })).toBe('subscribed');
    expect(unsubscribeView({ subscribed: false, changed: false })).toBe('alreadyUnsubscribed');
    expect(unsubscribeView({ subscribed: false, changed: true })).toBe('unsubscribed');
    expect(unsubscribeView({ subscribed: true, changed: true })).toBe('resubscribed');
  });
});

describe('tokenKind', () => {
  const token = (text: string) => `${Buffer.from(text, 'utf8').toString('base64url')}.c2ln`;

  it('reads the kind of a lead and of an account token', () => {
    expect(tokenKind(token('0b9c1f2e-1111-4222-8333-444455556666:lead-follow-up'))).toBe(
      'lead-follow-up',
    );
    expect(tokenKind(token('user-id:digest'))).toBe('digest');
  });

  it('is null, and never throws, on anything malformed', () => {
    expect(tokenKind('')).toBeNull();
    expect(tokenKind('.')).toBeNull();
    expect(tokenKind('not a token!')).toBeNull();
    expect(tokenKind(token('no-separator'))).toBeNull();
    expect(tokenKind(token('trailing:'))).toBeNull();
    expect(tokenKind('%%%.sig')).toBeNull();
    expect(tokenKind('/w.sig')).toBeNull();
  });
});
