// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmailSwitches } from './EmailSwitches';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const switches = [
  { kind: 'cloudForms', label: 'Form submissions', hint: 'Forms hint', checked: true },
  { kind: 'cloudBuilds', label: 'Build emails', hint: 'Builds hint', checked: false },
];

const box = (label: string) =>
  container.querySelector<HTMLInputElement>(`input[id$="${label}"]`) as HTMLInputElement;

function show(
  save: (kind: string, enabled: boolean) => Promise<{ ok: true } | { ok: false; message: string }>,
) {
  act(() => root.render(<EmailSwitches switches={switches} save={save} failed="Failed" />));
}

describe('EmailSwitches', () => {
  it('shows each switch labelled, with its hint and saved state', () => {
    show(async () => ({ ok: true }));
    expect(container.querySelector('label[for="field-cloudForms"]')?.textContent).toBe(
      'Form submissions',
    );
    expect(container.textContent).toContain('Builds hint');
    expect(box('cloudForms').checked).toBe(true);
    expect(box('cloudBuilds').checked).toBe(false);
  });

  it('saves at once, only the switch that changed', async () => {
    const save = vi.fn(async () => ({ ok: true }) as const);
    show(save);
    await act(async () => box('cloudForms').click());
    expect(save).toHaveBeenCalledWith('cloudForms', false);
    expect(box('cloudForms').checked).toBe(false);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('puts the switch back and says so when saving fails', async () => {
    show(async () => ({ ok: false, message: 'Could not save' }));
    await act(async () => box('cloudBuilds').click());
    expect(box('cloudBuilds').checked).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Could not save');
  });

  it('also reverts when the call itself throws', async () => {
    show(async () => {
      throw new Error('network');
    });
    await act(async () => box('cloudForms').click());
    expect(box('cloudForms').checked).toBe(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Failed');
  });

  it('disables each switch only while its own save is pending', async () => {
    const pending: Array<() => void> = [];
    const save = vi.fn(
      () =>
        new Promise<{ ok: true }>((resolve) => {
          pending.push(() => resolve({ ok: true }));
        }),
    );
    show(save);
    await act(async () => box('cloudForms').click());
    await act(async () => box('cloudBuilds').click());
    expect(box('cloudForms').disabled).toBe(true);
    expect(box('cloudBuilds').disabled).toBe(true);
    await act(async () => pending[1]!());
    expect(box('cloudBuilds').disabled).toBe(false);
    expect(box('cloudForms').disabled).toBe(true);
    await act(async () => pending[0]!());
    expect(box('cloudForms').disabled).toBe(false);
  });
});
