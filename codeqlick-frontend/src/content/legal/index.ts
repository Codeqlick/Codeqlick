import type { SiteLocale } from '@/i18n/routing';
import { CONTACT_EMAIL } from '@/lib/site';

/** Who is responsible for the site (from the server's environment; see lib/env.ts). */
export type LegalOwner = {
  name: string;
  /** DNI/NIF, when they choose to publish it. */
  taxId?: string;
  address?: string;
};

export type LegalDocument = {
  title: string;
  /** The page's meta description. */
  description: string;
  updated: string;
  markdown: string;
};
export type LegalPage = 'legal' | 'privacy' | 'terms';

/** When the platform's name changed in the terms and the privacy policy (the date they are published). */
export const NAME_CHANGE_DATE = { es: '29 de diciembre de 2026', en: '29 December 2026' } as const;
const UPDATED = { es: '28 de octubre de 2026', en: '28 October 2026' } as const;
/**
 * The privacy policy changed later (newsletter; status page subscribers, decision 105; Codeqlick as
 * the controller of its own status page's subscribers; Menu, its photos and their backups; Menu's
 * paid plan). On 29 December 2026 the platform's name changed ("Codeqlick Cloud" is now just
 * "Codeqlick"), the policy says where the IP address of those subscribers stays, and it covers
 * Citas and Meetings.
 */
const PRIVACY_UPDATED = NAME_CHANGE_DATE;
/** The terms of sale changed later (the maintenance plan, decision 110; Menu and its paid plan). */
const TERMS_UPDATED = { es: '22 de diciembre de 2026', en: '22 December 2026' } as const;

export function ownerLines(owner: LegalOwner, locale: SiteLocale): string {
  const es = locale === 'es';
  const lines = [`- **${es ? 'Titular' : 'Owner'}:** ${owner.name}`];
  if (owner.taxId) lines.push(`- **${es ? 'NIF' : 'Tax ID'}:** ${owner.taxId}`);
  if (owner.address) lines.push(`- **${es ? 'Dirección' : 'Address'}:** ${owner.address}`);
  lines.push(
    `- **${es ? 'Correo electrónico' : 'Email'}:** [${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL})`,
  );
  lines.push(`- **${es ? 'Sitio web' : 'Website'}:** codeqlick.com`);
  return lines.join('\n');
}

function legalNotice(owner: LegalOwner, locale: SiteLocale): string {
  if (locale === 'es') {
    return `## Datos del titular

En cumplimiento del artículo 10 de la Ley 34/2002, de servicios de la sociedad de la información y de comercio electrónico (LSSI-CE), estos son los datos del responsable de este sitio web:

${ownerLines(owner, locale)}

Codeqlick es el nombre con el que su titular presenta su trabajo de diseño y desarrollo de software. No es una sociedad mercantil.

## Objeto

Este sitio informa sobre los servicios de Codeqlick, publica artículos y casos de éxito, permite ponerse en contacto mediante un formulario y ofrece a los clientes un área privada para seguir sus proyectos.

## Condiciones de uso

Al navegar por el sitio aceptas usarlo de buena fe y de acuerdo con la ley. No está permitido intentar acceder a áreas privadas sin autorización, alterar su funcionamiento ni usar sus contenidos con fines ilícitos.

## Propiedad intelectual

Los textos, el diseño, el logotipo y el código de este sitio pertenecen a su titular o se usan con licencia. Puedes citar o enlazar los contenidos indicando su origen; para cualquier otro uso, escríbenos antes. Los nombres y marcas de clientes y de terceros pertenecen a sus respectivos propietarios.

## Responsabilidad

Cuidamos que la información publicada sea correcta y esté al día, pero no podemos garantizar que no contenga errores. El sitio puede enlazar a páginas de terceros, sobre cuyos contenidos no tenemos control ni responsabilidad.

## Legislación aplicable

Estas condiciones se rigen por la legislación española. Si tienes cualquier duda, escríbenos a [${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL}).`;
  }
  return `## Owner

As required by article 10 of Spanish Law 34/2002 on information society services and e-commerce (LSSI-CE), these are the details of the person responsible for this website:

${ownerLines(owner, locale)}

Codeqlick is the name under which its owner presents their software design and development work. It is not a company.

## Purpose

This site describes Codeqlick's services, publishes articles and case studies, lets visitors get in touch through a form and gives clients a private area to follow their projects.

## Terms of use

By browsing the site you agree to use it in good faith and lawfully. You may not try to reach private areas without authorization, disrupt how it works or use its content for unlawful purposes.

## Intellectual property

The texts, design, logo and code of this site belong to its owner or are used under licence. You may quote or link to the content as long as you name the source; for any other use, please write to us first. Client and third-party names and trademarks belong to their respective owners.

## Liability

We take care that the information published is correct and up to date, but we can't guarantee it is free of errors. The site may link to third-party pages, whose content we neither control nor answer for.

## Governing law

These terms are governed by Spanish law. If you have any questions, write to [${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL}).`;
}

function privacyPolicy(owner: LegalOwner, locale: SiteLocale): string {
  if (locale === 'es') {
    return `## Responsable del tratamiento

${ownerLines(owner, locale)}

## Qué datos tratamos y para qué

**Formulario de contacto.** Tu nombre, tu correo electrónico y, si los indicas, tu empresa, el tipo de proyecto que necesitas y tu mensaje, además del idioma en que nos escribes. Los usamos para responderte y, si te interesa, preparar una propuesta. La base legal es tu solicitud y la aplicación de medidas precontractuales (artículo 6.1.b del RGPD).

**Área de clientes.** Si eres cliente, tu nombre, tu correo electrónico, tu contraseña (guardada cifrada, nunca en claro), el idioma en que prefieres los correos, los comentarios y aprobaciones que dejas en tus proyectos y, por seguridad, la dirección IP y el navegador de cada sesión iniciada. Los usamos para darte acceso y prestarte el servicio contratado (artículo 6.1.b del RGPD) y para proteger tu cuenta (interés legítimo, artículo 6.1.f).

**Correos.** Te escribimos para responderte, para avisarte de novedades en tus proyectos o para restablecer tu contraseña. No enviamos publicidad.

**Boletín del blog.** Si te suscribes, guardamos tu correo electrónico y el idioma en que quieres recibirlo, y la fecha en que confirmaste la suscripción. Los usamos solo para enviarte por correo cada artículo nuevo del blog. La base legal es tu consentimiento (artículo 6.1.a del RGPD), que das al suscribirte y confirmar desde el enlace que te enviamos. Puedes darte de baja cuando quieras con el enlace que lleva cada correo. Las suscripciones que no se confirman se borran a los nueve días, aproximadamente. No enviamos publicidad.

**Compra de tu web, plan de mantenimiento y plan de pago de Menu.** Si compras tu web desde su vista previa o contratas su plan de mantenimiento o el plan de pago de Menu, el pago lo procesa Stripe: tú le das los datos de tu tarjeta, tu nombre, tu dirección de facturación y, si quieres, tu NIF, y nosotros no vemos ni guardamos los datos de tu tarjeta. Conservamos tu correo, el importe, la fecha y la factura que emite Stripe y, si tienes uno de esos planes, el estado de tu suscripción y su próxima renovación. La base legal es el contrato (artículo 6.1.b del RGPD) y nuestras obligaciones fiscales y contables (artículo 6.1.c).

**Plan PRO de la plataforma.** Si tu equipo lo contrata, el pago lo procesa Stripe de la misma forma: los datos de la tarjeta se los das a Stripe y nosotros no los vemos ni guardamos. Le damos a Stripe el correo del propietario que lo contrata y el nombre y los identificadores del equipo. Conservamos el identificador del cliente y de la suscripción en Stripe, su estado, su importe y su próxima renovación, con la misma base legal.

**Estadísticas de visitas.** Medimos las visitas con Umami, una herramienta instalada en nuestro propio servidor que no usa cookies ni guarda datos que te identifiquen: solo cuenta páginas vistas, de dónde llegan las visitas, el país, el tipo de dispositivo, el navegador y acciones como enviar un formulario o pulsar un botón, de forma agregada. Si tu navegador tiene activada la opción «No rastrear», no se registra nada.

## Suscriptores de páginas de estado

Los equipos que usan la plataforma pueden publicar una página de estado (en codeqlick.com) y dejar que sus visitantes se suscriban por correo a sus avisos. Si te suscribes a una de ellas, **el responsable del tratamiento es el equipo dueño de la página**, cuyo nombre aparece junto al formulario; Codeqlick trata tus datos **como encargado del tratamiento**, por cuenta de ese equipo y solo para esto. La excepción es la página de estado de la propia plataforma (status.codeqlick.com): allí **el responsable del tratamiento es Codeqlick**.

- **Qué guardamos:** tu correo electrónico, el idioma de la página en que te suscribiste, el estado de la suscripción (pendiente, activa o dada de baja) y las fechas en que te suscribiste, la confirmaste o te diste de baja. No guardamos tu dirección IP con la suscripción; solo queda en el registro de acceso del servidor, durante 14 días, por seguridad y para atender abusos.
- **Para qué:** para enviarte un correo cuando el equipo publica, actualiza o resuelve una incidencia o un mantenimiento programado, y cuando empieza un mantenimiento. Nada más: ni publicidad ni avisos automáticos de sus monitores.
- **Base legal:** tu consentimiento (artículo 6.1.a del RGPD), que das al suscribirte y confirmar desde el enlace que te enviamos.
- **Cuánto tiempo:** mientras sigas suscrito. Las suscripciones sin confirmar se borran a los nueve días, aproximadamente. Si te das de baja, solo conservamos tu dirección y la fecha de la baja, para respetarla, durante 12 meses. Todo se borra antes si el equipo te borra de su lista o deja de existir.
- **Darte de baja:** cuando quieras, con el enlace que lleva cada correo (un clic).

Para ejercer tus derechos sobre estos datos, dirígete al equipo de la página; también puedes escribirnos a [${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL}) y le ayudaremos a atenderte. Si es la página de la propia plataforma, escríbenos directamente.

## Menu: cartas y catálogos

Si publicas una carta o un catálogo en Menu (menu.codeqlick.com):

- **Qué guardamos:** lo que escribes en él (el nombre y la dirección del negocio, el horario y sus platos o productos), las fotos y el logo que subes, y la versión de las condiciones que aceptaste y cuándo. Las fotos se guardan sin sus metadatos, como la ubicación.
- **Quién lo ve:** es público. Está en su página, en los buscadores si no la ocultas y, si la carta está enlazada a tu web básica, en esa web.
- **Para qué y base legal:** publicar tu carta, que es el servicio que pides (artículo 6.1.b del RGPD).
- **Cuánto tiempo:** hasta que lo borres, o borres tu cuenta. Una foto o un logo que borras deja de publicarse y desaparece de nuestras copias de seguridad en un máximo de 35 días; el resto de lo borrado sale de las copias de seguridad de la base de datos en un máximo de 16 días. Las denuncias conservan además el enlace y el nombre del negocio.

La página de una carta no usa cookies de analítica ni de publicidad; el servidor anota la dirección IP de las visitas en un registro técnico que se borra a los 14 días. Si denuncias una carta, guardamos el motivo, lo que escribas y tu correo, si lo das, durante 12 meses; el aviso nos llega además a nuestro buzón de correo, donde lo conservamos el tiempo necesario para tratarlo. Si sales en una foto y quieres que se quite, escríbenos o usa el enlace para denunciar de esa página.

## Citas

Si reservas una cita en una página de Citas (citas.codeqlick.com), **el responsable del tratamiento es la persona o el negocio dueño de esa página**, cuyo nombre aparece en ella; Codeqlick trata tus datos **como encargado del tratamiento**, por su cuenta y solo para esto.

- **Qué guardamos:** tu nombre, tu correo electrónico, tu teléfono si la página lo pide, la nota que escribas, tu idioma, el día y la hora de la cita y si se ha cancelado.
- **Para qué:** para reservarte la hora, enviaros a los dos la confirmación por correo, avisar al otro si uno de los dos cancela y recordarte la cita un día antes. Nada más: no enviamos publicidad.
- **Quién lo ve:** el dueño de la página, en su cuenta y en los correos que recibe. Si uno de esos correos no se puede entregar, el aviso puede llegar a nuestro buzón, donde lo conservamos el tiempo necesario para resolverlo.
- **Base legal:** la gestión de la cita que pides (artículo 6.1.b del RGPD).
- **Cuánto tiempo:** hasta 12 meses después de la fecha de la cita. Se borra antes si el dueño elimina la página o su cuenta. Los correos que ya ha recibido los conserva él.

El servidor anota la dirección IP de las visitas y la página que abren en un registro técnico que se borra a los 14 días.

No escribas en la nota datos delicados, como los de salud, si no hace falta. Para ejercer tus derechos, dirígete al dueño de la página; también puedes escribirnos a [${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL}) y le ayudaremos a atenderte.

Si la página es tuya, guardamos lo que escribes en ella (título, descripción, lugar y horario) hasta que la borres o borres tu cuenta.

## Meetings: videollamadas

- **Si creas una sala** en Meetings (meetings.codeqlick.com), guardamos su enlace, su título, si tiene sala de espera, cuándo la creaste y cuándo se usó por última vez, hasta que la borres o borres tu cuenta.
- **Si entras en una llamada**, usamos el nombre que pones o, si has iniciado sesión, el de tu cuenta y tu foto de perfil, para mostrarlos a los demás. No los guardamos: desaparecen cuando sales.
- **El vídeo, el sonido, la pantalla compartida y el chat no se graban ni se guardan.** El vídeo, el sonido y la pantalla van cifrados de un participante a otro. Si la conexión directa no es posible, pasan cifrados por nuestro servidor, que no puede verlos ni guarda un registro de esas conexiones. Los mensajes del chat pasan por nuestro servidor solo para entregarlos.
- **Tu dirección IP:** al conectar directamente, los demás participantes pueden llegar a conocerla, como en cualquier llamada de este tipo. Además, el servidor anota la dirección IP de las visitas y la página que abren en un registro técnico que se borra a los 14 días.
- **Base legal:** prestarte el servicio que pides (artículo 6.1.b del RGPD).

## Cuánto tiempo los guardamos

Los mensajes del formulario, mientras sean necesarios para atender tu solicitud o hasta que nos pidas que los borremos. Los datos de clientes, mientras dure la relación y, después, durante los plazos que exija la ley. Las compras y sus facturas, seis años, como exige la normativa mercantil y fiscal. Los datos del boletín, mientras estés suscrito; si te das de baja, solo conservamos tu dirección y la fecha de la baja, para respetarla, durante 12 meses y luego las borramos. Las suscripciones sin confirmar se borran a los nueve días, aproximadamente, y si nos lo pides las borramos al momento. Las copias de seguridad de la base de datos se eliminan automáticamente en un máximo de 16 días. De los archivos que se suben guardamos además una copia para no perderlos; salvo las fotos y logos de Menu, un archivo borrado puede seguir en ella, y lo eliminamos si nos lo pides.

## Con quién los compartimos

Con nadie, salvo obligación legal y con estos encargados del tratamiento:

- **OVHcloud**, que aloja el sitio, la base de datos y el correo en servidores de la Unión Europea.
- **Stripe** (Stripe Payments Europe, Ltd., Irlanda), solo si tu equipo contrata el plan PRO, o compras tu web o contratas su plan de mantenimiento o el plan de pago de Menu: procesa los pagos, la suscripción y las facturas. Stripe puede tratar datos en Estados Unidos, con las garantías del Marco de Privacidad de Datos UE-EE. UU. y cláusulas contractuales tipo ([stripe.com/es/privacy](https://stripe.com/es/privacy)).

## Tus derechos

Puedes pedirnos acceder a tus datos, rectificarlos, suprimirlos, limitar su tratamiento, oponerte a él o recibirlos en un formato portable escribiendo a [${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL}). Si crees que no hemos tratado bien tus datos, puedes reclamar ante la Agencia Española de Protección de Datos ([aepd.es](https://www.aepd.es)).

## Cookies

Este sitio solo usa cookies técnicas, necesarias para que funcione, por lo que no pide consentimiento:

- \`NEXT_LOCALE\`: recuerda el idioma que has elegido.
- \`cq_at\` y \`cq_rt\`: mantienen tu sesión iniciada en el área de clientes o de administración; solo existen si inicias sesión.

No usamos cookies de publicidad ni de análisis.`;
  }
  return `## Data controller

${ownerLines(owner, locale)}

## What data we process and why

**Contact form.** Your name, your email address and, if you give them, your company, the kind of project you need and your message, plus the language you write in. We use them to answer you and, if you are interested, to prepare a proposal. The legal basis is your request and steps taken before a contract (article 6.1.b GDPR).

**Client area.** If you are a client: your name, your email address, your password (stored hashed, never in plain text), the language you prefer for emails, the comments and approvals you leave on your projects and, for security, the IP address and browser of each session. We use them to give you access and provide the contracted service (article 6.1.b GDPR) and to protect your account (legitimate interest, article 6.1.f).

**Emails.** We write to answer you, to let you know about updates on your projects or to reset your password. We send no advertising.

**Blog newsletter.** If you subscribe, we keep your email address, the language you want to receive it in and the date you confirmed the subscription. We use them only to email you each new blog post. The legal basis is your consent (article 6.1.a GDPR), which you give by subscribing and confirming through the link we send you. You can unsubscribe at any time from the link in every email. Sign-ups that are never confirmed are deleted after about nine days. We send no advertising.

**Buying your website, its maintenance plan and the Menu paid plan.** If you buy your website from its preview or take its maintenance plan or the Menu paid plan, Stripe processes the payment: you give it your card details, your name, your billing address and, if you like, your tax ID, and we never see or keep your card details. We keep your email, the amount, the date and the invoice Stripe issues and, if you have one of those plans, the state of your subscription and its next renewal. The legal basis is the contract (article 6.1.b GDPR) and our tax and accounting obligations (article 6.1.c).

**The platform's PRO plan.** If your team takes it, Stripe processes the payment in the same way: you give your card details to Stripe and we never see or keep them. We give Stripe the email of the owner who subscribes and the team's name and identifiers. We keep the Stripe identifiers of the customer and the subscription, its state, its amount and its next renewal, on the same legal basis.

**Visit statistics.** We measure visits with Umami, a tool running on our own server that uses no cookies and stores nothing that identifies you: it only counts page views, where visits come from, the country, the type of device, the browser and actions such as sending a form or clicking a button, in aggregate. If your browser has "Do Not Track" on, nothing is recorded.

## Status page subscribers

Teams using the platform can publish a status page (on codeqlick.com) and let their visitors subscribe to its notices by email. If you subscribe to one, **the controller is the team that owns the page**, whose name is shown next to the form; Codeqlick processes your data **as processor**, on that team's behalf and only for this. The exception is the platform's own status page (status.codeqlick.com): there **the controller is Codeqlick**.

- **What we keep:** your email address, the language of the page you subscribed on, the state of the subscription (pending, active or unsubscribed) and the dates you subscribed, confirmed or unsubscribed. We don't keep your IP address with the subscription; it stays only in the server's access log, for 14 days, for security and to handle abuse.
- **What for:** to email you when the team posts, updates or resolves an incident or a scheduled maintenance, and when a maintenance starts. Nothing else: no advertising and no automatic alerts from its monitors.
- **Legal basis:** your consent (article 6.1.a GDPR), which you give by subscribing and confirming through the link we send you.
- **How long:** while you stay subscribed. Unconfirmed sign-ups are deleted after about nine days. If you unsubscribe, we keep only your address and the date, to respect your choice, for 12 months. Everything goes sooner if the team removes you from its list or ceases to exist.
- **Unsubscribing:** whenever you like, with the link in every email (one click).

To exercise your rights over these data, contact the page's team; you can also write to us at [${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL}) and we will help it answer you. For the platform's own page, write to us directly.

## Menu: menus and catalogues

If you publish a menu or catalogue on Menu (menu.codeqlick.com):

- **What we keep:** what you write in it (the business's name and address, opening hours and its dishes or products), the photos and logo you upload, and the version of the terms you accepted and when. Photos are stored without their metadata, such as location.
- **Who sees it:** it is public. It is on its page, in search engines unless you hide it and, if the menu is linked to your basic website, on that website.
- **Why and legal basis:** to publish your menu, which is the service you ask for (article 6.1.b GDPR).
- **How long:** until you delete it, or delete your account. A photo or logo you delete stops being published and disappears from our backup copies within 35 days; anything else you delete leaves the database backups within 16 days. Reports also keep the link and the business's name.

A menu's page uses no analytics or advertising cookies; the server notes visitors' IP addresses in a technical log that is deleted after 14 days. If you report a menu, we keep the reason, what you write and your email, if you give it, for 12 months; the notice also reaches our mailbox, where we keep it for as long as we need to deal with it. If you appear in a photo and want it removed, write to us or use the report link on that page.

## Citas

If you book an appointment on a Citas page (citas.codeqlick.com), **the controller is the person or business that owns the page**, whose name is shown on it; Codeqlick processes your data **as processor**, on their behalf and only for this.

- **What we keep:** your name, your email address, your phone number if the page asks for it, the note you write, your language, the day and time of the appointment and whether it was cancelled.
- **What for:** to book the time, to email you both the confirmation, to tell the other person if one of you cancels, and to remind you a day before. Nothing else: we send no advertising.
- **Who sees it:** the page's owner, in their account and in the emails they receive. If one of those emails can't be delivered, the notice may reach our mailbox, where we keep it for as long as we need to sort it out.
- **Legal basis:** arranging the appointment you ask for (article 6.1.b GDPR).
- **How long:** up to 12 months after the date of the appointment. It goes sooner if the owner deletes the page or their account. The owner keeps the emails they have already received.

The server notes visitors' IP addresses and the page they open in a technical log that is deleted after 14 days.

Don't write sensitive data in the note, such as health details, unless it is needed. To exercise your rights, contact the page's owner; you can also write to us at [${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL}) and we will help them answer you.

If the page is yours, we keep what you write in it (title, description, place and hours) until you delete it or delete your account.

## Meetings: video calls

- **If you create a room** on Meetings (meetings.codeqlick.com), we keep its link, its title, whether it has a waiting room, when you created it and when it was last used, until you delete it or delete your account.
- **If you join a call**, we use the name you type or, if you are signed in, your account's name and your profile picture, to show them to the others. We don't store them: they are gone when you leave.
- **The video, sound, shared screen and chat are not recorded or stored.** Video, sound and screen are encrypted from one participant to another. If a direct connection isn't possible, they go through our server encrypted; it cannot see them and keeps no log of those connections. Chat messages pass through our server only to be delivered.
- **Your IP address:** with a direct connection, the other participants may be able to learn it, as in any call of this kind. The server also notes visitors' IP addresses and the page they open in a technical log that is deleted after 14 days.
- **Legal basis:** providing the service you ask for (article 6.1.b GDPR).

## How long we keep it

Contact form messages, for as long as needed to handle your request or until you ask us to delete them. Client data, for as long as we work together and afterwards for the periods the law requires. Purchases and their invoices, six years, as commercial and tax law require. Newsletter data, while you are subscribed; if you unsubscribe, we keep only your address and the date you unsubscribed, to respect your choice, for 12 months and then delete them. Unconfirmed sign-ups are deleted after about nine days, and if you ask us to, we delete everything at once. Database backups are deleted automatically within 16 days. We also keep a copy of uploaded files so they are not lost; apart from Menu's photos and logos, a deleted file may stay in it, and we remove it if you ask us to.

## Who we share it with

No one, unless the law requires it, and these data processors:

- **OVHcloud**, which hosts the site, the database and the email on servers in the European Union.
- **Stripe** (Stripe Payments Europe, Ltd., Ireland), only if your team takes the PRO plan, or you buy your website or take its maintenance plan or the Menu paid plan: it processes the payments, the subscription and the invoices. Stripe may process data in the United States, under the EU-US Data Privacy Framework and standard contractual clauses ([stripe.com/privacy](https://stripe.com/privacy)).

## Your rights

You can ask to access, correct or delete your data, restrict or object to its processing, or receive it in a portable format by writing to [${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL}). If you think we have mishandled your data, you can complain to the Spanish Data Protection Agency ([aepd.es](https://www.aepd.es)).

## Cookies

This site only uses technical cookies it needs to work, so it doesn't ask for consent:

- \`NEXT_LOCALE\`: remembers the language you chose.
- \`cq_at\` and \`cq_rt\`: keep you signed in to the client or admin area; they only exist if you sign in.

We use no advertising or analytics cookies.`;
}

/**
 * Terms of sale of a basic website bought online (architecture 8.2, decision 20), and of using Menu
 * (architecture 4.20). A draft for a gestor to review before buying online is switched on.
 */
function termsOfSale(owner: LegalOwner, locale: SiteLocale): string {
  if (locale === 'es') {
    return `Estas condiciones se aplican cuando compras en codeqlick.com la web básica de tu negocio a partir de su vista previa. La sección «Menu (cartas y catálogos)» se aplica a quien publica una carta o un catálogo con Menu, aunque no compre nada, y la sección «Plan de pago de Menu», a quien se suscribe a él.

## Quién te la vende

${ownerLines(owner, locale)}

## Qué compras

- La web de tu negocio tal como la ves en la vista previa, creada y publicada en cuanto se confirma el pago, primero en una dirección de Codeqlick (\`<nombre>.demo.codeqlick.com\`) y en tu dominio cuando lo conectes.
- Su formulario de contacto, que te envía por email los mensajes de tus visitas y los guarda 12 meses en tu área de cliente, donde puedes leerlos y borrarlos.
- El acceso a tu área de cliente, desde donde puedes cambiar todo el contenido de la web (textos, fotos, colores, tipografías, secciones y datos legales) y elegir tu dominio.
- El alojamiento de la web con HTTPS y unas estadísticas de visitas sin cookies.

No incluye el dominio: lo registras y pagas tú a la empresa que elijas y es tuyo. Tampoco incluye el correo de tu dominio, que contratas con quien lo registres.

## Precio y pago

El precio es el que se muestra antes de pagar, más el IVA (21 %), con el total a pagar, en un único pago. El pago se hace en Stripe; nosotros no vemos ni guardamos los datos de tu tarjeta. Stripe te envía por email la factura, con el IVA desglosado y, si lo indicas al pagar, tu NIF.

## Entrega

La web se crea y se publica al momento, en cuanto Stripe confirma el pago. Te enviamos un email para entrar en tu área de cliente. Si algo fallara al crearla, te escribimos y la terminamos nosotros sin coste.

## Derecho de desistimiento

Al pagar pides expresamente que creemos la web en ese momento. Según el artículo 103 del texto refundido de la Ley General para la Defensa de los Consumidores y Usuarios, una vez creada y entregada pierdes el derecho de desistimiento. Si pagas y la web todavía no se ha podido crear, puedes pedirnos la devolución completa.

## Tu contenido

Los textos, fotos y datos que pongas en tu web son responsabilidad tuya: deben ser tuyos o tener permiso para usarlos, y ser veraces, sobre todo los datos legales del negocio. Podemos retirar una web que se use para algo ilícito.

## Alojamiento y soporte

Mantenemos la web en línea y corregimos sin coste los fallos de la plantilla. Si algún día dejáramos de ofrecer el alojamiento, te avisaríamos con al menos tres meses de antelación y te daríamos una copia de tu web para llevarla a otro sitio.

## Plan de mantenimiento

Es opcional: lo que incluye la compra de tu web no cambia ni caduca si no lo contratas. Lo contratas desde tu área de cliente, para una web concreta, por el precio que se muestra antes de pagar (19 € al mes más IVA), cobrado cada mes por adelantado con Stripe, que te envía cada factura.

- **Qué incluye:** el alojamiento de la web con HTTPS y su certificado, vigilada por nosotros; vigilar la caducidad de tu dominio y asegurarnos contigo de que se renueva (el dominio sigue siendo tuyo y su precio lo pagas a tu registrador); las actualizaciones y parches de seguridad de la plantilla; el informe mensual de la web; hasta 3 cambios pequeños al mes que hacemos por ti a petición (un texto, precios, horario, una foto o una sección; unos 20 minutos cada uno), y soporte prioritario, con respuesta en un día laborable.
- **Cambios incluidos:** se piden como solicitud de cambio desde tu área de cliente, que muestra cuántos llevas en el mes natural. Los que no uses no se acumulan; los siguientes, o los trabajos más grandes, te los presupuestamos aparte antes de hacerlos.
- **Duración y cancelación:** sin permanencia. Se renueva cada mes hasta que lo cancelas desde tu área de cliente («Gestionar el plan»); sigue activo hasta el final del mes ya pagado y no se devuelve la parte del mes en curso. Si un cobro falla, Stripe lo reintenta durante unos días; si no se puede cobrar, el plan termina. Tu web sigue en línea en cualquier caso. Si damos de baja tu web o tu proyecto sin que hayas incumplido estas condiciones, el plan se cancela en el momento y te devolvemos la parte del mes que no hayas usado.
- **Desistimiento:** como consumidor, puedes desistir en los 14 días siguientes a contratarlo escribiéndonos. Al contratarlo nos pides que empecemos a prestarlo enseguida, así que te devolvemos el primer mes descontando la parte proporcional del servicio ya prestado.
- **Cambios de precio:** te avisaremos por email con al menos un mes de antelación, y podrás cancelarlo antes de que se aplique.

## Menu (cartas y catálogos)

Quien publica una carta o un catálogo en Menu (menu.codeqlick.com) es responsable de su contenido, incluidos los precios y la información sobre alérgenos, y de mantenerlo correcto y actualizado. Codeqlick no verifica esos datos. Si detectamos un uso indebido o contenido ilícito, o lo denuncia un tercero, podemos suspender la página.

Antes de consumir un producto, las personas con alergias o intolerancias deben confirmar la información con el establecimiento.

Las fotos y el logo que subas deben ser tuyos o debes tener permiso para usarlos. Si en una foto se reconoce a una persona, necesitas su permiso para publicarla y, si es menor de edad, el de su padre, madre o tutor.

## Plan de pago de Menu

Es opcional: Menu sigue siendo gratis sin él. Lo contratas para tu cuenta desde Menu (menu.codeqlick.com, «Plan»), por el precio que se muestra antes de pagar (5 € al mes más IVA), cobrado cada mes por adelantado con Stripe, que te envía cada factura.

- **Qué incluye:** hasta 5 cartas o catálogos por cuenta (1 sin el plan), 60 fotos en cada uno (20 sin el plan) y sin el texto «Hecho con Codeqlick» en su página y su cartel. Se aplica a las cartas de las que es dueña tu cuenta.
- **Duración y cancelación:** sin permanencia. Se renueva cada mes hasta que lo cancelas en «Gestionar el plan»; sigue activo hasta el final del mes ya pagado y no se devuelve ese mes. Si un cobro falla, Stripe lo reintenta; si no se puede cobrar, el plan termina.
- **Cuando termina:** nada se quita de internet ni se borra. Tus cartas publicadas siguen en línea, vuelve «Hecho con Codeqlick» y conservas y puedes editar todas tus cartas y fotos, pero no puedes crear otra carta si ya tienes una ni añadir fotos a una carta que tenga 20 o más.
- **Borrar tu cuenta:** cancela el plan en el momento, sin reembolso. Si somos nosotros quienes borramos tu cuenta sin que hayas incumplido estas condiciones, te devolvemos la parte del mes que no hayas usado.
- **Desistimiento:** como consumidor, puedes desistir en los 14 días siguientes a contratarlo escribiéndonos. Al contratarlo nos pides que empecemos a prestarlo enseguida, así que te devolvemos el primer mes descontando la parte proporcional del servicio ya prestado.
- **Cambios de precio:** te avisaremos por email con al menos un mes de antelación, y podrás cancelarlo antes de que se aplique.

## Legislación aplicable

Estas condiciones se rigen por la legislación española. Si tienes cualquier duda o reclamación, escríbenos a [${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL}).`;
  }
  return `These terms apply when you buy your business's basic website from its preview on codeqlick.com. The section "Menu (menus and catalogues)" applies to anyone who publishes a menu or catalogue with Menu, even if they buy nothing, and the section "Menu paid plan" to anyone who subscribes to it.

## Who sells it

${ownerLines(owner, locale)}

## What you buy

- Your business's website as you see it in the preview, made and published as soon as the payment is confirmed, first at a Codeqlick address (\`<name>.demo.codeqlick.com\`) and on your domain once you connect it.
- Its contact form, which emails you your visitors' messages and keeps them for 12 months in your client area, where you can read and delete them.
- Access to your client area, where you can change all of the website's content (texts, photos, colours, fonts, sections and legal data) and choose your domain.
- Hosting of the website with HTTPS and cookieless visit statistics.

The domain isn't included: you register and pay it to the company you choose, and it is yours. Nor is your domain's email, which you get from whoever registers it.

## Price and payment

The price is the one shown before paying, plus VAT (21 %), with the total to pay, in one payment. You pay on Stripe; we never see or keep your card details. Stripe emails you the invoice, with the VAT itemised and, if you give it when paying, your tax ID.

## Delivery

The website is made and published at once, as soon as Stripe confirms the payment. We email you how to enter your client area. If anything failed while making it, we write to you and finish it ourselves at no cost.

## Right of withdrawal

By paying you expressly ask us to make the website right away. Under article 103 of the Spanish consumer protection law (texto refundido de la Ley General para la Defensa de los Consumidores y Usuarios), once it is made and delivered you lose the right of withdrawal. If you pay and the website couldn't be made yet, you can ask us for a full refund.

## Your content

The texts, photos and data you put on your website are your responsibility: they must be yours or used with permission, and true, above all the business's legal data. We may take down a website used for anything unlawful.

## Hosting and support

We keep the website online and fix the template's faults at no cost. If we ever stopped offering hosting, we would tell you at least three months before and give you a copy of your website to take elsewhere.

## Maintenance plan

It is optional: what buying your website includes doesn't change or expire if you don't take it. You take it from your client area, for one website, at the price shown before paying (19 € a month plus VAT), charged each month in advance through Stripe, which emails you each invoice.

- **What it includes:** hosting of the website with HTTPS and its certificate, watched by us; watching your domain's expiry and making sure with you that it renews (the domain stays yours and you pay its price to your registrar); the template's updates and security fixes; the website's monthly report; up to 3 small changes a month that we make for you on request (a text, prices, hours, a photo or a section; about 20 minutes each), and priority support, answered within one working day.
- **Included changes:** you ask for them as a change request from your client area, which shows how many you have used in the calendar month. Unused ones don't carry over; further ones, or bigger work, are quoted apart before we do them.
- **Term and cancelling:** no minimum term. It renews every month until you cancel it from your client area ("Manage the plan"); it stays active until the end of the month already paid, and the current month isn't refunded. If a charge fails, Stripe retries it for a few days; if it can't be charged, the plan ends. Your website stays online either way. If we take down your website or delete your project and you haven't breached these terms, the plan is cancelled at once and we refund the part of the month you haven't used.
- **Withdrawal:** as a consumer, you can withdraw within 14 days of taking it by writing to us. By taking it you ask us to start providing it at once, so we refund the first month minus the proportional part of the service already provided.
- **Price changes:** we will tell you by email at least one month before, and you can cancel before they apply.

## Menu (menus and catalogues)

Whoever publishes a menu or catalogue on Menu (menu.codeqlick.com) is responsible for its content, including the prices and the allergen information, and for keeping it correct and up to date. Codeqlick doesn't verify that information. If we detect misuse or unlawful content, or a third party reports it, we may suspend the page.

Before consuming a product, people with allergies or intolerances should confirm the information with the establishment.

The photos and logo you upload must be yours, or you must have permission to use them. If a person can be recognised in a photo, you need their permission to publish it and, for a child, that of a parent or guardian.

## Menu paid plan

It is optional: Menu stays free without it. You take it for your account from Menu (menu.codeqlick.com, "Plan"), at the price shown before paying (5 € a month plus VAT), charged each month in advance through Stripe, which emails you each invoice.

- **What it includes:** up to 5 menus or catalogues per account (1 without the plan), 60 photos in each (20 without the plan) and no "Made with Codeqlick" on its page and poster. It applies to the menus your account owns.
- **Term and cancelling:** no minimum term. It renews every month until you cancel it from "Manage the plan"; it stays on until the end of the month already paid, and that month isn't refunded. If a charge fails, Stripe retries it; if it can't be charged, the plan ends.
- **When it ends:** nothing is taken offline or deleted. Your published menus stay online, "Made with Codeqlick" comes back and you keep, and can edit, all your menus and photos, but you can't create another menu if you already have one, or add photos to a menu that has 20 or more.
- **Deleting your account:** cancels the plan at once, without a refund. If it is us who delete your account and you haven't breached these terms, we refund the part of the month you haven't used.
- **Withdrawal:** as a consumer, you can withdraw within 14 days of taking it by writing to us. By taking it you ask us to start providing it at once, so we refund the first month minus the proportional part of the service already provided.
- **Price changes:** we will tell you by email at least one month before, and you can cancel before they apply.

## Governing law

These terms are governed by Spanish law. For any question or complaint, write to us at [${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL}).`;
}

export function legalDocument(
  page: LegalPage,
  owner: LegalOwner,
  locale: SiteLocale,
): LegalDocument {
  const es = locale === 'es';
  if (page === 'terms') {
    return {
      title: es ? 'Condiciones de contratación' : 'Terms of sale',
      description: es
        ? 'Qué incluye la web básica que compras en codeqlick.com, su precio, el pago, la entrega, tu derecho de desistimiento, el plan de mantenimiento opcional y las condiciones de Menu.'
        : 'What the basic website you buy on codeqlick.com includes, its price, payment, delivery, your right to cancel, the optional maintenance plan and the terms of Menu.',
      updated: TERMS_UPDATED[locale],
      markdown: termsOfSale(owner, locale),
    };
  }
  return page === 'legal'
    ? {
        title: es ? 'Aviso legal' : 'Legal notice',
        description: es
          ? 'Quién es el titular de codeqlick.com, cómo contactar y las condiciones de uso del sitio.'
          : 'Who owns codeqlick.com, how to get in touch and the terms for using the site.',
        updated: UPDATED[locale],
        markdown: legalNotice(owner, locale),
      }
    : {
        title: es ? 'Política de privacidad' : 'Privacy policy',
        description: es
          ? 'Qué datos personales trata Codeqlick, para qué, cuánto tiempo los guarda y cómo ejercer tus derechos.'
          : 'What personal data Codeqlick handles, why, how long it keeps it and how to exercise your rights.',
        updated: PRIVACY_UPDATED[locale],
        markdown: privacyPolicy(owner, locale),
      };
}
