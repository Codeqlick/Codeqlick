import { Injectable } from '@nestjs/common';
import type { Locale, MenuSubscription, Prisma, User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

/** The account a plan belongs to, for its emails and the log. */
export interface PlanAccount {
  id: string;
  name: string;
  email: string;
  locale: Locale;
}

export interface PlanChange {
  before: MenuSubscription;
  /** Null when nothing was written. */
  after: MenuSubscription | null;
}

/** Accounts' Menu paid plans (architecture 4.20, 3e). */
@Injectable()
export class MenuBillingRepository {
  constructor(private readonly prisma: PrismaService) {}

  find(userId: string): Promise<MenuSubscription | null> {
    return this.prisma.menuSubscription.findUnique({ where: { userId } });
  }

  findByCustomer(stripeCustomerId: string): Promise<MenuSubscription | null> {
    return this.prisma.menuSubscription.findUnique({ where: { stripeCustomerId } });
  }

  account(userId: string): Promise<PlanAccount | null> {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true, locale: true },
    });
  }

  /** The account's row, created with this customer when it has none (an existing one is kept). */
  createIfMissing(userId: string, stripeCustomerId: string): Promise<MenuSubscription> {
    return this.prisma.menuSubscription.upsert({
      where: { userId },
      create: { userId, stripeCustomerId },
      update: {},
    });
  }

  /**
   * Changes the account's row under a lock, so two webhook deliveries at once can't both see the
   * plan as it was (and send the same email twice). `decide` returns null to write nothing; null
   * is returned when the account has no row.
   */
  change(
    userId: string,
    decide: (current: MenuSubscription) => Prisma.MenuSubscriptionUpdateInput | null,
  ): Promise<PlanChange | null> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT user_id FROM menu_subscriptions WHERE user_id = ${userId}::uuid FOR UPDATE`;
      const before = await tx.menuSubscription.findUnique({ where: { userId } });
      if (!before) return null;
      const data = decide(before);
      if (!data) return { before, after: null };
      return { before, after: await tx.menuSubscription.update({ where: { userId }, data }) };
    });
  }

  /**
   * The rows of every account that deleting this one removes: its own, and those of the people of
   * its company (a main client account takes them with it).
   */
  removedWith(
    userId: string,
  ): Promise<Array<MenuSubscription & { user: Pick<User, 'name' | 'email' | 'locale'> }>> {
    return this.prisma.menuSubscription.findMany({
      where: { OR: [{ userId }, { user: { memberOfId: userId } }] },
      include: { user: { select: { name: true, email: true, locale: true } } },
      orderBy: { createdAt: 'asc' },
    });
  }
}
