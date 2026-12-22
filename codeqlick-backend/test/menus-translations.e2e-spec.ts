import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { MENU_TERMS_VERSION } from '../src/modules/menus/menu-limits.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 8);
const slug = (name: string) => `${name}-${tag}`;
const NO_TWIN = /"(en|fr|de)":/;

const content = {
  fr: { title: 'Carte', note: 'Demandez-nous' },
  de: { title: 'Speisekarte' },
  categories: [
    {
      name: 'Entrantes',
      fr: { name: 'Entrées' },
      de: { name: 'Vorspeisen' },
      items: [
        {
          name: 'Croquetas',
          price: 'desde 9',
          fr: { name: 'Croquettes', price: 'dès 9' },
          de: { name: 'Kroketten' },
        },
        { name: 'Secreto', hidden: true, fr: { name: 'Caché' }, de: { name: 'Geheim' } },
        { name: 'Flan', price: '4', fr: { price: '4.00' } },
      ],
    },
  ],
};

describe('Menu: French and German texts (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let auth: { Authorization: string };
  let menuId = '';
  let ip = 0;

  const createUser = (name: string) =>
    prisma.user.create({
      data: {
        email: `e2e-menu-tr-${name}-${tag}@codeqlick.test`,
        name,
        role: Role.CLIENT,
        passwordHash: 'x',
      },
    });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    const user = await createUser('owner');
    const token = await app
      .get(JwtService)
      .signAsync({ sub: user.id, email: user.email, name: user.name, role: Role.CLIENT });
    auth = { Authorization: `Bearer ${token}` };
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@codeqlick.test` } } });
    }
    await app?.close();
  });

  const server = () => app.getHttpServer();
  const from = () => ({ 'X-Forwarded-For': `10.9.${tag.charCodeAt(0)}.${++ip}` });
  const read = async () =>
    (await request(server()).get(`/v1/menus/${menuId}`).set(auth).set(from()).expect(200)).body;
  const patch = (payload: Record<string, unknown>) =>
    request(server()).patch(`/v1/menus/${menuId}`).set(auth).set(from()).send(payload);
  const page = (slugName: string, lang?: string) =>
    request(server())
      .get(`/v1/menus/p/${slugName}${lang === undefined ? '' : `?lang=${lang}`}`)
      .set(from());
  const sitemap = async () =>
    (await request(server()).get('/v1/menus/sitemap').set(from()).expect(200)).body.items as Array<{
      slug: string;
      hasEnglish: boolean;
      translations: string[];
    }>;

  it('saves fr and de, normalised, and refuses unknown keys and links (422)', async () => {
    const created = await request(server())
      .post('/v1/menus')
      .set(auth)
      .set(from())
      .send({
        slug: slug('bar'),
        kind: 'MENU',
        businessName: 'Bar Pepe',
        language: 'ES',
        acceptTerms: true,
        termsVersion: MENU_TERMS_VERSION,
        title: 'Carta',
        content,
      })
      .expect(201);
    menuId = created.body.id;
    expect(created.body.content.fr).toEqual(content.fr);
    expect(created.body.content.categories[0].de).toEqual({ name: 'Vorspeisen' });
    // A number-only price has no twin price.
    expect(created.body.content.categories[0].items[2]).not.toHaveProperty('fr');

    const unknown = await patch({
      revision: 1,
      content: { categories: [{ name: 'A', items: [{ name: 'x', de: { hidden: true } }] }] },
    }).expect(422);
    expect(unknown.body.errors[0].path).toBe('content.categories.0.items.0.de');
    const link = await patch({
      revision: 1,
      content: { fr: { note: 'see www.x.com' }, categories: [{ name: 'A', items: [] }] },
    }).expect(422);
    expect(link.body.errors[0].path).toBe('content.fr.note');
  });

  it('serves each language resolved, lists the translations and leaks no twin', async () => {
    const french = await page(slug('bar'), 'fr').expect(200);
    expect(french.body).toMatchObject({
      language: 'ES',
      textsLanguage: 'FR',
      translations: ['FR', 'DE'],
      hasEnglish: false,
      title: 'Carte',
      note: 'Demandez-nous',
    });
    expect(french.body.content.categories[0].name).toBe('Entrées');
    expect(french.body.content.categories[0].items).toEqual([
      expect.objectContaining({ name: 'Croquettes', price: 'dès 9' }),
      expect.objectContaining({ name: 'Flan', price: '4' }),
    ]);

    const german = await page(slug('bar'), 'de').expect(200);
    expect(german.body).toMatchObject({ textsLanguage: 'DE', title: 'Speisekarte', note: '' });
    expect(german.body.content.categories[0].items[0]).toMatchObject({
      name: 'Kroketten',
      price: 'desde 9',
    });

    // Without English texts, the originals.
    for (const lang of ['en', 'es', undefined]) {
      const answer = await page(slug('bar'), lang).expect(200);
      expect(answer.body).toMatchObject({
        textsLanguage: 'ES',
        translations: ['FR', 'DE'],
        title: 'Carta',
      });
      expect(JSON.stringify(answer.body)).not.toMatch(NO_TWIN);
    }
    for (const answer of [french, german]) {
      expect(JSON.stringify(answer.body)).not.toMatch(NO_TWIN);
      expect(JSON.stringify(answer.body)).not.toMatch(/Caché|Geheim/);
    }
    await page(slug('bar'), 'it').expect(400);
    await page(slug('bar'), 'FR').expect(400);

    expect((await sitemap()).find((entry) => entry.slug === slug('bar'))).toMatchObject({
      hasEnglish: false,
      translations: ['FR', 'DE'],
    });
  });

  it('keeps fr and de with the quick change, a catalogue, the export and a change to English', async () => {
    const before = await read();
    await request(server())
      .patch(`/v1/menus/${menuId}/items/${before.content.categories[0].items[0].key}`)
      .set(auth)
      .set(from())
      .send({ soldOut: true })
      .expect(200);
    const sold = await read();
    expect(sold.content.categories[0].items[0]).toMatchObject({
      soldOut: true,
      fr: { name: 'Croquettes' },
      de: { name: 'Kroketten' },
    });
    const catalogue = await patch({ revision: sold.revision, kind: 'CATALOGUE' }).expect(200);
    expect(catalogue.body.content.de).toEqual(content.de);

    const english = await patch({ revision: catalogue.body.revision, language: 'EN' }).expect(200);
    expect(english.body.content.fr).toEqual(content.fr);
    const put = await request(server())
      .put(`/v1/menus/${menuId}/content`)
      .set(auth)
      .set(from())
      .send({ revision: english.body.revision, content: english.body.content })
      .expect(200);
    expect(put.body.content).toEqual(english.body.content);
    expect((await page(slug('bar'), 'de').expect(200)).body).toMatchObject({
      language: 'EN',
      textsLanguage: 'DE',
      translations: ['FR', 'DE'],
    });

    const exported = await request(server())
      .get('/v1/auth/me/export')
      .set(auth)
      .set(from())
      .expect(200);
    // jsonb does not keep the order of the keys, so the values are compared.
    expect(exported.body.menus[0].content).toMatchObject({ fr: content.fr, de: content.de });
  });

  it('computes translations in the sitemap in SQL, by the same rule as the page', async () => {
    const owner = await createUser('sitemap');
    const item = (key: string, extra: Record<string, unknown> = {}) => ({
      key,
      name: 'x',
      ...extra,
    });
    const category = (items: unknown[], extra: Record<string, unknown> = {}) => ({
      key: 'cat00001',
      name: 'A',
      ...extra,
      items,
    });
    const rows: Array<[string, 'ES' | 'EN', unknown, string[]]> = [
      ['tr-none', 'ES', { categories: [category([item('it000001')])] }, []],
      [
        'tr-all',
        'ES',
        {
          de: { title: 'T' },
          categories: [category([item('it000001', { fr: { name: 'x' } })], { en: { name: 'a' } })],
        },
        ['EN', 'FR', 'DE'],
      ],
      [
        'tr-hidden',
        'ES',
        {
          categories: [
            category([item('it000001', { hidden: true, fr: { name: 'x' } })], {
              de: { name: 'a' },
            }),
          ],
        },
        [],
      ],
      ['tr-english', 'EN', { en: { title: 'T' }, fr: { title: 'T' }, categories: [] }, ['FR']],
      ['tr-bad', 'ES', { categories: 'oops' }, []],
    ];
    for (const [name, language, stored] of rows) {
      await prisma.menu.create({
        data: {
          ownerId: owner.id,
          slug: slug(name),
          businessName: name,
          language,
          title: 'Carta',
          content: stored as never,
        },
      });
    }
    const listed = await sitemap();
    const expected = rows.map(([, , , translations]) => translations);
    expect(
      rows.map(([name]) => listed.find((entry) => entry.slug === slug(name))?.translations),
    ).toEqual(expected);
    const pages = await Promise.all(
      rows.map(async ([name]) => (await page(slug(name)).expect(200)).body.translations),
    );
    expect(pages).toEqual(expected);
  });
});
