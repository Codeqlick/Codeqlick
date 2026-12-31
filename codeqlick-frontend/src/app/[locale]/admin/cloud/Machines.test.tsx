/**
 * Admin → Cloud → "Apps' machines": what a machine or an app reports is text written by others
 * (a compromised machine, a hostile app). It is shown as text, never as HTML or a link.
 */
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator } from 'use-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import type { CloudRunner } from '@/lib/api/cloud';

const api = vi.hoisted(() => ({ runners: vi.fn() }));
const catalogues = { en, es } as const;

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
    createTranslator({
      locale,
      messages: catalogues[locale] as never,
      namespace: namespace as never,
    }),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@/lib/env', () => ({ env: {} }));
vi.mock('@/lib/api/cloud', () => ({ adminCloudRunners: api.runners }));
vi.mock('./actions', () => {
  const action = async () => ({ status: 'idle' });
  return {
    addRunnerAction: action,
    deleteRunnerAction: action,
    replaceFingerprintAction: action,
    startTestAppAction: action,
    stopTestAppAction: action,
    untrustRunnerAction: action,
  };
});

import { Machines } from './Machines';

const PAYLOAD = '<img src=x onerror=alert(1)><a href="https://evil.example">x</a>';

function runner(over: Partial<CloudRunner> = {}): CloudRunner {
  return {
    id: 'r1',
    name: 'Server',
    machine: 'OWNER',
    address: '10.0.0.2',
    trusted: true,
    state: 'ok',
    lastSeenAt: '2026-12-30T10:00:00.000Z',
    version: '1.0.0',
    memoryFreeMb: 2048,
    diskFreeMb: null,
    error: null,
    strayInstances: 0,
    places: 7,
    instances: [],
    createdAt: '2026-12-30T09:00:00.000Z',
    ...over,
  };
}

const failed = {
  id: '11111111-2222-3333-4444-555555555555',
  testApp: true,
  state: 'failed' as const,
  restarts: 0,
  startedAt: null,
  memoryBytes: null,
  exitCode: 1,
  error: PAYLOAD,
  output: PAYLOAD,
  reportedAt: null,
};

/** Resolves the async components of a tree (React's static renderer can't wait for them). */
async function settle(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(settle));
  if (!isValidElement(node)) return node;
  const element = node as ReactElement<{ children?: ReactNode }>;
  if (typeof element.type === 'function' && element.type.constructor.name === 'AsyncFunction') {
    const resolved = await (element.type as (props: unknown) => Promise<ReactNode>)(element.props);
    return settle(resolved);
  }
  const { children } = element.props;
  return children === undefined
    ? element
    : cloneElement(element, { children: await settle(children) });
}

async function html(locale: 'en' | 'es' = 'en', done?: string, machine?: string) {
  return renderToStaticMarkup(await settle(await Machines({ locale, done, machine })));
}

beforeEach(() => api.runners.mockReset());

describe("Admin → Cloud → Apps' machines", () => {
  it('shows an empty state and the add form when there is no machine', async () => {
    api.runners.mockResolvedValue([]);
    const out = await html();
    expect(out).toContain('No machine added yet.');
    expect(out).toContain('name="fingerprint"');
    expect(out).toContain('<option value="OWNER"');
    expect(out).toContain('<option value="USERS"');
  });

  it('offers only the machines not taken, and nothing when both are', async () => {
    api.runners.mockResolvedValue([runner()]);
    const one = await html();
    expect(one).toContain('<option value="USERS"');
    expect(one).not.toContain('<option value="OWNER"');
    api.runners.mockResolvedValue([runner(), runner({ id: 'r2', machine: 'USERS' })]);
    const both = await html();
    expect(both).toContain('Both machines are already added.');
    expect(both).not.toContain('id="field-fingerprint"');
  });

  it('shows what an app and a machine report as text, in a focusable block, never as HTML', async () => {
    api.runners.mockResolvedValue([
      runner({ error: PAYLOAD, strayInstances: 2, instances: [failed] }),
    ]);
    const out = await html();
    expect(out).not.toContain('<img');
    expect(out).not.toContain('href="https://evil.example"');
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(out).toMatch(
      /<section[^>]*tabindex="0"[^>]*aria-label="Last output of the app"[^>]*><pre>/,
    );
    expect(out).toContain('2 apps that should not be there');
  });

  it('offers deleting only without apps, and stopping the test app when it is there', async () => {
    api.runners.mockResolvedValue([runner({ instances: [failed] })]);
    const withApp = await html();
    expect(withApp).toContain('To delete it, stop its apps first.');
    expect(withApp).toContain('Stop the test app');
    api.runners.mockResolvedValue([runner()]);
    const without = await html();
    expect(without).toContain('Delete the machine');
    expect(without).toContain('Start the test app');
  });

  it('shows the result of a change above the list, announced, only for known results', async () => {
    api.runners.mockResolvedValue([]);
    const out = await html('en', 'deleted', 'r1');
    expect(out).toMatch(/role="status"[^>]*>Machine deleted\./);
    expect(out.indexOf('Machine deleted.')).toBeLessThan(out.indexOf('No machine added yet.'));
    expect(await html('en', '<script>', 'r1')).not.toContain('role="status"');
    // The list disagrees (the machine is there): nothing is said.
    api.runners.mockResolvedValue([runner()]);
    expect(await html('en', 'deleted', 'r1')).not.toContain('Machine deleted.');
    expect(await html('en', 'added', 'r1')).toContain('Machine added.');
  });

  it('says the same in Spanish', async () => {
    api.runners.mockResolvedValue([runner({ instances: [failed] })]);
    const out = await html('es');
    expect(out).toContain('Parar la app de prueba');
    expect(out).toContain('Para eliminarla, para antes sus apps.');
  });
});
