import type { EditorResult } from '@/app/[locale]/portal/projects/[id]/site/editor/actions';
import type { SiteEditorView, SiteMenu } from '@/lib/api/types';

/**
 * The editor's view after the menu was linked, unlinked or looked at again: the menu's state
 * comes from the site (it does not depend on the draft), so it shows even when the draft cannot
 * be saved.
 */
export function withMenu(view: SiteEditorView, menu: SiteMenu): SiteEditorView {
  return { ...view, menu };
}

/** The view after a save: a refused save (an invalid draft, a failure) leaves it as it was. */
export function viewAfter(view: SiteEditorView, result: EditorResult): SiteEditorView {
  return result.ok ? result.view : view;
}

/**
 * Whether a save builds the draft's preview: when the structure changed, or when something
 * asked for it (`force`, set by a link or an unlink: the preview shows the menu as linked). The
 * structure the last build had is not trusted for that, because a save already in flight can
 * finish after the link and write it back.
 */
export function needsRebuild(force: boolean, structure: string, built: string | null): boolean {
  return force || structure !== built;
}
