/** Emails of Menu's paid plan (architecture 4.20, 3e): plain text + branded HTML, always sent. */
import type { ApiLocale } from '../../common/schemas/common.schemas.js';
import { renderEmail } from '../mail/email-layout.js';
import type { MailMessage } from '../mail/mail.service.js';
import { MENU_PLANS } from './menu-limits.js';

export type MenuPlanEmailKind = 'active' | 'failed' | 'ended';

const day = (date: Date, locale: ApiLocale) =>
  new Intl.DateTimeFormat(locale === 'es' ? 'es-ES' : 'en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Europe/Madrid',
  }).format(date);

/** To the account that pays, in its language. `url` is the Menu app's plan page. */
export function menuPlanOwnerEmail(input: {
  to: string;
  name: string;
  locale: ApiLocale;
  kind: MenuPlanEmailKind;
  periodEnd: Date | null;
  url: string;
  siteUrl: string;
}): MailMessage {
  const es = input.locale === 'es';
  const { FREE, PAID } = MENU_PLANS;
  const { periodEnd } = input;
  const content = {
    active: {
      subject: es ? 'Tu plan de pago de Menu está activo' : 'Your Menu paid plan is active',
      title: es ? 'Plan de pago activo' : 'Paid plan active',
      intro: es
        ? [
            'Gracias. El plan de pago de Menu ya está activo en tu cuenta.',
            `Puedes tener hasta ${PAID.menus} cartas, con ${PAID.photos} fotos en cada una, y tus páginas y carteles ya no llevan «Made with Codeqlick». La página pública puede tardar unos minutos en actualizarse.`,
          ]
        : [
            'Thank you. The Menu paid plan is now active on your account.',
            `You can have up to ${PAID.menus} menus, with ${PAID.photos} photos each, and your pages and posters no longer say "Made with Codeqlick". The public page can take a few minutes to update.`,
          ],
      button: es ? 'Ver mi plan' : 'See my plan',
      note: es
        ? `Stripe te envía por email la factura de cada mes${periodEnd ? `; la próxima renovación es el ${day(periodEnd, 'es')}` : ''}. Puedes cancelarlo cuando quieras desde la misma página.`
        : `Stripe emails you each month’s invoice${periodEnd ? `; the next renewal is on ${day(periodEnd, 'en')}` : ''}. You can cancel it whenever you like from the same page.`,
    },
    failed: {
      subject: es ? 'No hemos podido cobrar tu plan de Menu' : "We couldn't charge your Menu plan",
      title: es ? 'El cobro del plan ha fallado' : 'The plan’s payment failed',
      intro: es
        ? [
            'Stripe no ha podido cobrar el plan de pago de Menu. Lo volverá a intentar en los próximos días y, mientras tanto, el plan sigue activo.',
            'Revisa o cambia tu tarjeta desde «Gestionar el plan» para que no se cancele.',
          ]
        : [
            "Stripe couldn't charge the Menu paid plan. It will try again over the next days and, meanwhile, the plan stays on.",
            'Check or change your card from "Manage the plan" so it isn’t cancelled.',
          ],
      button: es ? 'Revisar el pago' : 'Check the payment',
      note: es
        ? 'Si ya lo has resuelto, ignora este email.'
        : 'If you have already sorted it out, ignore this email.',
    },
    ended: {
      subject: es ? 'Tu plan de pago de Menu ha terminado' : 'Your Menu paid plan has ended',
      title: es ? 'Plan de pago terminado' : 'Paid plan ended',
      intro: es
        ? [
            'El plan de pago de Menu de tu cuenta ha terminado y ya no se cobrará.',
            `Tus cartas siguen en línea y no se borra nada. Vuelve «Made with Codeqlick» y se aplican los límites gratuitos: puedes seguir editando todas tus cartas y fotos, pero no crear una carta nueva si ya tienes ${FREE.menus} ni añadir fotos a una carta que ya tenga ${FREE.photos}.`,
          ]
        : [
            "The Menu paid plan of your account has ended and won't be charged again.",
            `Your menus stay online and nothing is deleted. "Made with Codeqlick" is back and the free limits apply: you can keep editing all your menus and photos, but not create a new menu once you have ${FREE.menus}, or add photos to a menu that has ${FREE.photos}.`,
          ],
      button: es ? 'Ver mi plan' : 'See my plan',
      note: es
        ? 'Si no esperabas este email, respóndenos y lo miramos.'
        : "If you didn't expect this email, reply and we'll look into it.",
    },
  }[input.kind];
  return {
    to: input.to,
    replyTo: 'hello@codeqlick.com',
    subject: content.subject,
    ...renderEmail(
      {
        locale: input.locale,
        preheader: content.intro[0]!,
        title: content.title,
        greeting: es ? `Hola ${input.name}:` : `Hi ${input.name},`,
        intro: content.intro,
        button: { label: content.button, url: input.url },
        note: content.note,
      },
      input.siteUrl,
    ),
  };
}

/** To the team inbox (English, like the other team notifications). */
export function menuPlanTeamEmail(input: {
  to: string;
  kind: MenuPlanEmailKind;
  account: { name: string; email: string };
  status: string;
  periodEnd: Date | null;
  adminUrl: string;
  siteUrl: string;
}): MailMessage {
  const who = `${input.account.name} (${input.account.email})`;
  const title = {
    active: 'A Menu paid plan is active',
    failed: 'A Menu paid plan’s payment failed',
    ended: 'A Menu paid plan ended',
  }[input.kind];
  const intro = {
    active: `${who} took Menu's paid plan.`,
    failed: `Stripe couldn't charge the Menu paid plan of ${who}; it retries and the plan stays on meanwhile.`,
    ended: `The Menu paid plan of ${who} ended (cancelled or unpaid).`,
  }[input.kind];
  return {
    to: input.to,
    subject: `[codeqlick] ${title}: ${input.account.email}`,
    ...renderEmail(
      {
        locale: 'en',
        preheader: intro,
        title,
        intro: [intro],
        details: [
          ['Account', input.account.name],
          ['Email', input.account.email],
          ['Stripe status', input.status],
          ['Period end', input.periodEnd ? day(input.periodEnd, 'en') : '—'],
        ],
        button: { label: 'Open Admin → Menus', url: input.adminUrl },
        signoff: [],
      },
      input.siteUrl,
    ),
  };
}

/**
 * To the team inbox: a Checkout page was paid after its account was deleted. The subscription is
 * cancelled already; its first charge has to be refunded by hand.
 */
export function menuPlanRefundEmail(input: {
  to: string;
  subscriptionId: string;
  customerId: string;
  siteUrl: string;
}): MailMessage {
  const title = 'Refund a Menu paid plan charge';
  const intro =
    'A Menu paid plan was paid after its account was deleted. The subscription is cancelled; refund its first charge in Stripe.';
  return {
    to: input.to,
    subject: `[codeqlick] ${title}: ${input.subscriptionId}`,
    ...renderEmail(
      {
        locale: 'en',
        preheader: intro,
        title,
        intro: [intro],
        details: [
          ['Subscription', input.subscriptionId],
          ['Customer', input.customerId],
        ],
        button: {
          label: 'Open in Stripe',
          url: `https://dashboard.stripe.com/subscriptions/${input.subscriptionId}`,
        },
        signoff: [],
      },
      input.siteUrl,
    ),
  };
}
