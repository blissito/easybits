// Aviso de privacidad y términos de FancyFiles (Google los pide para publicar el login). Texto corto y honesto.
import { MARK } from "./brand";

const page = (title: string, body: string) => `<!doctype html>
<html lang="es-MX"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · FancyFiles</title>
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;600;700&display=swap" rel="stylesheet">
<style>
  body { margin:0; background:#faf8f4; color:#16130f; font:16px/1.65 Geist, system-ui, sans-serif; }
  .w { max-width:720px; margin:0 auto; padding:28px 24px 80px; }
  nav a { display:inline-flex; align-items:center; gap:.5em; font-weight:600; color:inherit; text-decoration:none; } nav svg { width:28px; height:28px; }
  h1 { font-size:32px; letter-spacing:-.02em; margin:36px 0 4px; } h2 { font-size:19px; margin:28px 0 6px; }
  .muted { color:#857d72; font-size:14px; } a { color:#b8740a; }
</style></head>
<body><div class="w"><nav><a href="/">${MARK}FancyFiles</a></nav>${body}</div></body></html>`;

const CONTACT = "soporte@easybits.cloud";

export const privacyHtml = () =>
  page(
    "Aviso de privacidad",
    `<h1>Aviso de privacidad</h1><p class="muted">Última actualización: 13 de diciembre de 2026</p>
<p>FancyFiles es un producto de EasyBits, responsable del tratamiento de tus datos personales.</p>
<h2>Qué datos usamos</h2>
<p>Cuando entras con Google recibimos tu nombre, tu correo y tu foto de perfil. No pedimos acceso a tu Gmail, Drive ni a ningún otro dato de tu cuenta de Google.</p>
<p>También guardamos lo que escribes en tus documentos, las imágenes que subes y quién escribió cada parte, con la hora. Ese registro de autoría es lo que hace funcionar el producto.</p>
<h2>Para qué</h2>
<p>Para que entres a tu cuenta, para mostrar tu nombre a quienes escriben contigo y para mandar las invitaciones que tú pidas. No vendemos tus datos ni los usamos para publicidad.</p>
<h2>Dónde se guardan</h2>
<p>Los documentos viven en la infraestructura de Cloudflare; las imágenes y los archivos exportados, en EasyBits. Los correos de invitación salen por nuestro proveedor de correo.</p>
<h2>Tus derechos</h2>
<p>Puedes borrar cualquiera de tus documentos desde «Mis documentos»; se borran también sus imágenes. Para acceder, corregir o borrar tus datos, u oponerte a su uso, escríbenos a <a href="mailto:${CONTACT}">${CONTACT}</a>.</p>`,
  );

export const termsHtml = () =>
  page(
    "Términos del servicio",
    `<h1>Términos del servicio</h1><p class="muted">Última actualización: 13 de diciembre de 2026</p>
<p>Al usar FancyFiles, un producto de EasyBits, aceptas estos términos.</p>
<h2>Tu contenido</h2>
<p>Lo que escribes es tuyo. Nos das permiso de guardarlo y mostrarlo sólo a las personas con las que tú lo compartes. Eres responsable de lo que publiques y de a quién invites.</p>
<h2>Uso aceptable</h2>
<p>No uses FancyFiles para contenido ilegal, para suplantar a otra persona ni para atacar el servicio.</p>
<h2>Planes y pagos</h2>
<p>Puedes probar gratis con una persona y 3 documentos. Los planes de pago cuestan $99 MXN por persona al mes; tus clientes e invitados entran gratis. Puedes cancelar cuando quieras.</p>
<h2>Disponibilidad</h2>
<p>Hacemos lo posible por que el servicio funcione siempre, pero se ofrece tal cual, sin garantía de disponibilidad continua.</p>
<h2>Contacto</h2>
<p><a href="mailto:${CONTACT}">${CONTACT}</a></p>`,
  );
