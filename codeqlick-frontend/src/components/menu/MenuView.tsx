import type { CSSProperties, ReactNode } from 'react';
import { intervalsToText } from '@/lib/booking';
import {
  allergenText,
  formatMenuPrice,
  groupHours,
  MENU_LANGUAGE_NAMES,
  menuAccent,
  menuLocale,
  menuPhotoPath,
  visibleCategories,
  type MenuCategory,
  type MenuCurrency,
  type MenuHours,
  type MenuKind,
  type MenuLabels,
  type MenuLanguage,
  type MenuPageLang,
  type MenuTextsLanguage,
} from '@/lib/menu';
import styles from './MenuView.module.css';

export type MenuViewData = {
  /** The menu's id, for its photos' addresses (none for a menu not created yet). */
  id?: string;
  kind: MenuKind;
  businessName: string;
  language: MenuLanguage;
  /** The language of the texts shown (a translation when one is on); default `language`. */
  textsLanguage?: MenuTextsLanguage;
  currency: MenuCurrency;
  title: string;
  intro: string;
  address: string;
  openingNote: string;
  note: string;
  showBadge: boolean;
  /** The logo's file name and the accent colour (architecture 4.20, 3b). */
  logo?: string | null;
  accentColor?: string | null;
  /** The weekly hours (3c); the opening note is shown after them. */
  openingHours?: MenuHours | null;
  content: { categories: MenuCategory[] };
};

type MenuViewProps = {
  menu: MenuViewData;
  labels: MenuLabels;
  /**
   * The language of the page's own words (the URL's locale, or French or German): `lang` is set
   * where it differs.
   */
  uiLocale: string;
  /** The language switcher of the public page (3d): its accessible name and one link each. */
  languages?: { label: string; links: { lang: MenuPageLang; href: string; current: boolean }[] };
  /** Where "Made with Codeqlick" goes. */
  badgeHref: string;
  /** The editor's preview: one heading level lower (the editor has its own H1) and no id clashes. */
  preview?: boolean;
  /** What the page adds below (the report link). */
  footer?: ReactNode;
};

/**
 * A menu page's content (architecture 4.20): the public page and the editor's preview render
 * this same component, so what the owner sees is what the page shows. Pure: no hooks, no client
 * code. An item's photo is a plain `<img>` inside a link to the photo itself (no `next/image`,
 * no JavaScript). Hidden items and empty categories are left out here too. The accent colour
 * reaches the CSS only as a checked `#rrggbb` in `--menu-accent`; without one the defaults apply.
 */
export function MenuView({
  menu,
  labels,
  uiLocale,
  languages,
  badgeHref,
  preview,
  footer,
}: MenuViewProps) {
  const textsLanguage = menu.textsLanguage ?? menu.language;
  const lang = textsLanguage.toLowerCase();
  // The business name and the address are not translated: in their own language when the texts differ.
  const own = menuLocale(menu.language);
  const ownLang = own === lang ? undefined : own;
  const ui = uiLocale === lang ? undefined : uiLocale;
  const categories = visibleCategories(menu.content);
  const prefix = preview ? 'preview-' : '';
  const Top = preview ? 'h2' : 'h1';
  const Section = preview ? 'h3' : 'h2';
  const isMenu = menu.kind === 'MENU';
  const logo = menuPhotoPath(menu.id, menu.logo);
  const accent = menuAccent(menu.accentColor);

  return (
    <article
      className={styles.menu}
      lang={lang}
      data-accent={accent ? '' : undefined}
      style={accent ? ({ '--menu-accent': accent } as CSSProperties) : undefined}
    >
      <header className={styles.header}>
        {/* Plain links: a full load, so `<html lang>` follows. */}
        {languages && languages.links.length > 0 ? (
          <nav aria-label={languages.label} lang={ui} className={styles.languages}>
            <ul>
              {languages.links.map((link) => (
                <li key={link.lang}>
                  <a
                    href={link.href}
                    lang={link.lang}
                    hrefLang={link.lang}
                    aria-current={link.current ? 'page' : undefined}
                  >
                    {MENU_LANGUAGE_NAMES[link.lang]}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}
        {logo ? (
          // No alt text: the business name is written right under it.
          // oxlint-disable-next-line nextjs/no-img-element
          <img src={logo} alt="" width={240} height={96} decoding="async" className={styles.logo} />
        ) : null}
        <Top className={styles.business} lang={ownLang}>
          {menu.businessName}
        </Top>
        <p className={styles.title}>{menu.title}</p>
        {menu.intro ? <p className={styles.intro}>{menu.intro}</p> : null}
        {menu.address || menu.openingHours || menu.openingNote ? (
          <ul className={styles.facts}>
            {menu.address ? (
              <li>
                <a
                  href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(menu.address)}`}
                  rel="noopener"
                  lang={ownLang}
                >
                  {menu.address}
                </a>
              </li>
            ) : null}
            {menu.openingHours ? (
              <li className={styles.hours} lang={ui}>
                <p>{labels.hours}</p>
                <dl>
                  {groupHours(menu.openingHours).map(({ from, to, intervals }) => (
                    <div key={from}>
                      <dt>
                        {from === to
                          ? labels.days[from]
                          : `${labels.days[from]}-${labels.days[to]}`}
                      </dt>
                      <dd>{intervals.length ? intervalsToText(intervals) : labels.closed}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ) : null}
            {menu.openingNote ? <li>{menu.openingNote}</li> : null}
          </ul>
        ) : null}
      </header>

      {categories.length > 1 ? (
        <nav aria-label={labels.jump} lang={ui} className={styles.jump}>
          <ul>
            {categories.map((category, index) => (
              <li key={category.key ?? index}>
                <a href={`#${prefix}c${index}`} lang={lang}>
                  {category.name}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}

      {categories.map((category, index) => (
        <section
          key={category.key ?? index}
          className={styles.category}
          aria-labelledby={`${prefix}c${index}`}
        >
          <Section id={`${prefix}c${index}`} className={styles.categoryName}>
            {category.name}
          </Section>
          <ul className={styles.items}>
            {category.items.map((item, position) => {
              const contains = isMenu
                ? allergenText(item.allergens, labels.allergens, labels.contains, ui ?? lang)
                : '';
              const price = formatMenuPrice(item.price, menu.currency, textsLanguage);
              const photo = menuPhotoPath(menu.id, item.photo);
              const texts = (
                <>
                  <div className={styles.itemHead}>
                    <span className={styles.itemName}>
                      {item.name}
                      {item.soldOut ? (
                        <span className={styles.soldOut} lang={ui}>
                          {' '}
                          {labels.soldOut}
                        </span>
                      ) : null}
                    </span>
                    {price ? <span className={styles.price}>{price}</span> : null}
                  </div>
                  {item.description ? (
                    <p className={styles.description}>{item.description}</p>
                  ) : null}
                  {contains ? (
                    <p className={styles.contains} lang={ui}>
                      {contains}
                    </p>
                  ) : null}
                </>
              );
              return (
                <li
                  key={item.key ?? position}
                  className={styles.item}
                  data-sold-out={item.soldOut ? '' : undefined}
                  data-photo={photo ? '' : undefined}
                >
                  {photo ? (
                    <>
                      {/* In the editor's preview a new tab: the unsaved changes stay. */}
                      <a
                        href={photo}
                        className={styles.photo}
                        {...(preview ? { target: '_blank', rel: 'noopener' } : {})}
                      >
                        {/* oxlint-disable-next-line nextjs/no-img-element */}
                        <img
                          src={photo}
                          alt={item.name}
                          width={88}
                          height={88}
                          loading="lazy"
                          decoding="async"
                        />
                      </a>
                      <div className={styles.itemBody}>{texts}</div>
                    </>
                  ) : (
                    texts
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {menu.note ? <p className={styles.note}>{menu.note}</p> : null}
      {isMenu ? (
        <p className={styles.allergenNote} lang={ui}>
          {labels.allergenNote}
        </p>
      ) : null}
      {menu.showBadge ? (
        <p className={styles.badge} lang={ui}>
          <a href={badgeHref} rel="noopener">
            {labels.madeWith}
          </a>
        </p>
      ) : null}
      {footer}
    </article>
  );
}
