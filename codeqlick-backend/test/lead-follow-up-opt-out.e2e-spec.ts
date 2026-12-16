import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { SitePreviewsRepository } from '../src/modules/managed-sites/site-previews.repository.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

// Decision 156: the repository queries behind the follow-up opt-out, against the real database.
const tag = randomUUID().slice(0, 8);
const DAY_MS = 86_400_000;
const optedOutLead = `e2e-oo-out-${tag}@codeqlick.test`;
const controlLead = `e2e-oo-ctl-${tag}@codeqlick.test`;
const mixedStored = `E2E-OO-Mixed-${tag}@Codeqlick.test`;
const underscoreStored = `e2e-oo-axb-${tag}@codeqlick.test`;
const underscoreAsked = `e2e-oo-a_b-${tag}@codeqlick.test`;

describe('Lead follow-up opt-out queries (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let repository: SitePreviewsRepository;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    repository = app.get(SitePreviewsRepository);
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.lead.deleteMany({
        where: { email: { contains: `-${tag}@`, mode: 'insensitive' } },
      });
    }
    await app?.close();
  });

  it('leaves out of the due follow-ups a lead that opted out itself', async () => {
    const builtAt = new Date(Date.now() - 4 * DAY_MS);
    const due = (name: string, email: string, slug: string) => ({
      name,
      email,
      message: 'x',
      previewSlug: `${slug}-${tag}`,
      previewStatus: 'READY' as const,
      previewBuiltAt: builtAt,
    });
    const out = await prisma.lead.create({
      data: {
        ...due('Out', optedOutLead, 'oo-out'),
        followUpsOptedOutAt: new Date(),
      },
    });
    const control = await prisma.lead.create({ data: due('Control', controlLead, 'oo-ctl') });

    const ids = (await repository.followUpsDue(new Date())).map((lead) => lead.id);

    expect(ids).toContain(control.id);
    expect(ids).not.toContain(out.id);
  });

  it('matches an opted-out address exactly, whatever its case', async () => {
    await prisma.lead.create({
      data: { name: 'Mixed', email: mixedStored, message: 'x', followUpsOptedOutAt: new Date() },
    });

    const found = await repository.optedOutEmails([
      mixedStored.toLowerCase(),
      mixedStored.toUpperCase(),
      controlLead,
    ]);

    expect(found).toEqual(new Set([mixedStored.toLowerCase()]));
  });

  it('does not treat _ in an address as a wildcard', async () => {
    await prisma.lead.create({
      data: {
        name: 'Axb',
        email: underscoreStored,
        message: 'x',
        followUpsOptedOutAt: new Date(),
      },
    });
    expect(underscoreAsked).toContain('a_b');

    const found = await repository.optedOutEmails([underscoreAsked, underscoreStored]);

    expect(found).toEqual(new Set([underscoreStored]));
  });
});
