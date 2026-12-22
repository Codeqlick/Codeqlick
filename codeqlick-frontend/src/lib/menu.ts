/**
 * Menu (menu.codeqlick.com, architecture 4.20): the shapes of the API and the pure helpers the
 * public page, the editor and the actions share. No `server-only`: Client Components use it too.
 */
import { intervalsToText, textToIntervals, WEEKDAYS, type Interval, type Weekday } from './booking';
import { contrast } from './contrast';

export const MENU_ALLERGENS = [
  'gluten',
  'crustaceans',
  'eggs',
  'fish',
  'peanuts',
  'soybeans',
  'milk',
  'nuts',
  'celery',
  'mustard',
  'sesame',
  'sulphites',
  'lupin',
  'molluscs',
] as const;
export type MenuAllergen = (typeof MENU_ALLERGENS)[number];

export const MENU_KINDS = ['MENU', 'CATALOGUE'] as const;
export type MenuKind = (typeof MENU_KINDS)[number];

/** The language of a menu's own texts, as the API writes it. */
export type MenuLanguage = 'EN' | 'ES';
export const MENU_LANGUAGES: readonly MenuLanguage[] = ['EN', 'ES'];

/** A translation a menu may carry besides its own texts (architecture 4.20, 2a and 3d). */
export type MenuTranslation = 'EN' | 'FR' | 'DE';
/** The language of the texts a page shows: the menu's own or a translation. */
export type MenuTextsLanguage = MenuLanguage | MenuTranslation;
/** The languages of a menu's page, as `<html lang>` and `hreflang` write them. */
export type MenuPageLang = 'es' | 'en' | 'fr' | 'de';
/** Each language by its own name, in the order the switcher and the editor list them. */
export const MENU_LANGUAGE_NAMES: Record<MenuPageLang, string> = {
  es: 'Español',
  en: 'English',
  fr: 'Français',
  de: 'Deutsch',
};

/** The keys the translations are stored under, next to the originals. */
export const TWIN_KEYS = ['en', 'fr', 'de'] as const;
export type TwinKey = (typeof TWIN_KEYS)[number];

/** The translations a menu in `language` can be written in: never its own language. */
export function twinKeys(language: MenuLanguage): TwinKey[] {
  return TWIN_KEYS.filter((key) => key !== language.toLowerCase());
}

export const MENU_CURRENCIES = ['EUR', 'GBP', 'USD', 'CHF', 'MXN', 'COP', 'ARS', 'CLP'] as const;
export type MenuCurrency = (typeof MENU_CURRENCIES)[number];

export const MENU_REPORT_REASONS = [
  'ILLEGAL',
  'PHISHING',
  'IMPERSONATION',
  'COPYRIGHT',
  'SEXUAL',
  'SPAM',
  'OTHER',
] as const;
export type MenuReportReason = (typeof MENU_REPORT_REASONS)[number];

/** The slug's rules (architecture 4.20): 3-40 characters, lowercase, digits and single dashes. */
export const MENU_SLUG_MIN = 3;
export const MENU_SLUG_MAX = 40;

/** Twins (architecture 4.20, 2a and 3d): a translation sits next to the text it translates. */
export type MenuItemTwin = { name?: string; description?: string; price?: string };
export type MenuCategoryTwin = { name?: string };
export type MenuTextsTwin = {
  title?: string;
  intro?: string;
  openingNote?: string;
  note?: string;
};
type Twins<T> = Partial<Record<TwinKey, T>>;

export type MenuItem = {
  key?: string;
  name: string;
  description?: string;
  price?: string;
  allergens?: MenuAllergen[];
  hidden?: boolean;
  soldOut?: boolean;
  /** The file name of one of this menu's photos (architecture 4.20, 3a); never a path. */
  photo?: string;
} & Twins<MenuItemTwin>;

export type MenuCategory = {
  key?: string;
  name: string;
  items: MenuItem[];
} & Twins<MenuCategoryTwin>;
/** A menu's content as stored. The public page's content never carries a twin (it is resolved). */
export type MenuContent = { categories: MenuCategory[] } & Twins<MenuTextsTwin>;

/**
 * A menu's weekly opening hours (architecture 4.20, 3c): all seven days, each with at most two
 * ranges (`[]` is closed). An `end` earlier than its `start` closes after midnight.
 */
export type MenuHours = Record<Weekday, Interval[]>;

/** `GET /menus/p/:slug`: what the public page shows (hidden items already left out). */
export type PublicMenu = {
  /** What the photos' addresses need. */
  id: string;
  slug: string;
  kind: MenuKind;
  businessName: string;
  language: MenuLanguage;
  currency: MenuCurrency;
  title: string;
  intro: string;
  address: string;
  openingNote: string;
  note: string;
  indexable: boolean;
  showBadge: boolean;
  /** Any English twin is written. */
  hasEnglish: boolean;
  /** The translations with at least one written public text (3d). */
  translations?: MenuTranslation[];
  /** The language the returned texts are in (the menu's, or a translation asked and available). */
  textsLanguage: MenuTextsLanguage;
  /** The logo's file name and the accent colour (architecture 4.20, 3b); null without one. */
  logo: string | null;
  accentColor: string | null;
  openingHours: MenuHours | null;
  /** Set while the menu is shown live inside a published website: its `canonical` goes there. */
  site: { origin: string; english: boolean } | null;
  content: MenuContent;
};

/** The texts of a menu, as the editor edits them. */
export type MenuSettings = {
  slug: string;
  kind: MenuKind;
  businessName: string;
  language: MenuLanguage;
  currency: MenuCurrency;
  title: string;
  intro: string;
  address: string;
  openingNote: string;
  note: string;
  enabled: boolean;
  indexable: boolean;
};

/**
 * A menu's logo (a file name of its own folder) and accent colour (architecture 4.20, 3b). Only
 * `PATCH` takes them, so they are not part of `MenuSettings`, which a new menu sends.
 */
export type MenuAppearance = { logo: string | null; accentColor: string | null };

export type MenuView = MenuSettings &
  MenuAppearance & {
    /** Like the logo and the colour, only `PATCH` takes them. */
    openingHours: MenuHours | null;
    id: string;
    url: string;
    suspended: boolean;
    suspendedReason: string | null;
    revision: number;
    content: MenuContent;
    /** How many items may have a photo: the menu owner's limit (architecture 4.20, 3a). */
    photoLimit: number;
    /** "Made with Codeqlick", by the owner's plan (3e): not the caller's. */
    showBadge: boolean;
    redirects: { slug: string; expiresAt: string }[];
    /** The website that shows it on `/carta` (architecture 4.20, part 2b). */
    site: MenuSite | null;
    /** The caller owns the menu (a member or the team editing a linked menu does not). */
    owned?: boolean;
    /** The terms' current version (decision 149) and whether this menu has it accepted. */
    termsVersion: string;
    termsAccepted: boolean;
    createdAt: string;
    updatedAt: string;
  };

/** The website that shows a menu: its state, for "Your website updates in a minute or two". */
export type MenuSite = {
  projectId: string;
  name: string;
  url: string;
  status: 'NONE' | 'BUILDING' | 'LIVE' | 'FAILED';
  menuEnabled: boolean;
  /** The website's page is the canonical one. */
  live: boolean;
};

export type MenuSummary = {
  id: string;
  slug: string;
  kind: MenuKind;
  businessName: string;
  enabled: boolean;
  suspended: boolean;
  /** The website that shows it on `/carta`. */
  site: { projectId: string; name: string } | null;
  updatedAt: string;
};

export type MenuLimits = {
  menus: number;
  categories: number;
  itemsPerCategory: number;
  /** Items with a photo, per menu. */
  photos: number;
  showBadge: boolean;
};

/** Menu's plan of an account (architecture 4.20, 3e). */
export type MenuPlanName = 'FREE' | 'PAID';

/** `GET /menus/plan`: the caller's plan. */
export type MenuPlanView = {
  /** It can be bought: Stripe's keys and the price are set, and the price is active. */
  available: boolean;
  plan: MenuPlanName;
  price: {
    amountCents: number;
    currency: string;
    interval: string | null;
    vatPercent: number;
  } | null;
  subscription: {
    /** Stripe's word. */
    status: string;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
  } | null;
  /** The account has a Stripe customer and Stripe is on. */
  canManage: boolean;
  limits: Record<MenuPlanName, MenuLimits>;
};

/** `GET /menus/plan/offer`: the paid plan as the landing announces it. */
export type MenuPlanOffer = Pick<MenuPlanView, 'available' | 'price' | 'limits'>;

/** The file names the API gives a menu's photos. */
export const MENU_PHOTO_FILE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.webp$/;
/** A menu's id, as it goes in its photos' addresses. */
export const MENU_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Where the website serves a menu's photo, or null when there is none (or it isn't one). */
export function menuPhotoPath(
  menuId: string | null | undefined,
  file: string | null | undefined,
): string | null {
  return menuId && file && MENU_ID.test(menuId) && MENU_PHOTO_FILE.test(file)
    ? `/menu-photo/${menuId}/${file}`
    : null;
}

/** What the accent replaces until one is chosen: the brand's fuchsia. */
export const MENU_DEFAULT_ACCENT = '#d9177e';

const ACCENT = /^#[0-9a-fA-F]{6}$/;

/**
 * The accent as it may be written into the page's CSS: `#rrggbb` in lowercase, or null for
 * anything else. Only the format: the API is the authority on the contrast.
 */
export function menuAccent(color: string | null | undefined): string | null {
  return color && ACCENT.test(color) ? color.toLowerCase() : null;
}

/** The least contrast an accent needs against white, the page's background (WCAG AA for text). */
export const MENU_ACCENT_CONTRAST = 4.5;

/** Why a colour cannot be the accent, or null when it can (the same rule as the API's). */
export function accentProblem(
  color: string,
): { kind: 'format' } | { kind: 'contrast'; ratio: number } | null {
  const ratio = contrast(color, '#ffffff');
  if (ratio === null) return { kind: 'format' };
  return ratio < MENU_ACCENT_CONTRAST ? { kind: 'contrast', ratio } : null;
}

/** How many items have a photo, hidden ones included (what the limit counts). */
export function photoCount(content: { categories: readonly MenuCategory[] }): number {
  return content.categories.reduce(
    (total, category) => total + category.items.filter((item) => item.photo).length,
    0,
  );
}

/** The page's title when the owner doesn't write one: "Menu"/"Carta", "Catalogue"/"Catálogo". */
export function defaultTitle(kind: MenuKind, language: MenuLanguage): string {
  if (kind === 'CATALOGUE') return language === 'ES' ? 'Catálogo' : 'Catalogue';
  return language === 'ES' ? 'Carta' : 'Menu';
}

/** `?lang=` of a menu's page: only exactly `fr` or `de` counts (architecture 4.20, 3d). */
export function translationParam(value: unknown): 'fr' | 'de' | null {
  return value === 'fr' || value === 'de' ? value : null;
}

/** The same from a URL's query, where a repeated `lang` counts for nothing (as on the page). */
export function translationQuery(query: URLSearchParams): 'fr' | 'de' | null {
  const values = query.getAll('lang');
  return values.length === 1 ? translationParam(values[0]) : null;
}

/**
 * The request header the proxy sets for a menu's public page in French or German: the root layout
 * only knows the URL's locale, and `<html lang>` must be the page's language.
 */
export const PAGE_LANG_HEADER = 'x-page-lang';

/** Whether a route path is a menu's public page (the report form and the plan page are not). */
export function isMenuPagePath(pathname: string): boolean {
  return /^\/(?:en|es)\/menu\/(?!(?:reportar|plan)\/?$)[^/]+\/?$/.test(pathname);
}

/** A menu's language as the website's locale (routes and `<html lang>`). */
export function menuLocale(language: MenuLanguage): 'en' | 'es' {
  return language === 'ES' ? 'es' : 'en';
}

/** The website's locale as a menu language. */
export function languageOfLocale(locale: string): MenuLanguage {
  return locale === 'es' ? 'ES' : 'EN';
}

const PRICE_ONLY = /^\d{1,9}(?:[.,]\d{1,2})?$/;

const PRICE_LOCALES: Record<MenuTextsLanguage, string> = {
  ES: 'es-ES',
  EN: 'en-GB',
  FR: 'fr-FR',
  DE: 'de-DE',
};

/**
 * A price for the page: a price that is only a number (`12`, `12.5`, `12,50`) is written for the
 * menu's language with its currency's symbol; any other text is shown exactly as typed.
 */
export function formatMenuPrice(
  price: string | undefined,
  currency: string,
  language: MenuTextsLanguage,
): string {
  const text = (price ?? '').trim();
  if (!text) return '';
  if (!PRICE_ONLY.test(text)) return text;
  const value = Number(text.replace(',', '.'));
  try {
    return new Intl.NumberFormat(PRICE_LOCALES[language], {
      style: 'currency',
      currency,
      minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    }).format(value);
  } catch {
    return text;
  }
}

/**
 * "Contains: gluten, milk": the allergen names in words, in the regulation's order, lowercased
 * except in German (they are nouns). An empty list gives an empty string: the page never claims
 * "allergen-free".
 */
export function allergenText(
  allergens: readonly string[] | undefined,
  names: Readonly<Record<MenuAllergen, string>>,
  prefix: string,
  locale: string,
): string {
  const list = MENU_ALLERGENS.filter((allergen) => allergens?.includes(allergen));
  if (list.length === 0) return '';
  const word = (name: string) => (locale === 'de' ? name : name.toLocaleLowerCase(locale));
  return `${prefix} ${list.map((allergen) => word(names[allergen])).join(', ')}`;
}

/** The categories the public page shows: hidden items and then empty categories left out. */
export function visibleCategories(content: MenuContent): MenuCategory[] {
  return content.categories
    .map((category) => ({ ...category, items: category.items.filter((item) => !item.hidden) }))
    .filter((category) => category.items.length > 0);
}

/** Letters without accents, the way the editor suggests a link from a name. */
function plain(text: string): string {
  return text.normalize('NFD').replace(/\p{M}+/gu, '');
}

/** What a link may hold, while it is typed: lowercase, spaces as dashes, nothing else. */
export function normalizeSlugInput(raw: string): string {
  return plain(raw)
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, MENU_SLUG_MAX);
}

/** The link suggested from a business name (`Café Ñam!` → `cafe-nam`). */
export function suggestSlug(name: string): string {
  return normalizeSlugInput(name).replace(/^-+|-+$/g, '');
}

export function isValidMenuSlug(slug: string): boolean {
  return (
    slug.length >= MENU_SLUG_MIN &&
    slug.length <= MENU_SLUG_MAX &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)
  );
}

/** Moves the item at `from` to `to` (a new array); out-of-range moves change nothing. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from === to || from < 0 || to < 0 || from >= next.length || to >= next.length) return next;
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved as T);
  return next;
}

/** One of the API's 422 field errors. */
export type FieldIssue = { path: string; message: string };

/**
 * The API's 422 errors by field: content paths lose their `content.` prefix, so
 * `content.categories.0.items.1.name` is `categories.0.items.1.name` (what the editor's fields
 * look up) and whatever is wrong inside a day's opening hours is that day's; other paths (`slug`, `businessName`…) are kept. The first message of a path wins.
 */
export function mapIssuePaths(issues: readonly FieldIssue[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const issue of issues) {
    const path = (issue.path || '_form')
      .replace(/^content\./, '')
      // The editor has one field per day: `openingHours.mon.0.end` is Monday's.
      .replace(/^(openingHours\.[a-z]+)\..*$/, '$1');
    if (!(path in result)) result[path] = issue.message;
  }
  return result;
}

export type IssueKind =
  | 'logoAgain'
  | 'darkerColour'
  | 'photoAgain'
  | 'photoLimit'
  | 'linkedEnglish'
  | 'englishTexts'
  | 'reserved'
  | 'links'
  | 'taken'
  | 'required'
  | 'tooLong'
  | 'invalid'
  | 'other';

/**
 * What an API error message (English) is about, so the editor can say it in the person's
 * language; `other` keeps the API's own words.
 */
export function issueKind(message: string): IssueKind {
  // Before the general rules: "At most 20 photos per menu" is not a text that is too long.
  if (/upload this logo/i.test(message)) return 'logoAgain';
  if (/darker colou?r/i.test(message)) return 'darkerColour';
  if (/upload this photo/i.test(message)) return 'photoAgain';
  if (/at most \d+ photos/i.test(message)) return 'photoLimit';
  if (/shown on a website/i.test(message)) return 'linkedEnglish';
  if (/english texts/i.test(message)) return 'englishTexts';
  if (/reserved/i.test(message)) return 'reserved';
  if (/link|https?:|www\./i.test(message)) return 'links';
  if (/taken|already (?:in use|exists)/i.test(message)) return 'taken';
  if (/too long|at most|no more than|exceed|maximum/i.test(message)) return 'tooLong';
  if (/required|at least|too short|empty|must not be blank/i.test(message)) return 'required';
  if (/invalid|lowercase|format|control char/i.test(message)) return 'invalid';
  return 'other';
}

/** The keys of the field errors that belong to the content, for "N problems below". */
export function contentIssueCount(errors: Record<string, string>): number {
  return Object.keys(errors).filter(
    (path) => path.startsWith('categories') || /^(?:en|fr|de)(?:\.|$)/.test(path),
  ).length;
}

/** A menu's address on its host: the short link the QR carries. */
export function shortLink(origin: string, slug: string): string {
  return `${origin.replace(/\/$/, '')}/${slug}`;
}

/** The words every menu page shows, already in the page's language (labels of `MenuView`). */
export type MenuLabels = {
  jump: string;
  soldOut: string;
  contains: string;
  allergenNote: string;
  madeWith: string;
  allergens: Record<MenuAllergen, string>;
  /** The opening hours' heading, the word for a closed day and the days' names. */
  hours: string;
  closed: string;
  days: Record<Weekday, string>;
};

/**
 * The page's fixed words from the `Menu` namespace (`view.*`, `allergens.*` and `days.*`): `t` is a
 * translator of that namespace, from `getTranslations` or `useTranslations`.
 */
export function buildMenuLabels(t: (key: string) => string): MenuLabels {
  return {
    jump: t('view.jump'),
    soldOut: t('view.soldOut'),
    contains: t('view.contains'),
    allergenNote: t('view.allergenNote'),
    madeWith: t('view.madeWith'),
    allergens: Object.fromEntries(
      MENU_ALLERGENS.map((allergen) => [allergen, t(`allergens.${allergen}`)]),
    ) as Record<MenuAllergen, string>,
    hours: t('view.hours'),
    closed: t('view.closed'),
    days: Object.fromEntries(WEEKDAYS.map((day) => [day, t(`days.${day}`)])) as Record<
      Weekday,
      string
    >,
  };
}

/** A price that is only a number is formatted, never translated: it has no twin. */
export function isNumberPrice(price: string | undefined): boolean {
  return PRICE_ONLY.test((price ?? '').trim());
}

/** A twin for the API: trimmed, blanks dropped; `undefined` when nothing is left. */
function cleanTwin<K extends string>(
  twin: Partial<Record<K, string>> | undefined,
  keys: readonly K[],
): Partial<Record<K, string>> | undefined {
  if (!twin) return undefined;
  const out: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const value = twin[key]?.trim();
    if (value) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

const TEXTS_TWIN_KEYS = ['title', 'intro', 'openingNote', 'note'] as const;
const CATEGORY_TWIN_KEYS = ['name'] as const;
const ITEM_TWIN_KEYS = ['name', 'description', 'price'] as const;
const UNPRICED_TWIN_KEYS = ['name', 'description'] as const;

/** The written twins of the content, a category or an item, under their keys. */
function cleanTwins<K extends string>(
  source: Twins<Partial<Record<K, string>>>,
  keys: readonly K[],
): Twins<Partial<Record<K, string>>> {
  const out: Twins<Partial<Record<K, string>>> = {};
  for (const language of TWIN_KEYS) {
    const twin = cleanTwin(source[language], keys);
    if (twin) out[language] = twin;
  }
  return out;
}

/**
 * A normalised copy of the editor's content for the API: no client ids, no empty optionals, no
 * allergens on a catalogue, and twins only where something is written (never an empty `en`, `fr`
 * or `de`). Every translation is carried, edited or not: a save must not drop one. Twins are never
 * dropped because of the language: the API says so when a menu in English still has `en`.
 */
export function contentForApi(content: MenuContent, kind: MenuKind = 'MENU'): MenuContent {
  return {
    ...cleanTwins(content, TEXTS_TWIN_KEYS),
    categories: content.categories.map((category) => {
      return {
        ...(category.key ? { key: category.key } : {}),
        name: category.name.trim(),
        ...cleanTwins(category, CATEGORY_TWIN_KEYS),
        items: category.items.map((item) => {
          const description = item.description?.trim();
          const price = item.price?.trim();
          return {
            ...(item.key ? { key: item.key } : {}),
            name: item.name.trim(),
            ...(description ? { description } : {}),
            ...(price ? { price } : {}),
            ...(kind === 'MENU' && item.allergens && item.allergens.length > 0
              ? { allergens: item.allergens }
              : {}),
            ...(item.hidden ? { hidden: true } : {}),
            ...(item.soldOut ? { soldOut: true } : {}),
            ...(item.photo ? { photo: item.photo } : {}),
            // A price that is only a number is formatted, not translated: it has no twin.
            ...cleanTwins(item, isNumberPrice(price) ? UNPRICED_TWIN_KEYS : ITEM_TWIN_KEYS),
          };
        }),
      };
    }),
  };
}

/** Whether a new menu's content has anything written (an original name or a twin). */
export function hasWrittenContent(content: MenuContent): boolean {
  return (
    content.categories.some(
      (category) => category.name || category.items.some((item) => item.name),
    ) || TWIN_KEYS.some((key) => hasTwinTexts(content, key))
  );
}

/** Any twin of one translation written in the content. */
export function hasTwinTexts(content: MenuContent, key: TwinKey): boolean {
  const clean = contentForApi(content);
  return Boolean(clean[key]) || clean.categories.some((c) => c[key] || c.items.some((i) => i[key]));
}

/**
 * The content without any English twin (the editor's explicit "Remove the English texts"). French
 * and German stay.
 */
export function withoutEnglish(content: MenuContent): MenuContent {
  const { en: _texts, categories, ...rest } = content;
  return {
    ...rest,
    categories: categories.map(({ en: _en, items, ...category }) => ({
      ...category,
      items: items.map(({ en: _itemEn, ...item }) => item),
    })),
  };
}

const present = (text: string | undefined) => (text ?? '').trim().length > 0;

type MenuTexts = Pick<MenuSettings, 'title' | 'intro' | 'openingNote' | 'note'>;

/**
 * How many translatable texts have no twin in `language` yet: the originals that are written (an
 * empty optional original is not counted) and, for prices, only those that are text ("desde 9"):
 * a price that is only a number is formatted, not translated.
 */
export function missingTwinCount(
  texts: MenuTexts,
  content: MenuContent,
  language: TwinKey,
): number {
  let missing = 0;
  for (const key of TEXTS_TWIN_KEYS) {
    if (present(texts[key]) && !present(content[language]?.[key])) missing += 1;
  }
  for (const category of content.categories) {
    if (present(category.name) && !present(category[language]?.name)) missing += 1;
    for (const item of category.items) {
      const twin = item[language];
      if (present(item.name) && !present(twin?.name)) missing += 1;
      if (present(item.description) && !present(twin?.description)) missing += 1;
      const price = item.price?.trim() ?? '';
      if (price && !isNumberPrice(price) && !present(twin?.price)) missing += 1;
    }
  }
  return missing;
}

/** The texts and content as a translated page shows them: twin over original, empty falls back. */
export function resolveTwin<T extends MenuTexts>(
  texts: T,
  content: MenuContent,
  language: TwinKey,
): { texts: T; content: { categories: MenuCategory[] } } {
  const pick = (original: string, twin: string | undefined) =>
    present(twin) ? (twin ?? '').trim() : original;
  return {
    texts: {
      ...texts,
      title: pick(texts.title, content[language]?.title),
      intro: pick(texts.intro, content[language]?.intro),
      openingNote: pick(texts.openingNote, content[language]?.openingNote),
      note: pick(texts.note, content[language]?.note),
    },
    content: {
      categories: content.categories.map(({ en, fr, de, items, ...category }) => ({
        ...category,
        name: pick(category.name, { en, fr, de }[language]?.name),
        items: items.map(({ en: itemEn, fr: itemFr, de: itemDe, ...item }) => {
          const twin = { en: itemEn, fr: itemFr, de: itemDe }[language];
          return {
            ...item,
            name: pick(item.name, twin?.name),
            ...(item.description !== undefined || present(twin?.description)
              ? { description: pick(item.description ?? '', twin?.description) }
              : {}),
            ...(item.price !== undefined || present(twin?.price)
              ? {
                  price: isNumberPrice(item.price)
                    ? item.price
                    : pick(item.price ?? '', twin?.price),
                }
              : {}),
          };
        }),
      })),
    },
  };
}

/** Which editing mode a field error (API path without `content.`) belongs to. */
export function issueMode(path: string): 'original' | TwinKey {
  return (/(?:^|\.)(en|fr|de)(?:\.|$)/.exec(path)?.[1] as TwinKey | undefined) ?? 'original';
}

/** The mode of the first field error (the API's order), so the editor opens where the fault is. */
export function modeOfErrors(errors: Record<string, string>): 'original' | TwinKey | null {
  const first = Object.keys(errors)[0];
  return first === undefined ? null : issueMode(first);
}

type MenuAddress = {
  language: MenuLanguage;
  hasEnglish?: boolean;
  translations?: MenuTranslation[];
  indexable?: boolean;
  /** Shown live inside a website: the page's canonical (architecture 4.20, 2b). */
  site?: { origin: string; english: boolean } | null;
};

/**
 * The languages a menu is published in: its own and each translation with a written text, in the
 * switcher's order; none when it has no translation.
 */
export function menuLanguages(menu: MenuAddress): MenuPageLang[] {
  // An answer cached before `translations` existed still says whether there is English.
  const translations = menu.translations ?? (menu.hasEnglish ? ['EN' as const] : []);
  const own = menu.language.toLowerCase();
  const written = new Set<string>(translations.map((language) => language.toLowerCase()));
  written.delete(own);
  if (written.size === 0) return [];
  written.add(own);
  return (Object.keys(MENU_LANGUAGE_NAMES) as MenuPageLang[]).filter((lang) => written.has(lang));
}

/** A language's address: French and German sit under `/en/`, told apart by `?lang=`. */
export function menuAddress(lang: MenuPageLang, urlOf: (locale: 'es' | 'en') => string): string {
  return lang === 'fr' || lang === 'de' ? `${urlOf('en')}?lang=${lang}` : urlOf(lang);
}

/** Every address of a menu with translations, by language; none without one. */
export function menuLanguageAddresses(
  menu: MenuAddress,
  urlOf: (locale: 'es' | 'en') => string,
): Record<string, string> | undefined {
  const languages = menuLanguages(menu);
  return languages.length > 0
    ? Object.fromEntries(languages.map((lang) => [lang, menuAddress(lang, urlOf)]))
    : undefined;
}

/**
 * Canonical and hreflang of a menu's public page in `lang` (architecture 4.20, 2a and 3d). A page
 * in a language the menu has is its own canonical and names all of them (`x-default`: the menu's
 * own); any other points to the page in the menu's language.
 */
export function menuSeoLinks(
  menu: MenuAddress,
  lang: MenuPageLang,
  urlOf: (locale: 'es' | 'en') => string,
): { canonical: string; languages?: Record<string, string> } {
  const written = menuLanguages(menu).includes(lang);
  // Shown live inside a website: its page is the canonical one, whose own hreflang covers its
  // languages. It has no French or German, so those texts are their own canonical. A menu hidden
  // from search engines names no website (`noindex`).
  if (menu.site && menu.indexable !== false) {
    if (written && (lang === 'fr' || lang === 'de')) return { canonical: menuAddress(lang, urlOf) };
    const english = lang === 'en' && menu.site.english;
    return { canonical: `${menu.site.origin}${english ? '/en/carta' : '/carta'}` };
  }
  const own = urlOf(menuLocale(menu.language));
  if (!written) return { canonical: own };
  const canonical = menuAddress(lang, urlOf);
  // A page hidden from search engines names no alternates.
  if (menu.indexable === false) return { canonical };
  return { canonical, languages: { ...menuLanguageAddresses(menu, urlOf), 'x-default': own } };
}

/**
 * Whether a save only pauses the menu (the one change is `enabled` going from on to off): that is
 * sent alone and the terms of Menu are never asked for it (decision 149). `saved` is the settings
 * as loaded or last saved, as JSON.
 */
export function isPauseOnly(saved: string, settings: MenuSettings, contentDirty: boolean): boolean {
  if (contentDirty || settings.enabled) return false;
  try {
    const before = JSON.parse(saved) as MenuSettings | null;
    return (
      before?.enabled === true &&
      JSON.stringify({ ...before, enabled: false }) === JSON.stringify(settings)
    );
  } catch {
    return false;
  }
}

/** Pressing save with nothing changed while the terms are asked and unticked saves nothing. */
export function termsBlockEmptySave(state: {
  asking: boolean;
  accepted: boolean;
  isNew: boolean;
  dirty: boolean;
}): boolean {
  return state.asking && !state.accepted && !state.isNew && !state.dirty;
}

/** The ranges a day of a menu may have. */
const MENU_DAY_RANGES = 2;

/** Each day as the editor's fields hold it: "13:00-16:00, 20:00-23:30", empty for closed. */
export type MenuHoursText = Record<Weekday, string>;

export type HoursProblem = 'format' | 'tooMany' | 'overlap';

export function hoursToText(hours: MenuHours | null | undefined): MenuHoursText {
  return Object.fromEntries(
    WEEKDAYS.map((day) => [day, intervalsToText(hours?.[day] ?? [])]),
  ) as MenuHoursText;
}

/** A range's minutes from the start of the day it opens, past 1440 when it closes after midnight. */
function span({ start, end }: Interval): [number, number] {
  const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  const from = minutes(start);
  const to = minutes(end);
  return [from, to > from ? to : to + 24 * 60];
}

function dayProblem(intervals: Interval[] | null): HoursProblem | null {
  if (intervals === null) return 'format';
  if (intervals.length > MENU_DAY_RANGES) return 'tooMany';
  const spans = intervals.map(span).sort((a, b) => a[0] - b[0]);
  return spans.some((range, i) => i > 0 && range[0] < spans[i - 1]![1]) ? 'overlap' : null;
}

/**
 * The editor's seven fields as the API takes them, and what is wrong with each day (the API's
 * rules). Seven closed days are no hours at all (null). `hours` is null while any day is wrong.
 */
export function readHours(text: MenuHoursText): {
  hours: MenuHours | null;
  problems: Partial<Record<Weekday, HoursProblem>>;
} {
  const problems: Partial<Record<Weekday, HoursProblem>> = {};
  const hours = {} as MenuHours;
  for (const day of WEEKDAYS) {
    const intervals = textToIntervals(text[day], { overnight: true });
    const problem = dayProblem(intervals);
    if (problem) problems[day] = problem;
    hours[day] = intervals ?? [];
  }
  const none = Object.keys(problems).length > 0 || WEEKDAYS.every((day) => hours[day].length === 0);
  return { hours: none ? null : hours, problems };
}

/** The same hours always written the same way (the database does not keep the days' order). */
export function canonicalHours(hours: MenuHours | null | undefined): MenuHours | null {
  return readHours(hoursToText(hours)).hours;
}

/** Consecutive days, Monday to Sunday, with the same hours share a row. */
export function groupHours(
  hours: MenuHours,
): { from: Weekday; to: Weekday; intervals: Interval[] }[] {
  const rows: { from: Weekday; to: Weekday; intervals: Interval[] }[] = [];
  for (const day of WEEKDAYS) {
    const intervals = hours[day] ?? [];
    const last = rows.at(-1);
    if (last && intervalsToText(last.intervals) === intervalsToText(intervals)) last.to = day;
    else rows.push({ from: day, to: day, intervals });
  }
  return rows;
}
