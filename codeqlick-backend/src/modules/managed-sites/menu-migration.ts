import { isDeepStrictEqual } from 'node:util';
import { parseContent, type ContentIssue, type MenuContent } from '../menus/menu-content.js';
import { menuLimits } from '../menus/menu-limits.js';
import { slugProblem, SLUG_MAX } from '../menus/menu-slug.js';
import { textProblem } from '../menus/menu-text.js';
import { siteContentSchema } from './managed-sites.schemas.js';

/** What the migration of a site's old `menu` would create, or why it can't (section 4.20). */
export type MigrationPlan =
  | {
      ok: true;
      menu: {
        businessName: string;
        title: string;
        intro: string;
        note: string;
        content: MenuContent;
      };
      /** The paths whose control characters were turned into spaces. */
      normalized: string[];
    }
  | { ok: false; issues: ContentIssue[] };

interface OldMenu {
  title: string;
  intro?: string;
  note?: string;
  categories: Array<{
    name: string;
    items: Array<{ name: string; description?: string; price?: string; allergens?: string[] }>;
  }>;
}

interface OldEnglish {
  title?: string;
  intro?: string;
  note?: string;
  categories?: Array<{
    name?: string;
    items?: Array<{ name?: string; description?: string; price?: string }>;
  }>;
}

const CONTROLS = /\p{Cc}+/gu;

/**
 * Walks the value turning every run of control characters (newlines and tabs included) into one
 * space and trimming; the paths that changed are collected. The one change the migration makes.
 */
function clean(value: unknown, path: string, changed: string[]): unknown {
  if (typeof value === 'string') {
    const text = value.replace(CONTROLS, ' ').trim();
    if (value.replace(CONTROLS, ' ') !== value) changed.push(path);
    return text;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => clean(item, `${path}.${index}`, changed));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, clean(item, `${path}.${key}`, changed)]),
    );
  }
  return value;
}

/** A `content.…` path of the app's validation, as the path in the site's content. */
function sitePath(path: string): string {
  return path
    .replace(/^content\.categories\.(\d+)\.items\.(\d+)\.en\./, 'en.menu.categories.$1.items.$2.')
    .replace(/^content\.categories\.(\d+)\.en\./, 'en.menu.categories.$1.')
    .replace(/^content\.en\./, 'en.menu.')
    .replace(/^content\./, 'menu.')
    .replace(/^content$/, 'menu');
}

/**
 * Plans the move of a site's old menu (and its English texts) into a menu of the app. Nothing is
 * truncated or rewritten: the only change is turning control characters into one space and
 * trimming. Whatever the app's stricter rules refuse (too long, a link, over 200 KB) is listed
 * with its path, and so is an unpublished draft whose menu differs from the published one (moving
 * would lose those edits).
 */
export function planMenuMigration(
  site: { content: unknown; draftContent: unknown },
  clientId: string,
): MigrationPlan {
  const published = site.content as { business?: { name?: unknown }; menu?: unknown; en?: unknown };
  const issues: ContentIssue[] = [];

  const draft = site.draftContent as { menu?: unknown; en?: { menu?: unknown } } | null;
  const english = published.en as { menu?: unknown } | undefined;
  if (
    draft &&
    (!isDeepStrictEqual(draft.menu, published.menu) ||
      !isDeepStrictEqual(draft.en?.menu, english?.menu))
  ) {
    issues.push({
      path: 'draft',
      message:
        'The unpublished draft has another menu than the published site: publish or discard the draft',
    });
  }

  const shape = siteContentSchema.shape.menu.safeParse(published.menu);
  if (!shape.success) {
    return {
      ok: false,
      issues: [
        ...issues,
        ...shape.error.issues.map((issue) => ({
          path: ['menu', ...issue.path].join('.'),
          message: issue.message,
        })),
      ],
    };
  }

  if (shape.data === undefined) {
    return { ok: false, issues: [...issues, { path: 'menu', message: 'The site has no menu' }] };
  }
  const changed: string[] = [];
  const old = clean(shape.data, 'menu', changed) as OldMenu;
  const oldEn = clean(english?.menu ?? {}, 'en.menu', changed) as OldEnglish;
  const businessName = clean(published.business?.name ?? '', 'business.name', changed) as string;

  // The texts that become columns of the menu.
  const fields: Array<[string, string]> = [
    ['business.name', businessName],
    ['menu.title', old.title],
    ['menu.intro', old.intro ?? ''],
    ['menu.note', old.note ?? ''],
  ];
  for (const [path, text] of fields) {
    const problem = textProblem(text);
    if (problem) issues.push({ path, message: problem });
  }
  if (old.title === '') {
    // Only control characters: nothing is left of it, and the app needs a title.
    issues.push({
      path: 'menu.title',
      message: 'The title is empty once control characters are removed',
    });
  }
  if (businessName === '' || businessName.length > 80) {
    issues.push({ path: 'business.name', message: 'Must have 1 to 80 characters in the menu app' });
  }

  const top = { title: oldEn.title, intro: oldEn.intro, note: oldEn.note };
  const hasTop = Object.values(top).some((text) => text !== undefined && text !== '');
  const parsed = parseContent(
    {
      ...(hasTop ? { en: top } : {}),
      categories: old.categories.map((category, c) => {
        const twin = oldEn.categories?.[c];
        return {
          name: category.name,
          ...(twin?.name ? { en: { name: twin.name } } : {}),
          items: category.items.map((item, i) => {
            const itemTwin = twin?.items?.[i];
            return {
              name: item.name,
              ...(item.description ? { description: item.description } : {}),
              ...(item.price ? { price: item.price } : {}),
              ...(item.allergens ? { allergens: item.allergens } : {}),
              ...(itemTwin && (itemTwin.name || itemTwin.description || itemTwin.price)
                ? {
                    en: {
                      ...(itemTwin.name ? { name: itemTwin.name } : {}),
                      ...(itemTwin.description ? { description: itemTwin.description } : {}),
                      ...(itemTwin.price ? { price: itemTwin.price } : {}),
                    },
                  }
                : {}),
            };
          }),
        };
      }),
    },
    { kind: 'MENU', limits: menuLimits({ id: clientId }), language: 'ES' },
  );
  if (!parsed.ok) {
    issues.push(
      ...parsed.errors.map((issue) => ({ path: sitePath(issue.path), message: issue.message })),
    );
  }
  if (issues.length > 0 || !parsed.ok) return { ok: false, issues };
  return {
    ok: true,
    menu: {
      businessName,
      title: old.title,
      intro: old.intro ?? '',
      note: old.note ?? '',
      content: parsed.content,
    },
    normalized: changed,
  };
}

/**
 * The slugs a migrated menu may take, in order: the site's own, then with `-carta`, `-carta-2`...
 * (cut to 40). The admin rule on `codeqlick` does not apply.
 */
export function slugCandidates(siteSlug: string, count = 30): string[] {
  const base = siteSlug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const cut = (suffix: string): string =>
    `${base.slice(0, SLUG_MAX - suffix.length).replace(/-+$/, '')}${suffix}`;
  const all = [
    base.slice(0, SLUG_MAX).replace(/-+$/, ''),
    cut('-carta'),
    ...Array.from({ length: count }, (_unused, i) => cut(`-carta-${i + 2}`)),
  ];
  return all.filter((slug) => slugProblem(slug, { admin: true }) === null);
}

/** Up to 2000 characters of `path: problem` lines. */
export function issueNote(issues: ContentIssue[]): string {
  const lines = issues.map((issue) => `${issue.path}: ${issue.message}`);
  let note = '';
  for (const line of lines) {
    if (note.length + line.length + 1 > 2000) break;
    note += `${note ? '\n' : ''}${line}`;
  }
  return note || lines.join('\n').slice(0, 2000);
}
