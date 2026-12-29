import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrast } from '@/lib/contrast';

/**
 * The browser tests run without the public offer, so they never see the line above Menu's plan
 * table. Its link sits on the app's grey, where the plain fuchsia is just under WCAG AA.
 */
const css = readFileSync(join(import.meta.dirname, 'menu.module.css'), 'utf8');
const tokens = readFileSync(join(import.meta.dirname, '../../../../styles/tokens.css'), 'utf8');

function token(name: string): string {
  const value = new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(tokens)?.[1];
  if (!value) throw new Error(`No ${name} in tokens.css`);
  return value;
}

describe('the link next to Menu’s plans', () => {
  it('reads well on the app’s grey background', () => {
    const color = /\.offer a \{[^}]*?color: var\((--[a-z-]+)\)/.exec(css)?.[1];
    const ratio = contrast(token(color ?? '--color-fuchsia'), token('--color-surface-app'));
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });
});
