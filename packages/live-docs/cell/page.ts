import { MARK } from "./brand";
// La página de un documento vivo: el cascarón HTML + estilos. El editor (TipTap + Yjs) vive en
// `client.ts`, que el build empaqueta aparte y el worker sirve en /assets/client.js.
export function pageHtml(docId: string, assetVersion: string, signedIn = false, ssr?: { title: string; html: string } | null, role: "edit" | "view" = "edit"): string {
  const edit = role !== "view";
  const id = docId.replace(/[^\w-]/g, "");
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
  const title = ssr?.title ? esc(ssr.title) : "";
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title || "Documento"} · FancyFiles</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(MARK.replace("-8 -8 64 64", "-4 -4 56 56"))}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>
  :root { --ink:#1f2328; --muted:#6b7280; --line:#e6e8eb; --bg:#f3f6f9; --brand:#7c3aed; --accent:#1d6fe0; }
  /* Transiciones entre páginas (View Transitions API, patrón de Chrome/MDN): la carpeta que abres se
     transforma en la hoja del editor (nombre compartido «doc»); el resto se hunde y desenfoca. Sin soporte
     (Firefox) se navega normal. */
  @view-transition { navigation: auto; }
  /* La carpeta se vuelve una hoja blanca (esquinas y sombra) que crece sobre «Mis documentos»; cuando
     llega, entra el resto de la página. */
  ::view-transition-old(root) { animation: .55s cubic-bezier(.4,0,.6,1) both vt-out; }
  ::view-transition-new(root) { animation: .42s cubic-bezier(.2,.9,.3,1) .38s both vt-in; }
  ::view-transition-group(doc) { animation-duration: .7s; animation-timing-function: cubic-bezier(.3,1.18,.45,1); }
  ::view-transition-old(doc) { animation: .28s ease-out both vt-fade; }
  ::view-transition-new(doc) { animation: .7s cubic-bezier(.3,1,.4,1) both vt-sheet; }
  /* La hoja chica crece recortada en su propia caja (sin estirarse): la página se ve desde arriba. */
  ::view-transition-group(doc) { border-radius:16px; box-shadow:0 30px 80px rgba(22,19,15,.2); }
  ::view-transition-image-pair(doc) { overflow:clip; border-radius:16px; animation: .7s cubic-bezier(.3,1,.4,1) both vt-corner; }
  ::view-transition-old(doc), ::view-transition-new(doc) { width:100%; height:100%; object-fit:cover; object-position:top; }
  @keyframes vt-corner { 0%, 75% { border-radius:16px; } 100% { border-radius:0; } }
  @keyframes vt-sheet { 0% { opacity:0; } 30% { opacity:1; } 100% { opacity:1; } }
  @keyframes vt-out { to { opacity:0; transform:scale(.965); filter:blur(8px); } }
  @keyframes vt-in { from { opacity:0; transform:translateY(22px) scale(.985); } }
  @keyframes vt-fade { to { opacity:0; } }
  @keyframes vt-show { from { opacity:0; } }
  @media (prefers-reduced-motion: reduce) { @view-transition { navigation: none; } }
  #sheet { view-transition-name: doc; }
  #title { view-transition-name: doc-title; } .crumb .home { view-transition-name: brand; }
  ::view-transition-group(doc-title) { animation-duration: .6s; animation-timing-function: cubic-bezier(.3,1.25,.45,1); }
  ::view-transition-old(doc-title), ::view-transition-new(doc-title) { height:100%; width:auto; }
  ::view-transition-old(doc-title) { animation: .16s ease-out both vt-fade; } ::view-transition-new(doc-title) { animation: .3s ease-out .1s both vt-show; }
  ::view-transition-group(brand) { animation-duration: .5s; }
  .ssr { pointer-events:none; }
  * { box-sizing:border-box; } [hidden] { display:none !important; } .no-sharebar #sharebar { display:none !important; }
  body { margin:0; font:17px/1.7 Geist, system-ui, sans-serif; color:var(--ink); background:#fff; }
  header { position:sticky; top:0; z-index:40; background:rgba(255,255,255,.92); backdrop-filter:blur(8px);
    border-bottom:1px solid var(--line); }
  .bar { max-width:1100px; margin:0 auto; display:flex; align-items:center; gap:14px; padding:10px 20px; }
  .crumb { display:flex; align-items:center; gap:8px; font-size:15px; color:#1f2328; min-width:0; white-space:nowrap; }
  .crumb b { font-weight:700; } .crumb #crumbTitle { overflow:hidden; text-overflow:ellipsis; max-width:30vw; }
  .crumb .home { display:flex; align-items:center; gap:8px; color:inherit; text-decoration:none; } .crumb svg { width:24px; height:24px; }
  .live { display:inline-flex; align-items:center; gap:6px; white-space:nowrap; flex:none; font-size:12px; color:#15803d; font-weight:600; }
  .live i { width:8px; height:8px; border-radius:50%; background:#22c55e; box-shadow:0 0 0 0 rgba(34,197,94,.5); animation:pulse 2s 4; }
  .live.off { color:var(--muted); } .live.off i { background:#cbd5e1; animation:none; }
  @keyframes pulse { 70% { box-shadow:0 0 0 7px rgba(34,197,94,0); } 100% { box-shadow:0 0 0 0 rgba(34,197,94,0); } }
  .grow { flex:1; }
  .here { display:flex; align-items:center; gap:8px; white-space:nowrap; flex:none; font-size:13px; color:var(--muted); padding-right:12px; border-right:1px solid var(--line); }
  .avatars { display:flex; }
  .av { width:30px; height:30px; border-radius:50%; display:grid; place-items:center; color:#fff; font:700 11px Geist, sans-serif;
    border:2px solid #fff; box-shadow:0 0 0 2px var(--ring, transparent); margin-left:-6px; cursor:pointer; padding:0; transition:transform .15s; }
  .av.viewer { opacity:.75; }
  .av:first-child { margin-left:0; } .av:hover { transform:translateY(-2px); z-index:2; }
  .btn { border:1px solid var(--line); background:#fff; border-radius:8px; padding:6px 12px; font:600 13px Geist, sans-serif; cursor:pointer; color:var(--accent); }
  .btn, .ro { display:inline-flex; align-items:center; gap:6px; }
  .btn svg, .ro svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:2.2; stroke-linecap:round; stroke-linejoin:round; }
  .btn.primary { background:var(--accent); color:#fff; border-color:var(--accent); }
  .ro { font-size:12px; font-weight:600; color:var(--muted); background:#eef0f3; border-radius:999px; padding:4px 10px; }

  main { margin:0 0 120px; }
  .sheet { position:relative; min-height:70vh; background:#fff; }
  .wrap { max-width:1100px; margin:0 auto; padding:0 40px; }
  .sharebar { display:flex; align-items:center; gap:10px; background:#fbf7ec; border:1px solid #f1e6c6; border-radius:10px;
    padding:10px 14px; font-size:14px; margin-bottom:26px; }
  .sharebar .ico { width:20px; height:20px; fill:none; stroke:#b45309; stroke-width:2; stroke-linecap:round; flex:none; }
  .sharebar .new { background:#f59e0b; color:#fff; font-size:11px; font-weight:800; border-radius:5px; padding:2px 6px; }
  #title { font:800 44px/1.15 Geist, sans-serif; letter-spacing:-.03em; margin:0; outline:none; }
  #title:empty::before { content:"Título del documento"; color:#c4c9d0; }
  #byline { color:var(--muted); font-size:14px; margin:8px 0 26px; min-height:20px; }
  .toolbar { position:sticky; top:53px; z-index:20; background:#fff; border-top:1px solid var(--line); border-bottom:1px solid var(--line); margin-bottom:30px; }
  .toolbar .wrap { display:flex; align-items:center; gap:4px; padding-top:9px; padding-bottom:9px; min-height:60px; }
  .tb { width:38px; height:36px; border:0; background:none; border-radius:8px; color:#1f2328; cursor:pointer; display:grid; place-items:center; }
  .tb svg { width:21px; height:21px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
  .tb:hover { background:#f1f3f5; } .tb.on { background:#e8f0fd; color:var(--accent); } .tb:disabled { color:#c4c9d0; cursor:default; background:none; }
  .tsep { width:1px; height:22px; background:var(--line); margin:0 6px; } .tspacer { flex:1; }

  /* Contenido */
  .tiptap { outline:none; min-height:40vh; max-width:820px; }
  .tiptap > * { margin-top:0; margin-bottom:0; } .tiptap > * + * { margin-top:.85em; }
  .tiptap h1 { font:800 30px/1.25 Geist, sans-serif; letter-spacing:-.02em; margin-top:1.2em; } .tiptap h2 { font:800 24px/1.3 Geist, sans-serif; letter-spacing:-.015em; margin-top:1.1em; } .tiptap h3 { font:700 19px/1.4 Geist, sans-serif; }
  .tiptap td p, .tiptap th p, .tiptap li p { margin:0; } .tiptap a { color:var(--accent); }
  .tiptap blockquote { border-left:3px solid var(--line); margin:0; padding-left:14px; color:#4b5563; }
  .tiptap pre { background:#0f172a; color:#e2e8f0; border-radius:10px; padding:14px 16px; font:13px/1.55 ui-monospace, Menlo, monospace; }
  .tiptap code { background:#f1f3f5; border-radius:4px; padding:1px 4px; font-size:.9em; } .tiptap pre code { background:none; padding:0; }
  .tiptap hr { border:0; border-top:1px solid var(--line); margin:1.4em 0; }
  .tiptap ul[data-type="taskList"] { list-style:none; padding-left:2px; }
  .tiptap ul[data-type="taskList"] li { display:flex; gap:8px; align-items:flex-start; }
  .tiptap ul[data-type="taskList"] li > label { margin-top:3px; }
  .tiptap ul[data-type="taskList"] li[data-checked="true"] > div { color:var(--muted); text-decoration:line-through; }
  .tiptap p.is-editor-empty:first-child::before { content:attr(data-placeholder); color:#c4c9d0; float:left; height:0; pointer-events:none; }
  .tiptap [data-pending] { color:transparent; border-radius:6px; min-height:1.6em;
    background:linear-gradient(90deg,#f1f3f5 25%,#e6e9ee 50%,#f1f3f5 75%); background-size:200% 100%; animation:shimmer 1.4s linear 8; }
  .tiptap [data-pending]::after { content:"✦ escribiendo…"; color:var(--brand); font-size:13px; }
  @keyframes shimmer { to { background-position:-200% 0; } }

  /* Tablas */
  .tableWrapper { overflow-x:auto; margin:1em 0; }
  .tiptap img { display:block; max-width:100%; height:auto !important; margin:10px 0 14px; border-radius:8px; border:1px solid var(--line); }
  .tiptap img.ProseMirror-selectednode, .tiptap [data-resize-container].ProseMirror-selectednode img { outline:2px solid #2563eb; outline-offset:2px; }
  /* Cambiar tamaño: asas tipo píldora a los lados, visibles al pasar el mouse o al seleccionar. */
  .tiptap [data-resize-container] { max-width:100%; margin:10px 0 14px; }
  .tiptap [data-resize-container] img { margin:0; }
  .tiptap [data-resize-wrapper] { position:relative; display:inline-block; max-width:100%; }
  /* TipTap pone el asa a lo alto de la imagen (top/bottom 0 en línea): es el área de agarre; la píldora va en ::after. */
  .tiptap [data-resize-handle] { width:16px; cursor:ew-resize; opacity:0; transition:opacity .15s; z-index:2; }
  .tiptap [data-resize-handle="left"] { left:4px !important; } .tiptap [data-resize-handle="right"] { right:4px !important; }
  .tiptap [data-resize-handle]::after { content:""; position:absolute; left:5px; top:50%; width:6px; height:40px; max-height:70%; transform:translateY(-50%);
    background:#fff; border:1px solid rgba(17,24,39,.25); border-radius:99px; box-shadow:0 1px 3px rgba(0,0,0,.18); }
  .tiptap [data-resize-container]:hover [data-resize-handle], .tiptap [data-resize-container].ProseMirror-selectednode [data-resize-handle],
  .tiptap [data-resize-state="true"] [data-resize-handle] { opacity:1; }
  .tiptap [data-resize-state="true"] { user-select:none; }
  /* Galería: imágenes lado a lado, mismo alto, recortadas al centro. */
  .tiptap .gallery { display:flex; gap:10px; margin:10px 0 14px; }
  .tiptap .gallery > * { flex:1 1 0; min-width:0; margin:0 !important; width:auto !important; }
  .tiptap .gallery img { width:100% !important; height:clamp(140px, 24vw, 260px) !important; object-fit:cover; margin:0; }
  .tiptap .gallery [data-resize-handle] { display:none; }
  .tiptap .gallery [data-resize-wrapper] { display:block; }
  /* Al arrastrar una imagen al borde de otra: raya de dónde va a quedar. */
  .tiptap img.beside-left { box-shadow:-5px 0 0 #2563eb; } .tiptap img.beside-right { box-shadow:5px 0 0 #2563eb; }
  .tiptap table { border-collapse:collapse; width:100%; font-size:14.5px; table-layout:fixed; }
  .tiptap th, .tiptap td { border:1px solid var(--line); padding:8px 10px; vertical-align:top; position:relative; }
  .tiptap th { background:#f7f8fa; font-weight:700; text-align:left; }
  .tiptap .selectedCell::after { content:""; position:absolute; inset:0; background:rgba(29,111,224,.08); pointer-events:none; }
  .cell-mark { position:absolute; top:0; left:0; border:2px solid; pointer-events:none; z-index:5; transition:transform .12s, width .12s, height .12s; }
  .tablebar { position:absolute; top:0; left:0; z-index:25; display:flex; gap:6px; }
  .tablebar .grp { display:flex; align-items:center; background:#1f2328; color:#fff; border-radius:8px; font-size:12.5px; }
  .tablebar button { background:none; border:0; color:#fff; width:26px; height:28px; cursor:pointer; font-size:15px; }
  .tablebar button svg { width:15px; height:15px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; vertical-align:middle; }
  .tablebar span { padding:0 6px; min-width:74px; text-align:center; }

  /* Personas, copia del chip de Basecamp: avatar con anillo de su color que se abre en pastilla con el nombre */
  .chip { display:inline-flex; align-items:center; height:28px; padding:2px; border-radius:999px; pointer-events:auto; cursor:pointer;
    background:color-mix(in srgb, var(--c) 28%, #fff); box-shadow:inset 0 0 0 2px color-mix(in srgb, var(--c) 62%, #fff), 0 1px 3px rgba(0,0,0,.12);
    font:500 14px/1 Geist, sans-serif; color:#1f2328; white-space:nowrap; user-select:none; }
  .chip-av { width:24px; height:24px; border-radius:50%; flex:none; display:grid; place-items:center; background:var(--c) center/cover;
    color:#fff; font:700 10px/1 Geist, sans-serif; box-shadow:0 0 0 1.5px #fff; }
  .chip-name { max-width:0; overflow:hidden; opacity:0; transition:max-width .22s ease, opacity .18s, padding .22s; }
  .chip:hover .chip-name, .pointer.open .chip-name, .caret.ping .chip-name { max-width:180px; opacity:1; padding:0 10px 0 7px; }
  .caret { position:relative; margin:0 -1px; border-left:2px solid var(--c); word-break:normal; }
  /* Caret ajeno, patrón de Google Docs/Figma: la etiqueta con nombre sale ARRIBA de la línea mientras la persona
     escribe o se mueve (cada cambio vuelve a pintar el caret) y a los 3 s se recoge en un puntito de su color, para
     no tapar el texto. Pasar el mouse por el puntito la vuelve a mostrar. */
  .caret::before { content:""; position:absolute; left:-4px; top:-5px; width:8px; height:8px; border-radius:50%; background:var(--c); pointer-events:auto; cursor:pointer; }
  .caret > .chip { position:absolute; left:-2px; bottom:100%; margin-bottom:3px; height:26px; border-radius:13px 13px 13px 3px; z-index:6;
    background:var(--c); box-shadow:0 2px 6px rgba(0,0,0,.18); color:#fff; font:600 13.5px/1 Geist, sans-serif;
    transform-origin:0 100%; animation:flagout .25s ease-in 3s forwards; }
  .caret > .chip .chip-av { width:22px; height:22px; box-shadow:0 0 0 1.5px rgba(255,255,255,.9); }
  .caret > .chip .chip-name { max-width:200px; opacity:1; padding:0 10px 0 6px; }
  .caret:hover > .chip, .caret.ping > .chip { animation:none; opacity:1; transform:none; visibility:visible; }
  @keyframes flagout { to { opacity:0; transform:scale(.3); visibility:hidden; } }
  .caret.bare > .chip { display:none; }
  @keyframes ping { 50% { transform:scale(1.05); } }
  .remote-sel { border-radius:2px; }
  /* Puntero de otra persona: flecha de su color y, pegada a la punta, su chip con el nombre siempre visible. */
  .pointer { position:absolute; top:0; left:0; z-index:30; pointer-events:none; transition:transform 60ms linear; will-change:transform; }
  .pointer::before { content:""; position:absolute; left:-1px; top:-1px; width:16px; height:18px; background:var(--c);
    clip-path:polygon(0 0, 100% 62%, 52% 66%, 30% 100%); filter:drop-shadow(0 1px 1px rgba(0,0,0,.25)); }
  .pointer > .chip { position:absolute; left:12px; top:14px; }
  .pointer .chip-name { max-width:180px; opacity:1; padding:0 10px 0 7px; }

  /* Ficha de persona estilo Hey: fondo oscurecido + tarjeta morada junto al chip */
  .card-shade { position:fixed; inset:0; z-index:59; background:rgba(20,16,30,.32); opacity:0; transition:opacity .18s; }
  .card-shade.in { opacity:1; } .card-shade[hidden] { display:none; }
  .card { position:fixed; z-index:60; width:300px; background:var(--brand); color:#fff; border-radius:16px; overflow:hidden; text-align:center;
    box-shadow:0 18px 50px rgba(40,12,90,.4); opacity:0; transform:translateY(-6px) scale(.98); transition:opacity .16s, transform .16s; }
  .card.in { opacity:1; transform:none; } .card[hidden] { display:none; }
  .card-top { display:grid; justify-items:center; gap:2px; padding:22px 18px 16px; }
  .card-av { width:92px; height:92px; border-radius:50%; display:grid; place-items:center; font:800 30px Geist, sans-serif; background:var(--c) center/cover; box-shadow:0 0 0 3px rgba(255,255,255,.9); }
  .card-role { margin:-12px 0 8px; position:relative; background:#5fb3c9; color:#fff; font:600 12.5px Geist, sans-serif; padding:3px 12px; border-radius:999px; box-shadow:0 0 0 2px var(--brand); }
  .card-top b { font-size:20px; letter-spacing:-.01em; } .card-top strong { font-size:13px; font-weight:700; margin-bottom:6px; }
  .card-top small { font-size:13px; opacity:.88; }
  .card-acts { display:grid; padding:8px 0 10px; background:rgba(0,0,0,.08); }
  .card-acts button { border:0; background:none; color:#fff; font:500 14px Geist, sans-serif; padding:9px 16px; cursor:pointer; }
  .card-acts button:hover { background:rgba(255,255,255,.12); }

  .icon { border:0; background:none; width:32px; height:32px; border-radius:8px; display:grid; place-items:center; cursor:pointer; color:var(--muted); }
  .icon:hover { background:#f1f3f5; color:var(--ink); }
  .icon svg, .share-ic svg, .linkpop span svg { width:18px; height:18px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
  .share { background:#fff; border-radius:20px; padding:28px; width:min(580px, 94vw); max-height:92vh; overflow:auto; display:grid; grid-template-columns:minmax(0, 1fr); gap:12px; box-shadow:0 20px 50px rgba(15,23,42,.25); }
  .share-h { display:flex; align-items:center; justify-content:space-between; } .share-h h2 { margin:0; font-size:22px; }
  .share p { margin:0; color:var(--muted); font-size:14px; }
  .share-row { display:flex; align-items:center; gap:12px; border:1px solid var(--line); border-radius:12px; padding:12px 14px; }
  .share-row > div { flex:1; display:grid; } .share-row b { font-size:14.5px; } .share-row small { color:var(--muted); font-size:13px; }
  .share-ic { width:36px; height:36px; border-radius:10px; background:#eef4fe; color:var(--accent); display:grid; place-items:center; flex:none; }
  .share-foot { color:var(--muted); font-size:12.5px; }
  .modal form.invite { display:grid; gap:8px; width:auto; background:#f0fdf4; border:1px solid #bbf7d0; border-radius:12px; padding:12px; }
  .invite-h { display:flex; gap:10px; align-items:flex-start; font-size:13px; line-height:1.45; color:#14532d; }
  .invite-h > div { display:grid; } .invite-h b { font-size:16px; } .invite-h small { font-size:13.5px; color:#166534; }
  .invite-h .ok { flex:none; margin:3px 0 0; }
  .invite-row { display:flex; gap:6px; min-width:0; }
  .modal .invite-row input { width:100%; min-width:0; flex:1 1 0; font:14px Geist, sans-serif; padding:8px 10px; border:1px solid #cfe9d6; border-radius:8px; background:#fff; }
  .modal .invite-row input[type=email] { flex-grow:1.5; } .invite-row .btn { flex:none; }
  .modal form.agent { display:grid; gap:8px; width:auto; background:#f5f3ff; border:1px solid #ddd6fe; border-radius:12px; padding:12px; }
  .agent .invite-h { color:#3b0764; } .agent .invite-h small { color:#5b21b6; }
  .agent .bot { flex:none; width:22px; height:22px; color:#6d28d9; margin-top:1px; } .agent .bot svg { width:22px; height:22px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
  .modal .agent .invite-row input { border-color:#ddd6fe; }
  .agent-out { display:grid; gap:6px; } .agent-out small { font-size:12px; color:#5b21b6; line-height:1.45; }
  .agent-url { display:flex; gap:6px; } .modal .agent-url input { flex:1; min-width:0; font:12.5px ui-monospace, monospace; padding:8px 10px; border:1px solid #ddd6fe; border-radius:8px; background:#fff; }
  .agent-out code { font:11.5px ui-monospace, monospace; background:#fff; border:1px solid #ddd6fe; border-radius:6px; padding:1px 5px; word-break:break-all; }
  .agents-rev { border:0; background:transparent; color:#9ca3af; cursor:pointer; width:30px; height:30px; display:grid; place-items:center; border-radius:8px; flex:none; } .agents-rev:hover { background:#fee2e2; color:#b91c1c; }
  .agents-rev svg, .agent .cp svg { width:17px; height:17px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
  .agent .cp { flex:none; width:36px; height:36px; border:1px solid #ddd6fe; background:#fff; color:#6d28d9; border-radius:8px; display:grid; place-items:center; cursor:pointer; transition:background .15s, color .15s; }
  .agent .cp:hover { background:#ede9fe; } .agent .cp.done { background:#dcfce7; border-color:#bbf7d0; color:#15803d; }
  .agent .invitees { border-top-color:#ddd6fe; }
  .agents-cp:hover { background:#ede9fe; color:#6d28d9; } .agents-cp.done { color:#15803d; background:#dcfce7; }
  .invite-msg { font-size:12.5px; color:#15803d; } .invite-msg:empty { display:none; } .invite-msg.err { color:#dc2626; }
  .invitees { display:grid; gap:2px; border-top:1px solid #cfe9d6; padding-top:8px; margin-top:2px; max-height:300px; overflow:auto; }
  .inv { display:flex; align-items:center; gap:12px; padding:7px 4px; border-radius:10px; }
  .inv.new { animation:flash 1.6s ease-out; } @keyframes flash { 0% { background:#bbf7d0; } 100% { background:transparent; } }
  .inv-av { width:44px; height:44px; border-radius:50%; flex:none; display:grid; place-items:center; color:#fff; font:700 14px Geist, sans-serif; box-shadow:0 0 0 1px rgba(15,23,42,.06); }
  .inv-b { flex:1; min-width:0; display:grid; line-height:1.3; } .inv-b b { font-size:15px; color:var(--ink); }
  .inv-b small { font-size:13px; color:var(--muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .pill { flex:none; font-size:11.5px; font-weight:600; border-radius:999px; padding:2px 9px; white-space:nowrap; }
  .pill.invited { background:#eef0f3; color:#4b5563; } .pill.opened { background:#e0edff; color:#1d4ed8; } .pill.wrote { background:#dcfce7; color:#15803d; }
  .exp-wrap { position:relative; display:inline-flex; }
  .exp-menu { left:auto; right:0; width:270px; } .exp-menu a { text-decoration:none; }
  .exp-menu .share-ic { font:800 9.5px Geist, sans-serif; letter-spacing:.02em; }
  .exp-pdf { background:#fee2e2; color:#b91c1c; } .exp-docx { background:#dbeafe; color:#1d4ed8; } .exp-xlsx { background:#dcfce7; color:#15803d; } .exp-csv { background:#f3f4f6; color:#374151; }
  .access h3 { margin:2px 0 8px; font-size:14px; }
  .access-row { display:flex; align-items:center; gap:12px; min-width:0; }
  .access-b { flex:1; min-width:0; display:grid; gap:1px; }
  .access-b { position:relative; }
  .acc-btn { display:inline-flex; align-items:center; gap:4px; font:600 14px Geist, sans-serif; color:var(--ink); border:0; background:transparent; padding:3px 6px; margin-left:-6px; border-radius:7px; cursor:pointer; justify-self:start; text-align:left; line-height:1.3; max-width:100%; } .acc-btn svg { flex:none; align-self:flex-start; margin-top:1px; }
  .acc-btn:hover:not(:disabled) { background:#f1f3f6; } .acc-btn:disabled { cursor:default; } .acc-btn:disabled svg { display:none; }
  .acc-btn svg { width:15px; height:15px; fill:none; stroke:currentColor; stroke-width:2.2; stroke-linecap:round; stroke-linejoin:round; color:var(--muted); }
  .acc-menu { position:absolute; left:-6px; top:calc(100% + 4px); z-index:5; width:min(330px, 76vw); background:#fff; border:1px solid var(--line); border-radius:12px; box-shadow:0 14px 34px rgba(15,23,42,.16); padding:6px; display:grid; gap:2px; }
  .acc-opt { display:flex; align-items:flex-start; gap:10px; text-align:left; border:0; background:transparent; padding:9px 10px; border-radius:9px; cursor:pointer; font:inherit; color:var(--ink); }
  .acc-opt:hover, .acc-opt:focus-visible { background:#f4f6f9; outline:none; }
  .acc-opt .share-ic { width:30px; height:30px; border-radius:8px; } .acc-opt .share-ic svg { width:16px; height:16px; }
  .acc-opt span.t { flex:1; display:grid; gap:1px; } .acc-opt b { font-size:13.5px; } .acc-opt small { color:var(--muted); font-size:12px; line-height:1.35; }
  .acc-opt .chk { width:16px; height:16px; flex:none; margin-top:7px; fill:none; stroke:var(--accent); stroke-width:2.6; stroke-linecap:round; stroke-linejoin:round; visibility:hidden; }
  .acc-opt[aria-selected=true] .chk { visibility:visible; }
  .access-b small { color:var(--muted); font-size:12.5px; }
  .share-ic.lock { background:#eef0f3; color:#4b5563; } .share-ic.warn { background:#fef3c7; color:#b45309; }
  #copyLink { flex:none; } #copyLink:disabled { opacity:.45; cursor:not-allowed; }
  .share-note { display:flex; gap:10px; align-items:flex-start; background:#f0fdf4; border:1px solid #bbf7d0; border-radius:12px; padding:10px 12px; font-size:13px; line-height:1.5; color:#14532d; }
  .share-note .ok { flex:none; margin:2px 0 0; }
  .btn.done { color:#15803d; border-color:#bbf7d0; background:#f0fdf4; }
  .linkpop { position:fixed; z-index:65; display:flex; align-items:center; gap:6px; background:#fff; border:1px solid var(--line); border-radius:12px;
    padding:6px 6px 6px 12px; box-shadow:0 10px 30px rgba(15,23,42,.15); color:var(--muted); }
  .linkpop input { border:0; outline:none; font:14px Geist, sans-serif; width:260px; color:var(--ink); }
  .loading { color:var(--muted); font-size:14px; }
  .toast { position:fixed; left:50%; bottom:28px; transform:translateX(-50%) translateY(20px); background:#1f2328; color:#fff; padding:10px 16px;
    border-radius:999px; font-size:13px; opacity:0; transition:.2s; pointer-events:none; z-index:70; }
  .toast.on { opacity:1; transform:translateX(-50%); }
  .modal { position:fixed; inset:0; background:rgba(15,23,42,.35); display:grid; place-items:center; z-index:80; }
  .modal form { background:#fff; border-radius:16px; padding:26px; width:min(360px, 90vw); display:grid; gap:10px; }
  .modal h2 { margin:0; font-size:20px; } .modal p { margin:0; color:var(--muted); font-size:14px; }
  .profile { justify-items:center; text-align:center; }
  .profile .nm { width:100%; }
  .pick { display:grid; justify-items:center; gap:4px; cursor:pointer; color:var(--accent); font-size:12.5px; font-weight:600; }
  .pick-av { width:72px; height:72px; border-radius:50%; display:grid; place-items:center; color:#fff; font:800 24px Geist, sans-serif;
    box-shadow:0 0 0 3px #fff, 0 0 0 5px var(--line); }
  .modal input { font:16px Geist, sans-serif; padding:10px 12px; border:1px solid var(--line); border-radius:10px; }
  /* Quién escribió */
  .hbtn { display:inline-flex; align-items:center; gap:6px; border:1px solid transparent; background:none; border-radius:8px; padding:6px 10px;
    font:600 13px Geist, sans-serif; color:#4b5563; cursor:pointer; }
  .hbtn:hover { background:#f3f4f6; } .hbtn.on { background:#eef4fe; color:var(--accent); border-color:#d4e3fb; }
  .hbtn svg { width:17px; height:17px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
  .hbtn .hl { stroke:#f59e0b; stroke-width:3; } .hbtn.on .hl { stroke:currentColor; }
  .by { background:color-mix(in srgb, var(--by) 15%, transparent); box-shadow:inset 0 -2px 0 color-mix(in srgb, var(--by) 70%, transparent); border-radius:2px; }
  .legend { display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin:-16px 0 22px; font-size:13px; line-height:1.4; }
  .legend-l { color:var(--muted); margin-right:2px; }
  .who { display:inline-flex; align-items:center; gap:6px; border:1px solid var(--line); background:#fff; border-radius:999px; padding:3px 10px 3px 7px;
    font:500 13px Geist, sans-serif; color:var(--ink); cursor:pointer; }
  .who i { width:10px; height:10px; border-radius:50%; background:var(--by); }
  .who.on { border-color:var(--by); box-shadow:0 0 0 1px var(--by); } .who.dim { opacity:.45; }
  .legend-off { margin-left:auto; display:inline-flex; align-items:center; gap:5px; border:0; background:none; color:var(--muted); font:inherit; font-size:12px; padding:3px 6px; border-radius:6px; cursor:pointer; }
  .legend-off:hover { background:#f2f3f5; color:var(--ink, #222); }
  .legend-off svg { width:12px; height:12px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; }
  .ok { display:inline-grid; place-items:center; width:15px; height:15px; border-radius:50%; background:#16a34a; margin-left:3px; vertical-align:-2px; }
  .ok svg { width:11px; height:11px; fill:none; stroke:#fff; stroke-width:3.2; stroke-linecap:round; stroke-linejoin:round; }
  .whotip { position:fixed; left:0; top:0; z-index:60; display:flex; align-items:center; gap:8px; background:#fff; border:1px solid var(--line);
    border-radius:999px; padding:3px 12px 3px 3px; box-shadow:0 6px 20px rgba(15,23,42,.12); pointer-events:none; }
  .whotip small { color:var(--muted); font-size:12px; }
  /* Historial */
  .history { position:fixed; top:53px; right:0; bottom:0; width:340px; background:#fff; border-left:1px solid var(--line); z-index:35;
    display:flex; flex-direction:column; gap:10px; padding:16px; box-shadow:-12px 0 30px rgba(15,23,42,.06); }
  .history-h { display:flex; align-items:center; justify-content:space-between; font-size:16px; }
  .history .muted, .muted { color:var(--muted); font-size:13px; margin:0; line-height:1.5; }
  .revs { flex:1; overflow:auto; display:grid; align-content:start; gap:2px; margin:0 -8px; }
  .rev { display:flex; align-items:center; gap:10px; text-align:left; border:0; background:none; border-radius:10px; padding:8px; cursor:pointer; font:inherit; }
  .rev:hover { background:#f6f7f9; } .rev.on { background:#eef4fe; }
  .rev-av { width:32px; height:32px; border-radius:50%; flex:none; display:grid; place-items:center; color:#fff; font:700 11px Geist, sans-serif; }
  .rev-b { flex:1; display:grid; min-width:0; } .rev-b b { font-size:14px; font-weight:600; } .rev-b small { color:var(--muted); font-size:12px; line-height:1.4; }
  .rev-s { font-size:12px; white-space:nowrap; } .rev-s i, .key i { font-style:normal; font-weight:600; }
  .add { color:#15803d; } .rm { color:#dc2626; }
  .history #evidence { justify-content:center; }
  .comparebar { position:sticky; top:53px; z-index:25; background:#fffbeb; border-top:1px solid #fde68a; border-bottom:1px solid #fde68a; margin:0 0 30px; }
  .comparebar .wrap { display:flex; align-items:center; gap:10px; padding-top:8px; padding-bottom:8px; font-size:14px; font-weight:600; }
  .comparebar svg { width:18px; height:18px; fill:none; stroke:#b45309; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
  .comparebar .key { display:flex; gap:10px; font-size:12.5px; font-weight:500; }
  .comparebar .key .add { background:#dcfce7; padding:1px 6px; border-radius:4px; } .comparebar .key .rm { text-decoration:line-through; background:#fee2e2; padding:1px 6px; border-radius:4px; }
  body.comparing .toolbar, body.comparing .legend { display:none; }
  .yc-added { background:#dcfce7; box-shadow:inset 0 -2px 0 var(--yc); }
  .yc-removed { margin-right:3px; background:#fee2e2; color:#991b1b; text-decoration:line-through; text-decoration-color:var(--yc); }
  [data-ychange="added"] { background:#f0fdf4; box-shadow:inset 3px 0 0 var(--yc); }
  [data-ychange="removed"] { background:#fef2f2; color:#991b1b; text-decoration:line-through; box-shadow:inset 3px 0 0 var(--yc); }
  @media (max-width:900px) { .hbtn span { display:none; } .history { width:100%; } }
  @media (max-width:640px) { .wrap { padding:0 18px; } #title { font-size:32px; } .here > span, .crumb b { display:none; } }
  /* Con poco ancho, «Aquí ahora» se quita antes que partir renglones: los avatares ya lo dicen. */
  /* La barra nunca parte renglones: todo queda en una línea y sólo el título se encoge (con «…»). Con poco
     ancho se quitan primero las etiquetas de texto; los íconos y avatares se quedan. */
  .bar > * { flex:none; white-space:nowrap; } .bar > .crumb { flex:0 1 auto; min-width:0; } .bar > .grow { flex:1 1 0; }
  .crumb > span:last-child { min-width:0; overflow:hidden; text-overflow:ellipsis; }
  @media (max-width:1100px) { .here > span { display:none; } }
  @media (max-width:900px) { .bar .hbtn > span { display:none; } }
  .agent-note { margin:10px 0 0; font-size:13px; line-height:1.5; color:#4c1d95; background:#fff; border:1px dashed #c4b5fd; border-radius:10px; padding:10px 12px; }
  /* Ortografía: subrayado ondulado (rojo = ortografía, ámbar = gramática y estilo) y su tarjeta. */
  .sp { text-decoration:underline wavy; text-decoration-skip-ink:none; text-underline-offset:3px; text-decoration-thickness:1.5px; cursor:pointer; }
  .sp-err { text-decoration-color:#dc2626; } .sp-style { text-decoration-color:#d97706; }
  .sp-card { position:absolute; z-index:60; max-width:300px; background:#fff; border:1px solid var(--line); border-radius:12px; box-shadow:0 10px 30px rgba(15,23,42,.14); padding:10px 12px; font:13px/1.45 Geist, sans-serif; }
  .sp-card p { margin:0 0 8px; color:#374151; } .sp-opts { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:8px; } .sp-opts small { color:var(--muted); }
  .sp-fix { border:0; background:#eef4ff; color:#1d4ed8; font:600 13px Geist, sans-serif; border-radius:8px; padding:5px 10px; cursor:pointer; } .sp-fix:hover { background:#dbe7ff; }
  .sp-menu { min-width:240px; } .sp-switch { display:flex; align-items:center; gap:8px; font-weight:600; color:#111827; cursor:pointer; }
  .sp-h { margin:10px 0 6px !important; color:var(--muted) !important; font-size:12.5px; } .sp-ignored { display:flex; flex-wrap:wrap; gap:6px; max-height:160px; overflow:auto; }
  .sp-ignored span { display:inline-flex; align-items:center; gap:4px; background:#f3f4f6; border-radius:999px; padding:2px 4px 2px 10px; font-size:12.5px; }
  .sp-ignored button { border:0; background:none; cursor:pointer; color:var(--muted); font-size:15px; line-height:1; width:20px; height:20px; border-radius:50%; } .sp-ignored button:hover { background:#e5e7eb; color:#111827; }
  .sp-ign { border:0; background:none; padding:0; color:var(--muted); font:12.5px Geist, sans-serif; cursor:pointer; } .sp-ign:hover { color:#111827; }
</style>
<link rel="expect" href="#toast" blocking="render">
<script>
if (localStorage.getItem("eb-doc-sharebar") === "off") document.documentElement.classList.add("no-sharebar");
// Coreografía al llegar (View Transitions entre páginas): cuando la carpeta ya se volvió la hoja, el cuerpo
// entra en cascada (sube, aparece y se enfoca) y la barra baja. Sin transición (carga directa), la misma
// cascada más corta. Con «reducir movimiento», nada.
(function () {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) { window.__ffRevealed = Promise.resolve(); return; }
  var ran = false, done;
  // El editor en vivo espera a que acabe la cascada para tomar el lugar de la copia (si no, su texto
  // aparece de golpe a media animación).
  window.__ffRevealed = new Promise(function (r) { done = r; });
  setTimeout(function () { done(); }, 3000);
  setTimeout(function () { var e = document.getElementById("editor"), c = document.getElementById("ssr"); if (e && e.hidden && document.querySelector("#editor .tiptap")) { e.hidden = false; if (c) c.remove(); } }, 8000);
  function cascade(delay) {
    if (ran) return; ran = true;
    var body = document.getElementById("ssr") || document.querySelector("#editor .tiptap");
    var items = [document.getElementById("byline")].filter(Boolean).concat([].slice.call(body ? body.children : [], 0, 14));
    var bar = [].slice.call(document.querySelectorAll("header .bar > *"));
    bar.forEach(function (el, i) { el.animate([{ opacity: 0, transform: "translateY(-10px)" }, { opacity: 1, transform: "none" }], { duration: 420, delay: delay + i * 30, easing: "cubic-bezier(.2,.9,.3,1.1)", fill: "backwards" }); });
    var tb = document.querySelector(".toolbar");
    if (tb) tb.animate([{ opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }], { duration: 380, delay: delay + 80, easing: "ease-out", fill: "backwards" });
    var anims = items.map(function (el, i) {
      return el.animate([{ opacity: 0, transform: "translateY(14px)", filter: "blur(5px)" }, { opacity: 1, transform: "none", filter: "blur(0)" }], { duration: 520, delay: delay + 120 + i * 45, easing: "cubic-bezier(.2,.9,.3,1.04)", fill: "backwards" });
    });
    Promise.all(anims.map(function (a) { return a.finished; })).then(done, done);
  }
  addEventListener("pagereveal", function (e) {
    if (e.viewTransition) e.viewTransition.ready.then(function () { cascade(420); }, function () { cascade(0); });
    else cascade(0);
  });
  // Navegadores sin pagereveal (Safari < 18.2, Firefox): al cargar.
  if (!("onpagereveal" in window)) addEventListener("DOMContentLoaded", function () { cascade(0); });
})();
</script>
</head>
<body>
<header><div class="bar">
  <div class="crumb"><a class="home" href="${signedIn ? "/docs" : "/"}" aria-label="${signedIn ? "Mis documentos" : "FancyFiles"}" title="${signedIn ? "Mis documentos" : "FancyFiles"}">${MARK}<b>FancyFiles</b></a><span>‹</span><span id="crumbTitle">${title || (ssr ? "Sin título" : "")}</span></div>
  <span class="live off" id="live"><i></i><span>conectando…</span></span>
  <div class="grow"></div>
  <div class="here"><span>Aquí ahora:</span><div class="avatars" id="avatars"></div></div>
  <button class="hbtn" id="authorsBtn" title="Quién escribió: colorea el texto según su autor" aria-pressed="false"><svg viewBox="0 0 24 24"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="M14 20h6" class="hl"/></svg><span>Quién escribió</span></button>
  <button class="hbtn" id="spellBtn" title="Ortografía: subraya faltas y sugiere cómo corregirlas" aria-pressed="false" hidden><svg viewBox="0 0 24 24"><path d="M4 15l3.5-9 3.5 9M5.3 12h4.4"/><path d="M13 13.5l2.5 2.5L21 10.5"/></svg><span>Ortografía</span></button>
  <span class="exp-wrap"><button class="hbtn" id="exportBtn" title="Descargar el documento" aria-haspopup="menu" aria-expanded="false"><svg viewBox="0 0 24 24"><path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/></svg><span>Exportar</span></button>
  <div class="acc-menu exp-menu" id="exportMenu" role="menu" hidden>
    <a class="acc-opt" data-format="pdf" role="menuitem"><span class="share-ic exp-pdf">PDF</span><span class="t"><b>PDF</b><small>Para imprimir o firmar</small></span></a>
    <a class="acc-opt" data-format="docx" role="menuitem"><span class="share-ic exp-docx">W</span><span class="t"><b>Word (.docx)</b><small>Para seguir editando en Word</small></span></a>
    <a class="acc-opt" data-format="xlsx" role="menuitem"><span class="share-ic exp-xlsx">X</span><span class="t"><b>Excel (.xlsx)</b><small>Una hoja por cada tabla</small></span></a>
    <a class="acc-opt" data-format="csv" role="menuitem"><span class="share-ic exp-csv">CSV</span><span class="t"><b>CSV</b><small>Las tablas en texto separado por comas</small></span></a>
  </div></span>
  <button class="hbtn" id="historyBtn" title="Historial de cambios" hidden><svg viewBox="0 0 24 24"><path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5"/><path d="M3.5 4v4.5H8M12 7.5V12l3 2"/></svg><span>Historial</span></button>
  <span class="ro" id="ro"${edit ? " hidden" : ""}><svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>Sólo lectura</span>
  <button class="btn primary" id="share"${edit ? "" : " hidden"}><svg viewBox="0 0 24 24"><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4"/></svg>Compartir</button>
</div></header>
<main><div class="sheet" id="sheet">
  <div class="wrap" style="padding-top:34px">
    <div class="sharebar" id="sharebar"${edit ? "" : " hidden"}><span class="new">NUEVO</span><svg class="ico" viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.2"/><circle cx="17" cy="9" r="2.6"/><path d="M3 19c.6-3.2 3-5 6-5s5.4 1.8 6 5M15 14.2c2.6-.3 5 1.2 5.8 4.3"/></svg><span class="grow">Invita a quien vaya a escribir: cada quien entra con su nombre y en tiempo real.</span><button class="btn" id="copy"><svg viewBox="0 0 24 24"><path d="M4 6h16v12H4z"/><path d="M4 7l8 6 8-6"/></svg>Invitar</button><button class="icon" id="sharebarClose" title="No volver a mostrar"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
    <h1 id="title">${title}</h1>
    <div id="byline"></div>
  </div>
  <div class="toolbar"${edit ? "" : " hidden"}><div class="wrap" id="toolbar"></div></div>
  <div class="wrap"><div class="legend" id="legend" hidden></div></div>
  <div class="comparebar" id="compareBar" hidden><div class="wrap"><svg viewBox="0 0 24 24"><path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5"/><path d="M3.5 4v4.5H8M12 7.5V12l3 2"/></svg><span id="compareText"></span><span class="key"><i class="add">agregado</i><i class="rm">borrado</i></span><span class="grow"></span><button class="btn" id="compareExit">Volver al documento</button></div></div>
  <div class="wrap">
    <div class="loading" id="loading"${ssr ? " hidden" : ""}>Cargando…</div>
    ${ssr ? `<div class="tiptap ssr" id="ssr" aria-hidden="true">${ssr.html}</div>` : ""}
    <div id="editor"${ssr ? " hidden" : ""}></div>
  </div>
  <div class="tablebar" id="tablebar" hidden>
    <div class="grp"><button data-act="row-">−</button><span data-rows></span><button data-act="row+">+</button></div>
    <div class="grp"><button data-act="col-">−</button><span data-cols></span><button data-act="col+">+</button></div>
    <div class="grp"><button data-act="del" title="Borrar tabla"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg></button></div>
  </div>
</div></main>
<div class="card-shade" id="cardShade" hidden></div><div class="card" id="card" role="dialog" hidden></div>
<div class="whotip" id="whotip" hidden></div>
<aside class="history" id="history" hidden>
  <div class="history-h"><b>Historial</b><button class="icon" id="historyClose" title="Cerrar"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
  <p class="muted">Cada cambio queda con quién lo hizo y a qué hora, sellado por el servidor. Clic en uno para ver qué cambió.</p>
  <div class="revs" id="revs"></div>
  <button class="btn" id="evidence"><svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>Descargar evidencia</button>
</aside>
<div class="modal" id="shareModal" hidden><div class="share">
  <div class="share-h"><h2>Compartir documento</h2><button class="icon" id="shareClose" title="Cerrar"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
  <form class="invite" id="inviteForm">
    <div class="invite-h"><span class="ok"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span><div><b>Invitar personas</b><small>Le llega una liga sólo suya: todo lo que escriba queda a su nombre, <b>verificado</b>. Ideal para contratos.</small></div></div>
    <div class="invite-row"><input id="inviteName" placeholder="Nombre" maxlength="80"><input id="inviteEmail" type="email" placeholder="correo@ejemplo.com" required><button class="btn primary" id="inviteBtn"><svg viewBox="0 0 24 24"><path d="M4 6h16v12H4z"/><path d="M4 7l8 6 8-6"/></svg>Invitar</button></div>
    <small class="invite-msg" id="inviteMsg"></small>
    <div class="invitees" id="invitees" hidden></div>
  </form>
  <form class="agent" id="agentForm" hidden>
    <div class="invite-h"><span class="bot"><svg viewBox="0 0 24 24"><rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01"/></svg></span><div><b>Conectar un agente</b><small>Una liga MCP sólo para este documento: el agente lee y escribe aquí con su nombre, en vivo. Pégala en Claude, Cursor o tu agente.</small></div></div>
    <div class="invite-row"><input id="agentName" placeholder="Nombre del agente (p. ej. Claude)" maxlength="60"><button class="btn primary" id="agentBtn">Crear liga</button></div>
    <div class="agent-out" id="agentOut" hidden>
      <div class="agent-url"><input id="agentUrl" readonly><button type="button" class="icon cp" id="agentCopy" title="Copiar liga"><svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/></svg></button></div>
      <small>Pégala en tu agente como conector MCP (en Claude: Ajustes → Conectores → Agregar conector personalizado).</small>
    </div>
    <div class="invitees" id="agents" hidden></div>
  </form>
  <div class="access">
    <h3>Acceso general</h3>
    <div class="access-row">
      <span class="share-ic" id="accessIc"></span>
      <div class="access-b">
        <button type="button" class="acc-btn" id="accessBtn" aria-haspopup="listbox" aria-expanded="false"><span id="accessLabel"></span><svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg></button>
        <div class="acc-menu" id="accessMenu" role="listbox" hidden></div>
        <small id="accessHint"></small>
      </div>
      <button class="btn" id="copyLink"><svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>Copiar liga</button>
    </div>
  </div>
</div></div>
<div class="linkpop" id="linkpop" hidden><span><svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg></span><input id="linkInput" placeholder="Pega o escribe una URL" spellcheck="false"><button class="btn primary" id="linkOk">Aplicar</button><button class="icon" id="linkDel" title="Quitar liga"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
<div class="toast" id="toast"></div>
<script type="module" src="/assets/client.js?v=${assetVersion}" data-doc="${id}" onerror="var l=document.querySelector('#live span');if(l)l.textContent='No cargó · recarga'"></script>
</body>
</html>`;
}
