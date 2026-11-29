import { z } from 'zod';

/** The demos of the template, which new managed sites start from. */
export const SITE_PRESETS = [
  'peluqueria',
  'restaurante',
  'fisioterapia',
  'portfolio',
  'despacho',
  'comercio',
  'reformas',
  /** "Another kind of website": neutral design and photos. */
  'general',
] as const;
export const sitePresetSchema = z.enum(SITE_PRESETS);

const sectionKeySchema = z.enum(['services', 'about', 'gallery', 'testimonials']);

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).optional();
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'A colour like #A84A33');
const href = z
  .string()
  .trim()
  .max(500)
  .refine(
    (value) => /^(#|\/|https:\/\/|http:\/\/|tel:|mailto:)/.test(value),
    'A link: #section, /page, https://…, tel: or mailto:',
  );
/** `media/<name>` (an upload) or a file of the preset. */
const image = z
  .object({
    file: z
      .string()
      .regex(/^(media\/)?[\w-]{1,100}\.(jpe?g|png|webp|avif)$/i, 'An image file name'),
    alt: text(200),
  })
  .strict();
const link = z.object({ label: text(60), href }).strict();
/** A calendar day, `YYYY-MM-DD`. */
const day = z.iso.date();
/** Hosts of a business's "write a review" link on Google (architecture 8.2, Google review kit). */
const REVIEW_HOSTS =
  /^(g\.page|maps\.app\.goo\.gl|goo\.gl|(www\.|search\.|maps\.)?google\.(com|[a-z]{2}|com?\.[a-z]{2}))$/;
const reviewUrl = z
  .url({
    protocol: /^https$/,
    hostname: REVIEW_HOSTS,
    error: 'Your review link on Google: https://g.page/r/…/review',
  })
  .max(500);

/**
 * A Citas booking page's link (architecture 8.2, online appointments):
 * `https://citas.<domain>/{es|en}/<slug>`; plain http only for the local `citas.localhost`.
 */
const bookingUrl = z
  .url({ error: 'The link of your booking page on Citas' })
  .max(200)
  .refine((value) => {
    const url = new URL(value);
    const secure = url.protocol === 'https:' || url.hostname === 'citas.localhost';
    return (
      secure &&
      url.hostname.startsWith('citas.') &&
      !url.search &&
      !url.hash &&
      /^\/(es|en)\/[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/.test(url.pathname)
    );
  }, 'The link of your booking page on Citas');

/** The 14 allergens restaurants must declare in the EU (Regulation 1169/2011, annex II). */
export const ALLERGENS = [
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

/** The menu or catalogue on its own page, `/carta` (architecture 8.2; a paid extra). */
const menu = z
  .object({
    title: text(80),
    intro: optionalText(300),
    categories: z
      .array(
        z
          .object({
            name: text(80),
            items: z
              .array(
                z
                  .object({
                    name: text(120),
                    description: optionalText(300),
                    price: optionalText(30),
                    allergens: z
                      .array(z.enum(ALLERGENS))
                      .max(ALLERGENS.length)
                      .refine((list) => new Set(list).size === list.length, 'Repeated allergen')
                      .optional(),
                  })
                  .strict(),
              )
              .min(1)
              .max(60),
          })
          .strict(),
      )
      .min(1)
      .max(20),
    note: optionalText(300),
  })
  .strict();

/** An English twin of a text (decision 106): optional, and empty shows the Spanish text. */
const twin = (max: number) => z.string().trim().max(max).optional();
const twins = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict().optional();
const twinList = <T extends z.ZodType>(item: T, max: number) => z.array(item).max(max).optional();

/**
 * The English version's texts (architecture 8.2, decision 106): the content's translatable
 * texts at the same paths, each with its Spanish field's limit. List items line up with the
 * Spanish ones by position.
 */
export const siteEnglishSchema = z
  .object({
    business: twins({ tagline: twin(80), description: twin(300) }),
    hero: twins({
      eyebrow: twin(80),
      title: twin(120),
      text: twin(400),
      image: twins({ alt: twin(200) }),
      primary: twins({ label: twin(60) }),
      secondary: twins({ label: twin(60) }),
      facts: twinList(z.object({ value: twin(20), label: twin(40) }).strict(), 3),
    }),
    navLabels: twins({
      services: twin(30),
      about: twin(30),
      gallery: twin(30),
      testimonials: twin(30),
    }),
    services: twins({
      title: twin(80),
      intro: twin(300),
      items: twinList(
        z.object({ name: twin(80), description: twin(200), price: twin(30) }).strict(),
        24,
      ),
      note: twin(300),
    }),
    about: twins({
      title: twin(120),
      paragraphs: twinList(z.string().trim().max(1200), 6),
      image: twins({ alt: twin(200) }),
      highlights: twinList(z.string().trim().max(120), 6),
    }),
    gallery: twins({
      title: twin(80),
      intro: twin(300),
      images: twinList(z.object({ alt: twin(200) }).strict(), 12),
    }),
    testimonials: twins({
      title: twin(80),
      items: twinList(z.object({ quote: twin(600), detail: twin(80) }).strict(), 9),
    }),
    banner: twins({ title: twin(120), text: twin(300), link: twins({ label: twin(60) }) }),
    menu: twins({
      title: twin(80),
      intro: twin(300),
      categories: twinList(
        z
          .object({
            name: twin(80),
            items: twinList(
              z.object({ name: twin(120), description: twin(300), price: twin(30) }).strict(),
              60,
            ),
          })
          .strict(),
        20,
      ),
      note: twin(300),
    }),
    booking: twins({ label: twin(40) }),
    notices: twinList(z.object({ text: twin(200) }).strict(), 5),
    contactSection: twins({ title: twin(80), intro: twin(300) }),
    hours: twinList(z.object({ days: twin(60), hours: twin(60) }).strict(), 10),
  })
  .strict();
export type SiteEnglish = z.infer<typeof siteEnglishSchema>;

/** Whether a content has its English version on (decision 106). */
export const englishOn = (content: unknown): boolean =>
  typeof content === 'object' &&
  content !== null &&
  (content as { english?: unknown }).english === true;

/**
 * A managed site's content: the template's `Site` type (codeqlick-sites/web-basica/src/types.ts)
 * without `url`, `form` and `demo`, which are set when it is built. Keep both in step.
 */
export const siteContentSchema = z
  .object({
    business: z
      .object({
        name: text(80),
        tagline: optionalText(80),
        description: text(300),
        schemaType: z.string().regex(/^[A-Z][A-Za-z]{2,40}$/),
        priceRange: z.enum(['€', '€€', '€€€', '€€€€']).optional(),
      })
      .strict(),
    theme: z
      .object({
        primary: color,
        primaryText: color,
        background: color,
        surface: color,
        text: color,
        muted: color,
        headingFont: z.enum(['fraunces', 'playfair', 'outfit', 'inter']),
        bodyFont: z.enum(['inter', 'outfit']),
        corners: z.enum(['square', 'soft', 'round']),
      })
      .strict(),
    contact: z
      .object({
        phone: optionalText(30),
        whatsapp: z
          .string()
          .regex(/^\d{8,15}$/, 'International number without + or spaces: 34600111222')
          .optional(),
        email: z.email().max(254).optional(),
        address: z
          .object({
            street: text(120),
            /** Optional: a request may bring an address without one. */
            postalCode: text(10).optional(),
            city: text(80),
            region: text(80),
          })
          .strict()
          .optional(),
        mapsUrl: z.url().max(500).optional(),
        /** The business's "write a review" link on Google. */
        reviewUrl: reviewUrl.optional(),
      })
      .strict(),
    hours: z
      .array(z.object({ days: text(60), hours: text(60) }).strict())
      .max(10)
      .optional(),
    openingHoursSpec: z.array(text(40)).max(10).optional(),
    social: z
      .object({
        instagram: z.url().optional(),
        facebook: z.url().optional(),
        tiktok: z.url().optional(),
        x: z.url().optional(),
      })
      .strict()
      .optional(),
    hero: z
      .object({
        eyebrow: optionalText(80),
        title: text(120),
        text: text(400),
        image,
        primary: link,
        secondary: link.optional(),
        facts: z
          .array(z.object({ value: text(20), label: text(40) }).strict())
          .max(3)
          .optional(),
      })
      .strict(),
    services: z
      .object({
        title: text(80),
        intro: optionalText(300),
        items: z
          .array(
            z
              .object({
                name: text(80),
                description: optionalText(200),
                price: optionalText(30),
              })
              .strict(),
          )
          .min(1)
          .max(24),
        note: optionalText(300),
      })
      .strict()
      .optional(),
    about: z
      .object({
        title: text(120),
        paragraphs: z.array(text(1200)).min(1).max(6),
        image: image.optional(),
        highlights: z.array(text(120)).max(6).optional(),
      })
      .strict()
      .optional(),
    gallery: z
      .object({ title: text(80), intro: optionalText(300), images: z.array(image).min(1).max(12) })
      .strict()
      .optional(),
    testimonials: z
      .object({
        title: text(80),
        items: z
          .array(
            z.object({ quote: text(600), author: text(80), detail: optionalText(80) }).strict(),
          )
          .min(1)
          .max(9),
      })
      .strict()
      .optional(),
    /** Order of the middle sections and their header labels (the template's `sections`, `navLabels`). */
    sections: z.array(sectionKeySchema).max(4).optional(),
    navLabels: z
      .object({
        services: optionalText(30),
        about: optionalText(30),
        gallery: optionalText(30),
        testimonials: optionalText(30),
      })
      .strict()
      .optional(),
    banner: z
      .object({ title: text(120), text: optionalText(300), link })
      .strict()
      .optional(),
    menu: menu.optional(),
    /** The "Pedir cita" button: a Citas booking page and the button's text (architecture 8.2). */
    booking: z
      .object({ url: bookingUrl, label: text(40) })
      .strict()
      .optional(),
    /** Closures and special hours: a bar on top of the site between their dates (architecture 8.2). */
    notices: z
      .array(
        z
          .object({ text: text(200), from: day.optional(), until: day })
          .strict()
          .refine((notice) => !notice.from || notice.from <= notice.until, {
            message: 'The last day comes before the first',
            path: ['until'],
          }),
      )
      .max(5)
      .optional(),
    contactSection: z.object({ title: text(80), intro: optionalText(300) }).strict(),
    legal: z
      .object({
        owner: text(160),
        taxId: z.string().trim().max(20),
        address: z.string().trim().max(200),
        email: z.email().max(254),
        registry: optionalText(300),
      })
      .strict(),
    footerNote: optionalText(300),
    /** The English version is on (architecture 8.2, decision 106). */
    english: z.boolean().optional(),
    /** Its texts; kept while it is off, so switching it back on restores them. */
    en: siteEnglishSchema.optional(),
  })
  .strict();
export type SiteContent = z.infer<typeof siteContentSchema>;

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/, 'Lowercase letters, digits and dashes')
  // The demos are published under their preset's name (`<preset>.demo.codeqlick.com`).
  .refine((value) => !(SITE_PRESETS as readonly string[]).includes(value), 'Reserved for a demo');
const domain = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'A domain like peluqueria.es');

export const createSiteSchema = z
  .object({ slug, preset: sitePresetSchema, domain: domain.nullable().optional() })
  .strict();
export type CreateSiteInput = z.infer<typeof createSiteSchema>;

export const updateSiteSchema = z.object({ domain: domain.nullable() }).strict();
export type UpdateSiteInput = z.infer<typeof updateSiteSchema>;

/**
 * A style's demo content as a site's content: without the keys a build sets (`url`, `form`,
 * `demo`) and the ones only a demo has (`footerNote`, `news`, the sample posts).
 */
export function presetContent(content: Record<string, unknown>): Record<string, unknown> {
  const {
    url: _url,
    form: _form,
    demo: _demo,
    footerNote: _note,
    news: _news,
    // A style's English texts would not match the client's own.
    english: _english,
    en: _en,
    ...rest
  } = content;
  return rest;
}

/** The menu extra, turned on or off by the team. */
export const siteMenuBodySchema = z.object({ enabled: z.boolean() }).strict();
export type SiteMenuBody = z.infer<typeof siteMenuBodySchema>;

/** The menu a website shows on `/carta` (null: none), architecture 4.20, part 2b. */
export const siteMenuLinkBodySchema = z.object({ menuId: z.uuid().nullable() }).strict();
export type SiteMenuLinkBody = z.infer<typeof siteMenuLinkBodySchema>;

/** The client's own domain, chosen from the portal. */
export const siteDomainBodySchema = z.object({ name: domain.nullable() }).strict();
export type SiteDomainBody = z.infer<typeof siteDomainBodySchema>;

export const siteContentBodySchema = z.object({ content: siteContentSchema }).strict();
export type SiteContentBody = z.infer<typeof siteContentBodySchema>;

export const revisionParamSchema = z.object({ id: z.uuid(), revisionId: z.uuid() });
export type RevisionParam = z.infer<typeof revisionParamSchema>;

/** One-step onboarding of a basic-website client (architecture 8.2). */
export const onboardSiteSchema = z
  .object({
    /** The contact person: their account (existing by email, or a new one with an invitation). */
    name: z.string().trim().min(1).max(120),
    email: z.email().max(254),
    locale: z.enum(['en', 'es']).default('es'),
    /** The business: the project's and the site's name. */
    businessName: z.string().trim().min(1).max(120),
    slug,
    preset: sitePresetSchema,
    domain: domain.nullable().optional(),
    /** A lead becomes the client (WON, linked) instead of creating the account here. */
    leadId: z.uuid().optional(),
  })
  .strict();
export type OnboardSiteInput = z.infer<typeof onboardSiteSchema>;

const shape = siteContentSchema.shape;

/**
 * What clients edit from the portal (architecture 8.2): texts, contact, hours, services,
 * reviews and photos. Brand, theme and legal data stay with the team.
 */
export const editableSiteSchema = z
  .object({
    tagline: z.string().trim().max(80).optional(),
    contact: shape.contact,
    hours: shape.hours,
    hero: z.object({ title: text(120), text: text(400) }).strict(),
    services: shape.services,
    about: z
      .object({ title: text(120), paragraphs: z.array(text(1200)).min(1).max(6) })
      .strict()
      .optional(),
    gallery: shape.gallery,
    testimonials: shape.testimonials,
  })
  .strict();
export type EditableSite = z.infer<typeof editableSiteSchema>;
