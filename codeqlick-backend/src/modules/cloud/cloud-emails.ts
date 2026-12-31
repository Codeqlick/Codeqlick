import type { ApiLocale } from '../../common/schemas/common.schemas.js';
import { renderEmail, type EmailQuote } from '../mail/email-layout.js';
import type { MailMessage } from '../mail/mail.service.js';
import type { UnsubscribeLinks } from '../auth/unsubscribe-token.js';
import type { MeterKey } from './cloud-usage.js';

/** The footer links of an optional email (decision 152): unsubscribe and "Email settings". */
function optionalEmailContent(links?: UnsubscribeLinks): {
  unsubscribeUrl?: string;
  emailSettingsUrl?: string;
} {
  if (!links) return {};
  return {
    unsubscribeUrl: links.page,
    ...(links.settings ? { emailSettingsUrl: links.settings } : {}),
  };
}

/** The `List-Unsubscribe` header of an optional email (RFC 8058). */
function listUnsubscribeOf(links?: UnsubscribeLinks): { listUnsubscribe?: string } {
  return links ? { listUnsubscribe: links.oneClick } : {};
}

/** To the invited person: join a team on Codeqlick. */
export function cloudInviteEmail(input: {
  to: string;
  locale: ApiLocale;
  team: string;
  invitedBy: string;
  role: 'ADMIN' | 'MEMBER';
  url: string;
  siteUrl: string;
  /** The team requires two-step verification of every member (architecture 4.13). */
  requireTwoFactor?: boolean;
}): MailMessage {
  const es = input.locale === 'es';
  const role = es
    ? input.role === 'ADMIN'
      ? 'administrador'
      : 'miembro'
    : input.role === 'ADMIN'
      ? 'admin'
      : 'member';
  return {
    to: input.to,
    subject: es
      ? `${input.invitedBy} te invita a ${input.team} en Codeqlick`
      : `${input.invitedBy} invited you to ${input.team} on Codeqlick`,
    ...renderEmail(
      {
        locale: input.locale,
        preheader: es ? `Únete al equipo ${input.team}` : `Join the ${input.team} team`,
        title: es ? 'Te han invitado a un equipo' : "You've been invited to a team",
        intro: [
          es
            ? `${input.invitedBy} te invita a unirte a ${input.team} en Codeqlick como ${role}. Inicia sesión (o crea tu cuenta) con este email para aceptar.`
            : `${input.invitedBy} invited you to join ${input.team} on Codeqlick as a ${role}. Sign in (or create your account) with this email to accept.`,
          ...(input.requireTwoFactor
            ? [
                es
                  ? 'Este equipo exige la verificación en dos pasos: actívala en tu cuenta de Codeqlick antes de usar el equipo.'
                  : 'This team requires two-step verification: set it up in your Codeqlick account before using the team.',
              ]
            : []),
        ],
        button: { label: es ? 'Ver la invitación' : 'View the invitation', url: input.url },
        note: es
          ? 'La invitación caduca en 7 días. Si no esperabas este correo, ignóralo.'
          : "The invitation expires in 7 days. If you weren't expecting it, ignore this email.",
      },
      input.siteUrl,
    ),
  };
}

/** To a team's owners: one of their projects was suspended. */
export function cloudSuspendedEmail(input: {
  to: string;
  locale: ApiLocale;
  project: string;
  url: string;
  reason: string;
  siteUrl: string;
}): MailMessage {
  const es = input.locale === 'es';
  return {
    to: input.to,
    replyTo: 'hello@codeqlick.com',
    subject: es
      ? `Hemos suspendido ${input.project} en Codeqlick`
      : `We suspended ${input.project} on Codeqlick`,
    ...renderEmail(
      {
        locale: input.locale,
        preheader: input.reason.slice(0, 120),
        title: es ? 'Proyecto suspendido' : 'Project suspended',
        intro: [
          es
            ? `Hemos suspendido el proyecto ${input.project} (${input.url}) porque incumple las condiciones de uso de la plataforma. Sus direcciones muestran un aviso y no admite despliegues.`
            : `We suspended the project ${input.project} (${input.url}) because it breaks the platform terms of use. Its addresses show a notice and it takes no deployments.`,
        ],
        quote: { title: es ? 'Motivo' : 'Reason', body: input.reason },
        outro: [
          es
            ? 'Si crees que es un error, responde a este correo y lo revisaremos.'
            : 'If you think this is a mistake, reply to this email and we will review it.',
        ],
      },
      input.siteUrl,
    ),
  };
}

/** To the team inbox: someone reported a page hosted on Cloud. */
export function cloudReportEmail(input: {
  to: string;
  url: string;
  reason: string;
  details: string;
  email: string;
  project: string | null;
  adminUrl: string;
  siteUrl: string;
}): MailMessage {
  return {
    to: input.to,
    replyTo: input.email,
    subject: `Report of a hosted page (${input.reason}): ${input.url}`,
    ...renderEmail(
      {
        locale: 'en',
        preheader: input.details.slice(0, 120),
        title: 'A page hosted on Codeqlick was reported',
        intro: ['Review it and suspend the project if it breaks the platform terms of use.'],
        details: [
          ['Address', input.url],
          ['Project', input.project ?? 'not matched'],
          ['Reason', input.reason],
          ['Reported by', input.email],
        ],
        quote: { body: input.details },
        button: { label: 'Open Admin → Console', url: input.adminUrl },
        signoff: [],
      },
      input.siteUrl,
    ),
  };
}

const madridTime = (date: Date) =>
  date.toLocaleString('es-ES', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Europe/Madrid',
  });

/** To the team: the build server stopped or its queue is stuck, or it is over (decision 167). */
export function cloudBuilderEmail(input: {
  to: string;
  /** Null when everything is working again. */
  problem: 'silent' | 'waiting' | null;
  lastSeenAt: Date | null;
  queued: number;
  oldestWaitingAt: Date | null;
  adminUrl: string;
  siteUrl: string;
}): MailMessage {
  const over = input.problem === null;
  const silent = input.problem === 'silent';
  const title = over
    ? 'El servidor de compilación vuelve a funcionar'
    : silent
      ? 'El servidor de compilación no responde'
      : 'Las compilaciones esperan demasiado';
  const intro = over
    ? ['Responde y no hay compilaciones atascadas. No tienes que hacer nada.']
    : [
        silent
          ? 'Lleva más de 5 minutos sin llamar a la API. Mientras siga así, nadie puede desplegar desde Git.'
          : 'Hay una compilación que lleva más de 45 minutos esperando al servidor.',
        'En el servidor, mira su estado con «systemctl status codeqlick-builder» y sus mensajes con «journalctl -u codeqlick-builder -n 100». Para reiniciarlo: «sudo systemctl restart codeqlick-builder».',
      ];
  return {
    to: input.to,
    subject: `[codeqlick] ${title}`,
    ...renderEmail(
      {
        locale: 'es',
        preheader: intro[0] ?? title,
        title,
        intro,
        details: [
          [
            'Último contacto',
            input.lastSeenAt ? madridTime(input.lastSeenAt) : 'ninguno desde que arrancó la API',
          ],
          ['Compilaciones en cola', String(input.queued)],
          ...(input.oldestWaitingAt
            ? [['Esperando desde', madridTime(input.oldestWaitingAt)] as [string, string]]
            : []),
        ],
        button: { label: 'Abrir Admin → Consola', url: input.adminUrl },
        signoff: [],
      },
      input.siteUrl,
    ),
  };
}

/** To a form's recipients: a page of their project sent a form (architecture 4.13, Forms). */
export function cloudFormEmail(input: {
  to: string;
  locale: ApiLocale;
  project: string;
  form: string;
  subject: string | null;
  fields: Record<string, string>;
  replyTo: string | null;
  page: string | null;
  url: string;
  siteUrl: string;
  /** The recipient's one-click unsubscribe links for this optional email (decision 152). */
  unsubscribe?: UnsubscribeLinks;
}): MailMessage {
  const es = input.locale === 'es';
  const rows = Object.entries(input.fields).map(
    ([label, value]) => [label, value] as [string, string],
  );
  return {
    to: input.to,
    replyTo: input.replyTo ?? undefined,
    subject:
      input.subject ??
      (es
        ? `${input.form}: nuevo envío en ${input.project}`
        : `${input.form}: new submission on ${input.project}`),
    ...listUnsubscribeOf(input.unsubscribe),
    ...renderEmail(
      {
        locale: input.locale,
        ...optionalEmailContent(input.unsubscribe),
        preheader: Object.values(input.fields).join(' · ').slice(0, 120),
        title: es ? 'Nuevo envío de un formulario' : 'New form submission',
        intro: [
          es
            ? `Alguien ha enviado el formulario «${input.form}» de ${input.project}${input.page ? ` desde ${input.page}` : ''}.${input.replyTo ? ' Responde a este correo para contestarle.' : ''}`
            : `Someone sent the form "${input.form}" of ${input.project}${input.page ? ` from ${input.page}` : ''}.${input.replyTo ? ' Reply to this email to answer them.' : ''}`,
        ],
        details: rows,
        button: { label: es ? 'Ver los envíos' : 'See the submissions', url: input.url },
        note: es
          ? 'Codeqlick guarda los envíos 180 días. Lo recibes porque eres destinatario de este formulario.'
          : "Codeqlick keeps submissions 180 days. You get this because you're a recipient of this form.",
        signoff: [],
      },
      input.siteUrl,
    ),
  };
}

/** To a team's owners: its forms reached the plan's submissions this month. */
export function cloudFormsLimitEmail(input: {
  to: string;
  locale: ApiLocale;
  team: string;
  limit: number;
  url: string;
  siteUrl: string;
  /** The recipient's one-click unsubscribe links for this optional email (decision 152). */
  unsubscribe?: UnsubscribeLinks;
}): MailMessage {
  const es = input.locale === 'es';
  return {
    to: input.to,
    subject: es
      ? `Los formularios de ${input.team} han llegado al límite del mes`
      : `${input.team}'s forms reached this month's limit`,
    ...listUnsubscribeOf(input.unsubscribe),
    ...renderEmail(
      {
        locale: input.locale,
        ...optionalEmailContent(input.unsubscribe),
        preheader: es ? `${input.limit} envíos este mes` : `${input.limit} submissions this month`,
        title: es ? 'Límite de envíos alcanzado' : 'Submission limit reached',
        intro: [
          es
            ? `Los formularios de ${input.team} han recibido ${input.limit} envíos este mes, el máximo del plan gratuito. Hasta el día 1 los nuevos envíos se rechazan.`
            : `${input.team}'s forms received ${input.limit} submissions this month, the free plan's maximum. Until the 1st, new submissions are refused.`,
        ],
        button: { label: es ? 'Abrir la consola' : 'Open the console', url: input.url },
      },
      input.siteUrl,
    ),
  };
}

/** To a team's owners, once a month: their sites' analytics reached the plan's events. */
export function cloudAnalyticsLimitEmail(input: {
  to: string;
  locale: ApiLocale;
  team: string;
  limit: number;
  url: string;
  siteUrl: string;
  /** The recipient's one-click unsubscribe links for this optional email (decision 152). */
  unsubscribe?: UnsubscribeLinks;
}): MailMessage {
  const es = input.locale === 'es';
  const limit = input.limit.toLocaleString(es ? 'es-ES' : 'en-GB');
  return {
    to: input.to,
    subject: es
      ? `La analítica de ${input.team} ha llegado al límite del mes`
      : `${input.team}'s analytics reached this month's limit`,
    ...listUnsubscribeOf(input.unsubscribe),
    ...renderEmail(
      {
        locale: input.locale,
        ...optionalEmailContent(input.unsubscribe),
        preheader: es ? `${limit} eventos este mes` : `${limit} events this month`,
        title: es ? 'Límite de analítica alcanzado' : 'Analytics limit reached',
        intro: [
          es
            ? `Las webs de ${input.team} han enviado ${limit} eventos de analítica este mes, el máximo de su plan. Hasta el día 1 las visitas nuevas no se cuentan; las webs siguen funcionando con normalidad.`
            : `${input.team}'s sites sent ${limit} analytics events this month, their plan's maximum. Until the 1st new visits aren't counted; the sites keep working as usual.`,
        ],
        button: { label: es ? 'Abrir la consola' : 'Open the console', url: input.url },
      },
      input.siteUrl,
    ),
  };
}

/** To a monitor's chosen members: it went down, came back, is slow or back to normal, or its certificate is about to expire. */
export function cloudMonitorEmail(input: {
  to: string;
  locale: ApiLocale;
  kind: 'down' | 'up' | 'cert' | 'slow' | 'fast';
  monitor: string;
  target: string;
  team: string;
  error: string | null;
  minutes?: number;
  certExpires?: string;
  /** Slow and back to normal: the last response time and the threshold, in ms. */
  responseMs?: number;
  slowMs?: number;
  url: string;
  siteUrl: string;
  /** The recipient's one-click unsubscribe links for this optional email (decision 152). */
  unsubscribe?: UnsubscribeLinks;
}): MailMessage {
  const es = input.locale === 'es';
  const ms = (value: number | undefined) =>
    `${new Intl.NumberFormat(es ? 'es-ES' : 'en-GB').format(value ?? 0)} ms`;
  const texts = {
    down: {
      subject: es ? `Caído: ${input.monitor}` : `Down: ${input.monitor}`,
      title: es ? 'Un monitor está caído' : 'A monitor is down',
      intro: es
        ? `${input.monitor} (${input.target}), del equipo ${input.team}, no responde bien.`
        : `${input.monitor} (${input.target}), of the team ${input.team}, isn't answering properly.`,
    },
    up: {
      subject: es ? `Recuperado: ${input.monitor}` : `Back up: ${input.monitor}`,
      title: es ? 'Un monitor se ha recuperado' : 'A monitor is back up',
      intro: es
        ? `${input.monitor} (${input.target}) vuelve a funcionar${input.minutes ? ` después de ${input.minutes} min` : ''}.`
        : `${input.monitor} (${input.target}) is working again${input.minutes ? ` after ${input.minutes} min` : ''}.`,
    },
    slow: {
      subject: es ? `Lento: ${input.monitor}` : `Slow: ${input.monitor}`,
      title: es ? 'Un monitor responde despacio' : 'A monitor is slow',
      intro: es
        ? `${input.monitor} (${input.target}), del equipo ${input.team}, responde despacio: la última respuesta tardó ${ms(input.responseMs)} y el límite es ${ms(input.slowMs)}. Lleva tres comprobaciones seguidas por encima.`
        : `${input.monitor} (${input.target}), of the team ${input.team}, is answering slowly: the last response took ${ms(input.responseMs)} and the limit is ${ms(input.slowMs)}. It has been over the limit for three checks in a row.`,
    },
    fast: {
      subject: es ? `Vuelve a la normalidad: ${input.monitor}` : `Back to normal: ${input.monitor}`,
      title: es ? 'Un monitor vuelve a responder con normalidad' : 'A monitor is back to normal',
      intro: es
        ? `${input.monitor} (${input.target}) vuelve a responder con normalidad (última respuesta: ${ms(input.responseMs)}, límite: ${ms(input.slowMs)})${input.minutes ? ` después de ${input.minutes} min de lentitud` : ''}.`
        : `${input.monitor} (${input.target}) is answering normally again (last response: ${ms(input.responseMs)}, limit: ${ms(input.slowMs)})${input.minutes ? ` after being slow for ${input.minutes} min` : ''}.`,
    },
    cert: {
      subject: es
        ? `El certificado de ${input.monitor} caduca pronto`
        : `${input.monitor}'s certificate expires soon`,
      title: es ? 'Certificado a punto de caducar' : 'Certificate about to expire',
      intro: es
        ? `El certificado HTTPS de ${input.target} caduca el ${input.certExpires}. Renuévalo antes para que la web no deje de funcionar.`
        : `The HTTPS certificate of ${input.target} expires on ${input.certExpires}. Renew it before then so the site keeps working.`,
    },
  }[input.kind];
  return {
    to: input.to,
    subject: texts.subject,
    ...listUnsubscribeOf(input.unsubscribe),
    ...renderEmail(
      {
        locale: input.locale,
        ...optionalEmailContent(input.unsubscribe),
        preheader: input.error ?? texts.intro.slice(0, 120),
        title: texts.title,
        intro: [texts.intro],
        ...(input.error && input.kind === 'down'
          ? { quote: { title: es ? 'Error' : 'Error', body: input.error } }
          : {}),
        button: { label: es ? 'Ver el monitor' : 'See the monitor', url: input.url },
        signoff: [],
      },
      input.siteUrl,
    ),
  };
}

/** A build ended (architecture 4.13 "Build notifications"): to a channel's members. */
export function cloudBuildEmail(input: {
  to: string;
  locale: ApiLocale;
  /** The one-line summary (cloud-notify `summary`). */
  summary: string;
  failed: boolean;
  test: boolean;
  project: string;
  error: string | null;
  /** A production build kept as a preview (production locked after a rollback). */
  keptAsPreview?: boolean;
  buildUrl: string;
  siteUrl: string;
  /** The recipient's one-click unsubscribe links for this optional email (decision 152). */
  unsubscribe?: UnsubscribeLinks;
}): MailMessage {
  const es = input.locale === 'es';
  const title = input.test
    ? es
      ? 'Mensaje de prueba'
      : 'Test message'
    : input.failed
      ? es
        ? 'Una compilación ha fallado'
        : 'A build failed'
      : input.keptAsPreview
        ? es
          ? 'Vista previa lista'
          : 'Preview ready'
        : es
          ? 'Compilación publicada'
          : 'Build published';
  return {
    to: input.to,
    subject: `${input.test ? '🔔' : input.failed ? '❌' : '✅'} ${input.summary}`.slice(0, 180),
    ...listUnsubscribeOf(input.unsubscribe),
    ...renderEmail(
      {
        locale: input.locale,
        ...optionalEmailContent(input.unsubscribe),
        preheader: input.summary.slice(0, 120),
        title,
        intro: [input.summary],
        ...(input.error ? { quote: { title: 'Error', body: input.error } } : {}),
        button: { label: es ? 'Ver la compilación' : 'See the build', url: input.buildUrl },
        signoff: [],
      },
      input.siteUrl,
    ),
  };
}

/** A channel was switched off after ten failed deliveries: to the team's admins. */
export function cloudChannelOffEmail(input: {
  to: string;
  locale: ApiLocale;
  channel: string;
  project: string;
  error: string | null;
  url: string;
  siteUrl: string;
}): MailMessage {
  const es = input.locale === 'es';
  const intro = es
    ? `El aviso «${input.channel}» del proyecto ${input.project} ha fallado 10 veces seguidas y se ha desactivado. Revisa su dirección y vuelve a activarlo.`
    : `The notification "${input.channel}" of the project ${input.project} failed 10 times in a row and was switched off. Check its address and switch it back on.`;
  return {
    to: input.to,
    subject: es
      ? `Aviso desactivado: ${input.channel} (${input.project})`
      : `Notification switched off: ${input.channel} (${input.project})`,
    ...renderEmail(
      {
        locale: input.locale,
        preheader: intro.slice(0, 120),
        title: es ? 'Un aviso se ha desactivado' : 'A notification was switched off',
        intro: [intro],
        ...(input.error ? { quote: { title: 'Error', body: input.error } } : {}),
        button: { label: es ? 'Ver los avisos' : 'See the notifications', url: input.url },
        signoff: [],
      },
      input.siteUrl,
    ),
  };
}

/** A schedule was switched off after five failed scheduled builds: to the team's admins. */
export function cloudRebuildOffEmail(input: {
  to: string;
  locale: ApiLocale;
  project: string;
  error: string | null;
  url: string;
  siteUrl: string;
}): MailMessage {
  const es = input.locale === 'es';
  const intro = es
    ? `Las compilaciones programadas del proyecto ${input.project} han fallado 5 veces seguidas y la programación se ha desactivado. Revisa la última compilación y vuelve a activarla en la pestaña Git.`
    : `The scheduled builds of the project ${input.project} failed 5 times in a row and the schedule was switched off. Check the last build and switch it back on in the Git tab.`;
  return {
    to: input.to,
    subject: es
      ? `Compilaciones programadas desactivadas: ${input.project}`
      : `Scheduled builds switched off: ${input.project}`,
    ...renderEmail(
      {
        locale: input.locale,
        preheader: intro.slice(0, 120),
        title: es
          ? 'Las compilaciones programadas se han desactivado'
          : 'Scheduled builds were switched off',
        intro: [intro],
        ...(input.error ? { quote: { title: 'Error', body: input.error } } : {}),
        button: { label: es ? 'Ver la pestaña Git' : 'See the Git tab', url: input.url },
        signoff: [],
      },
      input.siteUrl,
    ),
  };
}

/** To a team's owners: their plan changed, or Stripe couldn't charge it (decision 46). */
export function cloudPlanEmail(input: {
  to: string;
  locale: ApiLocale;
  kind: 'pro' | 'free' | 'failed';
  team: string;
  url: string;
  siteUrl: string;
}): MailMessage {
  const es = input.locale === 'es';
  const text = {
    pro: es
      ? {
          subject: `${input.team} ya tiene el plan PRO`,
          title: 'Plan PRO activo',
          body: `Gracias. ${input.team} tiene desde ahora los límites del plan PRO. Puedes ver las facturas, cambiar la tarjeta o cancelar desde la página Plan de la consola.`,
        }
      : {
          subject: `${input.team} is now on PRO`,
          title: 'PRO plan active',
          body: `Thank you. ${input.team} has the PRO plan's limits from now on. See invoices, change the card or cancel from the console's Plan page.`,
        },
    free: es
      ? {
          subject: `${input.team} ha vuelto al plan gratuito`,
          title: 'Plan gratuito',
          body: `La suscripción PRO de ${input.team} ha terminado. No se ha borrado nada: lo que pase de los límites gratuitos sigue funcionando, pero no se puede añadir más.`,
        }
      : {
          subject: `${input.team} is back on the free plan`,
          title: 'Free plan',
          body: `${input.team}'s PRO subscription ended. Nothing was deleted: what is over the free limits keeps working, but nothing more can be added.`,
        },
    failed: es
      ? {
          subject: `No hemos podido cobrar el plan PRO de ${input.team}`,
          title: 'Pago no completado',
          body: `Stripe no ha podido cobrar la suscripción PRO de ${input.team} y lo volverá a intentar. Revisa la tarjeta desde la página Plan de la consola para no volver al plan gratuito.`,
        }
      : {
          subject: `We couldn't charge ${input.team}'s PRO plan`,
          title: 'Payment failed',
          body: `Stripe couldn't charge ${input.team}'s PRO subscription and will try again. Check the card from the console's Plan page so the team doesn't go back to the free plan.`,
        },
  }[input.kind];
  return {
    to: input.to,
    subject: text.subject,
    ...renderEmail(
      {
        locale: input.locale,
        preheader: text.title,
        title: text.title,
        intro: [text.body],
        button: { label: es ? 'Abrir el plan' : 'Open the plan', url: input.url },
      },
      input.siteUrl,
    ),
  };
}

/** To a team's admins: a database went over its size and became read-only (decision 47). */
export function cloudDatabaseFullEmail(input: {
  to: string;
  locale: ApiLocale;
  project: string;
  database: string;
  maxBytes: number;
  url: string;
  siteUrl: string;
}): MailMessage {
  const es = input.locale === 'es';
  const size = `${Math.round(input.maxBytes / 1024 / 1024)} MB`;
  return {
    to: input.to,
    subject: es
      ? `La base de datos ${input.database} de ${input.project} está llena`
      : `${input.project}'s database ${input.database} is full`,
    ...renderEmail(
      {
        locale: input.locale,
        preheader: es ? 'Ahora es de solo lectura' : "It's read-only now",
        title: es ? 'Base de datos llena' : 'Database full',
        intro: [
          es
            ? `La base de datos ${input.database} del proyecto ${input.project} ocupa más de ${size}, el máximo de su plan, y ahora es de solo lectura. Borra datos (con DELETE y VACUUM) o pasa a PRO; vuelve a admitir escrituras en cuanto baja del límite. Si sigue creciendo hasta el 150 %, deja de aceptar conexiones.`
            : `Database ${input.database} of project ${input.project} is over ${size}, its plan's maximum, and is read-only now. Delete data (DELETE and VACUUM) or move to PRO; it takes writes again as soon as it is under the limit. If it keeps growing to 150 %, it stops taking connections.`,
        ],
        button: { label: es ? 'Abrir la consola' : 'Open the console', url: input.url },
      },
      input.siteUrl,
    ),
  };
}

/** One token in an expiry email. */
export interface TokenExpiryItem {
  name: string;
  prefix: string;
  /** The team it is restricted to; null = all the person's teams. */
  team: string | null;
  expiresAt: Date;
  lastUsedAt: Date | null;
}

/**
 * To a token's person: it expires soon, or has just expired (architecture 4.13 "Expiry emails").
 * One email lists all of the person's tokens in that state.
 */
export function tokenExpiryEmail(input: {
  to: string;
  locale: ApiLocale;
  kind: 'soon' | 'expired';
  tokens: TokenExpiryItem[];
  /** The console's tokens page. */
  url: string;
  siteUrl: string;
}): MailMessage {
  const es = input.locale === 'es';
  const soon = input.kind === 'soon';
  const n = input.tokens.length;
  const many = n > 1;
  const date = new Intl.DateTimeFormat(es ? 'es-ES' : 'en-GB', {
    dateStyle: 'long',
    timeZone: 'Europe/Madrid',
  });
  const subject = es
    ? soon
      ? many
        ? `${n} de tus tokens de Codeqlick caducan pronto`
        : 'Tu token de Codeqlick caduca pronto'
      : many
        ? `${n} de tus tokens de Codeqlick han caducado`
        : 'Tu token de Codeqlick ha caducado'
    : soon
      ? many
        ? `${n} of your Codeqlick tokens expire soon`
        : 'Your Codeqlick token expires soon'
      : many
        ? `${n} of your Codeqlick tokens have expired`
        : 'Your Codeqlick token has expired';
  const title = es
    ? soon
      ? many
        ? 'Tus tokens caducan pronto'
        : 'Tu token caduca pronto'
      : many
        ? 'Tus tokens han caducado'
        : 'Tu token ha caducado'
    : soon
      ? many
        ? 'Your tokens expire soon'
        : 'Your token expires soon'
      : many
        ? 'Your tokens have expired'
        : 'Your token has expired';
  const intro = es
    ? soon
      ? many
        ? 'Estos tokens de API de Codeqlick caducan en 7 días o menos y los creaste o usaste hace poco. Cuando caduquen, lo que los use (la CLI, un pipeline de CI) recibirá un error de autenticación.'
        : 'Este token de API de Codeqlick caduca en 7 días o menos y lo creaste o usaste hace poco. Cuando caduque, lo que lo use (la CLI, un pipeline de CI) recibirá un error de autenticación.'
      : many
        ? 'Estos tokens de API de Codeqlick han caducado y los usaste hace menos de una semana. Se han eliminado y lo que los use (la CLI, un pipeline de CI) ya no puede autenticarse.'
        : 'Este token de API de Codeqlick ha caducado y lo usaste hace menos de una semana. Se ha eliminado y lo que lo use (la CLI, un pipeline de CI) ya no puede autenticarse.'
    : soon
      ? many
        ? 'These Codeqlick API tokens expire in 7 days or less and you made or used them recently. Once they expire, whatever uses them (the CLI, a CI pipeline) will get an authentication error.'
        : 'This Codeqlick API token expires in 7 days or less and you made or used it recently. Once it expires, whatever uses it (the CLI, a CI pipeline) will get an authentication error.'
      : many
        ? 'These Codeqlick API tokens have expired and you used them less than a week ago. They have been deleted, so whatever uses them (the CLI, a CI pipeline) can no longer sign in.'
        : 'This Codeqlick API token has expired and you used it less than a week ago. It has been deleted, so whatever uses it (the CLI, a CI pipeline) can no longer sign in.';
  const quotes: EmailQuote[] = input.tokens.map((token) => ({
    title: token.name,
    body: [
      `${token.prefix}…`,
      token.team ?? (es ? 'todos los equipos' : 'all teams'),
      `${soon ? (es ? 'Caduca' : 'Expires') : es ? 'Caducó' : 'Expired'}: ${date.format(token.expiresAt)}`,
      `${es ? 'Último uso' : 'Last used'}: ${
        token.lastUsedAt ? date.format(token.lastUsedAt) : es ? 'nunca' : 'never'
      }`,
    ].join(' · '),
  }));
  return {
    to: input.to,
    subject,
    ...renderEmail(
      {
        locale: input.locale,
        preheader: subject,
        title,
        intro: [intro],
        quote: quotes,
        button: {
          label: es ? 'Crear un token nuevo' : 'Create a new token',
          url: input.url,
        },
        outro: [
          es
            ? 'Crea uno nuevo y actualiza CODEQLICK_TOKEN allí donde se use (secretos del CI, tu máquina).'
            : 'Make a new one and update CODEQLICK_TOKEN wherever it is used (CI secrets, your machine).',
        ],
        signoff: [],
      },
      input.siteUrl,
    ),
  };
}

/** What each measure of a usage alert is called, in a sentence about the team's use of it. */
const ALERT_WHAT: Record<MeterKey, { en: string; es: string }> = {
  builds: { en: 'its builds this month', es: 'sus builds este mes' },
  formSubmissions: {
    en: 'its form submissions this month',
    es: 'sus envíos de formularios este mes',
  },
  analyticsEvents: {
    en: 'its analytics events this month',
    es: 'sus eventos de analítica este mes',
  },
  storage: { en: 'its storage', es: 'su almacenamiento' },
  deploymentsPerHour: { en: 'its deployments per hour', es: 'sus despliegues por hora' },
};

const ALERT_RESETS: Record<MeterKey, { en: string; es: string }> = {
  builds: { en: 'on the 1st, Madrid time', es: 'el día 1, hora de Madrid' },
  formSubmissions: { en: 'on the 1st, Madrid time', es: 'el día 1, hora de Madrid' },
  analyticsEvents: { en: 'on the 1st, Madrid time', es: 'el día 1, hora de Madrid' },
  storage: { en: 'when you delete deployments', es: 'cuando borres despliegues' },
  deploymentsPerHour: { en: 'as the last hour passes', es: 'según pase la última hora' },
};

const ALERT_AT_FULL: Record<MeterKey, { en: string; es: string }> = {
  builds: {
    en: 'At 100 % new builds are refused.',
    es: 'Al 100 % los builds nuevos se rechazan.',
  },
  formSubmissions: {
    en: 'At 100 % form posts are refused with a 429.',
    es: 'Al 100 % los envíos de formularios se rechazan con un 429.',
  },
  analyticsEvents: {
    en: 'At 100 % new analytics events are dropped; the sites keep working.',
    es: 'Al 100 % los eventos de analítica nuevos se descartan; las webs siguen funcionando.',
  },
  storage: {
    en: 'At 100 % new deployments are refused.',
    es: 'Al 100 % los despliegues nuevos se rechazan.',
  },
  deploymentsPerHour: {
    en: 'At 100 % new deployments are refused until the hour passes.',
    es: 'Al 100 % los despliegues nuevos se rechazan hasta que pase la hora.',
  },
};

function alertAmount(key: MeterKey, value: number, es: boolean): string {
  const locale = es ? 'es-ES' : 'en-GB';
  if (key !== 'storage') return value.toLocaleString(locale);
  const mb = value / (1024 * 1024);
  return mb >= 1024
    ? `${(mb / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} GB`
    : `${mb.toLocaleString(locale, { maximumFractionDigits: 0 })} MB`;
}

/** To a team's owners: one of its plan's limits is at 80 % or more (decision 54). */
export function cloudUsageAlertEmail(input: {
  to: string;
  locale: ApiLocale;
  team: string;
  key: MeterKey;
  used: number;
  limit: number;
  percent: number;
  /** A FREE team on a server where PRO can be bought: say PRO has higher limits. */
  proHint: boolean;
  url: string;
  planUrl: string;
  siteUrl: string;
  /** The recipient's one-click unsubscribe links for this optional email (decision 152). */
  unsubscribe?: UnsubscribeLinks;
}): MailMessage {
  const es = input.locale === 'es';
  const lang = es ? 'es' : 'en';
  const what = ALERT_WHAT[input.key][lang];
  const used = alertAmount(input.key, input.used, es);
  const limit = alertAmount(input.key, input.limit, es);
  const intro = [
    es
      ? `El equipo ${input.team} ha usado ${input.percent} % de ${what}: ${used} de ${limit}.`
      : `The team ${input.team} used ${input.percent} % of ${what}: ${used} of ${limit}.`,
    es
      ? `El contador se reinicia ${ALERT_RESETS[input.key].es}. ${ALERT_AT_FULL[input.key].es}`
      : `It resets ${ALERT_RESETS[input.key].en}. ${ALERT_AT_FULL[input.key].en}`,
  ];
  const outro = input.proHint
    ? [
        es
          ? `El plan PRO tiene límites más altos: ${input.planUrl}`
          : `The PRO plan has higher limits: ${input.planUrl}`,
      ]
    : undefined;
  return {
    to: input.to,
    subject: es
      ? `Tu equipo ${input.team} ha usado el ${input.percent} % de ${what}`
      : `Your team ${input.team} used ${input.percent} % of ${what}`,
    ...listUnsubscribeOf(input.unsubscribe),
    ...renderEmail(
      {
        locale: input.locale,
        ...optionalEmailContent(input.unsubscribe),
        preheader: es ? `${used} de ${limit}` : `${used} of ${limit}`,
        title: es ? 'Te acercas a un límite del plan' : 'You are close to a plan limit',
        intro,
        button: { label: es ? 'Ver el uso' : 'See the usage', url: input.url },
        ...(outro ? { outro } : {}),
      },
      input.siteUrl,
    ),
  };
}

/** To the target team's owners: a project was moved into their team (decision 58). */
export function cloudProjectTransferredEmail(input: {
  to: string;
  locale: ApiLocale;
  movedBy: string;
  project: string;
  from: string;
  team: string;
  address: string;
  gitDropped: boolean;
  url: string;
  siteUrl: string;
}): MailMessage {
  const es = input.locale === 'es';
  return {
    to: input.to,
    subject: es
      ? `${input.movedBy} ha movido ${input.project} a ${input.team} en Codeqlick`
      : `${input.movedBy} moved ${input.project} to ${input.team} on Codeqlick`,
    ...renderEmail(
      {
        locale: input.locale,
        preheader: es
          ? `${input.project} ahora es de ${input.team}`
          : `${input.project} now belongs to ${input.team}`,
        title: es ? 'Un proyecto nuevo en tu equipo' : 'A new project in your team',
        intro: [
          es
            ? `${input.movedBy} ha movido el proyecto ${input.project} del equipo ${input.from} a ${input.team}. Su dirección sigue siendo ${input.address}.`
            : `${input.movedBy} moved the project ${input.project} from the team ${input.from} to ${input.team}. Its address is still ${input.address}.`,
          es
            ? 'Sus despliegues, dominios, formularios, variables, bases de datos, buckets y demás datos han venido con él, y desde ahora cuentan para los límites de tu equipo.'
            : "Its deployments, domains, forms, variables, databases, buckets and the rest of its data came with it, and count against your team's limits from now on.",
          ...(input.gitDropped
            ? [
                es
                  ? 'Ninguna instalación de GitHub de tu equipo ve su repositorio, así que se ha desconectado de Git: conéctalo de nuevo en la pestaña Git para seguir construyendo desde él.'
                  : "None of your team's GitHub installations can see its repository, so it was disconnected from Git: connect it again in the Git tab to keep building from it.",
              ]
            : []),
        ],
        button: { label: es ? 'Abrir el proyecto' : 'Open the project', url: input.url },
      },
      input.siteUrl,
    ),
  };
}

/** The weekly check of production dropped (decision 81): to the team's owners and admins. */
export function cloudProductionCheckEmail(input: {
  to: string;
  locale: ApiLocale;
  project: string;
  /** The address that was checked. */
  url: string;
  from: number;
  scoreNow: number;
  /** One row per drop, overall first (`dropLines`). */
  lines: Array<{ label: string; value: string }>;
  previousAt: Date;
  checkedAt: Date;
  previousReportUrl: string;
  reportUrl: string;
  siteUrl: string;
  /** The recipient's one-click unsubscribe links for this optional email (decision 152). */
  unsubscribe?: UnsubscribeLinks;
}): MailMessage {
  const es = input.locale === 'es';
  const day = (date: Date) =>
    new Intl.DateTimeFormat(es ? 'es-ES' : 'en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'Europe/Madrid',
    }).format(date);
  const intro = es
    ? `La revisión semanal de ${input.url} (proyecto ${input.project}) ha bajado de ${input.from} a ${input.scoreNow} puntos.`
    : `The weekly check of ${input.url} (project ${input.project}) dropped from ${input.from} to ${input.scoreNow}.`;
  return {
    to: input.to,
    subject: es
      ? `La nota de la web ha bajado: ${input.project} (${input.from} → ${input.scoreNow})`
      : `Website score dropped: ${input.project} (${input.from} → ${input.scoreNow})`,
    ...listUnsubscribeOf(input.unsubscribe),
    ...renderEmail(
      {
        locale: input.locale,
        ...optionalEmailContent(input.unsubscribe),
        preheader: intro.slice(0, 120),
        title: es ? 'La nota de tu web ha bajado' : 'Your website score dropped',
        intro: [intro],
        details: [
          ...input.lines.map((line): [string, string] => [line.label, line.value]),
          [es ? 'Revisión anterior' : 'Previous check', day(input.previousAt)],
          [es ? 'Esta revisión' : 'This check', day(input.checkedAt)],
        ],
        button: {
          label: es ? 'Ver el nuevo informe' : 'See the new report',
          url: input.reportUrl,
        },
        outro: [
          es
            ? `Informe anterior: ${input.previousReportUrl}`
            : `Previous report: ${input.previousReportUrl}`,
        ],
        signoff: [],
      },
      input.siteUrl,
    ),
  };
}

/** The Surface monitor found changes on a domain (decision 147): to the team's owners and admins. */
export function cloudSurfaceChangesEmail(input: {
  to: string;
  locale: ApiLocale;
  domain: string;
  project: string;
  /** One plain line per change (`changeText`). */
  lines: string[];
  grade: string | null;
  previousGrade: string | null;
  scanUrl: string;
  siteUrl: string;
  /** The recipient's one-click unsubscribe links for this optional email (decision 152). */
  unsubscribe?: UnsubscribeLinks;
}): MailMessage {
  const es = input.locale === 'es';
  const intro = es
    ? `El monitor de superficie ha detectado ${input.lines.length === 1 ? 'un cambio' : `${input.lines.length} cambios`} en ${input.domain} (proyecto ${input.project}) desde el análisis anterior.`
    : `The Surface monitor found ${input.lines.length === 1 ? 'a change' : `${input.lines.length} changes`} on ${input.domain} (project ${input.project}) since the previous scan.`;
  return {
    to: input.to,
    subject: es ? `Cambios de seguridad en ${input.domain}` : `Security changes on ${input.domain}`,
    ...listUnsubscribeOf(input.unsubscribe),
    ...renderEmail(
      {
        locale: input.locale,
        ...optionalEmailContent(input.unsubscribe),
        preheader: intro.slice(0, 120),
        title: es ? 'Cambios de seguridad en tu dominio' : 'Security changes on your domain',
        intro: [intro],
        details: [
          ...input.lines.map((line, index): [string, string] => [String(index + 1), line]),
          [es ? 'Nota' : 'Grade', `${input.previousGrade ?? '-'} → ${input.grade ?? '-'}`],
        ],
        button: { label: es ? 'Ver el análisis' : 'See the scan', url: input.scanUrl },
        outro: [
          es
            ? 'Un cambio hecho a propósito también avisa: este correo solo dice qué ha cambiado.'
            : 'A change you made on purpose is reported too: this email only says what changed.',
        ],
        signoff: [],
      },
      input.siteUrl,
    ),
  };
}

/** "Confirm your subscription to <page>": the double opt-in link of a status page (decision 105). */
export function cloudStatusConfirmEmail(input: {
  to: string;
  locale: ApiLocale;
  pageTitle: string;
  team: string;
  url: string;
  siteUrl: string;
}): MailMessage {
  const es = input.locale === 'es';
  return {
    to: input.to,
    subject: collapse(
      es
        ? `Confirma tu suscripción a ${input.pageTitle}`
        : `Confirm your subscription to ${input.pageTitle}`,
    ),
    ...renderEmail(
      {
        locale: input.locale,
        preheader: es
          ? 'Abre el enlace para recibir por correo los avisos de esta página de estado.'
          : "Open the link to get this status page's notices by email.",
        title: es ? 'Confirma tu suscripción' : 'Confirm your subscription',
        intro: [
          es
            ? `Alguien (esperamos que tú) ha pedido recibir por correo los avisos de la página de estado «${input.pageTitle}», de ${input.team}. Confirma tu correo para empezar a recibirlos:`
            : `Someone (we hope you) asked to get the notices of the status page "${input.pageTitle}", of ${input.team}, by email. Confirm your address to start receiving them:`,
        ],
        button: { label: es ? 'Confirmar suscripción' : 'Confirm subscription', url: input.url },
        note: es
          ? `El enlace caduca en 48 horas. Si no lo has pedido tú, ignora este correo y no recibirás nada. ${input.team} es responsable de tu dirección y Codeqlick la trata en su nombre.`
          : `The link expires in 48 hours. If you didn't ask for it, ignore this email and you won't receive anything. ${input.team} is responsible for your address and Codeqlick processes it on its behalf.`,
        signoff: [],
      },
      input.siteUrl,
    ),
  };
}

export type StatusEmailKind = 'NOTICE' | 'UPDATE' | 'RESOLVED' | 'MAINTENANCE_STARTED';
export type StatusEmailState =
  | 'INVESTIGATING'
  | 'IDENTIFIED'
  | 'MONITORING'
  | 'RESOLVED'
  | 'SCHEDULED'
  | 'IN_PROGRESS'
  | 'COMPLETED';

const STATE_LABELS: Record<ApiLocale, Record<StatusEmailState, string>> = {
  en: {
    INVESTIGATING: 'Investigating',
    IDENTIFIED: 'Identified',
    MONITORING: 'Monitoring',
    RESOLVED: 'Resolved',
    SCHEDULED: 'Scheduled',
    IN_PROGRESS: 'In progress',
    COMPLETED: 'Completed',
  },
  es: {
    INVESTIGATING: 'Investigando',
    IDENTIFIED: 'Identificado',
    MONITORING: 'En observación',
    RESOLVED: 'Resuelto',
    SCHEDULED: 'Programado',
    IN_PROGRESS: 'En curso',
    COMPLETED: 'Completado',
  },
};

/** Whitespace collapsed to single spaces, at most `max` characters. */
function collapse(text: string, max = 150): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** The subject of a notice email: `[<page>] <Kind>: <notice title>`. */
export function cloudStatusSubject(
  locale: ApiLocale,
  kind: StatusEmailKind,
  noticeKind: 'INCIDENT' | 'MAINTENANCE',
  pageTitle: string,
  noticeTitle: string,
): string {
  const es = locale === 'es';
  const incident = noticeKind === 'INCIDENT';
  const label = {
    NOTICE: incident
      ? es
        ? 'Incidencia'
        : 'Incident'
      : es
        ? 'Mantenimiento programado'
        : 'Scheduled maintenance',
    UPDATE: es ? 'Actualización' : 'Update',
    RESOLVED: es ? 'Resuelto' : 'Resolved',
    MAINTENANCE_STARTED: es ? 'Mantenimiento iniciado' : 'Maintenance started',
  }[kind];
  return collapse(`[${pageTitle}] ${label}: ${noticeTitle}`);
}

/**
 * A notice of a status page, to one subscriber (decision 105): with the one-click unsubscribe
 * headers (RFC 8058, decision 70). The title and text are the team's own words.
 */
export function cloudStatusEmail(input: {
  to: string;
  locale: ApiLocale;
  kind: StatusEmailKind;
  pageTitle: string;
  team: string;
  notice: {
    kind: 'INCIDENT' | 'MAINTENANCE';
    title: string;
    state: StatusEmailState;
    /** A maintenance's window, already written in Madrid time. */
    window?: string;
    monitors: string[];
  };
  /** The update's text (for a maintenance start, the latest one). */
  body: string | null;
  pageUrl: string;
  unsubscribe: { pageUrl: string; oneClickUrl: string };
  siteUrl: string;
}): MailMessage {
  const es = input.locale === 'es';
  const incident = input.notice.kind === 'INCIDENT';
  const state = STATE_LABELS[input.locale][input.notice.state];
  const intro = {
    NOTICE: incident
      ? es
        ? `${input.team} ha publicado una incidencia en su página de estado.`
        : `${input.team} posted an incident on its status page.`
      : es
        ? `${input.team} ha programado un mantenimiento.`
        : `${input.team} scheduled a maintenance.`,
    UPDATE: es ? 'Hay una actualización de este aviso.' : 'There is an update on this notice.',
    RESOLVED: incident
      ? es
        ? 'Esta incidencia se ha resuelto.'
        : 'This incident has been resolved.'
      : es
        ? 'Este mantenimiento ha terminado.'
        : 'This maintenance is completed.',
    MAINTENANCE_STARTED: es
      ? 'El mantenimiento programado ha empezado.'
      : 'The scheduled maintenance has started.',
  }[input.kind];
  const details: Array<[string, string]> = [[es ? 'Estado' : 'Status', state]];
  if (input.notice.window) details.push([es ? 'Ventana' : 'Window', input.notice.window]);
  if (input.notice.monitors.length > 0) {
    details.push([es ? 'Afecta a' : 'Affects', input.notice.monitors.join(', ')]);
  }
  const rendered = renderEmail(
    {
      locale: input.locale,
      preheader: collapse(input.body ?? intro, 120),
      title: input.notice.title,
      intro: [intro],
      ...(input.body ? { quote: { body: input.body } } : {}),
      details,
      button: { label: es ? 'Ver la página de estado' : 'View status page', url: input.pageUrl },
      note: es
        ? `Te suscribiste a los avisos de ${input.pageTitle}; Codeqlick te los envía en nombre de ${input.team}.`
        : `You subscribed to updates from ${input.pageTitle}, sent by Codeqlick for ${input.team}.`,
      signoff: [],
      unsubscribeUrl: input.unsubscribe.pageUrl,
    },
    input.siteUrl,
  );
  return {
    to: input.to,
    subject: cloudStatusSubject(
      input.locale,
      input.kind,
      input.notice.kind,
      input.pageTitle,
      input.notice.title,
    ),
    ...rendered,
    listUnsubscribe: input.unsubscribe.oneClickUrl,
  };
}

/** To a team member mentioned in a preview comment (architecture 4.13 "Preview comments"). */
export function cloudCommentMentionEmail(input: {
  to: string;
  locale: ApiLocale;
  author: string;
  project: string;
  deployment: string;
  path: string;
  body: string;
  url: string;
  siteUrl: string;
  /** The recipient's one-click unsubscribe links for this optional email (decision 152). */
  unsubscribe?: UnsubscribeLinks;
}): MailMessage {
  const es = input.locale === 'es';
  return {
    to: input.to,
    subject: es
      ? `${input.author} te ha mencionado en ${input.project}`
      : `${input.author} mentioned you on ${input.project}`,
    ...listUnsubscribeOf(input.unsubscribe),
    ...renderEmail(
      {
        locale: input.locale,
        ...optionalEmailContent(input.unsubscribe),
        preheader: input.body.slice(0, 120),
        title: es ? 'Te han mencionado en un comentario' : 'You were mentioned in a comment',
        intro: [
          es
            ? `${input.author} te ha mencionado en la vista previa ${input.deployment} de ${input.project}, en la página ${input.path}.`
            : `${input.author} mentioned you on preview ${input.deployment} of ${input.project}, on the page ${input.path}.`,
        ],
        quote: { title: input.author, body: input.body },
        button: { label: es ? 'Ver los comentarios' : 'See the comments', url: input.url },
      },
      input.siteUrl,
    ),
  };
}

/**
 * To the team: an apps' machine stopped calling, or some of its apps are not running, or it is
 * over. Nothing the runner said goes in: only its name, as the administrator wrote it, and counts.
 */
export function cloudRunnerEmail(input: {
  to: string;
  /** Null when everything is working again. */
  problem: 'silent' | 'instances' | null;
  name: string;
  lastSeenAt: Date | null;
  instancesDown: number;
  adminUrl: string;
  siteUrl: string;
}): MailMessage {
  const over = input.problem === null;
  const silent = input.problem === 'silent';
  const title = over
    ? 'La máquina de apps vuelve a funcionar'
    : silent
      ? 'La máquina de apps no responde'
      : 'Hay apps que no arrancan';
  const intro = over
    ? ['Responde y sus apps funcionan. No tienes que hacer nada.']
    : [
        silent
          ? 'Lleva más de 5 minutos sin llamar a la API. Lo que ya corre sigue corriendo, pero no se puede arrancar ni parar nada.'
          : 'Hay apps que llevan más de 5 minutos sin estar en marcha.',
        'En la máquina, mira su estado con «systemctl status codeqlick-runner» y sus mensajes con «journalctl -u codeqlick-runner -n 100». Para reiniciarlo: «sudo systemctl restart codeqlick-runner». Lo que corre no se para al reiniciarlo.',
      ];
  return {
    to: input.to,
    subject: `[codeqlick] ${title}`,
    ...renderEmail(
      {
        locale: 'es',
        preheader: intro[0] ?? title,
        title,
        intro,
        details: [
          ['Máquina', input.name],
          [
            'Último contacto',
            input.lastSeenAt ? madridTime(input.lastSeenAt) : 'ninguno desde que se añadió',
          ],
          ['Apps que no funcionan', String(input.instancesDown)],
        ],
        button: { label: 'Abrir Admin → Cloud', url: input.adminUrl },
        signoff: [],
      },
      input.siteUrl,
    ),
  };
}
