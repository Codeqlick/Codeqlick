import type { Menu } from '../../generated/prisma/client.js';
import {
  formatMenuPrice,
  hasEnglish,
  numberOnly,
  PHOTO_FILE,
  publicContent,
  readContent,
} from '../menus/menu-content.js';
import { menuShown } from '../menus/menu-link.js';

/**
 * The menu a build gets (architecture 4.20, part 2b): the template's `Menu` with its additive
 * fields only. Prices are already formatted; hidden items never get here.
 */
export interface BuildMenu {
  title: string;
  intro?: string;
  note?: string;
  kind: 'MENU' | 'CATALOGUE';
  managed: true;
  categories: Array<{
    name: string;
    items: Array<{
      name: string;
      description?: string;
      price?: string;
      allergens?: string[];
      soldOut?: true;
      /** `menu-photos/<menuId>/<file>`: the builder copies it into the website. */
      photo?: { file: string; alt: string };
    }>;
  }>;
}

/** The English texts, by list position like the site's own `en.menu`; empty falls back. */
export interface BuildMenuEnglish {
  title?: string;
  intro?: string;
  note?: string;
  categories: Array<{
    name?: string;
    items: Array<{ name?: string; description?: string; price?: string }>;
  }>;
}

const filled = (text: string | undefined): string | undefined =>
  text !== undefined && text.trim() !== '' ? text : undefined;

/** Only the fields that have a value. */
function compact<T extends Record<string, unknown>>(fields: T): T {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T;
}

/**
 * The menu as the builder gets it, or null when the site must leave it out (the menu is paused or
 * suspended, or has no visible item). The same `publicContent` filter as the public API: hidden
 * items are gone, the categories left empty are dropped, a catalogue has no allergens. The English
 * version (`en`) is built from the twins after that filter, so list positions line up, and only
 * when asked for and when a twin is written. `businessName`, `address` and `openingNote` are not
 * sent: the site shows its own.
 */
export function buildMenu(
  menu: Menu,
  withEnglish: boolean,
): { menu: BuildMenu; en?: BuildMenuEnglish } | null {
  if (!menuShown(menu)) return null;
  const visible = publicContent(readContent(menu.content), menu.kind);
  const built: BuildMenu = {
    title: menu.title,
    ...(menu.intro ? { intro: menu.intro } : {}),
    ...(menu.note ? { note: menu.note } : {}),
    kind: menu.kind,
    managed: true,
    categories: visible.categories.map((category) => ({
      name: category.name,
      items: category.items.map((item) => {
        const price = formatMenuPrice(item.price, menu.currency, menu.language);
        return {
          name: item.name,
          ...(item.description ? { description: item.description } : {}),
          ...(price ? { price } : {}),
          ...(item.allergens && item.allergens.length > 0 ? { allergens: item.allergens } : {}),
          ...(item.soldOut ? { soldOut: true as const } : {}),
          ...(item.photo && PHOTO_FILE.test(item.photo)
            ? { photo: { file: `menu-photos/${menu.id}/${item.photo}`, alt: item.name } }
            : {}),
        };
      }),
    })),
  };
  if (!withEnglish || menu.language !== 'ES' || !hasEnglish(visible)) return { menu: built };

  const top = visible.en ?? {};
  const english: BuildMenuEnglish = {
    ...compact({
      title: filled(top.title),
      intro: filled(top.intro),
      note: filled(top.note),
    }),
    categories: visible.categories.map((category) => ({
      ...compact({ name: filled(category.en?.name) }),
      items: category.items.map((item) => {
        // A price that is only a number is formatted for English, not translated.
        const price = numberOnly(item.price)
          ? formatMenuPrice(item.price, menu.currency, 'EN')
          : filled(item.en?.price);
        const spanish = formatMenuPrice(item.price, menu.currency, 'ES');
        return compact({
          name: filled(item.en?.name),
          description: filled(item.en?.description),
          price: price && price !== spanish ? price : undefined,
        });
      }),
    })),
  };
  // A text written only in English must show on /en/carta as it does on the app's page. The
  // template reads English texts only where the Spanish content has the key, so the Spanish key
  // is sent empty (it renders nothing in Spanish: the template tests for a non-empty text).
  if (english.intro && built.intro === undefined) built.intro = '';
  if (english.note && built.note === undefined) built.note = '';
  built.categories.forEach((category, c) =>
    category.items.forEach((item, i) => {
      const twin = english.categories[c]?.items[i];
      if (twin?.description && item.description === undefined) item.description = '';
      if (twin?.price && item.price === undefined) item.price = '';
    }),
  );
  return { menu: built, en: english };
}
