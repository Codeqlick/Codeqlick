/**
 * Everything a site shows comes from `site/site.ts` (or `examples/<name>/site.ts` with
 * `SITE_DIR=examples/<name>`): one object of this type. Images are file names in the same
 * folder's `images/`.
 */

export interface SiteImage {
  /** File in `images/`, e.g. `hero.jpg`. */
  file: string;
  /** Describes the photo for screen readers and search engines. */
  alt: string;
}

export interface Link {
  label: string;
  href: string;
}

export type HeadingFont = 'fraunces' | 'playfair' | 'outfit' | 'inter';
export type BodyFont = 'inter' | 'outfit';

/** The sections between the hero and the contact, which a site may reorder. */
export type SectionKey = 'services' | 'about' | 'gallery' | 'testimonials';

/** The 14 allergens restaurants must declare in the EU (Regulation 1169/2011, annex II). */
export type Allergen =
  | 'gluten'
  | 'crustaceans'
  | 'eggs'
  | 'fish'
  | 'peanuts'
  | 'soybeans'
  | 'milk'
  | 'nuts'
  | 'celery'
  | 'mustard'
  | 'sesame'
  | 'sulphites'
  | 'lupin'
  | 'molluscs';

/** A menu or catalogue, published on its own page `/carta` (a QR on the table leads there). */
export interface Menu {
  /** `CATALOGUE` lists products: no allergens and no allergy note. Absent: a menu. */
  kind?: 'MENU' | 'CATALOGUE';
  /** Kept in the Codeqlick Menu app (architecture 4.20): the site editor does not edit it. */
  managed?: boolean;
  title: string;
  intro?: string;
  categories: Array<{
    name: string;
    items: Array<{
      name: string;
      description?: string;
      price?: string;
      allergens?: Allergen[];
      /** Shown dimmed with the tag "Agotado" / "Sold out". */
      soldOut?: boolean;
      /** A square thumbnail beside the texts, linking to the whole photo. */
      photo?: SiteImage;
    }>;
  }>;
  /** Closing line, e.g. "IVA incluido. Pan y aperitivo, 2 €". */
  note?: string;
}

/** A published news item or offer (`/noticias/<slug>`). The body is the Markdown subset. */
export interface NewsPost {
  /** Address of the post: `/noticias/<slug>`. Never only digits (those are list pages). */
  slug: string;
  title: string;
  /** For the lists, Google and social previews. */
  summary: string;
  /** Plain text in the Markdown subset of `lib/markdown.ts`. */
  body: string;
  /** Photo in `images/`; `alt` defaults to the title. */
  photo?: { file: string; alt?: string };
  /** ISO date-time. */
  publishedAt: string;
  /** ISO date-time of the last edit, when different. */
  updatedAt?: string;
  /** End of the last day it is shown; the platform stops sending expired posts. */
  expiresAt?: string;
  /** English texts of the post (sites with `english`); an empty one shows the Spanish text. */
  en?: { title?: string; summary?: string; body?: string };
}

/**
 * The English twins of the site's texts (`Site.en`): the same paths as the Spanish content, only
 * the texts a visitor reads. List items line up with the Spanish ones by position. Anything left
 * out or empty shows the Spanish text on the English pages.
 */
export interface SiteTranslation {
  business?: { tagline?: string; description?: string };
  hero?: {
    eyebrow?: string;
    title?: string;
    text?: string;
    image?: { alt?: string };
    primary?: { label?: string };
    secondary?: { label?: string };
    facts?: Array<{ value?: string; label?: string }>;
  };
  navLabels?: Partial<Record<SectionKey, string>>;
  services?: {
    title?: string;
    intro?: string;
    items?: Array<{ name?: string; description?: string; price?: string }>;
    note?: string;
  };
  about?: {
    title?: string;
    paragraphs?: string[];
    image?: { alt?: string };
    highlights?: string[];
  };
  gallery?: { title?: string; intro?: string; images?: Array<{ alt?: string }> };
  testimonials?: { title?: string; items?: Array<{ quote?: string; detail?: string }> };
  banner?: { title?: string; text?: string; link?: { label?: string } };
  menu?: {
    title?: string;
    intro?: string;
    note?: string;
    categories?: Array<{
      name?: string;
      items?: Array<{ name?: string; description?: string; price?: string }>;
    }>;
  };
  booking?: { label?: string };
  notices?: Array<{ text?: string }>;
  contactSection?: { title?: string; intro?: string };
  hours?: Array<{ days?: string; hours?: string }>;
}

export interface Site {
  /** A demo of a made-up business: phone and WhatsApp links don't dial anyone. */
  demo?: boolean;
  /** A preview built from a website request: noindex everywhere and a bar saying so on top. */
  preview?: boolean;
  /** A preview that can be bought online: the bar links to where, with its price ("200 €"). */
  previewBuy?: { url: string; price: string };
  /**
   * The draft being edited in the portal (built under SITE_BASE): noindex, links disabled, texts
   * marked with `data-edit` paths that the editor patches live through `postMessage`.
   */
  draft?: boolean;
  /** Public address, without a trailing slash: `https://peluqueriamarta.es`. */
  url: string;
  business: {
    name: string;
    /** Short line under the name in the header (optional). */
    tagline?: string;
    /** For search engines and link previews: 140–160 characters. */
    description: string;
    /** schema.org type: `HairSalon`, `Restaurant`, `Physiotherapy`, `Dentist`, `LocalBusiness`… */
    schemaType: string;
    /** Price range for search engines: `€`, `€€`, `€€€`. */
    priceRange?: string;
  };
  theme: {
    /** Buttons, links and accents. Must have 4.5:1 contrast with `primaryText`. */
    primary: string;
    /** Text on `primary` (usually `#ffffff`). */
    primaryText: string;
    /** Page background. */
    background: string;
    /** Cards and alternate sections. */
    surface: string;
    text: string;
    /** Secondary text. Must have 4.5:1 contrast with `background` and `surface`. */
    muted: string;
    headingFont: HeadingFont;
    bodyFont: BodyFont;
    /** Corner rounding of cards, images and buttons. */
    corners: 'square' | 'soft' | 'round';
  };
  contact: {
    phone?: string;
    /** International format without spaces or +: `34600111222`. Shows a floating button. */
    whatsapp?: string;
    email?: string;
    address?: {
      street: string;
      postalCode?: string;
      city: string;
      region: string;
    };
    /** "Cómo llegar" link (Google Maps or OpenStreetMap); no embedded map, so no cookies. */
    mapsUrl?: string;
    /** The business's "write a review" link on Google: the reviews section links to it. */
    reviewUrl?: string;
  };
  /** Opening hours, as shown: `{ days: 'Lunes a viernes', hours: '9:00–20:00' }`. */
  hours?: Array<{ days: string; hours: string }>;
  /** For search engines (schema.org openingHours): `['Mo-Fr 09:00-20:00', 'Sa 09:00-14:00']`. */
  openingHoursSpec?: string[];
  social?: { instagram?: string; facebook?: string; tiktok?: string; x?: string };
  /**
   * The contact form. `key`: the project's form key (Admin → project → Formulario de la web).
   * `demo`: shows the form but doesn't send. Leave it out to hide the form.
   */
  form?: { key: string; api?: string } | { demo: true };
  hero: {
    eyebrow?: string;
    title: string;
    text: string;
    image: SiteImage;
    primary: Link;
    secondary?: Link;
    /** Up to 3 short facts under the buttons: `{ value: '15 años', label: 'en el barrio' }`. */
    facts?: Array<{ value: string; label: string }>;
  };
  services?: {
    title: string;
    intro?: string;
    items: Array<{ name: string; description?: string; price?: string }>;
    note?: string;
  };
  about?: {
    title: string;
    paragraphs: string[];
    image?: SiteImage;
    highlights?: string[];
  };
  gallery?: { title: string; intro?: string; images: SiteImage[] };
  testimonials?: {
    title: string;
    items: Array<{ quote: string; author: string; detail?: string }>;
  };
  /**
   * Order of the middle sections (default: services, about, gallery, testimonials); a portfolio
   * shows its gallery first. Sections the site doesn't have are skipped.
   */
  sections?: SectionKey[];
  /** Header labels of the sections, e.g. a portfolio's "Trabajos" or "Sobre mí". */
  navLabels?: Partial<Record<SectionKey, string>>;
  /** Closing call to action before the contact section. */
  banner?: { title: string; text?: string; link: Link };
  /** The menu or catalogue (`/carta`), linked from the header and the home page. */
  menu?: Menu;
  /**
   * News and offers (`/noticias`, a "Novedades" section on the home page): the published posts,
   * newest first. Without posts none of it is built.
   */
  news?: { posts: NewsPost[] };
  /**
   * Online appointments: a "Pedir cita" button (in the header, the contact section and for search
   * engines) that opens the business's booking page on Citas (`https://citas.codeqlick.com/es/…`).
   */
  booking?: { url: string; label: string };
  /**
   * Closures and special hours: a bar on top of every page from `from` (or at once) to the end of
   * `until` (`YYYY-MM-DD`, the visitor's date), e.g. "Cerrado por vacaciones del 10 al 20 de agosto".
   */
  notices?: Array<{ text: string; from?: string; until: string }>;
  contactSection: { title: string; intro?: string };
  /** Data the legal pages need (LSSI and RGPD). Check it with the client. */
  legal: {
    /** Full name or company name of the owner. */
    owner: string;
    /** NIF / CIF. */
    taxId: string;
    address: string;
    email: string;
    /** Companies: "Inscrita en el Registro Mercantil de …". */
    registry?: string;
  };
  /**
   * The English version (architecture 8.2): its pages are built under `/en` with `hreflang` links
   * and a language switcher. Spanish stays the main language.
   */
  english?: boolean;
  /** The English texts, used only with `english`. */
  en?: SiteTranslation;
  /** Shown in the footer, e.g. photo credits of a demo. */
  footerNote?: string;
  /**
   * Cookieless visit statistics (Umami). Set by the site builder for managed sites; the privacy
   * and cookie pages mention it when present.
   */
  analytics?: { websiteId: string; scriptUrl: string };
}
