/**
 * Emails of a paid plan ended because the team deleted what it paid for (architecture 4.13,
 * decision 166): the payer is told, and the team gets what to refund.
 */
import type { ApiLocale } from '../../common/schemas/common.schemas.js';
import type { Locale as DbLocale } from '../../generated/prisma/client.js';
import { renderEmail } from '../mail/email-layout.js';
import type { MailMessage } from '../mail/mail.service.js';

export type DeletedThing = 'project' | 'site' | 'account';

/** Someone who paid, as stored. */
export interface Payer {
  name: string;
  email: string;
  locale: DbLocale;
}

export interface PlanName {
  es: string;
  en: string;
}

/** The unused part of the month, VAT included; `null` when it couldn't be worked out. */
export type Unused = { amountCents: number; currency: string } | null;

const THINGS: Record<DeletedThing, { es: string; en: string; team: string }> = {
  project: { es: 'el proyecto', en: 'the project', team: 'the project' },
  site: { es: 'la web', en: 'the website', team: 'the website' },
  account: { es: 'tu cuenta', en: 'your account', team: 'the account' },
};

/** Names are what people typed: without the scheme, the layout makes no link of them. */
const plain = (value: string) => value.replace(/https?:\/\//gi, '');

export function planEndedClientEmail(
  person: { name: string; email: string; locale: ApiLocale },
  plan: PlanName,
  thing: DeletedThing,
  unused: Unused,
  siteUrl: string,
): MailMessage {
  const es = person.locale === 'es';
  const name = { es: plain(plan.es), en: plain(plan.en) };
  const intro = [
    es
      ? `Hemos cancelado ${name.es} porque damos de baja ${THINGS[thing].es}. No se te cobrará ningún mes más.`
      : `We've cancelled ${name.en} because we are deleting ${THINGS[thing].en}. You won't be charged again.`,
  ];
  if (unused === null || unused.amountCents > 0) {
    intro.push(
      es
        ? 'Salvo que la baja se deba a un incumplimiento de las condiciones, te devolveremos la parte del mes que no has usado, al medio con el que pagaste.'
        : "Unless it is due to a breach of the terms, we'll refund the part of the month you haven't used, to the way you paid.",
    );
  }
  return {
    to: person.email,
    subject: es ? `Hemos cancelado ${name.es}` : `We've cancelled ${name.en}`,
    ...renderEmail(
      {
        locale: person.locale,
        preheader: intro[0]!,
        title: es ? 'Plan cancelado' : 'Plan cancelled',
        greeting: es ? `Hola ${person.name}:` : `Hi ${person.name},`,
        intro,
        note: es
          ? 'Si no esperabas este email, respóndenos y lo miramos.'
          : "If you didn't expect this email, reply and we'll look into it.",
      },
      siteUrl,
    ),
  };
}

/** To the team inbox (English, like the other team notifications). */
export function planEndedTeamEmail(
  to: string,
  plan: PlanName,
  thing: DeletedThing,
  payer: string,
  unused: Unused,
  subscriptions: string[],
  siteUrl: string,
): MailMessage {
  const amount =
    unused &&
    new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency: unused.currency.toUpperCase(),
    }).format(unused.amountCents / 100);
  const name = plain(plan.en);
  const subject = !unused
    ? `Refund to work out: ${name}`
    : unused.amountCents > 0
      ? `Refund ${amount}: ${name}`
      : `Cancelled, nothing to refund: ${name}`;
  const refund = !unused
    ? "The unused part of the month couldn't be worked out: check it in Stripe and refund it, unless the client broke the terms."
    : unused.amountCents > 0
      ? `Unused part of the month: ${amount}. Refund it in Stripe's dashboard, unless the client broke the terms.`
      : 'Nothing was paid for the time left: there is nothing to refund.';
  const intro = [
    `${plain(payer)}: ${name} was cancelled because ${THINGS[thing].team} is being deleted.`,
    refund,
  ];
  return {
    to,
    subject,
    ...renderEmail(
      {
        locale: 'en',
        preheader: refund,
        title: subject,
        intro,
        details: [['Subscription', subscriptions.join(', ')]],
        button: {
          label: 'Open in Stripe',
          url: `https://dashboard.stripe.com/subscriptions/${subscriptions[0]}`,
        },
      },
      siteUrl,
    ),
  };
}
