import { Injectable } from '@nestjs/common';
import type { CloudTeam, Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

/** Teams' PRO subscriptions (architecture 4.13 "Plans and billing", decision 46). */
@Injectable()
export class CloudBillingRepository {
  constructor(private readonly prisma: PrismaService) {}

  team(id: string): Promise<CloudTeam | null> {
    return this.prisma.cloudTeam.findUnique({ where: { id } });
  }

  teamByCustomer(customer: string): Promise<CloudTeam | null> {
    return this.prisma.cloudTeam.findUnique({ where: { stripeCustomerId: customer } });
  }

  /**
   * Teams with a Stripe customer that lose every owner with this account: its company's people are
   * deleted with it.
   */
  teamsLeftWithoutOwner(userId: string): Promise<CloudTeam[]> {
    return this.prisma.cloudTeam.findMany({
      where: {
        stripeCustomerId: { not: null },
        members: {
          some: { role: 'OWNER', user: { OR: [{ id: userId }, { memberOfId: userId }] } },
          // No owner who stays.
          none: {
            role: 'OWNER',
            user: {
              id: { not: userId },
              OR: [{ memberOfId: null }, { memberOfId: { not: userId } }],
            },
          },
        },
      },
    });
  }

  /** The team's projects not deleted: with any, its PRO isn't cancelled (decision 166). */
  liveProjects(teamId: string): Promise<number> {
    return this.prisma.cloudProject.count({ where: { teamId, deletedAt: null } });
  }

  update(id: string, data: Prisma.CloudTeamUpdateInput): Promise<CloudTeam> {
    return this.prisma.cloudTeam.update({ where: { id }, data });
  }
}
