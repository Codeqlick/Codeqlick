import { Injectable } from '@nestjs/common';
import type { EmailOptOutKind, Locale } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { ColumnEmailKind } from './email-kinds.js';

export interface PreferenceUser {
  id: string;
  email: string;
  locale: Locale;
  weeklyDigest: boolean;
  monthlyReport: boolean;
}

export interface PreferenceLead {
  id: string;
  email: string | null;
  locale: Locale;
  followUpsOptedOutAt: Date | null;
}

/** Persistence of the optional-email switches (architecture 4.3 "Email settings", decision 152). */
@Injectable()
export class EmailPreferencesRepository {
  constructor(private readonly prisma: PrismaService) {}

  findUser(id: string): Promise<PreferenceUser | null> {
    return this.prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, locale: true, weeklyDigest: true, monthlyReport: true },
    });
  }

  /** The Cloud kinds the person turned off. */
  async optOuts(userId: string): Promise<EmailOptOutKind[]> {
    const rows = await this.prisma.userEmailOptOut.findMany({
      where: { userId },
      select: { kind: true },
    });
    return rows.map((row) => row.kind);
  }

  /** Every Cloud kind each of these people turned off. */
  optOutsOf(userIds: string[]): Promise<{ userId: string; kind: EmailOptOutKind }[]> {
    return this.prisma.userEmailOptOut.findMany({
      where: { userId: { in: userIds } },
      select: { userId: true, kind: true },
    });
  }

  /** Which of these people turned the Cloud kind off. */
  async optedOut(userIds: string[], kind: EmailOptOutKind): Promise<string[]> {
    const rows = await this.prisma.userEmailOptOut.findMany({
      where: { userId: { in: userIds }, kind },
      select: { userId: true },
    });
    return rows.map((row) => row.userId);
  }

  /** Which of these people turned the column's email off. */
  async columnOff(userIds: string[], kind: ColumnEmailKind): Promise<string[]> {
    const rows = await this.prisma.user.findMany({
      where: { id: { in: userIds }, [kind]: false },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** False instead of an error when the user no longer exists. */
  async setColumns(
    id: string,
    data: { weeklyDigest?: boolean; monthlyReport?: boolean },
  ): Promise<boolean> {
    const result = await this.prisma.user.updateMany({ where: { id }, data });
    return result.count === 1;
  }

  /** Turns a Cloud kind off; the same when it already was. False when the user is gone. */
  async addOptOut(userId: string, kind: EmailOptOutKind): Promise<boolean> {
    const inserted = await this.prisma.$executeRaw`
      INSERT INTO "user_email_opt_outs" ("id", "user_id", "kind")
      SELECT gen_random_uuid(), u."id", ${kind}::"email_opt_out_kind"
      FROM "users" u WHERE u."id" = ${userId}::uuid
      ON CONFLICT ("user_id", "kind") DO NOTHING`;
    if (inserted > 0) return true;
    return (await this.prisma.user.count({ where: { id: userId } })) === 1;
  }

  /** Turns a Cloud kind back on; the same when it already was. */
  async removeOptOut(userId: string, kind: EmailOptOutKind): Promise<void> {
    await this.prisma.userEmailOptOut.deleteMany({ where: { userId, kind } });
  }

  /** The lead behind a follow-up email link (decision 156). */
  findLead(id: string): Promise<PreferenceLead | null> {
    return this.prisma.lead.findUnique({
      where: { id },
      select: { id: true, email: true, locale: true, followUpsOptedOutAt: true },
    });
  }

  /** Sets the opt-out date once (a second call keeps the first); false when the lead is gone. */
  async optLeadOut(id: string, now: Date): Promise<boolean> {
    const result = await this.prisma.lead.updateMany({
      where: { id, followUpsOptedOutAt: null },
      data: { followUpsOptedOutAt: now },
    });
    if (result.count > 0) return true;
    return (await this.prisma.lead.count({ where: { id } })) === 1;
  }

  /** Clears the opt-out; false when the lead is gone. */
  async optLeadIn(id: string): Promise<boolean> {
    const result = await this.prisma.lead.updateMany({
      where: { id },
      data: { followUpsOptedOutAt: null },
    });
    return result.count === 1;
  }
}
