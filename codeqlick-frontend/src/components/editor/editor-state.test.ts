import { describe, expect, it } from 'vitest';
import type { SiteEditorView, SiteMenu } from '@/lib/api/types';
import { needsRebuild, viewAfter, withMenu } from './editor-state';

const none: SiteMenu = {
  enabled: true,
  published: false,
  legacy: false,
  updating: false,
  failed: false,
  visible: true,
  link: null,
  available: [],
};
const linked: SiteMenu = {
  ...none,
  updating: true,
  link: {
    id: 'm1',
    slug: 'bar',
    businessName: 'Bar',
    enabled: true,
    suspended: false,
    hasEnglish: false,
    updatedAt: '2026-11-29T10:00:00.000Z',
  },
};
const view = { content: {}, menu: none } as unknown as SiteEditorView;

describe('the editor view when the menu is linked and the draft cannot be saved', () => {
  it('keeps the new menu state when the save that follows is refused as invalid', () => {
    const shown = withMenu(view, linked);
    expect(shown.menu.link?.id).toBe('m1');
    const refused = {
      ok: false as const,
      errors: { 'hero.title': 'Required' },
      message: 'invalid' as const,
    };
    const failed = { ok: false as const, errors: {}, message: 'failed' as const };
    expect(viewAfter(shown, refused)).toBe(shown);
    expect(viewAfter(shown, failed).menu.link?.id).toBe('m1');
  });

  it('takes the saved view (with its own menu state) when the save works', () => {
    const saved = {
      content: {},
      menu: { ...linked, updating: false },
    } as unknown as SiteEditorView;
    expect(viewAfter(withMenu(view, linked), { ok: true, view: saved })).toBe(saved);
  });
});

describe('when a save builds the preview', () => {
  it('builds when the structure changed or the link asked for it', () => {
    expect(needsRebuild(false, 'a', 'a')).toBe(false);
    expect(needsRebuild(false, 'a', 'b')).toBe(true);
    expect(needsRebuild(false, 'a', null)).toBe(true);
    // A save already in flight may have written its structure back: the flag still decides.
    expect(needsRebuild(true, 'a', 'a')).toBe(true);
  });
});
