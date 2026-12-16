import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AppConfigService } from '../../config/app-config.service.js';
import { toApiLocale, toDbLocale, type ApiLocale } from '../../common/schemas/common.schemas.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import { pageToSkipTake, paginate, type Paginated } from '../../common/types/paginated.js';
import {
  LeadStatus,
  type LeadReply as LeadReplyRow,
  type Lead as LeadRow,
  type Prisma,
} from '../../generated/prisma/client.js';
import { ActivityService } from '../activity/activity.service.js';
import { MailService, type MailMessage } from '../mail/mail.service.js';
import { leadsToCsv } from './leads-csv.js';
import { leadAcknowledgementEmail, leadNotificationEmail, leadReplyEmail } from './lead-emails.js';
import { BriefsService } from '../briefs/briefs.service.js';
import { ProjectsService } from '../projects/projects.service.js';
import { UsersService } from '../users/users.service.js';
import { LeadsRepository } from './leads.repository.js';
import type {
  CreateLeadInput,
  ConvertLeadInput,
  CreateLeadReplyInput,
  ListLeadsQuery,
  UpdateLeadInput,
} from './leads.schemas.js';

/** Most rows a CSV export returns. */
export const EXPORT_LIMIT = 10_000;

export interface Lead {
  id: string;
  name: string;
  /** Null only for a prospect the team added without one. */
  email: string | null;
  company: string | null;
  budget: string | null;
  projectType: string | null;
  message: string;
  locale: ApiLocale;
  status: LeadRow['status'];
  notes: string | null;
  lostReason: LeadRow['lostReason'];
  /** `yyyy-mm-dd`, or null. */
  followUpOn: string | null;
  /** The client account it became, once converted. */
  clientId: string | null;
  /** The basic-website request it came from, if any (see managed-sites/site-request.ts). */
  siteRequest: unknown;
  /** The request's instant preview (architecture 8.2), when one was made. */
  preview: {
    url: string;
    status: 'BUILDING' | 'READY' | 'FAILED' | 'REMOVED';
    builtAt: string | null;
    /** When the requester was asked what they think of it (once, a few days after). */
    followUpAt: string | null;
  } | null;
  /** When they turned the follow-up emails off from their link (decision 156); read only. */
  followUpsOptedOutAt: string | null;
  /** The proposal drafted from the request ("Preparar propuesta"). */
  proposalId: string | null;
  /** Added by the team (architecture 8.2): never emailed automatically. */
  prospect: boolean;
  createdAt: string;
  updatedAt: string;
}

/** `previewDomain`: SITES_PREVIEW_DOMAIN, where request previews are served. */
export function toLead(row: LeadRow, previewDomain: string): Lead {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    company: row.company,
    budget: row.budget,
    projectType: row.projectType,
    message: row.message,
    locale: toApiLocale(row.locale),
    status: row.status,
    notes: row.notes,
    lostReason: row.lostReason,
    followUpOn: row.followUpOn?.toISOString().slice(0, 10) ?? null,
    clientId: row.clientId,
    siteRequest: row.siteRequest ?? null,
    preview:
      row.previewSlug && row.previewStatus
        ? {
            url: `https://${row.previewSlug}.${previewDomain}`,
            status: row.previewStatus,
            builtAt: row.previewBuiltAt?.toISOString() ?? null,
            followUpAt: row.previewFollowUpAt?.toISOString() ?? null,
          }
        : null,
    followUpsOptedOutAt: row.followUpsOptedOutAt?.toISOString() ?? null,
    proposalId: row.proposalId,
    prospect: row.createdById !== null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface ConvertedLead {
  lead: Lead;
  client: { id: string; created: boolean; registered: boolean; invitationSent?: boolean };
  project: { id: string; name: string };
}

export interface LeadReply {
  id: string;
  subject: string;
  body: string;
  author: { name: string };
  createdAt: string;
}

/** A sent reply, with the lead's status afterwards (a first reply moves NEW to TALKING). */
export interface SentLeadReply {
  reply: LeadReply;
  lead: Lead;
}

/** The lead's email; a prospect without one can't be written to or become a client yet. */
export function emailOf(lead: Pick<Lead, 'email'>): string {
  if (!lead.email) throw new BadRequestException("Add the lead's email first");
  return lead.email;
}

function toLeadReply(row: LeadReplyRow): LeadReply {
  return {
    id: row.id,
    subject: row.subject,
    body: row.body,
    author: { name: row.authorName },
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class LeadsService {
  private readonly logger = new Logger(LeadsService.name);

  constructor(
    private readonly repository: LeadsRepository,
    private readonly mail: MailService,
    private readonly config: AppConfigService,
    private readonly activity: ActivityService,
    private readonly users: UsersService,
    private readonly projects: ProjectsService,
    private readonly briefs: BriefsService,
  ) {}

  /**
   * "Convert to client": the lead's person gets a client account (an existing one is reused, else
   * one is prepared unregistered and they are invited to create it, decision 17), a project is opened for them in Discovery,
   * and the lead is marked WON and linked to the account.
   */
  async convert(actor: AuthUser, id: string, input: ConvertLeadInput): Promise<ConvertedLead> {
    const existing = await this.get(id);
    if (existing.clientId) throw new ConflictException('This lead is already a client');
    const email = emailOf(existing);
    const client = await this.users.findOrCreateClient(
      actor,
      { email, name: existing.name, locale: existing.locale },
      'project',
    );
    const project = await this.projects.create(actor, {
      clientId: client.id,
      name: input.projectName ?? existing.company ?? existing.name,
      phase: 'DISCOVERY',
      progress: 0,
    });
    // The new project asks for its brief: the portal shows it, the welcome email brings them in.
    await this.briefs.request(actor, project.id, false);
    const lead = toLead(
      await this.repository.update(id, {
        status: 'WON',
        lostReason: null,
        followUpOn: null,
        client: { connect: { id: client.id } },
      }),
      this.config.sitesPreviewDomain,
    );
    await this.activity.record(actor, {
      action: 'lead.converted',
      targetId: id,
      targetLabel: lead.name,
      details: { project: project.name },
    });
    return {
      lead,
      client,
      project: { id: project.id, name: project.name },
    };
  }

  /** `siteRequest`: the structured request when it came from the basic-website request form. */
  /** `previewSlug`: the instant preview a website request is getting (SitePreviewsService). */
  async create(
    input: CreateLeadInput,
    siteRequest?: Prisma.InputJsonValue,
    previewSlug?: string,
  ): Promise<{ id: string }> {
    if (input.website && input.website.trim() !== '') {
      // Honeypot hit: pretend success so bots learn nothing.
      this.logger.warn('Lead honeypot triggered; submission discarded');
      return { id: randomUUID() };
    }

    const row = await this.repository.create({
      name: input.name,
      email: input.email.trim().toLowerCase(),
      company: input.company ?? null,
      budget: input.budget ?? null,
      projectType: input.projectType ?? null,
      message: input.message,
      locale: toDbLocale(input.locale),
      ...(siteRequest ? { siteRequest } : {}),
      ...(previewSlug ? { previewSlug, previewStatus: 'BUILDING' as const } : {}),
    });

    const lead = { ...toLead(row, this.config.sitesPreviewDomain), email: row.email! };
    this.sendInBackground(
      leadNotificationEmail(this.config.leadsNotifyTo, lead, this.config.siteUrl),
      'notification',
    );
    this.sendInBackground(leadAcknowledgementEmail(lead, this.config.siteUrl), 'acknowledgement');
    return { id: row.id };
  }

  /**
   * A lead from a free website check (architecture 4.12) or Security check (4.19): the check's own emails are the
   * acknowledgement and the team's notification, so none of the contact form's are sent.
   */
  async createQuietly(input: {
    name: string;
    email: string;
    company: string;
    message: string;
    locale: ApiLocale;
    /** `security` for the free Security check (architecture 4.19). */
    projectType?: 'web' | 'security';
  }): Promise<{ id: string }> {
    const row = await this.repository.create({
      name: input.name,
      email: input.email.trim().toLowerCase(),
      company: input.company,
      projectType: input.projectType ?? 'web',
      message: input.message,
      locale: toDbLocale(input.locale),
    });
    return { id: row.id };
  }

  /**
   * A business the team adds itself, with the website request its preview is built from
   * (architecture 8.2): nobody is emailed.
   */
  async createProspect(
    actor: AuthUser,
    input: {
      name: string;
      email: string | null;
      company: string;
      message: string;
      locale: ApiLocale;
      siteRequest: Prisma.InputJsonValue;
      previewSlug: string;
    },
  ): Promise<{ id: string }> {
    const row = await this.repository.create({
      name: input.name,
      email: input.email?.trim().toLowerCase() ?? null,
      company: input.company,
      projectType: 'web',
      message: input.message,
      locale: toDbLocale(input.locale),
      siteRequest: input.siteRequest,
      previewSlug: input.previewSlug,
      previewStatus: 'BUILDING',
      createdBy: { connect: { id: actor.id } },
    });
    await this.activity.record(actor, {
      action: 'lead.created',
      targetId: row.id,
      targetLabel: input.company,
    });
    return { id: row.id };
  }

  /** The lead's website request, edited by the team: its message is the request's summary. */
  async replaceRequest(id: string, siteRequest: Prisma.InputJsonValue, message: string) {
    await this.get(id);
    await this.repository.update(id, { siteRequest, message, projectType: 'web' });
  }

  /** Deletes the lead (its preview is taken down first by SitePreviewsService). */
  async delete(actor: AuthUser, id: string): Promise<void> {
    const lead = await this.get(id);
    await this.repository.delete(id);
    await this.activity.record(actor, {
      action: 'lead.deleted',
      targetId: id,
      targetLabel: lead.company ?? lead.name,
    });
  }

  /**
   * A call booked from the website: the open lead with that email moves to the CALL stage (or a
   * new one starts there), with the call's day as its follow-up. No emails: the booking sends its own.
   */
  async fromBooking(input: {
    name: string;
    email: string;
    company: string | null;
    message: string | null;
    locale: ApiLocale;
    day: string;
  }): Promise<{ id: string }> {
    const email = input.email.trim().toLowerCase();
    const followUpOn = new Date(`${input.day}T00:00:00Z`);
    const open = await this.repository.findOpenByEmail(email);
    if (open) {
      await this.repository.update(open.id, { status: LeadStatus.CALL, followUpOn });
      return { id: open.id };
    }
    const row = await this.repository.create({
      name: input.name,
      email,
      company: input.company,
      message: input.message ?? '(Call booked from the website)',
      locale: toDbLocale(input.locale),
      status: LeadStatus.CALL,
      followUpOn,
    });
    return { id: row.id };
  }

  async list(query: ListLeadsQuery): Promise<Paginated<Lead>> {
    const { skip, take } = pageToSkipTake(query.page, query.pageSize);
    const { items, total } = await this.repository.list(
      { status: query.status, q: query.q || undefined },
      skip,
      take,
    );
    return paginate(
      items.map((row) => toLead(row, this.config.sitesPreviewDomain)),
      total,
      query.page,
      query.pageSize,
    );
  }

  /** All leads matching the list filters as CSV (capped at EXPORT_LIMIT rows). */
  async exportCsv(query: Pick<ListLeadsQuery, 'status' | 'q'>): Promise<string> {
    const rows = await this.repository.listAll(
      { status: query.status, q: query.q || undefined },
      EXPORT_LIMIT,
    );
    return leadsToCsv(rows.map((row) => toLead(row, this.config.sitesPreviewDomain)));
  }

  async get(id: string): Promise<Lead> {
    const row = await this.repository.findById(id);
    if (!row) throw new NotFoundException('Lead not found');
    return toLead(row, this.config.sitesPreviewDomain);
  }

  async update(actor: AuthUser, id: string, input: UpdateLeadInput): Promise<Lead> {
    const existing = await this.get(id);
    const data: Prisma.LeadUpdateInput = {};
    if (input.status !== undefined) data.status = input.status;
    if (input.notes !== undefined) data.notes = input.notes;
    if (input.name !== undefined) data.name = input.name;
    if (input.company !== undefined) data.company = input.company || null;
    if (input.email !== undefined) {
      if (input.email === null && !existing.prospect) {
        throw new BadRequestException('A lead from the website keeps its email');
      }
      data.email = input.email?.trim().toLowerCase() ?? null;
    }
    if (input.followUpOn !== undefined) {
      data.followUpOn =
        input.followUpOn === null ? null : new Date(`${input.followUpOn}T00:00:00Z`);
    }
    // A reason only means something while the lead is lost.
    const status = input.status ?? existing.status;
    if (status !== 'LOST') data.lostReason = null;
    else if (input.lostReason !== undefined) data.lostReason = input.lostReason;
    const lead = toLead(await this.repository.update(id, data), this.config.sitesPreviewDomain);
    await this.activity.record(actor, {
      action: 'lead.updated',
      targetId: id,
      targetLabel: lead.name,
      details:
        input.status !== undefined && input.status !== existing.status
          ? { status: input.status }
          : undefined,
    });
    return lead;
  }

  /** The proposal drafted from the lead's website request: the lead moves to PROPOSAL. */
  async linkProposal(id: string, proposalId: string): Promise<Lead> {
    return toLead(
      await this.repository.update(id, {
        status: LeadStatus.PROPOSAL,
        proposal: { connect: { id: proposalId } },
      }),
      this.config.sitesPreviewDomain,
    );
  }

  async listReplies(id: string): Promise<LeadReply[]> {
    await this.get(id);
    return (await this.repository.listReplies(id)).map(toLeadReply);
  }

  /**
   * Emails an answer to the lead from MAIL_FROM and keeps it in the lead's history. Nothing is
   * stored when the email can't be sent, so the history only shows what the visitor received.
   */
  async reply(actor: AuthUser, id: string, input: CreateLeadReplyInput): Promise<SentLeadReply> {
    const lead = await this.get(id);
    const email = emailOf(lead);
    try {
      await this.mail.send(leadReplyEmail({ ...lead, email }, input, this.config.siteUrl));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to send the reply to a lead: ${reason}`);
      throw new ServiceUnavailableException('The reply could not be sent');
    }
    const saved = await this.repository.addReply({
      leadId: id,
      authorId: actor.id,
      authorName: actor.name,
      subject: input.subject,
      body: input.body,
    });
    await this.activity.record(actor, {
      action: 'lead.replied',
      targetId: id,
      targetLabel: lead.name,
      details: { subject: input.subject },
    });
    return {
      reply: toLeadReply(saved.reply),
      lead: toLead(saved.lead, this.config.sitesPreviewDomain),
    };
  }

  /** Fire-and-forget: mail problems are logged and never fail the request. */
  private sendInBackground(message: MailMessage, kind: string): void {
    let pending: Promise<void>;
    try {
      pending = this.mail.send(message);
    } catch (error) {
      pending = Promise.reject(error);
    }
    pending.catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to send lead ${kind} email: ${reason}`);
    });
  }
}
