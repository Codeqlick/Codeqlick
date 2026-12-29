import { createTranslator } from 'use-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import QRCode from 'qrcode';
import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';

const catalogues = { en, es } as const;

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
    createTranslator({
      locale,
      messages: catalogues[locale] as never,
      namespace: namespace as never,
    }),
}));

const { MenuPicture } = await import('./MenuPicture');
const { CitasPicture } = await import('./CitasPicture');
const { MeetingsPicture } = await import('./MeetingsPicture');
const { AppMini } = await import('./AppMini');
const { AppLanding } = await import('./AppLanding');

const APPS = ['menu', 'citas', 'meetings'] as const;
const LOCALES = ['en', 'es'] as const;
const text = (html: string) => html.replaceAll('&#x27;', "'").replaceAll('&quot;', '"');

describe('the pictures of Menu, Citas and Meetings', () => {
  it('are hidden from screen readers, carry the example label and a caption, and use no inline style or image', async () => {
    for (const locale of LOCALES) {
      const example = catalogues[locale].Products.pic.example;
      const pictures = {
        menu: await MenuPicture({ locale, address: 'https://menu.codeqlick.com' }),
        citas: await CitasPicture({ locale, host: 'citas.codeqlick.com' }),
        meetings: await MeetingsPicture({ locale, host: 'meetings.codeqlick.com' }),
      };
      for (const app of APPS) {
        const html = text(renderToStaticMarkup(pictures[app]));
        const where = `${locale}/${app}`;
        expect(html, where).toContain(example);
        expect(html, where).toContain('aria-hidden="true"');
        expect(html, where).toContain(catalogues[locale].AppPages[app].picture);
        expect(html, where).toMatch(/<figcaption class="visually-hidden">/);
        expect(html, where).not.toMatch(/ style=|<img/);
      }
    }
  });

  it('draw the product’s own words: allergens, sold out, free times, the waiting room', async () => {
    for (const locale of LOCALES) {
      const c = catalogues[locale];
      const menu = text(
        renderToStaticMarkup(await MenuPicture({ locale, address: 'https://menu.codeqlick.com' })),
      );
      for (const word of [c.Menu.view.contains, c.Menu.view.soldOut, c.Menu.poster.scanMenu]) {
        expect(menu).toContain(word);
      }
      const citas = text(
        renderToStaticMarkup(await CitasPicture({ locale, host: 'citas.codeqlick.com' })),
      );
      expect(citas).toContain(c.Citas.public.dayQuestion);
      expect(citas).toContain(c.Citas.public.book);
      expect(citas).toContain('citas.codeqlick.com');
      const meetings = text(
        renderToStaticMarkup(await MeetingsPicture({ locale, host: 'meetings.codeqlick.com' })),
      );
      expect(meetings).toContain(c.Meetings.room.lobbyOn);
      expect(meetings).toContain(c.Meetings.room.admit);
      expect(meetings).toContain(c.Meetings.room.leave);
    }
  });

  it('draw the QR of a real address, as many modules as the code has', async () => {
    const address = 'https://menu.codeqlick.com';
    const html = renderToStaticMarkup(await MenuPicture({ locale: 'en', address }));
    const size = QRCode.create(address, { errorCorrectionLevel: 'M' }).modules.size + 8;
    expect(html).toContain(`viewBox="0 0 ${size} ${size}"`);
    expect(html).toContain('menu.codeqlick.com');
  });

  it('give each card of /apps a small picture, hidden from screen readers', async () => {
    for (const app of APPS) {
      const html = renderToStaticMarkup(await AppMini({ app, locale: 'es' }));
      expect(html).toContain('aria-hidden="true"');
      expect(html).toContain(es.Products.pic.example);
      expect(html).not.toMatch(/ style=|<img/);
    }
  });
});

describe('the text under each app’s header', () => {
  it('has three steps, three examples and the questions, in both languages', () => {
    for (const locale of LOCALES) {
      for (const app of APPS) {
        const c = catalogues[locale].AppPages[app];
        expect(c.steps, `${locale}/${app}`).toHaveLength(3);
        expect(c.examples).toHaveLength(3);
        expect(c.faq.length).toBeGreaterThanOrEqual(5);
        for (const item of [...c.steps, ...c.examples]) {
          expect(item.title.length).toBeGreaterThan(3);
          expect(item.text.length).toBeGreaterThan(20);
        }
        for (const { q, a } of c.faq) expect(q.length * a.length).toBeGreaterThan(0);
      }
    }
  });

  it('writes the same questions as data and as visible text', async () => {
    for (const locale of LOCALES) {
      for (const app of APPS) {
        const html = renderToStaticMarkup(
          await AppLanding({ app, locale, paidNote: app === 'menu' }),
        );
        const json = JSON.parse(
          /<script type="application\/ld\+json">(.*?)<\/script>/
            .exec(html)![1]!
            .replaceAll('\\u003c', '<'),
        ) as { '@type': string; mainEntity: { name: string; acceptedAnswer: { text: string } }[] };
        expect(json['@type']).toBe('FAQPage');
        const visible = text(html);
        expect(html.match(/<details/g)).toHaveLength(json.mainEntity.length);
        for (const item of json.mainEntity) {
          expect(visible).toContain(`<summary>${item.name}</summary>`);
          expect(visible).toContain(`<p>${item.acceptedAnswer.text}</p>`);
        }
      }
    }
  });

  it('adds the paid plan to the first answer of Menu only when asked', async () => {
    const withNote = text(
      renderToStaticMarkup(await AppLanding({ app: 'menu', locale: 'en', paidNote: true })),
    );
    const without = text(renderToStaticMarkup(await AppLanding({ app: 'menu', locale: 'en' })));
    expect(withNote).toContain(en.AppPages.menu.faqPaid);
    expect(without).not.toContain(en.AppPages.menu.faqPaid);
  });

  it('shows as many free times for the picked day as the picture lists, and never a month or year', async () => {
    for (const locale of LOCALES) {
      const c = catalogues[locale].AppPages.citas.pic;
      expect(c.counts[0]).toBe(c.times.length);
      const html = text(
        renderToStaticMarkup(await CitasPicture({ locale, host: 'citas.codeqlick.com' })),
      );
      const pub = catalogues[locale].Citas.public;
      expect(html).toContain(pub.name);
      expect(html).toContain(pub.email);
      expect(html).toMatch(
        locale === 'es' ? /Has elegido: lunes, 11:00/ : /You picked: Monday, 11:00/,
      );
      expect(html).not.toMatch(/2027|marzo|March| mar\b| Mar\b/);
    }
  });

  it('draws the room’s dock with the people button and a shared screen', async () => {
    const html = text(
      renderToStaticMarkup(await MeetingsPicture({ locale: 'es', host: 'meetings.codeqlick.com' })),
    );
    expect(html).toContain(es.Meetings.room.peopleTitle);
    expect(html).toContain('sharedScreen');
    expect(html).not.toContain('>IV<');
  });

  it('calls the examples what they are, not customers', () => {
    expect(en.AppPages.examplesTitle).toBe('Who it’s for');
    expect(es.AppPages.examplesTitle).toBe('Para quién es');
  });

  it('spells the name of the studio as Codeqlick', () => {
    for (const locale of LOCALES) {
      const all = JSON.stringify(catalogues[locale].AppPages);
      expect(all).not.toMatch(/codeqlick(?!\.com)|CodeQlick|Codeqlick Cloud/);
    }
  });
});
