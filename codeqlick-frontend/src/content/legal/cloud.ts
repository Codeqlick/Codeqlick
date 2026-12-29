import type { SiteLocale } from '@/i18n/routing';
import { CONTACT_EMAIL } from '@/lib/site';
import { type LegalDocument, type LegalOwner, NAME_CHANGE_DATE, ownerLines } from './index';

/**
 * The platform's terms of use (architecture 4.13; before 29 December 2026 "Codeqlick Cloud"'s). Their
 * version is the API's CLOUD_TERMS_VERSION: changing what they say means a new version there, so
 * people accept them again. On 29 December 2026 the name changed and, with it, the terms: what the
 * analytics keep and where the IP address of someone who sends a form stays (version 2026-12-29).
 */
const UPDATED = NAME_CHANGE_DATE;
const MAIL = `[${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL})`;

function terms(owner: LegalOwner, locale: SiteLocale, hostingDomain: string): string {
  if (locale === 'es') {
    return `## Quién presta el servicio

Codeqlick (codeqlick.com) es un servicio de:

${ownerLines(owner, locale)}

Desde el ${NAME_CHANGE_DATE.es} el servicio se llama Codeqlick (antes «Codeqlick Cloud») y está en codeqlick.com. No cambian el servicio, el proveedor ni el precio. En la misma fecha hemos añadido a estas condiciones cómo tratamos los datos de la analítica y hemos precisado dónde queda la IP de quien envía un formulario. Por eso te pedimos que las aceptes de nuevo.

## Qué es

Una plataforma para developers: equipos, tokens de API, una herramienta de línea de comandos y alojamiento de sitios web estáticos en \`<proyecto>.${hostingDomain}\` y en tus propios dominios. El plan gratuito tiene los límites que muestra la consola; podemos cambiarlos avisando con 30 días de antelación. Hay además un plan de pago, PRO, con límites más altos.

## Plan PRO

Es opcional. Lo contrata un propietario para un equipo, en la página «Plan» de la consola, por el precio que se muestra antes de pagar, más el IVA, cobrado cada mes por adelantado con Stripe, que envía las facturas al correo del propietario que lo contrató primero.

- **Qué incluye:** límites más altos para ese equipo, los que muestra la página «Plan» antes de contratar.
- **Duración y cancelación:** sin permanencia. Se renueva cada mes hasta que un propietario lo cancela en «Gestionar la suscripción»; sigue activo hasta el final del mes ya pagado y no se devuelve ese mes.
- **Si falla un cobro:** el equipo sigue en PRO mientras Stripe lo reintenta, y avisamos a los propietarios por email. Si no se puede cobrar, el equipo vuelve al plan gratuito.
- **Cuando termina:** no se borra nada y tus webs siguen en línea, pero se aplican al momento los límites gratuitos: no se puede añadir nada por encima de ellos y bajan los de ritmo y tamaño (por mes y por hora, tiempo de compilación, conexiones a bases de datos). Una base de datos que supere el tamaño gratuito pasa a solo lectura y, **si lo supera en más de un 50 %, deja de aceptar conexiones** hasta que vuelva a estar por debajo: vuelve a PRO, o escríbenos y te ayudamos a liberar espacio. Un bucket que supere su cuota no admite subidas, y si el equipo ocupa más almacenamiento del gratuito no puede desplegar hasta que borres despliegues antiguos.
- **Borrar el equipo o tu cuenta:** borrar el equipo cancela su plan en el momento, sin reembolso. Borrar tu cuenta cancela el de los equipos que se queden sin propietario, también sin reembolso.
- **Si la baja es nuestra:** si damos de baja tu cuenta, tu equipo o el plan sin que hayas incumplido estas condiciones, te devolvemos la parte del mes que no hayas usado. Si suspendemos un proyecto por incumplirlas, la suscripción sigue hasta que la canceles; si desactivamos tu cuenta, escríbenos y la cancelamos.
- **Desistimiento:** como consumidor, puedes desistir en los 14 días siguientes a contratarlo escribiéndonos. Al contratarlo nos pides que empecemos a prestarlo enseguida, así que te devolvemos el primer mes descontando la parte proporcional del servicio ya prestado.
- **Cambios:** si sube el precio o se reduce un límite de PRO, te avisaremos por email con al menos un mes de antelación, y podrás cancelarlo antes de que se aplique.

## Tu cuenta y tu equipo

Necesitas una cuenta de Codeqlick. Al crear un equipo o unirte a uno aceptas estas condiciones. Los propietarios del equipo responden de lo que publica el equipo y de quién tiene acceso. Guarda tus tokens como contraseñas: quien tenga uno actúa como tú.

## Lo que publicas

Lo que subes es tuyo y es tu responsabilidad. No está permitido publicar:

- phishing, páginas que suplanten a otros o que pidan datos con engaño;
- malware, software dañino o enlaces a él;
- contenido ilegal, o que infrinja derechos de otros (marcas, derechos de autor, imagen);
- contenido sexual explícito;
- spam, páginas de aterrizaje de spam o redirecciones engañosas;
- minería de criptomonedas en el navegador de los visitantes.

Tampoco se permite abusar del servicio (por ejemplo, usarlo como almacén de archivos o generar un tráfico desproporcionado sin avisarnos).

## Denuncias y suspensión

Cualquiera puede denunciar una página alojada en codeqlick.com/es/report. Revisamos cada denuncia. Si un proyecto incumple estas condiciones lo suspendemos: sus direcciones muestran un aviso y no admite despliegues. Avisamos a los propietarios con el motivo, y pueden responder para que lo revisemos. En casos graves o repetidos podemos borrar el proyecto o el equipo.

## Disponibilidad y copias

Hacemos lo posible por mantener el servicio en marcha, pero ningún plan, tampoco PRO, tiene garantizada una disponibilidad determinada. Esto no limita los derechos que la ley reconoce a los consumidores. **No hacemos copia de los archivos que despliegas**: guarda tus fuentes y vuelve a desplegar si hace falta.

## Datos personales

Tratamos los datos de tu cuenta como explica la [política de privacidad](/es/privacy) de Codeqlick. Para los sitios que alojas, Nginx guarda un registro de cada visita (IP, dirección y navegador) durante 14 días por seguridad y para atender abusos; respecto a esos datos actuamos como **encargado del tratamiento** por cuenta de tu equipo. Lo que tus páginas hagan con los datos de sus visitantes es responsabilidad tuya.

Si usas los **formularios**, guardamos lo que envían tus visitantes durante 180 días y lo mandamos por email a los miembros que elijas; también ahí actuamos como encargado del tratamiento por cuenta de tu equipo, que decide qué datos pide y debe informar a sus visitantes. No guardamos su IP junto al envío; solo queda en el registro de acceso del servidor, durante 14 días, por seguridad y para atender abusos.

Si activas la **analítica**, contamos las visitas de tus páginas y los eventos que tú definas, como encargado del tratamiento, por cuenta de tu equipo: la página, la fecha y la hora, de dónde viene la visita y su campaña, el navegador, el sistema y el tipo de dispositivo. No usa cookies ni guarda nada en el dispositivo del visitante. Para contar a cada persona una sola vez al día usamos un código calculado con su IP y su navegador, que no permite seguirla de un día a otro. La IP no se guarda en las estadísticas; solo queda en el registro de acceso del servidor, durante 14 días. Las estadísticas se borran a los 365 días o al borrar el proyecto; apagar la analítica no borra lo ya contado. Tu equipo decide si la activa y debe informar a sus visitantes.

## Suscriptores de tus páginas de estado

Si activas las **suscripciones por correo** de tu página de estado, tu equipo es el **responsable del tratamiento** de los correos de sus suscriptores y Codeqlick su **encargado del tratamiento** (artículo 28 del RGPD). Con estas condiciones nos encargas ese tratamiento:

- **Objeto y finalidad:** guardar el correo, el idioma, el estado y las fechas de cada suscriptor, confirmar su alta, enviarle los avisos que publica tu equipo y atender sus bajas. Nada más: no usamos esas direcciones para nada propio, no las cedemos ni las vendemos.
- **Instrucciones:** solo tratamos los datos siguiendo tus instrucciones, que das con los ajustes de la consola (activar o desactivar las suscripciones, publicar avisos, borrar suscriptores). Si una instrucción nos pareciera contraria a la ley, te lo diremos.
- **Confidencialidad:** solo acceden a los datos las personas de Codeqlick que lo necesitan para prestar el servicio, obligadas a guardar secreto.
- **Seguridad:** los datos viajan cifrados y se guardan en servidores de la Unión Europea con acceso restringido; las direcciones se muestran ocultas en parte en la consola y en los registros de eventos del equipo no aparecen. Si sufrimos una brecha que les afecte, te avisaremos sin dilación indebida.
- **Subencargado:** **OVHcloud**, que aloja el servicio, la base de datos y el correo en la Unión Europea. Te avisaremos antes de añadir otro, y podrás oponerte.
- **Supresión:** las suscripciones sin confirmar se borran a los nueve días, y las bajas a los 12 meses. Todo se borra cuando borras a los suscriptores, cuando borras el equipo o cuando dejas de usar este servicio.
- **Ayuda:** te ayudamos a atender los derechos de tus suscriptores (cada uno puede darse de baja con un clic, y tú puedes borrarlo desde la consola) y a cumplir tus obligaciones de seguridad; tienes a tu disposición la información necesaria para demostrarlo.

Tu equipo debe usar esta función solo para avisar del estado de su servicio y es quien responde ante sus suscriptores; la página muestra su nombre como responsable y enlaza nuestra [política de privacidad](/es/privacy).

## Baja

Puedes borrar proyectos, equipos y tokens cuando quieras desde la consola, y tu cuenta desde «Mi cuenta» (antes, cede la propiedad de los equipos que compartes).

## Contacto

Para cualquier duda, escribe a ${MAIL}.`;
  }
  return `## Who provides the service

Codeqlick (codeqlick.com) is a service of:

${ownerLines(owner, locale)}

Since ${NAME_CHANGE_DATE.en} the service is called Codeqlick (before, “Codeqlick Cloud”) and lives at codeqlick.com. The service, the provider and the price don't change. On the same date we added to these terms how we process the analytics data, and said exactly where the IP address of someone who sends a form stays. That is why we ask you to accept them again.

## What it is

A platform for developers: teams, API tokens, a command-line tool and static website hosting at \`<project>.${hostingDomain}\` and on your own domains. The free plan has the limits the console shows; we may change them with 30 days' notice. There is also a paid plan, PRO, with higher limits.

## PRO plan

It is optional. An owner takes it for one team, on the console's "Plan" page, at the price shown before paying, plus VAT, charged each month in advance through Stripe, which emails the invoices to the owner who first subscribed.

- **What it includes:** higher limits for that team, the ones the "Plan" page shows before you subscribe.
- **Term and cancelling:** no minimum term. It renews every month until an owner cancels it from "Manage the subscription"; it stays on until the end of the month already paid, and that month isn't refunded.
- **If a charge fails:** the team stays on PRO while Stripe retries it, and we email the owners. If it can't be charged, the team goes back to the free plan.
- **When it ends:** nothing is deleted and your sites stay online, but the free limits apply at once: nothing can be added beyond them, and the limits on rate and size drop (monthly and hourly limits, build time, database connections). A database over the free size becomes read-only and, **if it is more than 50 % over, stops accepting connections** until it is back under: go back to PRO, or write to us and we help you free space. A bucket over its quota takes no uploads, and if the team stores more than the free storage it can't deploy until you delete old deployments.
- **Deleting the team or your account:** deleting the team cancels its plan at once, without a refund. Deleting your account cancels the plan of the teams left without an owner, also without a refund.
- **If we end it:** if we delete your account, your team or the plan and you haven't breached these terms, we refund the part of the month you haven't used. If we suspend a project for breaching them, the subscription goes on until you cancel it; if we deactivate your account, write to us and we will cancel it.
- **Withdrawal:** as a consumer, you can withdraw within 14 days of taking it by writing to us. By taking it you ask us to start providing it at once, so we refund the first month minus the proportional part of the service already provided.
- **Changes:** if the price goes up or a PRO limit goes down, we will tell you by email at least one month before, and you can cancel before it applies.

## Your account and your team

You need a Codeqlick account. Creating or joining a team means accepting these terms. A team's owners answer for what the team publishes and who has access. Keep your tokens like passwords: whoever has one acts as you.

## What you publish

What you upload is yours and your responsibility. You may not publish:

- phishing, pages that impersonate others or trick people into giving data;
- malware, harmful software or links to it;
- illegal content, or content that infringes others' rights (trademarks, copyright, likeness);
- sexually explicit content;
- spam, spam landing pages or deceptive redirects;
- cryptocurrency mining in visitors' browsers.

Abusing the service is not allowed either (for example, using it as file storage or sending disproportionate traffic without telling us).

## Reports and suspension

Anyone can report a hosted page at codeqlick.com/en/report. We review every report. If a project breaks these terms we suspend it: its addresses show a notice and it takes no deployments. We tell the owners why, and they can reply so we review it. In serious or repeated cases we may delete the project or the team.

## Availability and backups

We do our best to keep the service running, but no plan, PRO included, comes with a guaranteed availability. This doesn't limit the rights the law gives consumers. **We don't back up the files you deploy**: keep your sources and deploy again when needed.

## Personal data

We handle your account's data as Codeqlick's [privacy policy](/en/privacy) explains. For the sites you host, Nginx keeps a log of each visit (IP, address and browser) for 14 days for security and to handle abuse; for those data we act as **processor** on behalf of your team. What your pages do with their visitors' data is your responsibility.

If you use the **forms**, we keep what your visitors send for 180 days and email it to the members you choose; there too we act as processor on behalf of your team, which decides what data it asks for and must inform its visitors. We don't keep their IP with the submission; it stays only in the server's access log, for 14 days, for security and to handle abuse.

If you turn on the **analytics**, we count the visits to your pages and the events you define, as processor, on behalf of your team: the page, the date and time, where the visit comes from and its campaign, the browser, the system and the type of device. It uses no cookies and stores nothing on the visitor's device. To count each person only once a day we use a code calculated from their IP and their browser, which can't follow them from one day to the next. The IP isn't kept in the statistics; it stays only in the server's access log, for 14 days. The statistics are deleted after 365 days or when the project is deleted; turning the analytics off doesn't delete what was already counted. Your team decides whether to turn it on and must inform its visitors.

## Your status pages' subscribers

If you turn on **email subscriptions** on your status page, your team is the **controller** of its subscribers' email addresses and Codeqlick is its **processor** (article 28 GDPR). With these terms you entrust that processing to us:

- **Subject and purpose:** keeping each subscriber's email, language, status and dates, confirming the sign-up, sending the notices your team posts and handling unsubscribes. Nothing else: we don't use those addresses for anything of our own, and we never hand them over or sell them.
- **Instructions:** we process the data only on your instructions, which you give through the console's settings (turning subscriptions on or off, posting notices, deleting subscribers). If an instruction seemed unlawful to us, we would tell you.
- **Confidentiality:** only the people at Codeqlick who need the data to provide the service can access it, and they are bound to secrecy.
- **Security:** the data travels encrypted and is kept on servers in the European Union with restricted access; addresses are partly hidden in the console and never appear in the team's events. If a breach affects them, we will tell you without undue delay.
- **Sub-processor:** **OVHcloud**, which hosts the service, the database and the email in the European Union. We will tell you before adding another, and you may object.
- **Deletion:** unconfirmed sign-ups are deleted after nine days and unsubscribed ones after 12 months. Everything is deleted when you delete the subscribers, when you delete the team or when you stop using this service.
- **Assistance:** we help you answer your subscribers' rights (each can unsubscribe in one click, and you can delete them from the console) and meet your security obligations; the information needed to show it is available to you.

Your team must use this feature only to tell people about the state of its service, and it answers to its subscribers; the page shows its name as the controller and links our [privacy policy](/en/privacy).

## Leaving

You can delete projects, teams and tokens whenever you want from the console, and your account from "My account" (first hand over the ownership of teams you share).

## Contact

For any question, write to ${MAIL}.`;
}

export function cloudTermsDocument(
  owner: LegalOwner,
  locale: SiteLocale,
  hostingDomain: string,
): LegalDocument {
  const es = locale === 'es';
  return {
    title: es ? 'Condiciones de uso de la plataforma' : 'Platform terms of use',
    description: es
      ? 'Qué se puede publicar en Codeqlick, el plan PRO y cómo tratamos las denuncias y tus datos.'
      : 'What can be published on Codeqlick, the PRO plan, and how we handle reports and your data.',
    updated: UPDATED[locale],
    markdown: terms(owner, locale, hostingDomain),
  };
}
