// Portada de FancyFiles (fancyfiles.app/). Misma piel que el editor: Inter, azul de acción, tarjetas
// suaves. La maqueta del héroe es HTML + CSS (dos personas escribiendo a la vez y su autoría).

const ICON: Record<string, string> = {
  live: '<path d="M4 12h3l2-6 4 12 2-6h5"/>',
  who: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.8-3.2 3-5 5.5-5s4.7 1.8 5.5 5"/><path d="M15.5 11.5l2 2 3.5-4"/>',
  hist: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4h4"/><path d="M12 8v4l3 2"/>',
  exp: '<path d="M12 4v11"/><path d="M7.5 10.5L12 15l4.5-4.5"/><path d="M5 19h14"/>',
  mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="2.5"/><path d="M4.5 7l7.5 6 7.5-6"/>',
  bot: '<rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 4v4M9.5 13h.01M14.5 13h.01"/><path d="M9.5 16h5"/>',
};
const icon = (k: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>`;

const FEATURES: Array<[string, string, string]> = [
  ["live", "Escriban al mismo tiempo", "Cada quien ve el cursor y el nombre de los demás mientras escriben. Sin guardar ni recargar."],
  ["who", "Quién escribió qué, verificado", "Cada letra queda a nombre de quien la escribió. Quien entra con su invitación por correo lleva palomita."],
  ["hist", "Historial con evidencia", "Compara cualquier versión y descarga la bitácora encadenada por hash: sirve si alguien pregunta quién cambió una cifra."],
  ["mail", "Invita por correo", "Cada persona recibe su propia liga. Tú decides si la liga general deja ver, editar o nada."],
  ["exp", "PDF, Word, Excel y CSV", "Descarga el documento como contrato listo para firmar o sus tablas como hoja de cálculo."],
  ["bot", "Tu agente también escribe", "Crea, llena y comparte documentos desde tu agente con el MCP, la API o la CLI de EasyBits."],
];

export function landingHtml(): string {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FancyFiles · Documentos que se escriben juntos</title>
<meta name="description" content="Documentos en vivo donde cada letra queda a nombre de quien la escribió. Contratos, formularios y propuestas que llenan tus clientes, tu equipo y tu agente.">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>
  :root { --ink:#1f2328; --muted:#6b7280; --line:#e6e8eb; --bg:#f6f8fb; --accent:#1d6fe0; --juan:#2563eb; --maria:#db2777; --bot:#7c3aed; }
  * { box-sizing:border-box; }
  body { margin:0; font:16px/1.55 Inter, system-ui, sans-serif; color:var(--ink); background:var(--bg); -webkit-font-smoothing:antialiased; }
  a { color:inherit; }
  .wrap { max-width:1120px; margin:0 auto; padding:0 28px; }
  nav { display:flex; align-items:center; justify-content:space-between; padding:22px 0; }
  .logo { display:flex; align-items:center; gap:10px; font-weight:800; font-size:19px; letter-spacing:-.02em; text-decoration:none; }
  .logo b { width:30px; height:30px; border-radius:9px; background:var(--accent); display:grid; place-items:center; box-shadow:0 2px 8px rgba(29,111,224,.35); }
  .logo b svg { width:17px; height:17px; fill:none; stroke:#fff; stroke-width:2.2; stroke-linecap:round; stroke-linejoin:round; }
  .btn { display:inline-flex; align-items:center; gap:8px; border-radius:10px; padding:11px 18px; font:600 15px Inter, sans-serif; text-decoration:none; border:1px solid var(--line); background:#fff; color:var(--ink); transition:transform .15s, box-shadow .15s; }
  .btn:hover { transform:translateY(-1px); box-shadow:0 4px 14px rgba(17,24,39,.08); }
  .btn.primary { background:var(--accent); border-color:var(--accent); color:#fff; box-shadow:0 2px 10px rgba(29,111,224,.3); }
  .btn.sm { padding:8px 14px; font-size:14px; }

  .hero { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1.1fr); gap:56px; align-items:center; padding:48px 0 80px; }
  .tag { display:inline-flex; align-items:center; gap:8px; font-size:13px; font-weight:600; color:#15803d; background:#eaf7ee; border-radius:999px; padding:5px 12px; }
  .tag i { width:7px; height:7px; border-radius:50%; background:#22c55e; box-shadow:0 0 0 0 rgba(34,197,94,.5); animation:pulse 2s infinite; }
  @keyframes pulse { 70% { box-shadow:0 0 0 7px rgba(34,197,94,0); } 100% { box-shadow:0 0 0 0 rgba(34,197,94,0); } }
  h1 { font-size:54px; line-height:1.05; letter-spacing:-.035em; margin:18px 0 18px; font-weight:800; }
  h1 em { font-style:normal; color:var(--accent); }
  .lead { font-size:19px; color:#4b5563; margin:0 0 30px; max-width:30em; }
  .ctas { display:flex; gap:12px; flex-wrap:wrap; }
  .fine { font-size:13.5px; color:var(--muted); margin-top:16px; }

  /* Maqueta del editor */
  .mock { background:#fff; border:1px solid var(--line); border-radius:16px; box-shadow:0 24px 60px -20px rgba(17,24,39,.22), 0 2px 6px rgba(17,24,39,.05); overflow:hidden; }
  .mbar { display:flex; align-items:center; gap:10px; padding:12px 16px; border-bottom:1px solid var(--line); font-size:13px; }
  .mbar .t { font-weight:600; } .mbar .live { color:#15803d; font-weight:600; font-size:12px; display:flex; align-items:center; gap:5px; }
  .mbar .live:before { content:""; width:6px; height:6px; border-radius:50%; background:#22c55e; }
  .avs { margin-left:auto; display:flex; } .avs span { width:26px; height:26px; border-radius:50%; color:#fff; font:700 10.5px Inter; display:grid; place-items:center; border:2px solid #fff; margin-left:-6px; }
  .mbody { padding:22px 26px 26px; font-size:14.5px; }
  .mbody h3 { margin:0 0 10px; font-size:19px; letter-spacing:-.01em; }
  .mbody p { margin:0 0 14px; color:#374151; }
  .chips { display:flex; gap:6px; flex-wrap:wrap; margin:0 0 14px; font-size:12px; }
  .chip { display:inline-flex; align-items:center; gap:5px; border:1px solid var(--line); border-radius:999px; padding:2px 9px 2px 6px; }
  .chip i { width:8px; height:8px; border-radius:50%; } .chip .ok { width:12px; height:12px; border-radius:50%; background:#16a34a; display:grid; place-items:center; }
  .chip .ok svg { width:8px; height:8px; fill:none; stroke:#fff; stroke-width:3.5; }
  table { width:100%; border-collapse:collapse; font-size:13.5px; }
  td { border:1px solid var(--line); padding:8px 10px; height:38px; } td:first-child { color:var(--muted); width:38%; background:#fafbfc; }
  .typed { position:relative; display:inline-block; white-space:nowrap; overflow:visible; }
  .typed .txt { display:inline-block; overflow:hidden; vertical-align:bottom; width:0; border-bottom:2px solid; }
  .typed .caret { position:absolute; top:-2px; bottom:-2px; width:2px; right:-2px; }
  .typed .name { position:absolute; bottom:100%; left:100%; transform:translate(-2px,-3px); font:600 10.5px Inter; color:#fff; padding:2px 6px; border-radius:5px 5px 5px 0; white-space:nowrap; }
  .t1 .txt { color:#1e3a8a; background:rgba(37,99,235,.08); border-color:var(--juan); animation:type1 9s steps(16) infinite; }
  .t1 .caret, .t1 .name { background:var(--juan); }
  .t2 .txt { color:#831843; background:rgba(219,39,119,.08); border-color:var(--maria); animation:type2 9s steps(13) infinite; }
  .t2 .caret, .t2 .name { background:var(--maria); }
  .t3 .txt { color:#4c1d95; background:rgba(124,58,237,.08); border-color:var(--bot); animation:type3 9s steps(20) infinite; }
  .t3 .caret, .t3 .name { background:var(--bot); }
  @keyframes type1 { 0%,6% { width:0 } 28%,92% { width:9.6em } 100% { width:9.6em } }
  @keyframes type2 { 0%,22% { width:0 } 42%,92% { width:7.2em } 100% { width:7.2em } }
  @keyframes type3 { 0%,40% { width:0 } 64%,92% { width:11.6em } 100% { width:11.6em } }
  @media (prefers-reduced-motion: reduce) { .t1 .txt { animation:none; width:9.6em } .t2 .txt { animation:none; width:7.2em } .t3 .txt { animation:none; width:11.6em } .tag i { animation:none } }

  section.features { padding:20px 0 90px; }
  .sh { font-size:34px; letter-spacing:-.03em; margin:0 0 10px; font-weight:800; }
  .sl { color:#4b5563; font-size:17px; margin:0 0 36px; max-width:36em; }
  .grid { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:16px; }
  .card { background:#fff; border:1px solid var(--line); border-radius:14px; padding:22px; }
  .card .ic { width:38px; height:38px; border-radius:10px; background:#eef4fd; display:grid; place-items:center; margin-bottom:14px; }
  .card .ic svg { width:21px; height:21px; fill:none; stroke:var(--accent); stroke-width:1.9; stroke-linecap:round; stroke-linejoin:round; }
  .card h4 { margin:0 0 6px; font-size:16.5px; letter-spacing:-.01em; }
  .card p { margin:0; color:#4b5563; font-size:14.5px; }

  .agents { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1.1fr); gap:44px; align-items:center; background:#fff; border:1px solid var(--line); border-radius:20px; padding:40px; margin-bottom:90px; }
  pre { margin:0; background:#0f172a; color:#e2e8f0; border-radius:12px; padding:20px 22px; font:13.5px/1.7 ui-monospace, Menlo, monospace; overflow:auto; }
  pre .c { color:#64748b; } pre .k { color:#93c5fd; } pre .s { color:#fcd34d; }
  footer { border-top:1px solid var(--line); padding:26px 0 40px; color:var(--muted); font-size:14px; display:flex; justify-content:space-between; gap:16px; flex-wrap:wrap; }
  footer a { color:var(--ink); font-weight:600; text-decoration:none; }

  @media (max-width: 900px) {
    .hero, .agents { grid-template-columns:minmax(0,1fr); gap:36px; }
    h1 { font-size:40px; } .grid { grid-template-columns:minmax(0,1fr); } .agents { padding:26px; }
  }
</style>
</head>
<body>
<div class="wrap">
  <nav>
    <a class="logo" href="/"><b>${'<svg viewBox="0 0 24 24"><path d="M7 4h7l4 4v12H7z"/><path d="M14 4v4h4"/><path d="M10 13h5M10 16.5h3"/></svg>'}</b>FancyFiles</a>
    <a class="btn sm" href="https://www.easybits.cloud/login">Entrar con EasyBits</a>
  </nav>

  <header class="hero">
    <div>
      <span class="tag"><i></i>Documentos en vivo</span>
      <h1>Documentos que se escriben <em>juntos</em>, y se sabe quién escribió qué.</h1>
      <p class="lead">Contratos, formularios y propuestas que llenan tus clientes, tu equipo y tu agente al mismo tiempo. Cada letra queda a nombre de quien la escribió.</p>
      <div class="ctas">
        <a class="btn primary" href="https://www.easybits.cloud/login">Crear mi primer documento</a>
        <a class="btn" href="https://www.easybits.cloud/docs">Ver la documentación</a>
      </div>
      <p class="fine">Con tu cuenta de EasyBits. Sin instalar nada: tus invitados sólo abren su liga.</p>
    </div>

    <div class="mock" aria-label="Ejemplo: tres personas llenando un contrato al mismo tiempo">
      <div class="mbar"><span class="t">Contrato de servicios</span><span class="live">En vivo</span>
        <span class="avs"><span style="background:var(--juan)">JP</span><span style="background:var(--maria)">ML</span><span style="background:var(--bot)">IA</span></span></div>
      <div class="mbody">
        <h3>Datos del cliente</h3>
        <div class="chips">
          <span class="chip"><i style="background:var(--juan)"></i>Juan Pérez<span class="ok"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span></span>
          <span class="chip"><i style="background:var(--maria)"></i>María López<span class="ok"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span></span>
          <span class="chip"><i style="background:var(--bot)"></i>Agente del despacho</span>
        </div>
        <table>
          <tr><td>Nombre completo</td><td><span class="typed t1"><span class="txt">Juan Pérez Gómez</span><span class="caret"></span><span class="name">Juan Pérez</span></span></td></tr>
          <tr><td>RFC</td><td><span class="typed t2"><span class="txt">PEGJ850101AB1</span><span class="caret"></span><span class="name">María López</span></span></td></tr>
          <tr><td>Honorarios</td><td><span class="typed t3"><span class="txt">$25,000 MXN más IVA</span><span class="caret"></span><span class="name">Agente</span></span></td></tr>
        </table>
      </div>
    </div>
  </header>

  <section class="features">
    <h2 class="sh">Todo lo que un documento compartido debería hacer</h2>
    <p class="sl">Lo de un editor colaborativo, más lo que pide un contrato: identidad, evidencia y archivos listos para firmar.</p>
    <div class="grid">
      ${FEATURES.map(([k, t, d]) => `<div class="card"><div class="ic">${icon(k)}</div><h4>${t}</h4><p>${d}</p></div>`).join("")}
    </div>
  </section>

  <section class="agents">
    <div>
      <h2 class="sh">Tu agente lo llena contigo</h2>
      <p class="sl" style="margin-bottom:22px">Un agente crea el contrato, invita al cliente y llena lo que ya sabe. Lo que escribe queda a su nombre, igual que lo de cualquier persona.</p>
      <a class="btn" href="https://www.easybits.cloud/docs">MCP, API y CLI</a>
    </div>
<pre><span class="c"># crea un contrato cerrado a invitados</span>
<span class="k">easybits live create</span> --title <span class="s">"Contrato"</span> \\
  --file contrato.md --access invited

<span class="c"># invita al cliente: su liga llega a su correo</span>
<span class="k">easybits live share</span> Contrato --to cliente@empresa.mx

<span class="c"># cuando lo llene, el PDF para firmar</span>
<span class="k">easybits live export</span> Contrato --format pdf</pre>
  </section>

  <footer>
    <span>FancyFiles · un producto de <a href="https://www.easybits.cloud">EasyBits</a>, la nube para agentes.</span>
    <span>Hecho en México</span>
  </footer>
</div>
</body>
</html>`;
}
