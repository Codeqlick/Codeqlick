import type { EmailKind } from '../src/modules/auth/email-kinds.js';
import type { EmailPreferencesService } from '../src/modules/auth/email-preferences.service.js';

/**
 * A stand-in for `EmailPreferencesService` in the senders' unit tests: `off` lists, by kind, the
 * people who turned that email off. Records the kinds it was asked about.
 */
export function fakeEmailPreferences(off: Partial<Record<EmailKind, string[]>> = {}) {
  const asked: EmailKind[] = [];
  const fake = {
    asked,
    allows: (userIds: string[], kind: EmailKind): Promise<string[]> => {
      asked.push(kind);
      return Promise.resolve(userIds.filter((id) => !(off[kind] ?? []).includes(id)));
    },
    filter: <T extends { id: string }>(people: T[], kind: EmailKind): Promise<T[]> => {
      asked.push(kind);
      return Promise.resolve(people.filter((person) => !(off[kind] ?? []).includes(person.id)));
    },
  };
  return fake as typeof fake & EmailPreferencesService;
}
