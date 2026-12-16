import { Injectable, NotFoundException } from '@nestjs/common';
import { toApiLocale, type ApiLocale } from '../../common/schemas/common.schemas.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { EMAIL_KINDS, KIND_OF_TOKEN, isColumnKind, type EmailKind } from './email-kinds.js';
import { EmailPreferencesRepository, type PreferenceUser } from './email-preferences.repository.js';
import {
  maskEmail,
  verifyUnsubscribeToken,
  LEAD_FOLLOW_UP_KIND,
  type LeadFollowUpClaim,
  type UnsubscribeClaim,
  type UnsubscribeKind,
} from './unsubscribe-token.js';

/** What the website's unsubscribe page shows and changes (architecture 4.3, decision 70). */
export interface EmailPreference {
  kind: UnsubscribeKind | typeof LEAD_FOLLOW_UP_KIND;
  subscribed: boolean;
  /** Masked (`l***@example.com`): the link must not reveal whose it is. */
  email: string;
}

/** `GET` / `PATCH /auth/preferences` (decision 152): every optional email, true when on. */
export interface EmailSettings {
  /** The language of their emails (read only here: `PATCH /auth/me` changes it). */
  locale: ApiLocale;
  emails: Record<EmailKind, boolean>;
}

/** One answer for a forged token and a deleted account, so links reveal nothing. */
const NOT_FOUND = 'Unsubscribe link not found';

/**
 * The switches of the optional emails (architecture 4.3 "Email settings", decision 152): the
 * unsubscribe links, the account site's notifications page and, for every sender, the one filter
 * `allows`. Deactivated accounts are treated like any other: the preference is just stored.
 */
@Injectable()
export class EmailPreferencesService {
  constructor(
    private readonly repository: EmailPreferencesRepository,
    private readonly config: AppConfigService,
  ) {}

  /**
   * Of the candidate recipients a sender computed, those whose switch for this kind is on. Runs
   * after the sender's own rules (team or project settings, roles, `isActive`) and never widens
   * them. The order is kept.
   */
  async allows(userIds: string[], kind: EmailKind): Promise<string[]> {
    if (userIds.length === 0) return [];
    const off = new Set(
      isColumnKind(kind)
        ? await this.repository.columnOff(userIds, kind)
        : await this.repository.optedOut(userIds, kind),
    );
    return userIds.filter((id) => !off.has(id));
  }

  /** The Cloud email kinds each of these people turned off, by user id (sorted; absent when none). */
  async offKinds(userIds: string[]): Promise<Map<string, string[]>> {
    const byUser = new Map<string, string[]>();
    if (userIds.length === 0) return byUser;
    for (const row of await this.repository.optOutsOf(userIds)) {
      byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row.kind]);
    }
    for (const kinds of byUser.values()) kinds.sort();
    return byUser;
  }

  /** `allows` for a list of people. */
  async filter<T extends { id: string }>(people: T[], kind: EmailKind): Promise<T[]> {
    const allowed = new Set(
      await this.allows(
        people.map((person) => person.id),
        kind,
      ),
    );
    return people.filter((person) => allowed.has(person.id));
  }

  /** A person's own settings. */
  async settings(userId: string): Promise<EmailSettings> {
    const user = await this.repository.findUser(userId);
    if (!user) throw new NotFoundException('User not found');
    return { locale: toApiLocale(user.locale), emails: await this.read(user) };
  }

  /** Turns the given kinds on or off (idempotent) and returns every setting. */
  async update(
    userId: string,
    changes: Partial<Record<EmailKind, boolean>>,
  ): Promise<EmailSettings> {
    for (const kind of EMAIL_KINDS) {
      const on = changes[kind];
      if (on !== undefined) await this.store(userId, kind, on);
    }
    return this.settings(userId);
  }

  /** What a token is about, without changing anything (link scanners open it). */
  async get(token: string): Promise<EmailPreference> {
    const claim = this.claim(token);
    if ('leadId' in claim) {
      const lead = await this.leadOf(claim);
      return {
        kind: claim.kind,
        subscribed: lead.followUpsOptedOutAt === null,
        email: maskEmail(lead.email),
      };
    }
    const user = await this.repository.findUser(claim.userId);
    if (!user) throw new NotFoundException(NOT_FOUND);
    const emails = await this.read(user);
    return {
      kind: claim.kind,
      subscribed: emails[KIND_OF_TOKEN[claim.kind]],
      email: maskEmail(user.email),
    };
  }

  /** Turns the token's email on or off; the same answer when it already was. */
  async set(token: string, subscribed: boolean): Promise<EmailPreference> {
    const claim = this.claim(token);
    if ('leadId' in claim) {
      const lead = await this.leadOf(claim);
      const stored = subscribed
        ? await this.repository.optLeadIn(lead.id)
        : await this.repository.optLeadOut(lead.id, new Date());
      if (!stored) throw new NotFoundException(NOT_FOUND);
      return { kind: claim.kind, subscribed, email: maskEmail(lead.email) };
    }
    const user = await this.repository.findUser(claim.userId);
    if (!user) throw new NotFoundException(NOT_FOUND);
    // Deleted since it was read: the same answer as a deleted account.
    if (!(await this.store(user.id, KIND_OF_TOKEN[claim.kind], subscribed))) {
      throw new NotFoundException(NOT_FOUND);
    }
    return { kind: claim.kind, subscribed, email: maskEmail(user.email) };
  }

  /**
   * The website's page of a link opened in a browser (`GET /email/unsubscribe`), in the account's
   * language. Changes nothing; a wrong token still goes to the page, which says the link is invalid.
   */
  async pageUrl(token: string): Promise<string> {
    const claim = verifyUnsubscribeToken(token, this.config.jwtAccessSecret);
    const person = !claim
      ? null
      : 'leadId' in claim
        ? await this.repository.findLead(claim.leadId)
        : await this.repository.findUser(claim.userId);
    const locale: ApiLocale = person ? toApiLocale(person.locale) : 'en';
    const site = this.config.siteUrl.replace(/\/+$/, '');
    return `${site}/${locale}/email/unsubscribe?token=${encodeURIComponent(token)}`;
  }

  /** The provider's one-click `POST`: turns the token's email off. */
  async unsubscribe(token: string): Promise<void> {
    await this.set(token, false);
  }

  /** False when the user no longer exists. */
  private async store(userId: string, kind: EmailKind, on: boolean): Promise<boolean> {
    if (isColumnKind(kind)) return this.repository.setColumns(userId, { [kind]: on });
    if (on) {
      await this.repository.removeOptOut(userId, kind);
      return true;
    }
    return this.repository.addOptOut(userId, kind);
  }

  private async read(user: PreferenceUser): Promise<Record<EmailKind, boolean>> {
    const off = new Set<string>(await this.repository.optOuts(user.id));
    const emails = {} as Record<EmailKind, boolean>;
    for (const kind of EMAIL_KINDS) {
      emails[kind] = isColumnKind(kind) ? user[kind] : !off.has(kind);
    }
    return emails;
  }

  /** A lead with an address; a deleted lead and a prospect without one answer like a bad link. */
  private async leadOf(
    claim: LeadFollowUpClaim,
  ): Promise<{ id: string; email: string; followUpsOptedOutAt: Date | null }> {
    const lead = await this.repository.findLead(claim.leadId);
    if (!lead?.email) throw new NotFoundException(NOT_FOUND);
    return { id: lead.id, email: lead.email, followUpsOptedOutAt: lead.followUpsOptedOutAt };
  }

  private claim(token: string): UnsubscribeClaim | LeadFollowUpClaim {
    const claim = verifyUnsubscribeToken(token, this.config.jwtAccessSecret);
    if (!claim) throw new NotFoundException(NOT_FOUND);
    return claim;
  }
}
