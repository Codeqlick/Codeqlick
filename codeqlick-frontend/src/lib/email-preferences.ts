/**
 * The unsubscribe page of the optional emails (architecture 4.3, "Unsubscribe links", and 6.2,
 * "Unsubscribe page"). Pure helpers shared by its Server Component, Server Action and form.
 */

/**
 * The optional email a link is about: `digest` (the weekly summary), `report` (the monthly website
 * report) and, from decision 152, the optional Cloud emails.
 */
export const EMAIL_KINDS = [
  'digest',
  'report',
  'cloud-usage',
  'cloud-production-checks',
  'cloud-surface',
  'cloud-mentions',
  'cloud-monitors',
  'cloud-builds',
  'cloud-forms',
  'lead-follow-up',
] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];

/**
 * `lead-follow-up` (decision 156) is the follow-up email about a website preview, which a lead
 * gets: the person has no account, so the page shows no sign-in or email settings link for it.
 */
export function isLeadFollowUp(kind: EmailKind): boolean {
  return kind === 'lead-follow-up';
}

/** `GET` / `PUT /email/preferences`: what the token's link is about. `email` comes masked. */
export type EmailPreferences = { kind: EmailKind; subscribed: boolean; email: string };

/**
 * Why a call failed: `invalidLink` for a token the API doesn't know (or a deleted account, which
 * it answers the same), `retry` for anything that may work later (rate limit, API down).
 */
export type PreferencesProblem = 'invalidLink' | 'retry';

export function preferencesProblem(status: number): PreferencesProblem {
  // 400 too: a token that isn't even well formed is as dead as an unknown one.
  return status === 404 || status === 400 ? 'invalidLink' : 'retry';
}

/**
 * The kind a token's (unverified) payload names, `<base64url(subjectId:kind)>.<signature>`, or null
 * for anything malformed. It never throws. It only picks which message to show for a dead link:
 * the API is the one that verifies the signature.
 */
export function tokenKind(token: string): string | null {
  try {
    const payload = token.split('.')[0] ?? '';
    if (!/^[A-Za-z0-9_-]+$/.test(payload)) return null;
    const decoded = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(decoded, (char) => char.charCodeAt(0));
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const separator = text.lastIndexOf(':');
    if (separator <= 0 || separator === text.length - 1) return null;
    return text.slice(separator + 1);
  } catch {
    return null;
  }
}

/** The form's state: the preference as the API last answered it, and the last call's problem. */
export type UnsubscribeState = {
  subscribed: boolean;
  /** True once the person has changed it on this page (the page confirms the change). */
  changed: boolean;
  problem?: PreferencesProblem;
};

type SubscribedView = 'subscribed' | 'resubscribed';
type UnsubscribedView = 'unsubscribed' | 'alreadyUnsubscribed';
export type UnsubscribeView = SubscribedView | UnsubscribedView;

/** What the page says: the state as found when opening the link, or the change just made. */
export function unsubscribeView({ subscribed, changed }: UnsubscribeState): UnsubscribeView {
  if (subscribed) return changed ? 'resubscribed' : 'subscribed';
  return changed ? 'unsubscribed' : 'alreadyUnsubscribed';
}
