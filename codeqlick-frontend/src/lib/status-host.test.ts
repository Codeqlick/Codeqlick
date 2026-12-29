import { describe, expect, it } from 'vitest';
import { accountHostFor, mainHostOf } from './account-host';
import { isStatusHost, routeStatus, statusHostFor } from './status-host';

describe('the status host (decision 151)', () => {
  it('finds it and its neighbours', () => {
    expect(isStatusHost('status.codeqlick.com')).toBe(true);
    expect(isStatusHost('Status.localhost:3000')).toBe(true);
    expect(isStatusHost('codeqlick.com')).toBe(false);
    expect(isStatusHost('statuspage.codeqlick.com')).toBe(false);
    expect(isStatusHost(null)).toBe(false);
    expect(mainHostOf('status.codeqlick.com')).toBe('codeqlick.com');
    expect(mainHostOf('status.localhost:3000')).toBe('localhost:3000');
    expect(statusHostFor('codeqlick.com')).toBe('status.codeqlick.com');
    expect(statusHostFor('www.codeqlick.com')).toBe('status.codeqlick.com');
    expect(statusHostFor('account.codeqlick.com')).toBe('status.codeqlick.com');
    expect(statusHostFor('meetings.localhost:3000')).toBe('status.localhost:3000');
    expect(accountHostFor('status.codeqlick.com')).toBe('account.codeqlick.com');
  });

  const host = 'status.codeqlick.com';

  it('serves the page at /{locale}', () => {
    expect(routeStatus('/en', host, 'https:')).toEqual({
      action: 'rewrite',
      to: '/en/status-site',
    });
    expect(routeStatus('/es/', host, 'https:')).toEqual({
      action: 'rewrite',
      to: '/es/status-site',
    });
  });

  it('leaves a path without a language to next-intl', () => {
    expect(routeStatus('/', host, 'https:')).toEqual({ action: 'pass' });
    expect(routeStatus('/blog', host, 'https:')).toEqual({ action: 'pass' });
  });

  it("sends the website's sections and the apps to the main host", () => {
    expect(routeStatus('/es/blog', host, 'https:')).toEqual({
      action: 'redirect',
      to: 'https://codeqlick.com/es/blog',
    });
    expect(routeStatus('/en/privacy', host, 'https:')).toEqual({
      action: 'redirect',
      to: 'https://codeqlick.com/en/privacy',
    });
    expect(routeStatus('/en/meetings/rooms', host, 'https:')).toEqual({
      action: 'redirect',
      to: 'https://codeqlick.com/en/meetings/rooms',
    });
    // The console's route folder is no address: a 404, not a redirect.
    expect(routeStatus('/en/cloud', 'status.localhost:3000', 'http:')).toEqual({
      action: 'notfound',
    });
  });

  it('answers 404 to anything else, the route’s own address included', () => {
    for (const path of ['/en/nope', '/en/a/b', '/es/status', '/en/status-site/x']) {
      expect(routeStatus(path, host, 'https:')).toEqual({ action: 'notfound' });
    }
    expect(routeStatus('/en/status-site', host, 'https:')).toEqual({ action: 'notfound' });
    // Next.js fetching its own route (not a navigation) is served.
    expect(routeStatus('/en/status-site', host, 'https:', false)).toEqual({ action: 'pass' });
  });
});
