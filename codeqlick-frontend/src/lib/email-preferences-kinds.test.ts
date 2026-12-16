import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { EMAIL_KINDS } from './email-preferences';

describe('the unsubscribe page and its kinds', () => {
  it('names every kind of the API in English and Spanish', () => {
    expect(EMAIL_KINDS).toHaveLength(10);
    for (const messages of [en, es]) {
      for (const kind of EMAIL_KINDS) {
        expect(messages.Unsubscribe.kinds[kind]).toBeTruthy();
      }
    }
  });
});
