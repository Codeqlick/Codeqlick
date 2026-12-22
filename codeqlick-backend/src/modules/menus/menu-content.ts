import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import {
  ALLERGENS,
  CONTENT_MAX_BYTES,
  type MenuAllergen,
  type MenuPlanLimits,
} from './menu-limits.js';
import { textProblem } from './menu-text.js';

/** English twins (architecture 4.20, part 2a): optional, text by text. */
export interface MenuItemEnglish {
  name?: string;
  description?: string;
  price?: string;
}

export interface MenuItem {
  key: string;
  name: string;
  description?: string;
  price?: string;
  allergens?: MenuAllergen[];
  hidden?: boolean;
  soldOut?: boolean;
  /** The file name of one of this menu's photos (never a path or an address). */
  photo?: string;
  en?: MenuItemEnglish;
}

export interface MenuCategory {
  key: string;
  name: string;
  en?: { name?: string };
  items: MenuItem[];
}

export interface MenuContentEnglish {
  title?: string;
  intro?: string;
  openingNote?: string;
  note?: string;
}

export interface MenuContent {
  en?: MenuContentEnglish;
  categories: MenuCategory[];
}

export type MenuKindValue = 'MENU' | 'CATALOGUE';
export type MenuLanguageValue = 'EN' | 'ES';

export interface ContentIssue {
  path: string;
  message: string;
}

export type ContentResult =
  { ok: true; content: MenuContent } | { ok: false; errors: ContentIssue[] };

/** The name of a stored photo: a UUID plus `.webp`, nothing else. */
export const PHOTO_FILE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.webp$/;
const PHOTO_AGAIN = 'Upload this photo again';

const KEY_PATTERN = /^[a-z0-9]{8}$/;
const KEY_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** 8 random characters from `a-z0-9`. */
export function newKey(): string {
  const bytes = randomBytes(8);
  let key = '';
  for (const byte of bytes) key += KEY_ALPHABET[byte % KEY_ALPHABET.length];
  return key;
}

/** A plain text of `min`..`max` characters: trimmed, no control characters, no links. */
export function plainText(min: number, max: number) {
  return z
    .string()
    .trim()
    .min(min)
    .max(max)
    .superRefine((text, ctx) => {
      const problem = textProblem(text);
      if (problem) ctx.addIssue({ code: 'custom', message: problem });
    });
}

const keySchema = z.string().regex(KEY_PATTERN, '8 lowercase letters or digits').optional();

// Twins have the limit of their original (0 allowed: an empty twin is left out).
const contentEnglishSchema = z
  .object({
    title: plainText(0, 80).optional(),
    intro: plainText(0, 300).optional(),
    openingNote: plainText(0, 300).optional(),
    note: plainText(0, 300).optional(),
  })
  .strict();
const categoryEnglishSchema = z.object({ name: plainText(0, 60).optional() }).strict();
const itemEnglishSchema = z
  .object({
    name: plainText(0, 80).optional(),
    description: plainText(0, 200).optional(),
    price: plainText(0, 20).optional(),
  })
  .strict();

/**
 * A price that is only a number (`12`, `12.5`, `12,50`) is formatted, not translated. Keep in step
 * with PRICE_ONLY of codeqlick-frontend/src/lib/menu.ts.
 */
const PRICE_ONLY = /^\d{1,9}(?:[.,]\d{1,2})?$/;
export const numberOnly = (price: string | undefined): boolean =>
  PRICE_ONLY.test((price ?? '').trim());

/** The twin without its empty texts; undefined when nothing is left. */
function compactEnglish<T extends object>(twin: T | undefined): T | undefined {
  if (!twin) return undefined;
  const out: Record<string, string> = {};
  for (const [field, text] of Object.entries(twin)) {
    if (typeof text === 'string' && text) out[field] = text;
  }
  return Object.keys(out).length > 0 ? (out as T) : undefined;
}

function contentSchema(kind: MenuKindValue, limits: MenuPlanLimits) {
  const item = z
    .object({
      key: keySchema,
      name: plainText(1, 80),
      description: plainText(0, 200).optional(),
      price: plainText(0, 20).optional(),
      allergens: z.array(z.enum(ALLERGENS)).max(ALLERGENS.length).optional(),
      hidden: z.boolean().optional(),
      soldOut: z.boolean().optional(),
      // Whether the file is in the menu's folder is checked by the service (`photoIssues`).
      photo: z
        .string()
        .refine((file) => file === '' || PHOTO_FILE.test(file), PHOTO_AGAIN)
        .optional(),
      en: itemEnglishSchema.optional(),
    })
    .strict()
    .superRefine((value, ctx) => {
      if (kind === 'CATALOGUE' && value.allergens && value.allergens.length > 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['allergens'],
          message: 'A catalogue has no allergens',
        });
      }
    });
  const category = z
    .object({
      key: keySchema,
      name: plainText(1, 60),
      en: categoryEnglishSchema.optional(),
      items: z.array(item).max(limits.itemsPerCategory),
    })
    .strict();
  return z
    .object({
      en: contentEnglishSchema.optional(),
      categories: z.array(category).min(1).max(limits.categories),
    })
    .strict();
}

/** Allergens without repeats, in the order the page shows them. */
export function normalizeAllergens(allergens: readonly MenuAllergen[]): MenuAllergen[] {
  const set = new Set(allergens);
  return ALLERGENS.filter((allergen) => set.has(allergen));
}

/**
 * Validates a menu's whole content: 1-20 categories of 0-60 items, plain texts, allergens from the
 * EU's 14 (a catalogue has none), unique keys (missing ones are generated) and at most 200 KB.
 * Returns the content normalised (empty optional fields and false flags left out).
 */
export function parseContent(
  input: unknown,
  options: { kind: MenuKindValue; limits: MenuPlanLimits; language: MenuLanguageValue },
): ContentResult {
  const parsed = contentSchema(options.kind, options.limits).safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => ({
        path: ['content', ...issue.path].join('.'),
        message: issue.message,
      })),
    };
  }
  const errors: ContentIssue[] = [];
  if (options.language === 'EN') {
    // A menu in English has no twins: an `en` anywhere is refused, even an empty one.
    const refuse = (path: string) =>
      errors.push({ path, message: 'A menu in English has no English texts' });
    if (parsed.data.en !== undefined) refuse('content.en');
    parsed.data.categories.forEach((category, c) => {
      if (category.en !== undefined) refuse(`content.categories.${c}.en`);
      category.items.forEach((item, i) => {
        if (item.en !== undefined) refuse(`content.categories.${c}.items.${i}.en`);
      });
    });
  }
  const used = new Set<string>();
  // Keys the client sent are claimed first, so a generated one can never collide with them.
  for (const category of parsed.data.categories) {
    if (category.key) used.add(category.key);
    for (const item of category.items) if (item.key) used.add(item.key);
  }
  const seen = new Set<string>();
  const claim = (key: string | undefined, path: string): string => {
    if (key !== undefined) {
      if (seen.has(key)) errors.push({ path, message: 'Each key must be unique in the menu' });
      seen.add(key);
      return key;
    }
    let fresh = newKey();
    while (used.has(fresh)) fresh = newKey();
    used.add(fresh);
    return fresh;
  };
  const topEnglish = compactEnglish(parsed.data.en);
  const content: MenuContent = {
    ...(topEnglish ? { en: topEnglish } : {}),
    categories: parsed.data.categories.map((category, c) => ({
      key: claim(category.key, `content.categories.${c}.key`),
      name: category.name,
      ...(compactEnglish(category.en) ? { en: compactEnglish(category.en) } : {}),
      items: category.items.map((item, i) => {
        const out: MenuItem = {
          key: claim(item.key, `content.categories.${c}.items.${i}.key`),
          name: item.name,
        };
        if (item.description) out.description = item.description;
        if (item.price) out.price = item.price;
        const allergens = normalizeAllergens(item.allergens ?? []);
        if (allergens.length > 0) out.allergens = allergens;
        if (item.hidden) out.hidden = true;
        if (item.soldOut) out.soldOut = true;
        if (item.photo) out.photo = item.photo;
        const twin = compactEnglish(item.en);
        // A number-only price is formatted, not translated: its twin is not stored.
        if (twin && numberOnly(out.price)) delete twin.price;
        const kept = compactEnglish(twin);
        if (kept) out.en = kept;
        return out;
      }),
    })),
  };
  if (errors.length > 0) return { ok: false, errors };
  if (Buffer.byteLength(JSON.stringify(content), 'utf8') > CONTENT_MAX_BYTES) {
    return {
      ok: false,
      errors: [{ path: 'content', message: `The content is over ${CONTENT_MAX_BYTES / 1024} KB` }],
    };
  }
  return { ok: true, content };
}

/** The photo files the content refers to, each once (hidden items included). */
export function contentPhotos(content: MenuContent): string[] {
  const files = content.categories.flatMap((category) =>
    category.items.flatMap((item) => (item.photo ? [item.photo] : [])),
  );
  return [...new Set(files)];
}

/** The files of the menu's folder a stored menu refers to: its items' photos and its logo. */
export function menuImages(menu: { content: unknown; logo: string | null }): string[] {
  const photos = contentPhotos(readContent(menu.content));
  return menu.logo ? [...new Set([...photos, menu.logo])] : photos;
}

/**
 * The checks of a content's photos that need the menu (architecture 4.20, 3a): every file is one
 * of **this** menu's (`stored`, its folder), so a name from another menu is refused like any other
 * missing one, and at most `max` items have a photo, hidden ones included.
 */
export function photoIssues(
  content: MenuContent,
  stored: ReadonlySet<string>,
  max: number,
): ContentIssue[] {
  const errors: ContentIssue[] = [];
  let used = 0;
  content.categories.forEach((category, c) =>
    category.items.forEach((item, i) => {
      if (!item.photo) return;
      used += 1;
      if (!stored.has(item.photo)) {
        errors.push({ path: `content.categories.${c}.items.${i}.photo`, message: PHOTO_AGAIN });
      }
    }),
  );
  if (used > max) errors.push({ path: 'content', message: `At most ${max} photos per menu` });
  return errors;
}

/** The content as stored; an empty one when what is stored isn't the expected shape. */
export function readContent(value: unknown): MenuContent {
  if (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as { categories?: unknown }).categories)
  ) {
    return value as MenuContent;
  }
  return { categories: [] };
}

/** A new menu's content when none is given: one empty category. */
export function defaultContent(kind: MenuKindValue, language: MenuLanguageValue): MenuContent {
  const names = {
    MENU: { ES: 'Carta', EN: 'Menu' },
    CATALOGUE: { ES: 'Catálogo', EN: 'Catalogue' },
  } as const;
  return { categories: [{ key: newKey(), name: names[kind][language], items: [] }] };
}

/**
 * What the public page gets: hidden items (with their twins) and the categories left empty by that
 * are dropped. The visible twins stay, for `resolveEnglish` or `withoutEnglish` to take out.
 */
export function publicContent(content: MenuContent, kind: MenuKindValue): MenuContent {
  const categories = content.categories
    .map((category) => ({
      key: category.key,
      name: category.name,
      ...(category.en ? { en: category.en } : {}),
      items: category.items
        .filter((item) => !item.hidden)
        .map(({ hidden: _hidden, allergens, ...item }) => ({
          ...item,
          ...(kind === 'MENU' && allergens && allergens.length > 0 ? { allergens } : {}),
        })),
    }))
    .filter((category) => category.items.length > 0);
  return { ...(content.en ? { en: content.en } : {}), categories };
}

function written(twin: object | undefined): boolean {
  return (
    !!twin && Object.values(twin).some((text) => typeof text === 'string' && text.trim() !== '')
  );
}

/**
 * Whether there is English text to show, counted on the public content: a twin of a hidden item
 * (or of a category left empty by hiding) does not count. The sitemap's SQL
 * (`MenusRepository.sitemap`) applies the same rule. A twin price on a number-only price is
 * ignored here; the SQL does not test it because normalization never stores one.
 */
export function hasEnglish(visible: MenuContent): boolean {
  return (
    written(visible.en) ||
    visible.categories.some(
      (category) =>
        written(category.en) ||
        category.items.some((item) =>
          written(numberOnly(item.price) ? { ...item.en, price: undefined } : item.en),
        ),
    )
  );
}

const pick = (twin: string | undefined, original: string): string =>
  twin !== undefined && twin.trim() !== '' ? twin : original;

/** The public content with every twin removed: the originals are what is shown. */
export function withoutEnglish(content: MenuContent): MenuContent {
  return {
    categories: content.categories.map(({ en: _en, items, ...category }) => ({
      ...category,
      items: items.map(({ en: _itemEn, ...item }) => item),
    })),
  };
}

/** The public content in English: twin over original, empty falls back; no twin is left in it. */
export function resolveEnglish(content: MenuContent): MenuContent {
  return {
    categories: content.categories.map(({ en, items, ...category }) => ({
      ...category,
      name: pick(en?.name, category.name),
      items: items.map(({ en: twin, ...item }) => {
        const out: MenuItem = { ...item, name: pick(twin?.name, item.name) };
        const description = pick(twin?.description, item.description ?? '');
        if (description) out.description = description;
        const price = numberOnly(item.price)
          ? (item.price ?? '')
          : pick(twin?.price, item.price ?? '');
        if (price) out.price = price;
        return out;
      }),
    })),
  };
}

/** A catalogue has no allergens: used when a menu is turned into one. */
export function withoutAllergens(content: MenuContent): MenuContent {
  return {
    ...content,
    categories: content.categories.map((category) => ({
      ...category,
      items: category.items.map(({ allergens: _allergens, ...item }) => item),
    })),
  };
}

/** The content with the item's availability changed; null when no item has that key. */
export function withItemFlags(
  content: MenuContent,
  key: string,
  flags: { hidden?: boolean; soldOut?: boolean },
): MenuContent | null {
  let found = false;
  const categories = content.categories.map((category) => ({
    ...category,
    items: category.items.map((item) => {
      if (item.key !== key) return item;
      found = true;
      const next: MenuItem = { ...item };
      for (const flag of ['hidden', 'soldOut'] as const) {
        const value = flags[flag];
        if (value === undefined) continue;
        if (value) next[flag] = true;
        else delete next[flag];
      }
      return next;
    }),
  }));
  return found ? { ...content, categories } : null;
}

/**
 * A price for a page: a price that is only a number (`12`, `12.5`, `12,50`) is written for the
 * language with the currency's symbol; any other text is shown exactly as typed. The same rule
 * (and test vectors) as `formatMenuPrice` of codeqlick-frontend/src/lib/menu.ts.
 */
export function formatMenuPrice(
  price: string | undefined,
  currency: string,
  language: MenuLanguageValue,
): string {
  const text = (price ?? '').trim();
  if (!text) return '';
  if (!numberOnly(text)) return text;
  const value = Number(text.replace(',', '.'));
  try {
    return new Intl.NumberFormat(language === 'ES' ? 'es-ES' : 'en-GB', {
      style: 'currency',
      currency,
      minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    }).format(value);
  } catch {
    return text;
  }
}

/** Whether the content has an item that is not hidden (a menu without one is not shown). */
export function hasVisibleItem(content: MenuContent): boolean {
  return content.categories.some((category) => category.items.some((item) => !item.hidden));
}
