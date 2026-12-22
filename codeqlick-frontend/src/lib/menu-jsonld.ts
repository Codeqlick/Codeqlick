/**
 * The schema.org markup of a menu's public page (architecture 4.20, 3c): a pure function of the
 * public API's answer, written by `components/seo/JsonLd`.
 */
import { WEEKDAYS, type Weekday } from './booking';
import {
  isNumberPrice,
  menuLocale,
  menuPhotoPath,
  visibleCategories,
  type MenuHours,
  type MenuItem,
  type PublicMenu,
} from './menu';

const DAY_NAMES: Record<Weekday, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

type Node = Record<string, unknown>;

/** A schema.org node without its empty fields. */
function node(type: string, fields: Node): Node {
  const filled = Object.entries(fields).filter(
    ([, value]) =>
      value !== undefined &&
      value !== null &&
      value !== '' &&
      !(Array.isArray(value) && value.length === 0),
  );
  return { '@type': type, ...Object.fromEntries(filled) };
}

/** One entry per range; closed days are left out. */
function openingHours(hours: MenuHours | null | undefined): Node[] {
  if (!hours) return [];
  return WEEKDAYS.flatMap((day) =>
    (hours[day] ?? []).map(({ start, end }) =>
      node('OpeningHoursSpecification', { dayOfWeek: DAY_NAMES[day], opens: start, closes: end }),
    ),
  );
}

/**
 * An offer's own fields: a price that is only a number (a text such as "desde 9" is left out,
 * never guessed) and whether it is sold out.
 */
function offerFields(item: MenuItem, currency: string): Node {
  const price = isNumberPrice(item.price) ? item.price!.trim().replace(',', '.') : undefined;
  return {
    ...(price ? { price, priceCurrency: currency } : {}),
    ...(item.soldOut ? { availability: 'https://schema.org/OutOfStock' } : {}),
  };
}

/**
 * Null when the page carries no markup: a menu hidden from search engines, or one shown inside a
 * website (that page is its canonical, with markup of its own). `url` is the page's canonical and
 * `origin` the host that serves the logo and the photos.
 */
export function menuJsonLd(
  menu: PublicMenu,
  { url, origin }: { url: string; origin: string },
): Node | null {
  if (!menu.indexable || menu.site) return null;
  const image = (file: string | null | undefined) => {
    const path = menuPhotoPath(menu.id, file);
    return path ? new URL(path, origin).toString() : undefined;
  };
  const thing = (type: string, item: MenuItem, more: Node = {}) =>
    node(type, {
      name: item.name,
      description: item.description,
      image: image(item.photo),
      ...more,
    });
  const categories = visibleCategories(menu.content);
  const business = {
    name: menu.businessName,
    url,
    address: menu.address,
    logo: image(menu.logo),
    openingHoursSpecification: openingHours(menu.openingHours),
  };

  if (menu.kind === 'CATALOGUE') {
    const catalogue = node('OfferCatalog', {
      name: menu.title,
      itemListElement: categories.map((category) =>
        node('OfferCatalog', {
          name: category.name,
          itemListElement: category.items.map((item) =>
            node('Offer', {
              ...offerFields(item, menu.currency),
              itemOffered: thing('Product', item),
            }),
          ),
        }),
      ),
    });
    return {
      '@context': 'https://schema.org',
      ...node('Store', { ...business, hasOfferCatalog: catalogue }),
    };
  }

  const hasMenu = node('Menu', {
    name: menu.title,
    inLanguage: menuLocale(menu.textsLanguage),
    hasMenuSection: categories.map((category) =>
      node('MenuSection', {
        name: category.name,
        hasMenuItem: category.items.map((item) => {
          const offer = offerFields(item, menu.currency);
          return thing('MenuItem', item, {
            offers: Object.keys(offer).length > 0 ? node('Offer', offer) : undefined,
          });
        }),
      }),
    ),
  });
  return { '@context': 'https://schema.org', ...node('Restaurant', { ...business, hasMenu }) };
}
