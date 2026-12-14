import { MARK } from "./brand";
import { FREE_DOCS, isPro, MAX_SEATS, PRICE_MXN, PRICE_USD, seatsOf, type Plan } from "./billing";
// Portada de FancyFiles (fancyfiles.app/). Una sola pantalla: nada se desplaza, todo escala con la
// unidad --u (el menor entre ancho y alto del viewport). La maqueta es HTML + CSS + un guion corto de
// JS: tres autores (uno es un agente) llenan un contrato a la vez y cada letra queda de su color.
// Dos idiomas (ES | EN) en el cliente, sin recargar: el HTML sale en español y el guion lo cambia.

type Who = "juan" | "maria" | "bot";

// Quién llena cada fila del contrato (el texto de cada fila vive en el diccionario, por idioma).
const ROW_WHO: Who[] = ["juan", "juan", "maria", "bot"];

// Guion de la animación: autor, cuándo empieza (ms) y cuánto tarda por letra (el agente es más rápido).
const CAST: Array<{ who: Who; at: number; speed: number }> = [
  { who: "juan", at: 500, speed: 88 },
  { who: "maria", at: 1100, speed: 122 },
  { who: "bot", at: 2500, speed: 34 },
];

// Todo el texto de la página en los dos idiomas. El precio cambia de moneda: MXN en español, USD en inglés.
const T = {
  es: {
    title: "FancyFiles · Escriban juntos y sepan quién escribió qué",
    desc: "Documentos, contratos, formularios y tablas que llenan tus clientes, tu equipo y tu agente a la vez: cada letra queda a nombre de quien la escribió.",
    signin: "Entrar con Google",
    mine: "Mis documentos",
    newdoc: "Nuevo documento",
    logout: "Salir",
    empty: "Todavía no tienes documentos.",
    del: "Borrar",
    confirmDel: "¿Borrar este documento y sus imágenes? No se puede deshacer.",
    delBody: "Se borran también sus imágenes y su historial. No se puede deshacer.",
    eb: "Entrar con EasyBits",
    eyebrow: "Documentos en vivo",
    h1a: "Escriban juntos.",
    h1b: "Sepan quién escribió qué.",
    lead: "Documentos, contratos, formularios y tablas que llenan tus clientes, tu equipo y tu agente a la vez. Cada letra queda firmada con el nombre de quien la escribió.",
    cta: "Crear mi primer documento",
    p1a: "$99 MXN",
    p1b: "por persona al mes",
    p2: "tus clientes entran gratis",
    p3: "prueba gratis con 3 documentos",
    doc: "Contrato de servicios",
    writing: "3 escribiendo",
    kick: "Contrato de prestación de servicios",
    h2: "Datos del cliente",
    agent: "Agente del despacho",
    hist: "Historial",
    aria: "Ejemplo: Juan, María y un agente llenan un contrato al mismo tiempo; cada letra queda del color de quien la escribió.",
    by: "Un producto de",
    made: "Hecho en México",
    labels: ["Nombre completo", "RFC", "Honorarios", "Fecha de entrega"],
    values: ["Juan Pérez Gómez", "PEGJ850101AB1", "$25,000 MXN más IVA", "15 de enero de 2027"],
    names: { juan: "Juan", maria: "María", bot: "Agente" },
  },
  en: {
    title: "FancyFiles · Write together and know who wrote what",
    desc: "Documents, contracts, forms and tables your clients, your team and your agent fill in together: every letter stays signed with the name of whoever wrote it.",
    signin: "Sign in with Google",
    mine: "My documents",
    newdoc: "New document",
    logout: "Sign out",
    empty: "No documents yet.",
    del: "Delete",
    confirmDel: "Delete this document and its images? This cannot be undone.",
    delBody: "Its images and history are deleted too. This cannot be undone.",
    eb: "Sign in with EasyBits",
    eyebrow: "Live documents",
    h1a: "Write together.",
    h1b: "Know who wrote what.",
    lead: "Documents, contracts, forms and tables your clients, your team and your agent fill in together. Every letter stays signed with the name of whoever wrote it.",
    cta: "Create my first document",
    p1a: "$6 USD",
    p1b: "per person a month",
    p2: "your clients join free",
    p3: "try it free with 3 documents",
    doc: "Services agreement",
    writing: "3 writing",
    kick: "Professional services agreement",
    h2: "Client details",
    agent: "The firm's agent",
    hist: "History",
    aria: "Example: Juan, María and an agent fill in a contract at the same time; every letter takes the color of whoever wrote it.",
    by: "A product by",
    made: "Made in Mexico",
    labels: ["Full name", "Tax ID", "Fee", "Delivery date"],
    values: ["Juan Pérez Gómez", "PEGJ850101AB1", "$25,000 MXN plus VAT", "January 15, 2027"],
    names: { juan: "Juan", maria: "María", bot: "Agent" },
  },
};

// Marca generada con MAI Flash (hoja con cursor de texto y punto de firma) sobre el bermellón de la casa.
// Logo: dos F escalonadas (dos personas escribiendo juntas); la mandarina «mordida» por la esquina de la tinta.
// Entrar con Google: la app de Google propia de FancyFiles (cell/google.ts); acaba en un documento nuevo.
const GOOGLE = "/auth/google";
const ICON = `data:image/svg+xml,${encodeURIComponent(MARK.replace("-8 -8 64 64", "-4 -4 56 56"))}`;

const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const SPARK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z"/></svg>';

const escHtml = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** Quién entró (cookie de sesión de la célula); sin sesión la portada invita a entrar con Google. */
type Visitor = { email: string; name?: string };

export function landingHtml(who?: Visitor): string {
  const t = T.es;
  // Estado final ya pintado en el HTML: así se ve completo sin JS.
  const rows = ROW_WHO.map(
    (who, i) =>
      `<div class="row"><span class="lab">${t.labels[i]}</span><span class="val"><span class="ch ${who}">${t.values[i]}</span></span></div>`,
  ).join("");
  const ticks = ROW_WHO.map((who, i) => `<i class="${who}"></i>`.repeat(t.values[i].length)).join("");

  return `<!doctype html>
<html lang="es-MX">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${t.title}</title>
<meta name="description" content="${t.desc}">
<meta name="theme-color" content="#faf8f4">
<link rel="icon" type="image/svg+xml" href="${ICON}">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
  :root {
    /* Paleta FancyFiles: bermellón de sello sobre papel cálido y tinta. El agente escribe en el color de la marca. */
    --bg:#faf8f4; --card:#fff; --ink:#16130f; --soft:#4a443c; --muted:#857d72; --line:#eae6df;
    --accent:#f5a623; --juan:#2563eb; --maria:#0d9488; --bot:#f5a623; --ok:#16a34a;
    /* Unidad de escala: el menor entre ancho y alto, para que todo quepa en una pantalla. */
    --u:min(1vw, 1.62vh);
  }
  @supports (height:1dvh) { :root { --u:min(1vw, 1.62dvh); } }
  * { box-sizing:border-box; }
  html, body { height:100%; margin:0; }
  body {
    height:100vh; height:100dvh; overflow:hidden; display:grid; grid-template-rows:auto minmax(0,1fr) auto;
    padding:0 clamp(20px, 4.2vw, 64px); background:var(--bg); color:var(--ink);
    font-family:Geist, Inter, system-ui, sans-serif; -webkit-font-smoothing:antialiased; text-rendering:optimizeLegibility;
  }
  a { color:inherit; text-decoration:none; }
  nav, main, footer { width:100%; max-width:1320px; margin-inline:auto; }

  nav { height:clamp(52px, calc(var(--u) * 5.4), 84px); display:flex; align-items:center; justify-content:space-between; }
  .logo { display:flex; align-items:center; gap:.55em; font-weight:600; font-size:clamp(16px, calc(var(--u) * 1.3), 21px); letter-spacing:-.02em; }
  .logo svg { width:1.9em; height:1.9em; display:block; }
  .ghost { font-size:clamp(13px, calc(var(--u) * 1), 15.5px); font-weight:500; color:var(--soft); border:1px solid var(--line); background:var(--card); border-radius:999px; padding:.6em 1.15em; transition:border-color .2s, color .2s; }
  .navr { display:flex; align-items:center; gap:.7em; font-size:clamp(13px, calc(var(--u) * 1), 15.5px); }
  .navr .ghost { font-size:1em; white-space:nowrap; }
  .lang { display:flex; padding:.2em; border:1px solid var(--line); background:var(--card); border-radius:999px; font-size:.84em; }
  .lang button { border:0; background:none; font:inherit; font-weight:500; letter-spacing:.02em; color:var(--muted); padding:.42em .72em; border-radius:999px; cursor:pointer; transition:background .2s, color .2s; }
  .lang button[aria-pressed="true"] { background:var(--ink); color:#fff; }
  .lang button:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
  .gbtn { display:inline-flex; align-items:center; gap:.55em; cursor:pointer; font-family:inherit; color:var(--ink); }
  .gbtn .g { width:1.1em; height:1.1em; flex:none; }
  button.cta { border:0; cursor:pointer; font-family:inherit; }
  footer a.eb { font-weight:400; color:var(--muted); }
  .out { font-size:clamp(12.5px, calc(var(--u) * .95), 14.5px); color:var(--muted); padding:.6em .4em; }
  .out:hover { color:var(--ink); }
  .ghost:hover { border-color:#d3cdc2; color:var(--ink); }

  main { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); align-items:center; gap:clamp(24px, 4.4vw, 72px); min-height:0; }
  .copy { min-width:0; }
  .eyebrow { display:inline-flex; align-items:center; gap:.6em; font-size:clamp(12px, calc(var(--u) * .95), 15px); font-weight:500; color:var(--soft); border:1px solid var(--line); background:var(--card); border-radius:999px; padding:.4em .95em .4em .75em; }
  .dot { width:.5em; height:.5em; border-radius:50%; background:var(--accent); animation:pulse 2.4s ease-out 40; }
  @keyframes pulse { 0% { box-shadow:0 0 0 0 rgba(245,166,35,.4); } 70%, 100% { box-shadow:0 0 0 .55em rgba(245,166,35,0); } }
  h1 { margin:.42em 0 .36em; font-size:clamp(32px, calc(var(--u) * 5.4), 86px); line-height:.98; letter-spacing:-.045em; font-weight:600; }
  h1 .b { display:block; color:#b0a89c; text-wrap:balance; }
  ::selection { background:rgba(245,166,35,.2); }
  .lead { margin:0; max-width:27em; font-size:clamp(14px, calc(var(--u) * 1.36), 22px); line-height:1.45; color:var(--soft); text-wrap:pretty; }
  .cta { display:inline-flex; align-items:center; gap:.6em; margin-top:1.7em; font-size:clamp(14.5px, calc(var(--u) * 1.18), 18.5px); font-weight:500; color:#fff; background:var(--ink); border-radius:999px; padding:.85em 1.25em .85em 1.5em; box-shadow:0 1px 2px rgba(22,19,15,.2), 0 .6em 1.6em -.6em rgba(22,19,15,.45); transition:transform .2s cubic-bezier(.2,.7,.2,1), box-shadow .2s; }
  .cta svg { width:1.1em; height:1.1em; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; transition:transform .2s cubic-bezier(.2,.7,.2,1); }
  .cta:hover { transform:translateY(-1px); box-shadow:0 1px 2px rgba(22,19,15,.2), 0 .9em 2em -.6em rgba(22,19,15,.5); }
  .cta:hover svg { transform:translateX(3px); }
  .cta:focus-visible, .ghost:focus-visible { outline:2px solid var(--accent); outline-offset:3px; }
  .price { margin:1.5em 0 0; font-size:clamp(11.5px, calc(var(--u) * .93), 14px); color:var(--muted); display:flex; flex-wrap:wrap; gap:.15em .55em; }
  .price b { color:var(--ink); font-weight:600; }
  .price .plan-link { color:inherit; text-decoration:none; white-space:nowrap; border-bottom:1px dotted currentColor; } .price .plan-link:hover { color:var(--ink); }
  .price span { white-space:nowrap; }

  /* Maqueta: un contrato que se llena entre tres. Todo en em para que escale junto. */
  .stage { position:relative; display:grid; place-items:center; min-width:0; isolation:isolate; }
  /* El único acento de luz de la página. */
  .stage:before { content:""; position:absolute; z-index:-1; width:62%; height:58%; left:19%; top:26%; border-radius:50%; background:var(--accent); opacity:.32; filter:blur(calc(var(--u) * 5.5)); }
  .mock { width:100%; max-width:36em; font-size:clamp(10px, calc(var(--u) * 1.16), 19px); background:var(--card); border:1px solid var(--line); border-radius:1.15em; box-shadow:0 1px 2px rgba(22,19,15,.04), 0 2.4em 4.5em -2em rgba(22,19,15,.22); }
  .bar { display:flex; align-items:center; gap:.7em; height:3.3em; padding:0 1.15em; border-bottom:1px solid var(--line); font-size:.86em; }
  .bar .t { font-weight:600; letter-spacing:-.01em; white-space:nowrap; }
  .bar .live { display:inline-flex; align-items:center; gap:.45em; color:var(--muted); white-space:nowrap; }
  .avs { margin-left:auto; display:flex; }
  .avs span { width:2.35em; height:2.35em; margin-left:-.4em; border-radius:50%; border:.16em solid var(--card); display:grid; place-items:center; color:#fff; font-size:.82em; font-weight:600; }
  .avs svg { width:62%; height:62%; fill:#fff; }
  /* Avatares reales: personas (people.webp, 2 caras) y el agente con su robot (robots.webp, 5×5). */
  .avs .juan, .chip i.juan, .cur.juan b:before { background:url("/assets/people.webp") 0 0/200% 100% var(--juan); }
  .avs .maria, .chip i.maria, .cur.maria b:before { background:url("/assets/people.webp") 100% 0/200% 100% var(--maria); }
  .avs .bot, .chip i.bot, .cur.bot b:before { background:url("/assets/robots.webp") 75% 0/500% 500% #eef0ff; }
  /* Portada del documento: la ilustración vive DENTRO de la maqueta, así no suma alto a la página. */
  .cover { display:block; width:100%; height:auto; aspect-ratio:2.1/1; object-fit:cover; object-position:50% 72%; border-radius:.7em; margin:0 0 1em; border:1px solid var(--line); }
  .page { padding:1.5em 1.7em 1.1em; }
  .kick { margin:0; font-size:.68em; font-weight:500; letter-spacing:.09em; text-transform:uppercase; color:var(--muted); }
  .page h2 { margin:.25em 0 .7em; font-size:1.42em; font-weight:600; letter-spacing:-.025em; }
  .chips { display:flex; flex-wrap:wrap; gap:.45em; margin-bottom:.9em; font-size:.76em; color:var(--soft); }
  .chip { display:inline-flex; align-items:center; gap:.45em; border:1px solid var(--line); border-radius:999px; padding:.22em .7em .22em .55em; white-space:nowrap; }
  .chip i { width:1.45em; height:1.45em; margin-left:-.25em; border-radius:50%; }
  .chip em { width:1.05em; height:1.05em; border-radius:50%; background:var(--ok); display:grid; place-items:center; }
  .chip em svg { width:70%; height:70%; fill:none; stroke:#fff; stroke-width:3.6; stroke-linecap:round; stroke-linejoin:round; }
  .row { display:flex; align-items:center; height:2.75em; border-top:1px solid var(--line); font-size:.95em; }
  .lab { flex:0 0 36%; color:var(--muted); white-space:nowrap; }
  .val { flex:1; min-width:0; white-space:pre; transition:opacity .35s; }
  .ch { border-radius:.18em; padding:.14em 0; }
  .ch.juan { color:#1e3a8a; background:rgba(37,99,235,.1); }
  .ch.maria { color:#0b5d57; background:rgba(13,148,136,.11); }
  .ch.bot { color:#8a5a00; background:rgba(245,166,35,.11); }
  /* Cursor con nombre: ancho cero para que no empuje el texto. */
  .cur { position:relative; display:inline-block; width:0; height:1.25em; vertical-align:-.26em; }
  .cur:before { content:""; position:absolute; left:0; top:0; bottom:0; width:.13em; border-radius:1px; background:var(--c); }
  .cur b { position:absolute; left:0; bottom:100%; display:flex; align-items:center; gap:.35em; background:var(--c); color:#fff; font-size:.68em; font-weight:600; line-height:1; padding:.2em .55em .2em .2em; border-radius:.5em .5em .5em 0; white-space:nowrap; }
  .cur b:before { content:""; width:1.5em; height:1.5em; border-radius:50%; flex:none; }
  .cur.juan { --c:var(--juan); } .cur.maria { --c:var(--maria); } .cur.bot { --c:var(--bot); }
  .cur.idle:before { animation:blink 1.1s steps(1) 6; }
  @keyframes blink { 50% { opacity:0; } }
  .hist { display:flex; align-items:center; gap:.8em; height:2.9em; padding:0 1.35em; border-top:1px solid var(--line); font-size:.78em; color:var(--muted); background:#fdfcfa; border-radius:0 0 1.4em 1.4em; }
  .hist .h { white-space:nowrap; font-weight:500; color:var(--soft); }
  .ticks { flex:1; min-width:0; height:1em; display:flex; align-items:center; gap:.12em; overflow:hidden; transition:opacity .35s; }
  .ticks i { flex:0 0 .2em; height:100%; border-radius:.1em; }
  .ticks .juan { background:var(--juan); }
  .ticks .maria { background:var(--maria); }
  .ticks .bot { background:var(--bot); }
  .hash { font-family:"Geist Mono", ui-monospace, Menlo, monospace; font-size:.95em; white-space:nowrap; }
  .seal { width:1.25em; height:1.25em; flex:none; border-radius:50%; background:var(--ok); display:grid; place-items:center; transition:transform .35s cubic-bezier(.3,1.5,.5,1), opacity .25s; }
  .seal svg { width:68%; height:68%; fill:none; stroke:#fff; stroke-width:3.4; stroke-linecap:round; stroke-linejoin:round; }
  .mock.busy .seal { transform:scale(.4); opacity:0; }
  .mock.wipe .val, .mock.wipe .ticks { opacity:0; }

  footer { height:clamp(34px, calc(var(--u) * 4), 60px); display:flex; align-items:center; justify-content:space-between; font-size:clamp(11.5px, calc(var(--u) * .86), 13.5px); color:var(--muted); }
  footer a { color:var(--soft); font-weight:500; }
  footer a:hover { color:var(--ink); }
  /* deja libre la píldora «Hecha con EasyBits» que la célula pinta abajo a la izquierda */
  footer { padding-left:clamp(0px, calc(210px - (100vw - 1320px) / 2), 210px); }
  footer .legal a { font-weight:400; }

  /* Entrada suave, una sola vez. */
  .rise { animation:rise .8s cubic-bezier(.2,.7,.2,1) both; animation-delay:var(--d, 0s); }
  @keyframes rise { from { opacity:0; transform:translateY(.9em); } }

  /* Vertical (teléfono): una columna centrada; la unidad pasa a depender sobre todo del alto. */
  @media (max-width: 820px), (max-aspect-ratio: 1/1) {
    :root { --u:min(2.56vw, 1.185vh); }
    @supports (height:1dvh) { :root { --u:min(2.56vw, 1.185dvh); } }
    nav { height:calc(var(--u) * 6.4); }
    .logo { font-size:calc(var(--u) * 1.6); gap:.45em; }
    .navr { font-size:calc(var(--u) * 1.18); gap:.5em; }
    .navr .ghost { padding:.6em .9em; }
    main { grid-template-columns:minmax(0,1fr); grid-template-rows:auto auto; align-content:center; gap:calc(var(--u) * 3); }
    .copy { text-align:center; display:flex; flex-direction:column; align-items:center; }
    .eyebrow { font-size:calc(var(--u) * 1.2); }
    h1 { font-size:calc(var(--u) * 3.9); }
    .lead { font-size:calc(var(--u) * 1.5); max-width:23em; }
    .cta { font-size:calc(var(--u) * 1.55); margin-top:1.3em; }
    .price { font-size:calc(var(--u) * 1.2); justify-content:center; column-gap:1.3em; margin-top:1.3em; max-width:27em; }
    .price .sep { display:none; }
    .mock { font-size:calc(var(--u) * 1.22); max-width:34em; }
    .chips { display:none; }
    .page { padding:1.2em 1.4em .8em; }
    footer { height:calc(var(--u) * 4.4); justify-content:center; font-size:calc(var(--u) * 1.15); }
    footer .mx { display:none; }
  }
  /* Poco alto: se quita lo secundario antes que encoger la letra. */
  @media (max-height: 860px) { .cover { display:none; } }
  @media (max-height: 620px) { .chips, .eyebrow { display:none; } h1 { margin-top:0; } }
  @media (max-height: 430px) { .kick, .hist, footer .mx { display:none; } .price { margin-top:1em; } }

  @media (prefers-reduced-motion: reduce) {
    .rise, .dot, .cur.idle:before { animation:none; }
    .cta, .cta svg, .seal, .val, .ticks { transition:none; }
  }
</style>
</head>
<body>
<nav>
  <a class="logo" href="/" aria-label="FancyFiles">${MARK}FancyFiles</a>
  <div class="navr">
    <div class="lang" role="group" aria-label="Idioma / Language"><button type="button" data-lang="es" aria-pressed="true">ES</button><button type="button" data-lang="en" aria-pressed="false">EN</button></div>
    <!-- Entrar con Google: la app de Google propia de FancyFiles (cell/google.ts). Con sesión: sus documentos. -->
    ${who ? `<a class="ghost" href="/docs" data-t="mine">${t.mine}</a><a class="out" href="/logout" data-t="logout">${t.logout}</a>` : `<a class="ghost gbtn" href="${GOOGLE}"><svg class="g" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.6 12.2c0-.8-.1-1.5-.2-2.2H12v4.2h5.9a5 5 0 0 1-2.2 3.3v2.7h3.6c2.1-1.9 3.3-4.8 3.3-8z"/><path fill="#34A853" d="M12 23c3 0 5.5-1 7.3-2.7l-3.6-2.7c-1 .7-2.2 1.1-3.7 1.1-2.9 0-5.3-1.9-6.2-4.5H2.1v2.8A11 11 0 0 0 12 23z"/><path fill="#FBBC05" d="M5.8 14.2a6.6 6.6 0 0 1 0-4.4V7H2.1a11 11 0 0 0 0 10z"/><path fill="#EA4335" d="M12 5.4c1.6 0 3.1.6 4.2 1.7l3.2-3.2A11 11 0 0 0 2.1 7l3.7 2.8C6.7 7.3 9.1 5.4 12 5.4z"/></svg><span data-t="signin">${t.signin}</span></a>`}
  </div>
</nav>

<main>
  <div class="copy">
    <div class="eyebrow rise"><i class="dot"></i><span data-t="eyebrow">${t.eyebrow}</span></div>
    <h1 class="rise" style="--d:.06s"><span data-t="h1a">${t.h1a}</span> <span class="b" data-t="h1b">${t.h1b}</span></h1>
    <p class="lead rise" style="--d:.12s" data-t="lead">${t.lead}</p>
    ${who
      ? `<form method="post" action="/new" class="rise" style="--d:.18s"><button class="cta" type="submit"><span data-t="newdoc">${t.newdoc}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button></form>`
      : `<a class="cta rise" style="--d:.18s" href="${GOOGLE}"><span data-t="cta">${t.cta}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></a>`}
    <p class="price rise" style="--d:.24s"><a class="plan-link" href="/plan"><b data-t="p1a">${t.p1a}</b> <span data-t="p1b">${t.p1b}</span></a><span class="sep">·</span><span data-t="p2">${t.p2}</span><span class="sep">·</span><span data-t="p3">${t.p3}</span></p>
  </div>

  <div class="stage rise" style="--d:.2s">
    <div class="mock" role="img" aria-label="${t.aria}">
      <div class="bar">
        <span class="t" data-t="doc">${t.doc}</span>
        <span class="live"><i class="dot"></i><span data-t="writing">${t.writing}</span></span>
        <span class="avs"><span class="juan"></span><span class="maria"></span><span class="bot"></span></span>
      </div>
      <div class="page">
        <img class="cover" src="/assets/scene.webp" alt="" width="960" height="640">
        <p class="kick" data-t="kick">${t.kick}</p>
        <h2 data-t="h2">${t.h2}</h2>
        <div class="chips">
          <span class="chip"><i class="juan"></i>Juan Pérez<em>${CHECK}</em></span>
          <span class="chip"><i class="maria"></i>María López<em>${CHECK}</em></span>
          <span class="chip"><i class="bot"></i><span data-t="agent">${t.agent}</span></span>
        </div>
        ${rows}
      </div>
      <div class="hist">
        <span class="h" data-t="hist">${t.hist}</span>
        <span class="ticks">${ticks}</span>
        <span class="hash">#9f3ac21e</span>
        <span class="seal">${CHECK}</span>
      </div>
    </div>
  </div>
</main>

<footer>
  <span></span>
  <span class="mx legal"><a href="/privacidad">Privacidad</a> · <a href="/terminos">Términos</a> · <span data-t="made">${t.made}</span></span>
</footer>

<script>
// Idioma (ES | EN, sin recargar) y maqueta: tres autores llenan el contrato a la vez.
// Ciclo finito: tras MAX vueltas queda el contrato completo.
(function () {
  var T = ${JSON.stringify(T)};
  var CAST = ${JSON.stringify(CAST)};
  var WHO = ${JSON.stringify(ROW_WHO)};
  var MAX = 8, HOLD = 6500;
  var mock = document.querySelector(".mock");
  var reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  var fields = [].slice.call(mock.querySelectorAll(".val"));
  var labs = [].slice.call(mock.querySelectorAll(".lab"));
  var ticks = mock.querySelector(".ticks"), hash = mock.querySelector(".hash");
  var btns = [].slice.call(document.querySelectorAll(".lang button"));
  var meta = document.querySelector('meta[name="description"]');
  // gen invalida los temporizadores de una vuelta anterior cuando se cambia de idioma.
  var lang = "es", gen = 0, cycle = 0, pending = 0;

  function hex() { var s = "#"; for (var i = 0; i < 8; i++) s += "0123456789abcdef".charAt(Math.floor(Math.random() * 16)); return s; }
  function letter(who, text) { var s = document.createElement("span"); s.className = "ch " + who; s.textContent = text; return s; }
  function tick(who) { var t = document.createElement("i"); t.className = who; ticks.appendChild(t); }
  function empty() { fields.forEach(function (f) { f.textContent = ""; }); ticks.textContent = ""; }

  // Contrato completo, sin animar (movimiento reducido).
  function paintFinal() {
    empty();
    WHO.forEach(function (who, i) {
      var txt = T[lang].values[i];
      fields[i].appendChild(letter(who, txt));
      for (var k = 0; k < txt.length; k++) tick(who);
    });
    mock.classList.remove("busy", "wipe");
  }

  function type(actor, g) {
    var jobs = [];
    WHO.forEach(function (who, i) { if (who === actor.who) jobs.push([i, T[lang].values[i]]); });
    var cur = document.createElement("span");
    cur.className = "cur " + actor.who;
    cur.innerHTML = "<b></b>";
    cur.firstChild.textContent = T[lang].names[actor.who];
    var j = 0;
    function next() {
      if (g !== gen) return;
      if (j >= jobs.length) { cur.classList.add("idle"); if (--pending === 0) finish(g); return; }
      var job = jobs[j++], el = fields[job[0]], txt = job[1], i = 0;
      cur.classList.remove("idle");
      el.appendChild(cur);
      (function step() {
        if (g !== gen) return;
        if (i >= txt.length) { cur.classList.add("idle"); setTimeout(next, 520); return; }
        el.insertBefore(letter(actor.who, txt.charAt(i++)), cur);
        // Cada letra deja su marca en el historial, del color de quien la escribió.
        tick(actor.who);
        hash.textContent = hex();
        setTimeout(step, actor.speed * (0.55 + Math.random() * 0.9));
      })();
    }
    setTimeout(next, actor.at);
  }

  function finish(g) {
    mock.classList.remove("busy");
    if (++cycle >= MAX) return;
    setTimeout(function () {
      if (g !== gen) return;
      if (document.hidden) { cycle = MAX; return; }
      mock.classList.add("wipe");
      setTimeout(function () { if (g === gen) run(g); }, 420);
    }, HOLD);
  }

  function run(g) {
    empty();
    mock.classList.remove("wipe");
    mock.classList.add("busy");
    pending = CAST.length;
    CAST.forEach(function (actor) { type(actor, g); });
  }

  function setLang(next, save) {
    lang = next;
    var d = T[lang];
    document.documentElement.lang = lang === "es" ? "es-MX" : "en";
    document.title = d.title;
    if (meta) meta.setAttribute("content", d.desc);
    [].forEach.call(document.querySelectorAll("[data-t]"), function (el) { el.textContent = d[el.getAttribute("data-t")]; });
    labs.forEach(function (el, i) { el.textContent = d.labels[i]; });
    mock.setAttribute("aria-label", d.aria);
    btns.forEach(function (b) { b.setAttribute("aria-pressed", String(b.getAttribute("data-lang") === lang)); });
    if (save) { try { localStorage.setItem("ff-lang", lang); } catch (e) {} }
    gen++; cycle = 0;
    if (reduce) paintFinal(); else run(gen);
  }

  // Idioma inicial: el elegido antes; si no, el del navegador (es* → español, lo demás → inglés).
  var first = null;
  try { first = localStorage.getItem("ff-lang"); } catch (e) {}
  if (first !== "es" && first !== "en") first = /^es/i.test(navigator.language || "") ? "es" : "en";
  btns.forEach(function (b) { b.addEventListener("click", function () { var l = b.getAttribute("data-lang"); if (l !== lang) setLang(l, true); }); });
  setLang(first, false);
})();
</script>
</body>
</html>`;
}

/** «Mis documentos»: la lista del usuario (sale de su instancia `user:<hash>`), con su liga personal a cada uno. */
export function docsHtml(
  who: Visitor,
  items: { doc: string; url: string; title: string; createdAt: number }[],
  plan?: Plan,
  shared: { doc: string; url: string; title: string; at: number; by: string | null }[] = [],
  trash: { doc: string; title: string; trashedAt: number }[] = [],
): string {
  const pro = plan ? isPro(plan) : false;
  const left = plan ? Math.max(0, FREE_DOCS - plan.docs) : FREE_DOCS;
  // El plan, en una pastilla junto al título: gratis con lo que queda, o Pro.
  const pill = !plan
    ? ""
    : pro
      ? `<a class="plan pro" href="/plan">Pro</a>`
      : `<a class="plan" href="/plan" data-left="${left}">Gratis · <span class="left">${left === 0 ? "sin documentos libres" : `${left} de ${FREE_DOCS} libres`}</span> <b>Pasar a Pro</b></a>`;
  const t = T.es;
  const fmt = (ms: number) => new Date(ms).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" });
  // Cada documento es una carpeta de vidrio (receta glass-folder de ~/fixter2025, en ámbar): la tapa se abre
  // al pasar el cursor y deja asomar la hoja. CSS puro.
  const folder = (sheet: boolean) =>
    `<span class="folder"><svg class="plate" viewBox="0 0 180 156" aria-hidden="true"><path d="M8 26 Q8 16 18 16 H66 Q72 16 75 20 L84 30 H162 Q172 30 172 40 V148 H8 Z"/></svg>${sheet ? '<span class="inside"><i></i><i></i><i class="s"></i></span>' : ''}<span class="stage"><span class="flap"></span></span></span>`;
  // Lugares libres: carpetas vacías y abiertas que crean un documento al hacer clic (gratis: los que quedan;
  // Pro: siempre una).
  const slots = Math.min(3, pro ? 1 : left);
  const slotHtml = Array.from({ length: slots }, () => `<form method="post" action="/new" class="item slot"><button class="card" type="submit">${folder(false)}<span class="ttl">${t.newdoc}</span><span class="when">${pro ? "Pro" : "Libre"}</span></button></form>`).join("");
  const sharedHtml = shared.length
    ? `<h2 class="sh">Compartidos conmigo</h2><div class="grid">${shared
        .map((d) => `<div class="item"><a class="card" href="${escHtml(d.url)}">${folder(true)}<span class="ttl">${escHtml(d.title)}</span><span class="when">${d.by ? `De ${escHtml(d.by)}` : fmt(d.at)}</span></a></div>`)
        .join("")}</div>`
    : "";
  // Papelera: cada documento con cuántos días le quedan, «Restaurar» y «Eliminar ya».
  const daysLeft = (at: number) => Math.max(1, Math.ceil((at + 7 * 86400_000 - Date.now()) / 86400_000));
  const trashCard = (d: { doc: string; title: string; trashedAt: number }) =>
    `<div class="item trashed" data-doc="${escHtml(d.doc)}"><div class="card">${folder(true)}<span class="ttl">${escHtml(d.title)}</span><span class="when">Se borra en ${daysLeft(d.trashedAt)} ${daysLeft(d.trashedAt) === 1 ? "día" : "días"}</span>
      <span class="tacts"><form method="post" action="/docs/restore" class="restore"><input type="hidden" name="doc" value="${escHtml(d.doc)}"><button type="submit">Restaurar</button></form><form method="post" action="/docs/purge" class="purge" data-title="${escHtml(d.title)}"><input type="hidden" name="doc" value="${escHtml(d.doc)}"><button type="submit">Eliminar</button></form></span></div></div>`;
  const trashHtml = `<section class="trash"${trash.length ? "" : " hidden"}><h2 class="sh">Papelera <small>se vacía sola a los 7 días</small></h2><div class="grid tgrid">${trash.map(trashCard).join("")}</div></section>`;
  const list = items.length || slots
    ? `<div class="grid">${items
        .map(
          (d) => `<div class="item"><a class="card" href="${escHtml(d.url)}">${folder(true)}<span class="ttl">${escHtml(d.title)}</span><span class="when">${fmt(d.createdAt)}</span></a><form method="post" action="/docs/delete" class="del" data-title="${escHtml(d.title)}"><input type="hidden" name="doc" value="${escHtml(d.doc)}"><button type="submit" title="${t.del}" aria-label="${t.del}">×</button></form></div>`,
        )
        .join("")}${slotHtml}</div>${sharedHtml}${trashHtml}`
    : `<p class="none" data-t="empty">${t.empty}</p>${sharedHtml}${trashHtml}`;
  return `<!doctype html>
<html lang="es-MX">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t.mine} · FancyFiles</title>
<link rel="icon" type="image/svg+xml" href="${ICON}">
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
  :root { --bg:#faf8f4; --card:#fff; --ink:#16130f; --soft:#4a443c; --muted:#857d72; --line:#eae6df; }
  * { box-sizing:border-box; } body { margin:0; background:var(--bg); color:var(--ink); font:15px/1.5 Geist, system-ui, sans-serif; -webkit-font-smoothing:antialiased; }
  /* Transiciones entre páginas (View Transitions API, patrón de Chrome/MDN): la carpeta que abres se
     transforma en la hoja del editor (nombre compartido «doc»); el resto se hunde y desenfoca. Sin soporte
     (Firefox) se navega normal. */
  @view-transition { navigation: auto; }
  ::view-transition-old(root) { animation: .32s cubic-bezier(.4,0,1,1) both vt-out; }
  ::view-transition-new(root) { animation: .52s cubic-bezier(.2,.9,.3,1.04) .06s both vt-in; }
  ::view-transition-group(doc) { animation-duration: .62s; animation-timing-function: cubic-bezier(.3,1.22,.45,1); }
  .logo { view-transition-name: brand; }
  ::view-transition-group(doc-title) { animation-duration: .6s; animation-timing-function: cubic-bezier(.3,1.25,.45,1); }
  ::view-transition-old(doc-title), ::view-transition-new(doc-title) { height:100%; width:auto; }
  ::view-transition-old(doc-title) { animation: .16s ease-out both vt-fade; } ::view-transition-new(doc-title) { animation: .3s ease-out .1s both vt-show; }
  ::view-transition-old(doc) { animation: .14s ease-out both vt-fade; }
  ::view-transition-new(doc) { animation: .38s ease-out .08s both vt-show; }
  @keyframes vt-out { to { opacity:0; transform:scale(.965); filter:blur(8px); } }
  @keyframes vt-in { from { opacity:0; transform:translateY(22px) scale(.985); } }
  @keyframes vt-fade { to { opacity:0; } }
  @keyframes vt-show { from { opacity:0; } }
  @media (prefers-reduced-motion: reduce) { @view-transition { navigation: none; } }
  a { color:inherit; text-decoration:none; }
  .wrap { max-width:760px; margin:0 auto; padding:22px 24px 60px; }
  nav { display:flex; align-items:center; justify-content:space-between; margin-bottom:40px; }
  .logo { display:flex; align-items:center; gap:.5em; font-weight:600; font-size:17px; } .logo svg { width:30px; height:30px; }
  .who { font-size:13.5px; color:var(--muted); display:flex; gap:14px; align-items:center; } .who a:hover { color:var(--ink); }
  h1 { font-size:30px; letter-spacing:-.025em; margin:0; }
  .head { display:flex; align-items:center; justify-content:space-between; gap:16px; margin-bottom:20px; }
  .cta { border:0; cursor:pointer; font:500 14.5px Geist, sans-serif; background:var(--ink); color:#fff; border-radius:999px; padding:.7em 1.25em; }
  .head-r { display:flex; align-items:center; gap:12px; }
  .plan { font-size:13px; color:var(--muted); border:1px solid var(--line); background:var(--card); border-radius:999px; padding:.45em .9em; white-space:nowrap; }
  .plan b { color:#b45309; font-weight:600; margin-left:.35em; } .plan:hover { border-color:#f1d8a8; }
  .plan.pro { color:#92400e; background:#fef3c7; border-color:#fde68a; font-weight:600; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(150px, 1fr)); gap:14px; }
  .card { display:flex; flex-direction:column; align-items:center; gap:6px; padding:18px 10px 14px; border-radius:16px; border:1px solid transparent; transition:background .25s, border-color .25s; }
  /* Sin tarjeta blanca al pasar: la carpeta que se abre ya es el aviso. Sólo anillo con teclado. */
  .card:focus { outline:none; } .card:focus-visible { box-shadow:0 0 0 3px rgba(226,149,27,.35); }
  .item { position:relative; } .item .card { height:100%; }
  .del { position:absolute; top:6px; right:6px; margin:0; opacity:0; transition:opacity .2s; }
  .item:hover .del, .del:focus-within { opacity:1; }
  .del button { width:26px; height:26px; border-radius:50%; border:1px solid var(--line); background:var(--card); color:var(--muted); font:16px/1 Geist, sans-serif; cursor:pointer; }
  .del button:hover { color:#b42318; border-color:#f3c5c0; }
  @media (hover: none) { .del { opacity:1; } }
  .ttl { font-weight:500; font-size:14px; max-width:100%; text-align:center; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; margin-top:6px; }
  .when { color:var(--muted); font-size:12.5px; }
  .none { margin:0; padding:40px 18px; color:var(--muted); text-align:center; background:var(--card); border:1px solid var(--line); border-radius:14px; }
  /* carpeta de vidrio */
  .folder { position:relative; width:112px; height:97px; }
  .folder:after { content:""; position:absolute; left:8%; right:8%; bottom:-8%; height:16%; border-radius:50%; background:#000; opacity:.18; filter:blur(8px); z-index:-1; }
  .plate { position:absolute; inset:0; width:100%; height:100%; } .plate path { fill:#e2951b; transition:fill .4s; }
  /* Lugar libre: la MISMA carpeta de vidrio (misma tapa y misma animación), en gris cálido y con una hoja en
     nada adentro (está vacía); al pasar el cursor se pinta de ámbar y la tapa se abre como en las demás. */
  /* Antes de que Motion entre, las tarjetas esperan ocultas (si Motion no carga, aparecen solas en 1.5 s). */
  html.pre .grid > * { opacity:0; }
  .spark { position:fixed; width:9px; height:9px; border-radius:50%; pointer-events:none; z-index:80; }
  .slot.filling .plate path { fill:#e2951b; } .drop-sheet { position:absolute; left:22%; right:22%; top:4%; height:46%; border-radius:6px; background:#fff; border:1px solid #eadfcf; box-shadow:0 4px 10px rgba(0,0,0,.08); z-index:0; }
  .slot { margin:0; } .slot .card { width:100%; font:inherit; color:inherit; background:none; cursor:pointer; border:1.5px dashed #e3dccf; }
  .slot .plate path { fill:#e6ddcd; } .slot .card:hover .plate path { fill:#e2951b; }
  .slot .flap { background:rgba(236,226,208,.55); } .slot .card:hover .flap { background:rgba(245,166,35,.16); }
  .slot .ttl, .slot .when { color:var(--muted); } .slot .card:hover .ttl { color:var(--ink); }
  /* Modal «Pasar a Pro» (dialog nativo: foco atrapado, Esc cierra); en celular sube como hoja desde abajo. */
  .head { flex-wrap:wrap; } .head-r { flex-wrap:wrap; }
  /* Vidrio estilo iOS (receta glass-pill de motion-lab, sin la refracción url() que sólo existe en Chromium):
     el PANEL es el vidrio (translúcido, desenfoca y satura lo de atrás, borde especular) y el fondo apenas se
     atenúa para que se vea a través. Un brillo lo cruza una vez al abrir. */
  dialog.pro { border:1px solid rgba(255,255,255,.55); padding:0; border-radius:24px; width:min(460px, calc(100vw - 32px)); max-height:calc(100dvh - 32px); overflow:auto; color:var(--ink);
    background:rgba(255,253,249,.58); backdrop-filter:blur(26px) saturate(1.8); -webkit-backdrop-filter:blur(26px) saturate(1.8);
    box-shadow:inset 0 1.5px 0 rgba(255,255,255,.85), inset 0 -1px 0 rgba(255,255,255,.3), inset 0 0 0 1px rgba(255,255,255,.35), inset 0 -24px 40px -24px rgba(255,255,255,.35), 0 30px 70px rgba(22,19,15,.18), 0 2px 8px rgba(22,19,15,.06); }
  /* El brillo es una capa más del fondo (no un elemento): no se sale del panel ni crea scroll. */
  dialog.pro { background-image:linear-gradient(100deg, rgba(255,255,255,0) 42%, rgba(255,255,255,.6) 50%, rgba(255,255,255,0) 58%); background-size:260% 100%; background-repeat:no-repeat; background-position:160% 0; overflow-x:hidden; }
  dialog.pro[open]:not(.closing) { animation:pop .32s cubic-bezier(.16,1,.3,1), sheen 1.1s .18s cubic-bezier(.65,0,.35,1) both; }
  @keyframes sheen { from { background-position:160% 0; } to { background-position:-60% 0; } }
  dialog.pro::backdrop { background:rgba(22,19,15,.10); backdrop-filter:blur(3px); -webkit-backdrop-filter:blur(3px); animation:glassIn .35s ease-out both; }
  dialog.pro.closing::backdrop { animation:glassOut .22s ease-in both; }
  @keyframes glassIn { from { background:rgba(22,19,15,0); backdrop-filter:blur(0); -webkit-backdrop-filter:blur(0); } }
  @keyframes glassOut { to { background:rgba(22,19,15,0); backdrop-filter:blur(0); -webkit-backdrop-filter:blur(0); } }
  dialog.pro .close { position:absolute; top:12px; right:12px; width:34px; height:34px; border-radius:50%; border:1px solid rgba(255,255,255,.6); background:rgba(255,255,255,.45); color:var(--soft); font:20px/1 Geist, sans-serif; cursor:pointer; z-index:1;
    backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px); box-shadow:inset 0 1px 0 rgba(255,255,255,.8); }
  dialog.pro .close:hover { background:rgba(255,255,255,.75); color:var(--ink); }
  dialog.pro .up-badge { background:rgba(255,255,255,.55); box-shadow:inset 0 0 0 1px rgba(255,255,255,.7); }
  dialog.pro .ask-in .no { background:rgba(255,255,255,.6); border-color:rgba(255,255,255,.8); }
  @keyframes pop { from { opacity:0; transform:translateY(14px) scale(.97); } }
  dialog.pro.closing { animation:popOut .2s ease-in both; } @keyframes popOut { to { opacity:0; transform:translateY(10px) scale(.98); } }
  dialog.pro > .up { padding:32px; }
  @media (prefers-reduced-motion: reduce) { dialog.pro, dialog.pro::backdrop { animation:none !important; } }
  /* Confirmar borrado (port del ConfirmDialog de Ghosty Studio): explica qué se pierde; Cancelar tiene el foco. */
  dialog.pro.ask { width:min(420px, calc(100vw - 32px)); } .ask-in { padding:26px 24px 22px; text-align:left; }
  .ask-in .ic { display:flex; justify-content:center; margin-bottom:14px; } .ask-in .ic svg { width:64px; height:56px; }
  .ask-in h2 { font-size:18px; margin:0; letter-spacing:-.01em; } .ask-in p { margin:.5em 0 0; color:var(--soft); font-size:14px; }
  .ask-in .btns { display:flex; justify-content:flex-end; gap:8px; margin-top:20px; }
  .ask-in .btns button { min-height:44px; border-radius:999px; padding:0 20px; font:600 14px Geist, sans-serif; cursor:pointer; }
  .ask-in .no { border:1px solid var(--line); background:#fff; color:var(--ink); } .ask-in .no:hover { background:#f6f4ef; }
  .ask-in .yes { border:0; background:var(--ink); color:#fff; } .ask-in .yes:hover { background:#2b2620; }
  .ask.danger .ask-in .yes { background:#b42318; } .ask.danger .ask-in .yes:hover { background:#912018; }
  .ask:not(.danger) .ic svg path:first-child { fill:#f1e7d6; } .ask:not(.danger) .ic svg path + path { stroke:#857d72; } .ask-in .yes[disabled] { opacity:.7; cursor:progress; }
  @media (max-width:640px) { .ask-in .btns { flex-direction:column-reverse; } .ask-in .btns button { width:100%; } }
  @media (max-width:640px) {
    dialog.pro { width:100vw; max-width:100vw; margin:auto 0 0; border-radius:20px 20px 0 0; max-height:92dvh; padding-bottom:env(safe-area-inset-bottom); }
    dialog.pro > .up { padding:28px 22px 24px; } dialog.pro.ask { width:100vw; }
    dialog.pro[open]:not(.closing) { animation:up .36s cubic-bezier(.16,1,.3,1), sheen 1.1s .22s cubic-bezier(.65,0,.35,1) both; } @keyframes up { from { transform:translateY(100%); } }
    dialog.pro.closing { animation:down .24s ease-in both; } @keyframes down { to { transform:translateY(100%); } }
  }
  /* Papelera: carpetas apagadas, con sus dos botones */
  .trashed .card { cursor:default; } .trashed .folder { filter:grayscale(.85) opacity(.7); }
  .tacts { display:flex; gap:6px; margin-top:6px; } .tacts form { margin:0; }
  .tacts button { white-space:nowrap; border:1px solid var(--line); background:var(--card); border-radius:999px; padding:.35em .8em; font:500 12.5px Geist, sans-serif; cursor:pointer; color:var(--ink); }
  .tacts .restore button:hover { border-color:#f1d8a8; background:#fffaf0; } .tacts .purge button { color:#b42318; } .tacts .purge button:hover { border-color:#f3c5c0; background:#fff5f4; }
  h2.sh small { font-size:13px; font-weight:400; color:var(--muted); margin-left:.4em; }
  h2.sh { font-size:19px; letter-spacing:-.015em; margin:40px 0 14px; }
  .inside { position:absolute; left:14%; right:14%; top:22%; height:50%; border-radius:6px; background:#fff; border:1px solid #eadfcf;
    padding:9% 10%; display:flex; flex-direction:column; gap:12%; opacity:0; transform:translateY(30%);
    transition:opacity 1s cubic-bezier(.22,1,.36,1), transform 1s cubic-bezier(.22,1,.36,1); }
  .inside i { display:block; height:3px; border-radius:2px; background:#d9d2c6; } .inside i.s { width:60%; background:#f5a623; }
  .stage { position:absolute; inset:0; perspective:700px; }
  .flap { position:absolute; left:-3.5%; right:-3.5%; top:21%; bottom:3%; transform-origin:bottom; border-radius:14% 14% 12% 12% / 18% 18% 14% 14%;
    background:rgba(245,166,35,.6); backdrop-filter:blur(8px); -webkit-backdrop-filter:blur(8px);
    box-shadow:inset 0 1px 0 rgba(255,255,255,.7), inset 0 0 4px 1px rgba(150,90,10,.2);
    transition:transform 1s cubic-bezier(.65,0,.35,1), background-color 1s, box-shadow 1s, backdrop-filter 1s; }
  .card:hover .flap, .card:focus-visible .flap { transform:rotateX(-32deg); background:rgba(245,166,35,.16); backdrop-filter:blur(2px); -webkit-backdrop-filter:blur(2px);
    box-shadow:inset 0 1px 0 rgba(255,255,255,.8), inset 0 0 14px 5px rgba(190,120,20,.55); transition-duration:1.6s; transition-timing-function:cubic-bezier(.16,1,.3,1); }
  .card:hover .inside, .card:focus-visible .inside { opacity:1; transform:translateY(-22%); }
  @media (prefers-reduced-motion: reduce) { .flap, .inside { transition:none; } }
</style>
</head>
<body>
<div class="wrap">
  <nav><a class="logo" href="/">${MARK}FancyFiles</a><span class="who">${escHtml(who.name || who.email)}<a href="/logout" data-t="logout">${t.logout}</a></span></nav>
  <div class="head"><h1 data-t="mine">${t.mine}</h1><div class="head-r">${pill}<form method="post" action="/new"><button class="cta" type="submit" data-t="newdoc">${t.newdoc}</button></form></div></div>
  <div class="list">${list}</div>
</div>
<script>
(function () {
  var T = ${JSON.stringify({ es: { mine: T.es.mine, newdoc: T.es.newdoc, logout: T.es.logout, empty: T.es.empty }, en: { mine: T.en.mine, newdoc: T.en.newdoc, logout: T.en.logout, empty: T.en.empty } })};
  var lang; try { lang = localStorage.getItem("ff-lang"); } catch (e) {}
  if (!lang) lang = /^es/i.test(navigator.language || "") ? "es" : "en";
  if (lang !== "es") { document.documentElement.lang = "en"; [].forEach.call(document.querySelectorAll("[data-t]"), function (el) { el.textContent = T.en[el.getAttribute("data-t")]; }); }
})();
</script>
${plan && !pro ? `<dialog class="pro ask" id="askDlg" role="alertdialog" aria-labelledby="askT"><div class="ask-in">
  <div class="ic" aria-hidden="true"><svg viewBox="0 0 180 156"><path d="M8 26 Q8 16 18 16 H66 Q72 16 75 20 L84 30 H162 Q172 30 172 40 V148 H8 Z" fill="#f3d9d6"/><path d="M62 70 L118 126 M118 70 L62 126" stroke="#b42318" stroke-width="12" stroke-linecap="round"/></svg></div>
  <h2 id="askT"></h2><p id="askB"></p>
  <div class="btns"><button type="button" class="no">Cancelar</button><button type="button" class="yes"></button></div>
</div></dialog>
<dialog class="pro" id="proDlg" aria-label="Pasar a Pro"><button class="close" type="button" aria-label="Cerrar">×</button>${upgradeCard(plan)}</dialog>${UPGRADE_ASSETS}` : ""}
<script>
// «Pasar a Pro» abre el modal en vez de cambiar de página (sin JS, la liga sigue llevando a /plan).
(function () {
  // Cerrar cualquier modal con su animación de salida.
  function shutDlg(x, after) {
    if (x.classList.contains("closing")) return;
    var done = function () { x.classList.remove("closing"); x.close(); if (after) after(); };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return done();
    x.classList.add("closing"); setTimeout(done, 240);
  }
  // Confirmar (port del ConfirmDialog de Ghosty Studio, en vez del confirm() del navegador). Dos casos:
  // mandar a la papelera (se puede deshacer, botón oscuro) y eliminar ya (irreversible, botón rojo).
  var ask = document.getElementById("askDlg"), pending = null;
  var ASK = {
    del: { t: function (n) { return "¿Mandar «" + n + "» a la papelera?"; }, b: "Podrás restaurarlo durante 7 días. Después se borra para siempre, con sus imágenes.", y: "Mover a la papelera", busy: "Moviendo…", danger: false },
    purge: { t: function (n) { return "¿Eliminar «" + n + "» para siempre?"; }, b: "Se borran también sus imágenes y su historial. No se puede deshacer.", y: "Eliminar", busy: "Eliminando…", danger: true },
  };
  window.ffAsk = function (f) {
    var k = f.classList.contains("purge") ? "purge" : "del", c = ASK[k];
    pending = f;
    document.getElementById("askT").textContent = c.t(f.dataset.title);
    document.getElementById("askB").textContent = c.b;
    var y = ask.querySelector(".yes"); y.disabled = false; y.textContent = c.y; y.dataset.busy = c.busy;
    ask.classList.toggle("danger", c.danger);
    ask.showModal(); ask.querySelector(".no").focus();
  };
  document.addEventListener("submit", function (e) {
    var f = e.target;
    if (!f.matches || !f.matches("form.del, form.purge") || f.dataset.ok) return;
    e.preventDefault(); window.ffAsk(f);
  });
  ask.querySelector(".no").addEventListener("click", function () { shutDlg(ask); });
  ask.addEventListener("click", function (e) { if (e.target === ask) shutDlg(ask); });
  ask.addEventListener("cancel", function (e) { e.preventDefault(); shutDlg(ask); });
  ask.querySelector(".yes").addEventListener("click", function () {
    if (!pending) return;
    this.disabled = true; this.textContent = this.dataset.busy;
    var f = pending;
    // Con Motion: sin recargar y animado (módulo de abajo); sin él, el envío normal.
    if (window.ffAct) window.ffAct(f, function () { shutDlg(ask); });
    else { f.dataset.ok = "1"; f.requestSubmit(); }
  });
  var d = document.getElementById("proDlg");
  if (!d) return; // Pro: la pastilla lleva a /plan (administrar)
  document.querySelectorAll('a[href="/plan"]').forEach(function (a) {
    a.addEventListener("click", function (e) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || !d.showModal) return;
      e.preventDefault();
      d.showModal();
    });
  });
  // Cerrar con animación (✕, clic fuera o Esc): primero sale y luego se cierra.
  function shut() { shutDlg(d); }
  d.querySelector(".close").addEventListener("click", shut);
  d.addEventListener("click", function (e) { if (e.target === d) shut(); });
  d.addEventListener("cancel", function (e) { e.preventDefault(); shut(); });
})();
</script>
<template id="folderTpl">${folder(true)}</template><template id="slotTpl"><form method="post" action="/new" class="item slot"><button class="card" type="submit">${folder(false)}<span class="ttl">${t.newdoc}</span><span class="when">Libre</span></button></form></template>
<script>
document.documentElement.classList.add("pre");
setTimeout(function () { document.documentElement.classList.remove("pre"); }, 1500);
</script>
<script type="module">
// Animaciones de la lista con Motion (motion.dev, la misma familia que el logo de EasyBits): entrada en
// cascada, borrar con «puf» + reacomodo con resorte (FLIP) y crear con una hoja que cae en la carpeta.
import { animate, stagger } from "https://cdn.jsdelivr.net/npm/motion@12/+esm";
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
const html = document.documentElement;
const pro = ${pro ? "true" : "false"}, MAX_FREE = ${FREE_DOCS};
const all = () => [...document.querySelectorAll(".grid > *")];
if (!reduce) {
  const els = all();
  els.forEach((e) => (e.style.opacity = "0"));
  html.classList.remove("pre");
  animate(els, { opacity: [0, 1], y: [34, 0], scale: [0.82, 1], rotate: [-4, 0] }, { delay: stagger(0.07, { startDelay: 0.05 }), type: "spring", bounce: 0.45, duration: 0.8 });
} else html.classList.remove("pre");

/**
 * Sonidos sutiles sintetizados con Web Audio (sin archivos): crear, papelera, eliminar y restaurar.
 * Volumen bajo; se apagan con localStorage ff-sound = "off".
 */
let ac = null, bus = null;
const ctx = () => (ac ||= new (window.AudioContext || window.webkitAudioContext)());
/** Salida común con un eco corto y suave (le da calidez sin sonar a alarma). */
function out(c) {
  if (bus && bus.context === c) return bus;
  const master = c.createGain(), dly = c.createDelay(), fb = c.createGain(), wet = c.createGain(), lp = c.createBiquadFilter();
  master.gain.value = 2.2; dly.delayTime.value = 0.11; fb.gain.value = 0.28; wet.gain.value = 0.22; lp.type = "lowpass"; lp.frequency.value = 2800;
  master.connect(c.destination); master.connect(dly); dly.connect(lp).connect(fb).connect(dly); lp.connect(wet).connect(c.destination);
  return (bus = master);
}
const soundOn = () => localStorage.getItem("ff-sound") !== "off";
function tone(c, freq, at, dur, { type = "sine", gain = 0.05, to = null } = {}) {
  const o = c.createOscillator(), g = c.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, at);
  if (to) o.frequency.exponentialRampToValueAtTime(to, at + dur);
  g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(gain, at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  o.connect(g).connect(out(c)); o.start(at); o.stop(at + dur + 0.05);
}
function air(c, at, dur, { from = 1800, to = 500, gain = 0.012 } = {}) {
  const n = Math.floor(c.sampleRate * dur), buf = c.createBuffer(1, n, c.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  const src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
  src.buffer = buf; f.type = "bandpass"; f.Q.value = 1.2;
  f.frequency.setValueAtTime(from, at); f.frequency.exponentialRampToValueAtTime(to, at + dur);
  g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(gain, at + 0.05); g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  src.connect(f).connect(g).connect(out(c)); src.start(at);
}
// Notas de la escala de Do (campanitas suaves tipo marimba de cristal).
const sfx = {
  // marimba: Do-Mi-Sol-Do, cada nota con su golpecito de madera (4.º armónico corto)
  create(c, t) { [523, 659, 784, 1047].forEach((f, i) => { tone(c, f, t + i * 0.07, 0.42, { gain: 0.04 }); tone(c, f * 4, t + i * 0.07, 0.06, { gain: 0.012 }); }); },
  trash(c, t) { air(c, t, 0.3, { from: 1400, to: 400, gain: 0.01 }); tone(c, 523, t + 0.05, 0.28, { gain: 0.04, to: 392 }); tone(c, 392, t + 0.16, 0.35, { gain: 0.035, to: 330 }); },
  purge(c, t) { air(c, t, 0.25, { from: 2200, to: 700, gain: 0.008 }); tone(c, 440, t, 0.3, { type: "triangle", gain: 0.035 }); tone(c, 330, t + 0.12, 0.35, { type: "triangle", gain: 0.035 }); tone(c, 220, t + 0.24, 0.55, { type: "triangle", gain: 0.03, to: 196 }); },
  restore(c, t) { tone(c, 523, t, 0.3, { gain: 0.04 }); tone(c, 784, t + 0.08, 0.45, { gain: 0.04 }); tone(c, 1047, t + 0.16, 0.55, { gain: 0.02 }); },
};
window.ffSfx = sfx; // para exportarlos y escucharlos
const play = (k) => { if (!soundOn()) return; try { const c = ctx(); sfx[k](c, c.currentTime + 0.01); } catch {} };

/** Chispas ámbar que salen de un punto (fuegos de confeti, una sola vez). */
function sparks(el, n = 14, colors = ["#f5a623", "#e2951b", "#fbbf24", "#fde68a", "#b45309"]) {
  const r = el.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  for (let i = 0; i < n; i++) {
    const s = document.createElement("i");
    s.className = "spark";
    s.style.left = cx + "px"; s.style.top = cy + "px"; s.style.background = colors[i % colors.length];
    document.body.append(s);
    const a = (Math.PI * 2 * i) / n + Math.random() * 0.4, d = 60 + Math.random() * 70;
    animate(s, { x: [0, Math.cos(a) * d], y: [0, Math.sin(a) * d - 20], scale: [1.2, 0], opacity: [1, 0] }, { duration: 0.7 + Math.random() * 0.3, ease: [0.16, 1, 0.3, 1] }).finished.then(() => s.remove());
  }
}
/** Mueve las tarjetas de su posición vieja a la nueva con resorte (FLIP). */
function flip(before) {
  for (const [e, a] of before) {
    if (!e.isConnected) continue;
    const b = e.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top;
    if (!dx && !dy) continue;
    // La inversa se pone YA (mismo cuadro); si se deja a Motion, se pinta un cuadro en el lugar final (salto).
    e.style.transform = "translateX(" + dx + "px) translateY(" + dy + "px)";
    animate(e, { x: [dx, 0], y: [dy, 0] }, { type: "spring", bounce: 0.35, duration: 0.7 });
  }
}

const folderHtml = () => document.getElementById("folderTpl").innerHTML;
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const post = async (form) => {
  const res = await fetch(form.action, { method: "POST", body: new FormData(form), headers: { accept: "application/json" } }).catch(() => null);
  const j = res ? await res.json().catch(() => null) : null;
  if (res && res.status === 402 && j) return j; // límite del plan gratis
  return res && res.ok && j && j.ok ? j : null;
};
const mainGrid = () => document.querySelector(".grid:not(.tgrid)");
const trashSec = () => document.querySelector("section.trash");
function pillBy(delta) {
  const pill = document.querySelector(".plan[data-left]");
  if (!pill) return;
  const left = Math.max(0, Math.min(MAX_FREE, Number(pill.dataset.left) + delta));
  pill.dataset.left = left;
  pill.querySelector(".left").textContent = left === 0 ? "sin documentos libres" : left + " de " + MAX_FREE + " libres";
  animate(pill, { scale: [1, 1.08, 1] }, { duration: 0.4 });
}
/** Saca una tarjeta con temblor + chispas + encogerse, y reacomoda su rejilla con resorte. */
async function vanish(item, colors) {
  const grid = item.parentElement, folder = item.querySelector(".folder");
  await animate(folder, { rotate: [0, -10, 9, -7, 5, -2, 0], x: [0, -3, 3, -2, 2, 0] }, { duration: 0.45 }).finished;
  sparks(folder, 16, colors);
  await animate(item, { scale: [1, 1.08, 0], rotate: [0, 0, 18], opacity: [1, 1, 0], filter: ["blur(0px)", "blur(0px)", "blur(8px)"] }, { duration: 0.42, ease: "easeIn" }).finished;
  const rest = [...grid.children].filter((e) => e !== item);
  const before = new Map(rest.map((e) => [e, e.getBoundingClientRect()]));
  item.remove();
  return () => flip(before);
}
/** Con delay, Motion no aplica el primer cuadro hasta que empieza: lo escondemos ya para que no parpadee. */
const hideNow = (el, transform) => { el.style.opacity = "0"; el.style.transform = transform; };
const popIn = (el, delay = 0.1) => (hideNow(el, "scale(0) rotate(-12deg)"), animate(el, { scale: [0, 1.12, 0.96, 1], opacity: [0, 1, 1, 1], rotate: [-12, 4, 0, 0] }, { duration: 0.75, delay, ease: [0.34, 1.56, 0.64, 1] }));

/** Plan gratis sin lugares: restaurar abre «Pásate a Pro» (con un temblor del pill que avisa por qué). */
const atLimit = () => !pro && !mainGrid()?.querySelector(".slot");
function askPro() {
  const pill = document.querySelector(".plan[data-left]");
  if (pill) animate(pill, { x: [0, -6, 6, -4, 4, 0] }, { duration: 0.4 });
  const d = document.getElementById("proDlg");
  if (d) setTimeout(() => d.showModal(), 250); else location.href = "/plan?limite=1";
}

window.ffAct = async (form, closeAsk) => {
  if (form.classList.contains("restore") && atLimit()) { form.querySelector("button").disabled = false; return askPro(); }
  const j = await post(form);
  if (j && j.code === "limit") { form.querySelector("button").disabled = false; return askPro(); }
  if (!j) { closeAsk && closeAsk(); form.dataset.ok = "1"; form.requestSubmit(); return; } // que el servidor diga el error
  closeAsk && closeAsk();
  if (reduce) return location.reload();
  await new Promise((r) => setTimeout(r, 200));
  const item = form.closest(".item");
  if (form.classList.contains("del")) {
    // a la papelera: se va con chispas y reaparece, apagada, en «Papelera»
    const title = item.querySelector(".ttl").textContent, doc = form.querySelector("input[name=doc]").value;
    play("trash");
    const settle = await vanish(item, ["#d9cfbf", "#e2951b", "#857d72", "#f5a623", "#c7bba6"]);
    let fresh = null;
    if (!pro && mainGrid().querySelectorAll(".slot").length < MAX_FREE) {
      fresh = document.getElementById("slotTpl").content.firstElementChild.cloneNode(true);
      mainGrid().append(fresh); wireSlot(fresh);
    }
    settle();
    if (fresh) { popIn(fresh, 0.15); setTimeout(() => sparks(fresh.querySelector(".folder"), 10), 380); }
    pillBy(+1);
    const sec = trashSec();
    if (sec.hidden) { sec.hidden = false; hideNow(sec, "translateY(16px)"); animate(sec, { opacity: [0, 1], y: [16, 0] }, { duration: 0.45, ease: "easeOut" }); }
    const t = document.createElement("div");
    t.className = "item trashed"; t.dataset.doc = doc;
    t.innerHTML = '<div class="card">' + folderHtml() + '<span class="ttl">' + esc(title) + '</span><span class="when">Se borra en 7 días</span><span class="tacts"><form method="post" action="/docs/restore" class="restore"><input type="hidden" name="doc" value="' + esc(doc) + '"><button type="submit">Restaurar</button></form><form method="post" action="/docs/purge" class="purge" data-title="' + esc(title) + '"><input type="hidden" name="doc" value="' + esc(doc) + '"><button type="submit">Eliminar</button></form></span></div>';
    const tb = new Map([...sec.querySelector(".tgrid").children].map((e) => [e, e.getBoundingClientRect()]));
    sec.querySelector(".tgrid").prepend(t);
    flip(tb);
    hideNow(t, "translateY(-60px) scale(.6) rotate(10deg)");
    animate(t, { y: [-60, 6, 0], opacity: [0, 1, 1], scale: [0.6, 1.05, 1], rotate: [10, -3, 0] }, { duration: 0.7, delay: 0.25, ease: [0.34, 1.4, 0.64, 1] });
  } else if (form.classList.contains("purge")) {
    setTimeout(() => play("purge"), 420); // con las chispas
    const settle = await vanish(item, ["#b42318", "#f3c5c0", "#857d72", "#e2951b"]);
    settle();
    if (!trashSec().querySelector(".item")) setTimeout(() => animate(trashSec(), { opacity: [1, 0] }, { duration: 0.3 }).finished.then(() => { trashSec().hidden = true; trashSec().style.opacity = ""; }), 350);
  } else {
    // restaurar: sube de la papelera y vuelve a «Mis documentos» al principio, con chispas ámbar
    play("restore");
    const settle = await vanish(item, ["#fde68a", "#f5a623", "#e2951b", "#fbbf24"]);
    settle();
    if (!trashSec().querySelector(".item")) animate(trashSec(), { opacity: [1, 0] }, { duration: 0.3 }).finished.then(() => { trashSec().hidden = true; trashSec().style.opacity = ""; });
    const g = mainGrid();
    const slot = g.querySelector(".slot:last-of-type");
    const card = document.createElement("div");
    card.className = "item";
    const date = new Date(j.updatedAt).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" });
    card.innerHTML = '<a class="card" href="' + esc(j.url) + '">' + folderHtml() + '<span class="ttl">' + esc(j.title) + '</span><span class="when">' + esc(date) + '</span></a><form method="post" action="/docs/delete" class="del" data-title="' + esc(j.title) + '"><input type="hidden" name="doc" value="' + esc(j.doc) + '"><button type="submit" title="Borrar" aria-label="Borrar">×</button></form>';
    const before = new Map([...g.children].map((e) => [e, e.getBoundingClientRect()]));
    if (slot && !pro) slot.remove();
    g.prepend(card);
    flip(before);
    popIn(card, 0.05);
    setTimeout(() => sparks(card.querySelector(".folder"), 14), 300);
    if (!pro) pillBy(-1);
  }
};
document.addEventListener("submit", (e) => {
  const f = e.target;
  if (!f.matches || !f.matches("form.restore") || f.dataset.ok || reduce) return;
  e.preventDefault(); f.querySelector("button").disabled = true; window.ffAct(f);
});

// Abrir un documento: la hoja sale de su carpeta y esa hoja se vuelve la del editor (View Transitions).
function pullSheet(folder) {
  // La misma hoja que ya se asoma dentro de la carpeta (no una copia) sale hacia arriba.
  const sheet = folder.querySelector(".inside");
  sheet.style.transition = "none";
  sheet.style.opacity = "1";
  animate(folder, { scale: [1, 0.95, 1.03, 1] }, { duration: 0.42 });
  animate(sheet, { y: [-10, -62] }, { duration: 0.34, ease: [0.3, 1.3, 0.5, 1] });
  return sheet;
}
function nameFor(sheet, ttl) {
  document.querySelectorAll(".folder, .ttl, .drop-sheet").forEach((x) => (x.style.viewTransitionName = ""));
  sheet.style.viewTransitionName = "doc";
  ttl.style.viewTransitionName = "doc-title"; // su nombre vuela y se vuelve el título
}
document.addEventListener("click", async (e) => {
  const a = e.target.closest && e.target.closest("a.card");
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
  if (reduce || !document.startViewTransition) {
    nameFor(a.querySelector(".folder"), a.querySelector(".ttl"));
    return;
  }
  e.preventDefault();
  if (a.dataset.go) return;
  a.dataset.go = "1";
  play("restore");
  nameFor(pullSheet(a.querySelector(".folder")), a.querySelector(".ttl"));
  // La página se pide mientras la hoja sale: el servidor tarda lo mismo que la animación.
  setTimeout(() => (location.href = a.href), 220);
});
// Al volver con «atrás» (bfcache), ninguna carpeta se queda con el nombre.
addEventListener("pageshow", (e) => {
  document.querySelectorAll(".folder, .ttl").forEach((x) => (x.style.viewTransitionName = ""));
  // Al volver, la hoja que salió de la carpeta se guarda de nuevo.
  document.querySelectorAll("a.card .inside").forEach((x) => { x.style.transform = ""; x.style.opacity = ""; x.style.transition = ""; x.style.viewTransitionName = ""; });
  document.querySelectorAll("a.card[data-go]").forEach((x) => delete x.dataset.go);
  // De regreso desde el bfcache, la carpeta de «nuevo» no se queda muerta en «Creando…».
  if (e.persisted) document.querySelectorAll(".slot").forEach((f) => {
    if (!f.dataset.go) return;
    delete f.dataset.go; f.classList.remove("filling");
    f.querySelectorAll(".drop-sheet").forEach((x) => x.remove());
    const c = f.querySelector(".card"); if (c) c.style.pointerEvents = "";
    if (f.dataset.ttl) f.querySelector(".ttl").textContent = f.dataset.ttl;
  });
});

function wireSlot(f) {
  f.addEventListener("submit", async (e) => {
    if (reduce || f.dataset.go) return;
    e.preventDefault(); f.dataset.go = "1";
    const folder = f.querySelector(".folder"), card = f.querySelector(".card");
    card.style.pointerEvents = "none";
    const sheet = document.createElement("span");
    sheet.className = "drop-sheet";
    folder.insertBefore(sheet, folder.querySelector(".stage"));
    f.classList.add("filling");
    f.dataset.ttl = f.querySelector(".ttl").textContent;
    f.querySelector(".ttl").textContent = "Creando…";
    // la hoja cae dentro, la carpeta rebota y suelta chispas
    await animate(sheet, { y: [-90, 8, 0], opacity: [0, 1, 1], rotate: [-10, 2, 0] }, { duration: 0.5, ease: [0.34, 1.4, 0.64, 1] }).finished;
    animate(folder, { scale: [1, 1.16, 0.94, 1], y: [0, -6, 0, 0] }, { duration: 0.5 });
    sparks(folder, 18);
    play("create");
    // la hoja vuelve a salir y es la que se vuelve el editor
    await new Promise((r) => setTimeout(r, 380));
    await animate(sheet, { y: [0, -58], scale: [1, 1.12], rotate: [0, -3] }, { duration: 0.36, ease: [0.3, 1.3, 0.5, 1] }).finished;
    nameFor(sheet, f.querySelector(".ttl"));
    f.requestSubmit();
  });
}
document.querySelectorAll(".slot").forEach(wireSlot);
</script>
</body>
</html>`;
}

/** Página del plan: gratis (cuántos documentos quedan) o Pro, con su botón para pagar o administrar el pago. */
/**
 * La tarjeta «Pásate a Pro» (plan gratis): la usan /plan y el modal de /docs, en el mismo DOM (sin iframe).
 * Estilos con prefijo `up-` para no chocar con los de cada página.
 */
export function upgradeCard(plan: Plan): string {
  const cur = plan.currency === "usd" ? "usd" : "mxn";
  const price = cur === "usd" ? PRICE_USD : PRICE_MXN, code = cur.toUpperCase();
  return `<div class="up" data-cur="${cur}"><span class="up-badge">Tu plan hoy: Gratis</span><h1 class="up-h">Pásate a FancyFiles Pro</h1>
  <div class="up-price"><p class="up-big"><b>$<span class="up-n">${price}</span> <span class="up-c">${code}</span></b> por persona al mes</p>
  <div class="up-sw" role="radiogroup" aria-label="Moneda"><i></i><button type="button" role="radio" data-c="mxn" aria-checked="${cur === "mxn"}">MXN</button><button type="button" role="radio" data-c="usd" aria-checked="${cur === "usd"}">USD</button></div></div>
  <ul class="up-list"><li>Documentos sin límite</li><li>Exportas a PDF y Word sin marca de agua</li><li>Pagas por tu equipo y lo invitas desde aquí</li><li>Tus clientes e invitados entran gratis</li><li>Cancelas cuando quieras</li></ul>
  <p class="up-muted">Llevas ${plan.docs} de ${FREE_DOCS} documentos gratis.${plan.status === "canceled" ? " Tu plan Pro anterior está cancelado." : ""}</p>
  <form method="post" action="/billing/checkout" class="up-form">
    <div class="up-qty"><label for="upSeats${cur}">¿Cuántas personas?</label>
      <div class="up-step" role="group" aria-label="Personas"><button type="button" class="dec" aria-label="Una persona menos" disabled>−</button><input id="upSeats${cur}" name="seats" type="text" inputmode="numeric" pattern="[0-9]*" role="spinbutton" aria-valuemin="1" aria-valuemax="${MAX_SEATS}" aria-valuenow="1" value="1" autocomplete="off"><button type="button" class="inc" aria-label="Una persona más">+</button></div></div>
    <input type="hidden" name="currency" value="${cur}">
    <button class="up-cta">Pasar a Pro · $${price} ${code} al mes</button>
  </form></div>`;
}
/** Estilos y comportamiento de la tarjeta (total en vivo y spinner al pagar). */
export const UPGRADE_ASSETS = `<style>
  .up h1.up-h { font-size:26px; letter-spacing:-.02em; margin:.4em 0 .2em; }
  .up-badge { display:inline-block; font-size:12px; font-weight:600; border-radius:999px; padding:.25em .75em; background:#f1efe9; color:#4a443c; }
  .up-price { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px 14px; margin:.2em 0 1em; }
  .up-big { font-size:17px; margin:0; color:#4a443c; } .up-big b { display:inline-block; font-variant-numeric:tabular-nums; font-size:34px; color:#16130f; letter-spacing:-.02em; }
  /* Switch de moneda (segmentado tipo iOS: la píldora se desliza con resorte) */
  .up-sw { position:relative; display:inline-grid; grid-template-columns:1fr 1fr; padding:3px; border-radius:999px; background:rgba(22,19,15,.07); box-shadow:inset 0 1px 2px rgba(22,19,15,.08); }
  .up-sw i { position:absolute; top:3px; bottom:3px; left:3px; width:calc(50% - 3px); border-radius:999px; background:#fff; box-shadow:0 1px 3px rgba(22,19,15,.16), inset 0 1px 0 rgba(255,255,255,.9); transition:transform .45s cubic-bezier(.34,1.56,.64,1); }
  .up[data-cur="usd"] .up-sw i { transform:translateX(100%); }
  .up-sw button { position:relative; border:0; background:none; cursor:pointer; font:600 12.5px Geist, sans-serif; letter-spacing:.03em; padding:.45em 1em; color:#857d72; transition:color .2s; }
  .up-sw button[aria-checked="true"] { color:#16130f; }
  .up-list { padding:0; margin:0 0 1.2em; list-style:none; display:grid; gap:.45em; }
  .up-list li { padding-left:1.6em; position:relative; } .up-list li:before { content:""; position:absolute; left:.2em; top:.45em; width:.75em; height:.4em; border-left:2px solid #e2951b; border-bottom:2px solid #e2951b; transform:rotate(-45deg); }
  .up-muted { color:#857d72; font-size:13.5px; margin:0 0 .6em; }
  .up-form { margin:0; } .up-qty { display:flex; flex-wrap:wrap; align-items:center; gap:10px; margin:.4em 0; } .up-qty label { font-weight:500; display:flex; align-items:center; gap:10px; }
  .up-qty > label { font-weight:500; }
  /* Stepper (patrón NumberField de React Aria / Apple): − número +, el número rueda al cambiar */
  .up-step { display:inline-flex; align-items:center; gap:2px; padding:3px; border-radius:999px; background:rgba(22,19,15,.06); box-shadow:inset 0 1px 2px rgba(22,19,15,.08); }
  .up-step button { width:34px; height:34px; border:0; border-radius:50%; background:#fff; color:#16130f; font:500 19px/1 Geist, sans-serif; cursor:pointer; box-shadow:0 1px 3px rgba(22,19,15,.14), inset 0 1px 0 rgba(255,255,255,.9); transition:transform .18s cubic-bezier(.34,1.56,.64,1), opacity .2s; touch-action:manipulation; user-select:none; -webkit-user-select:none; }
  .up-step button:hover:not(:disabled) { transform:scale(1.06); } .up-step button:active:not(:disabled) { transform:scale(.88); }
  .up-step button:focus { outline:none; } .up-step button:focus-visible { box-shadow:0 0 0 3px rgba(226,149,27,.45); }
  .up-step button:disabled { opacity:.35; cursor:default; box-shadow:none; }
  .up-step input { width:2.6em; border:0; background:none; text-align:center; font:600 17px Geist, sans-serif; font-variant-numeric:tabular-nums; color:#16130f; padding:0; outline:none; }
  .up-step:focus-within { box-shadow:inset 0 1px 2px rgba(22,19,15,.08), 0 0 0 3px rgba(226,149,27,.3); } .up-cta { font-variant-numeric:tabular-nums; }
  .up-cta { width:100%; border:0; cursor:pointer; font:600 15px Geist, sans-serif; background:#16130f; color:#fff; border-radius:999px; padding:.85em 1.25em; margin-top:.6em; transition:transform .12s, background .15s, opacity .15s; }
  .up-cta:hover { background:#2b2620; } .up-cta:active { transform:scale(.98); } .up-cta.busy { opacity:.75; cursor:progress; }
  .up-cta .spin { display:inline-block; width:14px; height:14px; margin-right:8px; vertical-align:-2px; border:2px solid currentColor; border-right-color:transparent; border-radius:50%; animation:upspin .7s linear infinite; }
  @keyframes upspin { to { transform:rotate(360deg); } }
</style>
<script>
document.querySelectorAll(".up-form").forEach(function (f) {
  // El total va dentro del botón (como Stripe/Linear): nada salta al cambiar el número.
  var card = f.closest(".up"), i = f.querySelector("input[name=seats]"), b = f.querySelector(".up-cta"), cur = f.querySelector("input[name=currency]");
  var P = { mxn: ${PRICE_MXN}, usd: ${PRICE_USD} };
  var label = function () { var n = Math.max(1, Math.min(${MAX_SEATS}, parseInt(i.value) || 1)); return "Pasar a Pro · $" + (n * P[cur.value]).toLocaleString("es-MX") + " " + cur.value.toUpperCase() + " al mes"; };
  f.ffLabel = label;
  // Stepper: botones (con repetición al dejar presionado), flechas del teclado y escritura a mano.
  var dec = f.querySelector(".up-step .dec"), inc = f.querySelector(".up-step .inc"), MAX = ${MAX_SEATS};
  var clamp = function (n) { return Math.max(1, Math.min(MAX, n || 1)); };
  var tick = function (up) { try { if (localStorage.getItem("ff-sound") === "off") return; var ac = window.__upAc || (window.__upAc = new (window.AudioContext || window.webkitAudioContext)()), t = ac.currentTime, o = ac.createOscillator(), g = ac.createGain();
    o.frequency.setValueAtTime(up ? 880 : 660, t); g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.03, t + .006); g.gain.exponentialRampToValueAtTime(.0001, t + .06); o.connect(g).connect(ac.destination); o.start(t); o.stop(t + .08); } catch (e) {} };
  var set = function (n, roll) {
    n = clamp(n); var prev = clamp(parseInt(i.dataset.v) || 1);
    i.value = n; i.dataset.v = n; i.setAttribute("aria-valuenow", n);
    dec.disabled = n <= 1; inc.disabled = n >= MAX;
    b.textContent = label();
    if (roll && n !== prev) {
      tick(n > prev);
      if (i.animate && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        var d = n > prev ? 1 : -1;
        i.animate([{ transform: "translateY(" + 10 * d + "px)", opacity: 0, filter: "blur(2px)" }, { transform: "translateY(" + -2 * d + "px)", opacity: 1, filter: "blur(0)" }, { transform: "none" }], { duration: 320, easing: "cubic-bezier(.34,1.56,.64,1)" });
        b.animate([{ transform: "scale(1)" }, { transform: "scale(1.015)" }, { transform: "scale(1)" }], { duration: 260 });
      }
    }
  };
  [[dec, -1], [inc, 1]].forEach(function (p) {
    var btn = p[0], step = p[1], t1, t2;
    var stop = function () { clearTimeout(t1); clearInterval(t2); };
    btn.addEventListener("pointerdown", function (e) {
      if (btn.disabled) return; e.preventDefault();
      set((parseInt(i.value) || 1) + step, true);
      t1 = setTimeout(function () { t2 = setInterval(function () { if (btn.disabled) return stop(); set((parseInt(i.value) || 1) + step, true); }, 90); }, 420);
    });
    ["pointerup", "pointerleave", "pointercancel"].forEach(function (ev) { btn.addEventListener(ev, stop); });
    btn.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); set((parseInt(i.value) || 1) + step, true); } });
  });
  i.addEventListener("keydown", function (e) {
    var n = parseInt(i.value) || 1;
    if (e.key === "ArrowUp") { e.preventDefault(); set(n + 1, true); } else if (e.key === "ArrowDown") { e.preventDefault(); set(n - 1, true); }
    else if (e.key === "PageUp") { e.preventDefault(); set(n + 10, true); } else if (e.key === "PageDown") { e.preventDefault(); set(n - 10, true); }
  });
  i.addEventListener("input", function () { i.value = i.value.replace(/\D/g, "").slice(0, 3); if (i.value) { var n = clamp(parseInt(i.value)); i.dataset.v = n; dec.disabled = n <= 1; inc.disabled = n >= MAX; b.textContent = label(); } });
  i.addEventListener("blur", function () { set(parseInt(i.value), false); });
  i.addEventListener("focus", function () { i.select(); });
  set(1, false);
  // Switch de moneda: la píldora se desliza (CSS) y el precio cambia con un salto suave + clic sutil.
  card.querySelectorAll(".up-sw button").forEach(function (sb) {
    sb.addEventListener("click", function () {
      var c = sb.dataset.c; if (cur.value === c) return;
      cur.value = c; card.dataset.cur = c;
      card.querySelectorAll(".up-sw button").forEach(function (x) { x.setAttribute("aria-checked", String(x === sb)); });
      var big = card.querySelector(".up-big b");
      card.querySelector(".up-n").textContent = P[c]; card.querySelector(".up-c").textContent = c.toUpperCase();
      b.textContent = label();
      if (big.animate && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        big.animate([{ transform: "translateY(8px) scale(.94)", opacity: .2 }, { transform: "translateY(-2px) scale(1.03)", opacity: 1 }, { transform: "none" }], { duration: 420, easing: "cubic-bezier(.34,1.56,.64,1)" });
      }
      try { if (localStorage.getItem("ff-sound") !== "off") { var ac = window.__upAc || (window.__upAc = new (window.AudioContext || window.webkitAudioContext)()), t = ac.currentTime, o = ac.createOscillator(), g = ac.createGain();
        o.frequency.setValueAtTime(c === "usd" ? 1047 : 784, t); g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.05, t + .01); g.gain.exponentialRampToValueAtTime(.0001, t + .12); o.connect(g).connect(ac.destination); o.start(t); o.stop(t + .15); } } catch (e) {}
    });
  });
  f.addEventListener("submit", function () { var b = f.querySelector(".up-cta"); setTimeout(function () { b.disabled = true; }, 0); b.classList.add("busy"); b.innerHTML = '<i class="spin"></i>Abriendo el pago…'; });
});
// Al volver con «atrás» desde Stripe, el botón no se queda girando.
addEventListener("pageshow", function (e) { if (e.persisted) document.querySelectorAll(".up-cta").forEach(function (b) { b.disabled = false; b.classList.remove("busy"); if (b.form && b.form.ffLabel) b.textContent = b.form.ffLabel(); }); });
</script>`;

export function planHtml(who: Visitor, plan: Plan & { viaTeam?: boolean }, limit: boolean, extra: { members?: { email: string }[]; notice?: string } = {}): string {
  const pro = isPro(plan);
  const until = plan.periodEnd ? new Date(plan.periodEnd).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" }) : "";
  const canceled = plan.status === "canceled";
  const members = extra.members ?? [];
  const seats = seatsOf(plan);
  const free = seats - 1 - members.length;
  const notice = extra.notice ? `<p class="note">${escHtml(extra.notice)}</p>` : "";
  const X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const team = `<h2>Tu equipo <span>${members.length + 1} de ${seats} lugares</span></h2>
       <ul class="team">
         <li><i>${escHtml((who.name || who.email).slice(0, 1).toUpperCase())}</i><span>${escHtml(who.email)} <em>tú</em></span></li>
         ${members
           .map(
             (m) => `<li><i>${escHtml(m.email.slice(0, 1).toUpperCase())}</i><span>${escHtml(m.email)}</span>
           <form method="post" action="/team/remove"><input type="hidden" name="email" value="${escHtml(m.email)}"><button class="x" title="Quitar del equipo" aria-label="Quitar a ${escHtml(m.email)}">${X}</button></form></li>`,
           )
           .join("")}
       </ul>
       ${free > 0
         ? `<form class="inv" method="post" action="/team/invite"><input type="email" name="email" required placeholder="correo@tuequipo.com" aria-label="Correo de la persona"><button class="cta sm">Invitar</button></form>
            <p class="muted">Te quedan ${free} ${free === 1 ? "lugar" : "lugares"}. Con entrar con Google con ese correo, ya es Pro.</p>`
         : `<p class="muted">Ocupaste todos tus lugares. Agrega más para invitar a alguien.</p>`}
       <form class="seats" method="post" action="/billing/seats">
         <label>Lugares que pagas</label>
         <input type="number" name="seats" min="${Math.max(1, members.length + 1)}" max="${MAX_SEATS}" value="${seats}" aria-label="Lugares">
         <button class="cta ghost sm">Cambiar</button>
         <span class="muted">$${PRICE_MXN} MXN por lugar al mes</span>
       </form>`;
  const body = plan.viaTeam
    ? `<span class="badge">Pro</span><h1>Eres Pro por el equipo de ${escHtml(plan.teamOfName || "alguien")}</h1>
       <p>Documentos sin límite y exportas sin marca de agua. Lo paga ${escHtml(plan.teamOfName || "tu equipo")}; si te quita del equipo, vuelves al plan gratis.</p>`
    : pro
    ? `${notice}<span class="badge">Pro</span><h1>Tienes FancyFiles Pro</h1><p>Documentos sin límite. ${until ? `Tu plan se renueva el ${until}.` : ""}</p>
       ${team}
       <form method="post" action="/billing/portal"><button class="link">Administrar pago o cancelar</button></form>`
    : `${notice}${limit ? `<p class="warn">Ya usaste tus ${FREE_DOCS} documentos gratis. Pasa a Pro para crear más.</p>` : ""}
       ${upgradeCard(plan)}
       ${plan.customerId ? `<form method="post" action="/billing/portal"><button class="link">Ver mis pagos</button></form>` : ""}`;
  return `<!doctype html>
<html lang="es-MX">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Plan · FancyFiles</title>
<link rel="icon" type="image/svg+xml" href="${ICON}">
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
  :root { --bg:#faf8f4; --card:#fff; --ink:#16130f; --soft:#4a443c; --muted:#857d72; --line:#eae6df; }
  * { box-sizing:border-box; } body { margin:0; background:var(--bg); color:var(--ink); font:15px/1.5 Geist, system-ui, sans-serif; -webkit-font-smoothing:antialiased; }
  /* Transiciones entre páginas (View Transitions API, patrón de Chrome/MDN): la carpeta que abres se
     transforma en la hoja del editor (nombre compartido «doc»); el resto se hunde y desenfoca. Sin soporte
     (Firefox) se navega normal. */
  @view-transition { navigation: auto; }
  ::view-transition-old(root) { animation: .32s cubic-bezier(.4,0,1,1) both vt-out; }
  ::view-transition-new(root) { animation: .52s cubic-bezier(.2,.9,.3,1.04) .06s both vt-in; }
  ::view-transition-group(doc) { animation-duration: .62s; animation-timing-function: cubic-bezier(.3,1.22,.45,1); }
  .logo { view-transition-name: brand; }
  ::view-transition-group(doc-title) { animation-duration: .6s; animation-timing-function: cubic-bezier(.3,1.25,.45,1); }
  ::view-transition-old(doc-title), ::view-transition-new(doc-title) { height:100%; width:auto; }
  ::view-transition-old(doc-title) { animation: .16s ease-out both vt-fade; } ::view-transition-new(doc-title) { animation: .3s ease-out .1s both vt-show; }
  ::view-transition-old(doc) { animation: .14s ease-out both vt-fade; }
  ::view-transition-new(doc) { animation: .38s ease-out .08s both vt-show; }
  @keyframes vt-out { to { opacity:0; transform:scale(.965); filter:blur(8px); } }
  @keyframes vt-in { from { opacity:0; transform:translateY(22px) scale(.985); } }
  @keyframes vt-fade { to { opacity:0; } }
  @keyframes vt-show { from { opacity:0; } }
  @media (prefers-reduced-motion: reduce) { @view-transition { navigation: none; } }
  a { color:inherit; text-decoration:none; }
  .wrap { max-width:760px; margin:0 auto; padding:22px 24px 60px; }
  nav { display:flex; align-items:center; justify-content:space-between; margin-bottom:40px; }
  .logo { display:flex; align-items:center; gap:.5em; font-weight:600; font-size:17px; } .logo svg { width:30px; height:30px; }
  .who { font-size:13.5px; color:var(--muted); display:flex; gap:14px; align-items:center; } .who a:hover { color:var(--ink); }
  .box { max-width:440px; margin:0 auto; background:var(--card); border:1px solid var(--line); border-radius:20px; padding:32px; box-shadow:0 10px 30px rgba(22,19,15,.05); }
  h1 { font-size:26px; letter-spacing:-.02em; margin:.4em 0 .2em; }
  .badge { display:inline-block; font-size:12px; font-weight:600; border-radius:999px; padding:.25em .75em; background:#fef3c7; color:#92400e; }
  .badge.free { background:#f1efe9; color:var(--soft); }
  .big { font-size:17px; margin:.2em 0 1em; color:var(--soft); } .big b { font-size:34px; color:var(--ink); letter-spacing:-.02em; }
  ul { padding:0; margin:0 0 1.2em; list-style:none; display:grid; gap:.45em; }
  li { padding-left:1.6em; position:relative; } li:before { content:""; position:absolute; left:.2em; top:.45em; width:.75em; height:.4em; border-left:2px solid #e2951b; border-bottom:2px solid #e2951b; transform:rotate(-45deg); }
  .muted { color:var(--muted); font-size:13.5px; }
  .warn { background:#fef3c7; color:#92400e; border-radius:12px; padding:.7em 1em; font-size:14px; margin:0 0 1.2em; }
  form { margin:0; }
  .cta { width:100%; border:0; cursor:pointer; font:600 15px Geist, sans-serif; background:var(--ink); color:#fff; border-radius:999px; padding:.85em 1.25em; margin-top:.6em; }
  .cta:hover { background:#2b2620; } .cta.ghost { background:transparent; color:var(--ink); border:1px solid var(--line); } .cta.ghost:hover { border-color:#d6d0c6; }
  .link { border:0; background:none; color:var(--muted); font:13.5px Geist, sans-serif; cursor:pointer; margin-top:.8em; width:100%; } .link:hover { color:var(--ink); }
  h2 { font-size:16px; margin:1.6em 0 .6em; display:flex; justify-content:space-between; align-items:baseline; } h2 span { font-size:13px; font-weight:500; color:var(--muted); }
  ul.team { gap:0; margin-bottom:.8em; } ul.team li { padding:.55em 0; display:flex; align-items:center; gap:.7em; border-top:1px solid var(--line); }
  ul.team li:before { display:none; } ul.team li > span { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; font-size:14px; } ul.team em { font-style:normal; color:var(--muted); font-size:12.5px; }
  ul.team i { width:30px; height:30px; border-radius:50%; background:#f1efe9; display:grid; place-items:center; font-style:normal; font-weight:600; font-size:13px; color:var(--soft); flex:none; }
  .x { border:0; background:none; cursor:pointer; color:var(--muted); width:30px; height:30px; border-radius:8px; display:grid; place-items:center; } .x:hover { background:#fde8e8; color:#b42318; }
  .x svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; }
  .inv { display:flex; gap:8px; } .inv input, .seats input, .qty input { font:15px Geist, sans-serif; border:1px solid var(--line); border-radius:999px; padding:.6em 1em; min-width:0; }
  .inv input { flex:1; } .cta.sm { width:auto; margin-top:0; padding:.6em 1.1em; font-size:14px; }
  .seats { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-top:1.2em; padding-top:1em; border-top:1px solid var(--line); } .seats label { font-size:14px; font-weight:500; }
  .seats input, .qty input { width:5em; text-align:center; } .seats .muted { width:100%; margin:0; }
  .qty { display:flex; flex-wrap:wrap; align-items:center; gap:10px; margin:.4em 0 .4em; } .qty label { font-weight:500; } .qty span { color:var(--soft); font-size:14px; }
  .note { background:#ecfdf3; color:#05603a; border-radius:12px; padding:.7em 1em; font-size:14px; margin:0 0 1.2em; }
  .cta { transition:transform .12s, background .15s, opacity .15s; } .cta:active { transform:scale(.98); }
  .cta.busy, button.busy { opacity:.75; cursor:progress; }
  .spin { display:inline-block; width:14px; height:14px; margin-right:8px; vertical-align:-2px; border:2px solid currentColor; border-right-color:transparent; border-radius:50%; animation:spin .7s linear infinite; }
  @keyframes spin { to { transform:rotate(360deg); } }
  .back { display:block; text-align:center; margin-top:18px; color:var(--muted); font-size:13.5px; } .back:hover { color:var(--ink); }
</style>
</head>
<body>
<div class="wrap">
  <nav><a class="logo" href="/">${MARK}FancyFiles</a><span class="who">${escHtml(who.name || who.email)}<a href="/logout">Salir</a></span></nav>
  <div class="box">${body}</div>
  <a class="back" href="/docs">← Mis documentos</a>
</div>
${UPGRADE_ASSETS}
<script>
// Feedback al clic: el botón se apaga, gira un spinner y dice qué está pasando (Stripe tarda 1-2 s en abrir).
document.querySelectorAll("form").forEach(function (f) {
  f.addEventListener("submit", function () {
    var b = f.querySelector("button:not([type=button])");
    if (!b || b.disabled) return;
    var a = f.getAttribute("action") || "";
    var msg = a === "/billing/checkout" ? "Abriendo el pago…" : a === "/billing/portal" ? "Abriendo Stripe…" : a === "/team/invite" ? "Invitando…" : a === "/billing/seats" ? "Cambiando…" : "";
    setTimeout(function () { b.disabled = true; }, 0);
    b.classList.add("busy");
    if (msg && !b.classList.contains("x")) b.innerHTML = '<i class="spin"></i>' + msg;
  });
});
// Si vuelven con «atrás», el botón no se queda congelado.
window.addEventListener("pageshow", function (e) { if (e.persisted) location.reload(); });
</script>
</body>
</html>`;
}

export interface SignupRow { email: string; name: string | null; createdAt: number; lastLoginAt: number; logins: number; plan: string; docs: number }

/** Panel de administración: quién se ha dado de alta (el índice empezó el 13-dic-2026). */
export function adminUsersHtml(rows: SignupRow[], now = Date.now()): string {
  const day = 86400_000;
  const today = rows.filter((r) => now - r.createdAt < day).length;
  const week = rows.filter((r) => now - r.createdAt < 7 * day).length;
  const fmt = (t: number) => new Date(t).toLocaleString("es-MX", { timeZone: "America/Mexico_City", dateStyle: "medium", timeStyle: "short" });
  const tr = rows
    .map((r) => `<tr><td>${escHtml(r.name || "—")}</td><td>${escHtml(r.email)}</td><td>${fmt(r.createdAt)}</td><td>${fmt(r.lastLoginAt)}</td><td>${r.logins}</td><td>${r.docs}</td><td><b class="${r.plan === "Pro" ? "pro" : ""}">${escHtml(r.plan)}</b></td></tr>`)
    .join("");
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Usuarios · FancyFiles</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&display=swap" rel="stylesheet">
<style>body{font:14px/1.5 Inter,sans-serif;color:#111827;margin:0;padding:32px;background:#fafaf9}h1{margin:0 0 16px;font-size:22px}
.k{display:flex;gap:12px;margin-bottom:20px}.k div{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:12px 18px}.k b{display:block;font-size:26px}
table{border-collapse:collapse;width:100%;background:#fff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden}th,td{text-align:left;padding:8px 12px;border-bottom:1px solid #f1f1f1}th{font-weight:600;color:#6b7280;font-size:12.5px}
.pro{color:#1d4ed8}small{color:#6b7280;display:block;margin-top:12px}</style></head><body>
<h1>Usuarios de FancyFiles</h1>
<div class="k"><div><b>${today}</b>hoy</div><div><b>${week}</b>últimos 7 días</div><div><b>${rows.length}</b>en total</div></div>
<table><thead><tr><th>Nombre</th><th>Correo</th><th>Alta</th><th>Último acceso</th><th>Entradas</th><th>Docs</th><th>Plan</th></tr></thead><tbody>${tr || '<tr><td colspan="7">Nadie todavía.</td></tr>'}</tbody></table>
<small>El índice empezó el 13 de diciembre de 2026: quien se dio de alta antes aparece en cuanto vuelva a entrar.</small></body></html>`;
}
