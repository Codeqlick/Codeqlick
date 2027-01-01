import { Injectable, NotFoundException } from '@nestjs/common';
import { toApiLocale } from '../../common/schemas/common.schemas.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { CloudTeamsService } from '../cloud/cloud-teams.service.js';
import { projectAddress } from '../cloud/cloud.storage.js';
import { madridToday } from '../proposals/proposals.service.js';
import { UserDetailRepository } from './user-detail.repository.js';
import { toUserDetail, type AdminUserDetail } from './user-detail.js';

/** A person's page in the admin panel (architecture 4.21): read only, it writes nothing. */
@Injectable()
export class UserDetailService {
  constructor(
    private readonly repository: UserDetailRepository,
    private readonly config: AppConfigService,
    private readonly cloud: CloudTeamsService,
  ) {}

  async get(id: string): Promise<AdminUserDetail> {
    const [account, ...rest] = await Promise.all([
      this.repository.findAccount(id),
      this.repository.sessions(id, new Date()),
      this.repository.teams(id),
      this.repository.projects(id),
      this.repository.proposals(id),
      this.repository.tickets(id),
      this.repository.menuPlan(id),
      this.repository.menus(id),
      this.repository.meetingRooms(id),
      this.repository.bookingPages(id),
      this.repository.activity(id),
    ]);
    if (!account) throw new NotFoundException('User not found');
    const [
      sessions,
      teams,
      projects,
      proposals,
      tickets,
      menuPlan,
      menus,
      meetingRooms,
      bookingPages,
      activity,
    ] = rest;
    const storage = await this.cloud.teamStorage(teams.rows.map((row) => row.team.id));
    const locale = toApiLocale(account.locale);
    const domain = this.config.cloudHosting?.domain;
    return toUserDetail(
      {
        account,
        sessions,
        teams: { ...teams, storage },
        projects,
        proposals,
        tickets,
        menuPlan,
        menus,
        meetingRooms,
        bookingPages,
        activity,
      },
      {
        project: (slug) => projectAddress(slug, domain),
        menu: (slug) => `${this.config.webappUrl('menu')}/${slug}`,
        bookingPage: (slug) => `${this.config.webappUrl('citas')}/${locale}/${slug}`,
      },
      madridToday(),
    );
  }
}
