// @vitest-environment happy-dom
import { redirect } from 'next/navigation';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuLimits } from '@/lib/menu';
import { MenuEditor } from './MenuEditor';

const save = vi.hoisted(() => vi.fn());
vi.mock('../../../actions', () => ({
  saveMenuAction: save,
  checkSlugAction: vi.fn(async () => null),
}));
// The key stands for the text: the tests check which words show, not their wording.
vi.mock('next-intl', () => ({
  useTranslations: () => Object.assign((key: string) => key, { rich: (key: string) => key }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const limits: MenuLimits = { menus: 1, categories: 20, itemsPerCategory: 60, showBadge: true };
const terms = { version: '2026-11-29', ask: true, href: null };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  save.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** What a Server Action that redirects rejects with (creating a menu does it on success). */
function redirectError(): unknown {
  try {
    redirect('/es/menu/editar/m1?created=1');
  } catch (error) {
    return error;
  }
  throw new Error('redirect did not throw');
}

function fill(label: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`input[id="${label}"]`);
  if (!input) throw new Error(`no input ${label}`);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function newMenu() {
  act(() =>
    root.render(
      <MenuEditor
        locale="es"
        menu={null}
        limits={limits}
        origin="https://menu.example"
        badgeHref="https://menu.example"
        terms={terms}
      />,
    ),
  );
  fill('menu-name', 'Bar Alba');
  act(() => container.querySelector<HTMLInputElement>('#menu-terms')?.click());
}

const submit = () =>
  act(async () => {
    container.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
  });

describe('saving from the editor', () => {
  it('lets the redirect of a created menu through: no "failed" notice, the error is rethrown', async () => {
    const error = redirectError();
    save.mockRejectedValue(error);
    newMenu();
    await expect(submit()).rejects.toBe(error);
    expect(container.textContent).not.toContain('failed');
  });

  it('says it failed for any other error and keeps what was typed', async () => {
    save.mockRejectedValue(new Error('network'));
    newMenu();
    await submit();
    expect(container.textContent).toContain('failed');
    expect(container.querySelector<HTMLInputElement>('#menu-name')?.value).toBe('Bar Alba');
  });
});
