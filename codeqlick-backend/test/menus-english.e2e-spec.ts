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

const twins = {
  en: { title: 'Menu', note: 'Ask us' },
  categories: [
    {
      name: 'Entrantes',
      en: { name: 'Starters' },
      items: [
        { name: 'Croquetas', price: 'desde 9', en: { name: 'Croquettes', price: 'from 9' } },
        { name: 'Secreto', hidden: true, en: { name: 'Secret' } },
        { name: 'Flan', description: 'Casero', en: {} },
      ],
    },
  ],
};

describe('Menu: English texts (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let auth: { Authorization: string };
  let userId = '';
  let menuId = '';
  let ip = 0;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    const email = `e2e-menu-en-${tag}@codeqlick.test`;
    const user = await prisma.user.create({
      data: { email, name: 'Menu en', role: Role.CLIENT, passwordHash: 'x' },
    });
    userId = user.id;
    const token = await app
      .get(JwtService)
      .signAsync({ sub: user.id, email, name: user.name, role: Role.CLIENT });
    auth = { Authorization: `Bearer ${token}` };
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@codeqlick.test` } } });
    }
    await app?.close();
  });

  const server = () => app.getHttpServer();
  const from = () => ({ 'X-Forwarded-For': `10.7.${tag.charCodeAt(0)}.${++ip}` });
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
    }>;

  it('refuses twins on a menu created in English, with the path (422)', async () => {
    const refused = await request(server())
      .post('/v1/menus')
      .set(auth)
      .set(from())
      .send({
        slug: slug('ingles'),
        kind: 'MENU',
        businessName: 'English Bar',
        language: 'EN',
        acceptTerms: true,
        termsVersion: MENU_TERMS_VERSION,
        content: { categories: [{ name: 'A', en: { name: 'a' }, items: [] }] },
      })
      .expect(422);
    expect(refused.body.errors).toEqual([
      { path: 'content.categories.0.en', message: expect.any(String) },
    ]);
    expect((await prisma.menu.count({ where: { ownerId: userId } })) === 0).toBe(true);
  });

  it('creates a Spanish menu with twins, normalised, and refuses unknown keys and links (422)', async () => {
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
        content: {
          ...twins,
          en: { ...twins.en, intro: '  ' },
        },
      })
      .expect(201);
    menuId = created.body.id;
    expect(created.body.content.en).toEqual({ title: 'Menu', note: 'Ask us' });
    expect(created.body.content.categories[0].items[2]).not.toHaveProperty('en');

    const unknown = await patch({
      revision: 1,
      content: {
        categories: [{ name: 'A', items: [{ name: 'x', en: { name: 'x', hidden: true } }] }],
      },
    }).expect(422);
    expect(unknown.body.errors[0].path).toBe('content.categories.0.items.0.en');
    const link = await patch({
      revision: 1,
      content: { en: { note: 'see www.x.com' }, categories: [{ name: 'A', items: [] }] },
    }).expect(422);
    expect(link.body.errors[0].path).toBe('content.en.note');
    const tooLong = await patch({
      revision: 1,
      content: { categories: [{ name: 'A', en: { name: 'a'.repeat(61) }, items: [] }] },
    }).expect(422);
    expect(tooLong.body.errors[0].path).toBe('content.categories.0.en.name');
  });

  it('keeps the twins with the quick change and when becoming a catalogue', async () => {
    const before = await read();
    const croquetas = before.content.categories[0].items[0];
    await request(server())
      .patch(`/v1/menus/${menuId}/items/${croquetas.key}`)
      .set(auth)
      .set(from())
      .send({ soldOut: true })
      .expect(200);
    const sold = await read();
    expect(sold.content.categories[0].items[0]).toMatchObject({
      soldOut: true,
      en: { name: 'Croquettes', price: 'from 9' },
    });
    expect(sold.content.en).toEqual({ title: 'Menu', note: 'Ask us' });
    const asCatalogue = await patch({ revision: sold.revision, kind: 'CATALOGUE' }).expect(200);
    expect(asCatalogue.body.content.en).toEqual({ title: 'Menu', note: 'Ask us' });
    expect(asCatalogue.body.content.categories[0].en).toEqual({ name: 'Starters' });
    expect(asCatalogue.body.content.categories[0].items[0].en.name).toBe('Croquettes');
    await patch({ revision: asCatalogue.body.revision, kind: 'MENU' }).expect(200);
  });

  it('serves the originals, or the twins resolved for lang=en; hidden twins never leak', async () => {
    const plain = await page(slug('bar')).expect(200);
    expect(plain.body).toMatchObject({
      hasEnglish: true,
      textsLanguage: 'ES',
      title: 'Carta',
      language: 'ES',
    });
    expect(JSON.stringify(plain.body.content)).not.toContain('"en"');
    expect((await page(slug('bar'), 'es').expect(200)).body.textsLanguage).toBe('ES');

    const english = await page(slug('bar'), 'en').expect(200);
    expect(english.body).toMatchObject({
      hasEnglish: true,
      textsLanguage: 'EN',
      title: 'Menu',
      note: 'Ask us',
      intro: '',
      language: 'ES',
    });
    expect(english.body.content.categories[0].name).toBe('Starters');
    expect(english.body.content.categories[0].items).toEqual([
      expect.objectContaining({ name: 'Croquettes', price: 'from 9' }),
      expect.objectContaining({ name: 'Flan', description: 'Casero' }),
    ]);
    expect(JSON.stringify(english.body)).not.toContain('Secret');
    expect(JSON.stringify(english.body.content)).not.toContain('"en"');

    await page(slug('bar'), 'fr').expect(400);
  });

  it('counts only visible twins for hasEnglish, on the page and in the sitemap', async () => {
    const current = await read();
    // The only item with a twin is hidden: the English that is left is only the top-level one.
    const content = {
      categories: [
        {
          name: 'Entrantes',
          items: [
            { name: 'Croquetas', hidden: true, en: { name: 'Croquettes' } },
            { name: 'Flan' },
          ],
        },
      ],
    };
    const saved = await patch({ revision: current.revision, content }).expect(200);
    // The twin of the hidden item survives the change (it is only not counted).
    expect(saved.body.content.categories[0].items[0]).toMatchObject({
      hidden: true,
      en: { name: 'Croquettes' },
    });
    expect((await page(slug('bar'), 'en').expect(200)).body).toMatchObject({
      hasEnglish: false,
      textsLanguage: 'ES',
      title: 'Carta',
    });
    expect((await sitemap()).find((entry) => entry.slug === slug('bar'))?.hasEnglish).toBe(false);

    await patch({
      revision: saved.body.revision,
      content: { en: { note: 'Ask us' }, ...content },
    }).expect(200);
    expect((await page(slug('bar'), 'en').expect(200)).body.hasEnglish).toBe(true);
    expect((await sitemap()).find((entry) => entry.slug === slug('bar'))?.hasEnglish).toBe(true);
  });

  it('answers 422 on language when a menu with twins is made English, and keeps the content', async () => {
    const current = await read();
    expect(current.content.en).toEqual({ note: 'Ask us' });
    const refused = await patch({ revision: current.revision, language: 'EN' }).expect(422);
    expect(refused.body.errors).toEqual([
      { path: 'language', message: 'Remove the English texts first' },
    ]);
    // Twins and language EN together: the twins are refused where they are.
    const together = await patch({
      revision: current.revision,
      language: 'EN',
      content: { en: { note: 'x' }, categories: [{ name: 'A', items: [] }] },
    }).expect(422);
    expect(together.body.errors[0].path).toBe('content.en');
    expect((await read()).revision).toBe(current.revision);
  });

  it('refuses twins in PUT content for a menu in English, and lets it turn English once clean', async () => {
    const current = await read();
    const clean = { categories: [{ name: 'Starters', items: [{ name: 'Croquettes' }] }] };
    const english = await patch({
      revision: current.revision,
      language: 'EN',
      content: clean,
    }).expect(200);
    expect(english.body.language).toBe('EN');
    const put = await request(server())
      .put(`/v1/menus/${menuId}/content`)
      .set(auth)
      .set(from())
      .send({
        revision: english.body.revision,
        content: { categories: [{ name: 'A', items: [{ name: 'x', en: { name: 'y' } }] }] },
      })
      .expect(422);
    expect(put.body.errors[0].path).toBe('content.categories.0.items.0.en');
    const lang = await page(slug('bar'), 'en').expect(200);
    expect(lang.body).toMatchObject({ language: 'EN', textsLanguage: 'EN', hasEnglish: false });
  });

  it('computes hasEnglish in the sitemap in SQL, by the same rule as the page', async () => {
    const owner = await prisma.user.create({
      data: {
        email: `e2e-menu-en-sm-${tag}@codeqlick.test`,
        name: 'Sitemap',
        role: Role.CLIENT,
        passwordHash: 'x',
      },
    });
    const rows: Array<[string, unknown, boolean]> = [
      ['sm-plain', { categories: [{ key: 'cat00001', name: 'A', items: [] }] }, false],
      [
        'sm-item',
        {
          categories: [
            {
              key: 'cat00001',
              name: 'A',
              items: [{ key: 'it000001', name: 'x', en: { name: 'x' } }],
            },
          ],
        },
        true,
      ],
      [
        'sm-hidden',
        {
          categories: [
            {
              key: 'cat00001',
              name: 'A',
              en: { name: 'a' },
              items: [{ key: 'it000001', name: 'x', hidden: true, en: { name: 'x' } }],
            },
            { key: 'cat00002', name: 'B', items: [{ key: 'it000002', name: 'y' }] },
          ],
        },
        false,
      ],
      [
        'sm-cat',
        {
          categories: [
            {
              key: 'cat00001',
              name: 'A',
              en: { name: 'a' },
              items: [
                { key: 'it000001', name: 'x', hidden: true },
                { key: 'it000002', name: 'y' },
              ],
            },
          ],
        },
        true,
      ],
      ['sm-top', { en: { title: 'T' }, categories: [] }, true],
      ['sm-bad', { categories: 'oops' }, false],
    ];
    for (const [name, content, _expected] of rows) {
      await prisma.menu.create({
        data: {
          ownerId: owner.id,
          slug: slug(name),
          businessName: name,
          language: 'ES',
          title: 'Carta',
          content: content as never,
        },
      });
    }
    const listed = await sitemap();
    const found = rows.map(([name]) => listed.find((item) => item.slug === slug(name))?.hasEnglish);
    expect(found).toEqual(rows.map(([, , expected]) => expected));
    // The page agrees with the sitemap.
    const pages = await Promise.all(
      rows.map(async ([name]) => (await page(slug(name)).expect(200)).body.hasEnglish),
    );
    expect(pages).toEqual(rows.map(([, , expected]) => expected));
  });

  it('leaves a menu of part 1 as it was, with hasEnglish false', async () => {
    const owner = await prisma.user.create({
      data: {
        email: `e2e-menu-en-p1-${tag}@codeqlick.test`,
        name: 'Part one',
        role: Role.CLIENT,
        passwordHash: 'x',
      },
    });
    const content = {
      categories: [
        { key: 'cat00001', name: 'A', items: [{ key: 'it000001', name: 'x', price: '3' }] },
      ],
    };
    await prisma.menu.create({
      data: {
        ownerId: owner.id,
        slug: slug('parte1'),
        businessName: 'P1',
        language: 'ES',
        title: 'Carta',
        content,
      },
    });
    const body = (await page(slug('parte1'), 'en').expect(200)).body;
    expect(body).toMatchObject({ hasEnglish: false, textsLanguage: 'ES', title: 'Carta' });
    expect(JSON.stringify(body.content)).toBe(JSON.stringify(content));
  });
});
