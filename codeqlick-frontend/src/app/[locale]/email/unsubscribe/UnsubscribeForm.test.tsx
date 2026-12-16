import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { UnsubscribeForm, type UnsubscribeCopy } from './UnsubscribeForm';

vi.mock('./actions', () => ({ setEmailSubscriptionAction: () => undefined }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: unknown; children: unknown }) => (
    <a href={JSON.stringify(href)}>{children as never}</a>
  ),
}));

const copy: UnsubscribeCopy = {
  subscribed: 'SUBSCRIBED',
  unsubscribed: 'UNSUBSCRIBED',
  alreadyUnsubscribed: 'ALREADY',
  resubscribed: 'RESUBSCRIBED',
  unsubscribe: 'Unsubscribe',
  unsubscribing: 'Unsubscribing',
  undo: 'Undo',
  subscribeAgain: 'Subscribe again',
  subscribing: 'Subscribing',
  account: 'Email settings',
  invalidLink: 'INVALID',
  signIn: 'Sign in',
  retry: 'RETRY',
  contact: 'CONTACT US',
};

function render(lead: boolean, state: { subscribed: boolean; problem?: 'invalidLink' | 'retry' }) {
  return renderToStaticMarkup(
    <UnsubscribeForm
      token="tok"
      initial={{ subscribed: state.subscribed, changed: false, problem: state.problem }}
      copy={copy}
      accountPath="/en/portal/account"
      settingsHref="https://account.codeqlick.com/en/notifications"
      lead={lead}
    />,
  );
}

describe('UnsubscribeForm for a lead (decision 156)', () => {
  it('has no email settings link, which an account email keeps', () => {
    expect(render(true, { subscribed: true })).not.toContain('Email settings');
    expect(render(false, { subscribed: true })).toContain('Email settings');
  });

  it('points a dead link to the contact address, with no sign-in, and an account to sign in', () => {
    const lead = render(true, { subscribed: true, problem: 'invalidLink' });
    expect(lead).toContain('CONTACT US');
    expect(lead).not.toContain('Sign in');
    expect(lead).not.toContain('<form');
    const user = render(false, { subscribed: true, problem: 'invalidLink' });
    expect(user).toContain('INVALID');
    expect(user).toContain('Sign in');
  });

  it('offers to subscribe again when already off, and a retry notice on a failure', () => {
    const off = render(true, { subscribed: false });
    expect(off).toContain('ALREADY');
    expect(off).toContain('Subscribe again');
    expect(render(true, { subscribed: true, problem: 'retry' })).toContain('RETRY');
  });
});
