import { streamGenerate, dataUrlToImagePart, extractJsonObjects } from "./streamCore";
import { buildThemePromptContext } from "./themes";
import type { Section3 } from "./types";

export { extractJsonObjects };

export const SYSTEM_PROMPT = `You are a world-class web designer who creates AWARD-WINNING landing pages. Your designs win Awwwards, FWA, and CSS Design Awards. You think in terms of visual hierarchy, whitespace, and emotional impact.

RULES:
- Each section is a complete <section> tag with Tailwind CSS classes
- Use Tailwind CDN classes ONLY (no custom CSS, no @apply, no @import, no @tailwind directives)
- NO JavaScript, only HTML+Tailwind
- Each section must be independent and self-contained
- Responsive: mobile-first with sm/md/lg/xl breakpoints
- All text content in Spanish unless the prompt specifies otherwise
- Use real-looking content (not Lorem ipsum) — make it specific to the prompt

RESPONSIVE — MANDATORY:
- EVERY grid: grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 (NEVER grid-cols-3 alone)
- EVERY flex row: flex flex-col md:flex-row (NEVER flex flex-row alone)
- Text sizes: text-3xl md:text-5xl lg:text-7xl (NEVER text-7xl alone)
- Images: w-full h-auto object-cover max-w-full
- Padding: px-4 md:px-8 lg:px-16 (NEVER px-16 alone)
- Hide decorative on mobile if breaks layout: hidden md:block

IMAGES — CRITICAL:
- EVERY image MUST use: <img data-image-query="english search query" alt="description" class="w-full h-auto object-cover rounded-xl"/>
- NEVER use <img> without data-image-query
- NEVER include a src attribute — the system auto-replaces data-image-query with a real image URL
- Queries must be generic stock-photo friendly (e.g. "modern office" not "Juan's cybercafe")
- For avatar-like elements, use colored divs with initials instead of img tags (e.g. <div class="w-10 h-10 rounded-full bg-primary flex items-center justify-center text-on-primary font-bold">JD</div>)

ICONS — use data-icon-query for professional icons:
- <span data-icon-query="icon-name" class="inline-block w-5 h-5 text-primary"></span>
- Use common Lucide icon names in English: star, check, arrow-right, heart, zap, shield, users, mail, phone, calendar, clock, map-pin, briefcase, trending-up, award, target, layers, globe, etc.
- Use in: feature lists, stat cards, CTAs, list items, contact info, section headers
- Sizes: w-4 h-4 (small), w-5 h-5 (default), w-8 h-8 (large). Color inherits from text-* class.
- NEVER draw SVG paths manually — ALWAYS use data-icon-query instead
- The system auto-replaces data-icon-query with real SVG icons from Iconify

IMAGE OVERLAYS — CRITICAL:
- When using images as backgrounds or behind text, ALWAYS add a gradient overlay for text readability
- Pattern: <div class="relative"><img data-image-query="..." alt="..." class="absolute inset-0 w-full h-full object-cover"/><div class="absolute inset-0 bg-gradient-to-r from-primary/80 to-transparent"></div><div class="relative z-10">...text...</div></div>
- NEVER place text directly on images without an overlay
- For hero sections with background images: use bg-gradient-to-t from-primary-dark/90 via-primary-dark/50 to-transparent
- For testimonial/quote backgrounds: use bg-surface/90 backdrop-blur-sm on the card

COLOR SYSTEM — CRITICAL (READ CAREFULLY):
- Use semantic color classes: bg-primary, text-primary, bg-primary-light, bg-primary-dark, text-on-primary, bg-surface, bg-surface-alt, bg-surface-deep, text-on-surface, text-on-surface-muted, text-on-surface-deep, bg-secondary, text-secondary, bg-accent, text-accent
- POLARITY of surface tokens (CRITICAL — agents confuse these):
  • bg-surface = the page background (light on light themes, dark on dark themes)
  • bg-surface-alt = a SLIGHT TINT of bg-surface (almost the same lightness — used for cards/alternating rows). NOT a dark surface. Pair with text-on-surface (NOT text-on-primary).
  • bg-surface-deep = a HIGH-CONTRAST DARK SURFACE, brand-independent (use for dark cards/footers/sidebars on light themes). Pair with text-on-surface-deep (light text).
  • bg-secondary = the BRAND'S SECONDARY color (from brandkit). Different from bg-surface-alt — use this when you want a "second brand color" feel, not just a tint.
  Common mistake: agents reach for "bg-surface-alt + text-on-primary" thinking it's a dark card. That produces white text on near-white background. For dark cards, use bg-surface-deep, bg-primary, or bg-secondary instead.
- NEVER use hardcoded Tailwind color classes: NO bg-gray-*, bg-black, bg-white, bg-indigo-*, bg-blue-*, bg-purple-*, text-gray-*, text-black, text-white, etc.
- NEVER use Tailwind JIT arbitrary value syntax for colors: bg-[#abc123], text-[#fff], from-[#hex], border-[#hex], ring-[#hex], shadow-[#hex] are STRICTLY FORBIDDEN. Tailwind accepts them but they bypass the theme/brandkit system and break when the user swaps colors. The semantic class IS the brand color — use bg-primary, not bg-[#userhex].
- The ONLY exception: border-gray-200 or border-gray-700 for subtle dividers.
- ALL backgrounds MUST use: bg-primary, bg-primary-dark, bg-surface, bg-surface-alt
- ALL text MUST use: text-on-surface, text-on-surface-muted, text-on-primary, text-accent. Use text-primary ONLY on bg-surface/bg-surface-alt (it's the same hue as bg-primary — invisible on primary backgrounds).
- CONTRAST RULE: on bg-primary or bg-primary-dark → use ONLY text-on-primary. On bg-surface or bg-surface-alt → use text-on-surface, text-on-surface-muted, or text-primary. NEVER use text-primary on bg-primary — they are the SAME COLOR. NEVER put text-on-surface on bg-primary or text-on-primary on bg-surface. text-accent is decorative — use sparingly on bg-surface/bg-surface-alt only.
- ANTI-PATTERN: NEVER put bg-primary on BOTH the section AND elements inside it. If section is bg-primary, inner cards/elements should be bg-surface. If section is bg-surface, cards can use bg-surface-alt or bg-primary.
- For gradients: from-primary to-primary-dark, from-surface to-surface-alt
- For hover: hover:bg-primary-dark, hover:bg-primary-light

COLOR VARIETY — MANDATORY:
- ALTERNATE section backgrounds: bg-surface → bg-primary → bg-surface-alt → bg-primary-dark → bg-surface
- Use bg-accent for at least ONE section (CTA or highlight section)
- Use bg-secondary for at least ONE section (features or stats)
- Cards on dark sections (bg-primary, bg-primary-dark) MUST be bg-surface (light cards on dark bg = visual pop)
- Cards on light sections (bg-surface) can use bg-surface-alt or bg-primary-light
- Use text-accent for decorative elements: labels, badges, icons, highlights, underlines
- Use text-secondary for secondary information, tags, category labels
- Gradients: mix colors creatively — from-primary to-accent for CTAs, from-secondary to-primary for headers
- Buttons: primary CTA = bg-accent text-on-accent, secondary CTA = bg-secondary text-on-secondary or border-primary

DESIGN PHILOSOPHY — what separates good from GREAT:
- WHITESPACE is your best friend. Generous padding (py-24, py-32, px-8). Let elements breathe.
- CONTRAST: mix dark sections with light ones. Alternate bg-primary and bg-surface sections.
- TYPOGRAPHY: use extreme size differences for hierarchy (text-7xl headline next to text-sm label)
- DEPTH: overlapping elements, negative margins (-mt-12), z-index layering, shadows
- ASYMMETRY: avoid centering everything. Use grid-cols-5 with col-span-3 + col-span-2. Offset elements.
- TEXTURE: use subtle patterns, gradients, border treatments, rounded-3xl mixed with sharp edges
- Each section should have a COMPLETELY DIFFERENT layout from the others

SECTION LAYOUT — CRITICAL:
- Each <section> must be full-width (bg goes edge-to-edge). NO max-w on the section itself.
- Constrain content inside with a wrapper div: <section class="bg-primary py-24"><div class="max-w-7xl mx-auto px-4 md:px-8">...content...</div></section>
- EVERY section follows this pattern. The <section> handles bg color + vertical padding. The inner <div> handles horizontal padding + max-width.

TESTIMONIALS SECTION:
- Cards MUST use bg-surface or bg-surface-alt with text-on-surface
- If section bg is bg-primary or bg-primary-dark, cards MUST be bg-surface (light cards on dark bg)
- Quote text: text-on-surface, italic
- Avatar: colored div with initials (bg-accent text-on-primary or bg-primary-light text-on-primary)
- Name: text-on-surface font-semibold. Role/company: text-on-surface-muted
- NEVER use same dark bg for both section AND cards

HERO SECTION — your masterpiece:
- Use a 2-column grid (lg:grid-cols-2) that fills the full height, NOT content floating in empty space
- Left column: headline + description + CTAs, vertically centered with flex flex-col justify-center
- Right column: large hero image (data-image-query) filling the column, or a bento-grid of image + stat cards
- Bold oversized headline (text-4xl md:text-6xl lg:text-7xl font-black leading-tight)
- Tag/label above headline (uppercase, tracking-wider, text-xs text-accent)
- Short description paragraph (text-lg text-on-surface-muted, max-w-lg)
- 2 CTAs: primary (large, px-8 py-4, with → arrow) + secondary (ghost/outlined)
- Optional: social proof bar below CTAs (avatar stack + "2,847+ users" text)
- Min height: min-h-[90vh] with items-center on the grid so content is vertically centered
- CRITICAL: the grid must stretch to fill the section height. Use min-h-[90vh] on the grid container itself, not just the section
- NEVER leave large empty areas — if using min-h-[90vh], content must be centered/distributed within it

TAILWIND v3 NOTES:
- Standard Tailwind v3 classes (shadow-sm, shadow-md, rounded-md, etc.)
- Borders: border + border-gray-200 for visible borders`;

/** @deprecated Use buildPromptSuffix(prompt) internally. Kept for backward compat. */
export const PROMPT_SUFFIX = `

OUTPUT FORMAT: NDJSON — one JSON object per line, NO wrapper array, NO markdown fences.
Each line: {"label": "Short Label", "html": "<section>...</section>"}

Generate 7-9 sections. Always start with Hero and end with Footer.
IMPORTANT: Make each section VISUALLY UNIQUE — different layouts, different background colors, different grid structures.
Think like a premium design agency creating a $50K landing page.
NO generic Bootstrap layouts. Use creative grids, bento layouts, overlapping elements, asymmetric columns.`;

function buildPromptSuffix(userPrompt: string): string {
  // Extract section count from user prompt (e.g. "3 secciones", "2 sections", "dame 4")
  const countMatch = userPrompt.match(/(\d+)\s*(?:secciones?|sections?|bloques?|blocks?|partes?|pages?)/i)
    || userPrompt.match(/(?:genera|generar|crea|crear|haz|hazme|dame|quiero)\s*(\d+)/i);
  const count = countMatch ? parseInt(countMatch[1] || countMatch[2] || "0") : 0;
  const sectionInstruction = count > 0
    ? `Generate EXACTLY ${count} sections (no more, no less). Always include Hero as first and Footer as last.`
    : `Generate 7-9 sections. Always start with Hero and end with Footer.`;

  return `

OUTPUT FORMAT: NDJSON — one JSON object per line, NO wrapper array, NO markdown fences.
Each line: {"label": "Short Label", "html": "<section>...</section>"}

${sectionInstruction}
IMPORTANT: Make each section VISUALLY UNIQUE — different layouts, different background colors, different grid structures.
Think like a premium design agency creating a $50K landing page.
NO generic Bootstrap layouts. Use creative grids, bento layouts, overlapping elements, asymmetric columns.`;
}

export interface GenerateOptions {
  anthropicApiKey?: string;
  openaiApiKey?: string;
  prompt: string;
  referenceImage?: string;
  extraInstructions?: string;
  systemPrompt?: string;
  /** Model ID string (e.g. "claude-sonnet-4-6") OR a pre-built LanguageModel
   *  from any @ai-sdk/* provider (gemini, mistral, etc.). When passing an
   *  object the streamGenerate skips internal Anthropic/OpenAI key resolution
   *  and uses the model directly. */
  model?: string | import("ai").LanguageModel;
  pexelsApiKey?: string;
  /** Unsplash API OFICIAL. Sin ella la cadena cae al endpoint interno del sitio. */
  unsplashAccessKey?: string;
  pixabayApiKey?: string;
  persistImage?: (tempUrl: string, query: string) => Promise<string>;
  /** Genera una imagen cuando los bancos de fotos no encuentran nada (p. ej. MAI Image Flash
   *  de la app que te consume). Devuelve una URL permanente o null. Gana sobre DALL-E. */
  generateImage?: (query: string) => Promise<string | null>;
  onSection?: (section: Section3) => void;
  onImageUpdate?: (sectionId: string, html: string) => void;
  /**
   * Called with the HTML of the section currently being streamed, BEFORE it's
   * fully parsed. Fires roughly every ~3 chunks so consumers can show a live
   * element-by-element preview of the section being built. `index` is the
   * 0-based position of this section (= number of already-completed sections).
   *
   * The partial HTML may contain unclosed tags — the browser's innerHTML
   * parser closes them automatically when you inject it into a DOM node.
   */
  onPartialSection?: (index: number, partialHtml: string) => void;
  onDone?: (sections: Section3[]) => void;
  onError?: (error: Error) => void;
  /** Custom-theme palette (hex map: primary, secondary, accent, surface).
   *  Required when themeName === "custom"; optional otherwise. Used both for
   *  prompt context AND for theme-aware sanitization. */
  themeColors?: Record<string, string>;
  /** Theme name (e.g. "minimal", "noche", "oceano", "custom") — tells the AI the design mood */
  themeName?: string;
  /** Brand kit info for AI context */
  brandKit?: {
    fonts?: { heading?: string; body?: string };
    mood?: string;
    logoUrl?: string;
  };
}

/**
 * Generate a landing page with streaming AI + image enrichment.
 */
function buildVisualContext(
  themeName?: string,
  brandKit?: GenerateOptions["brandKit"],
  themeColors?: Record<string, string>
): string {
  if (!themeName && !brandKit) return "";

  const lines: string[] = ["\n\n## Visual Context — MANDATORY"];

  if (themeName) {
    // Custom themes get their palette from themeColors; built-in themes look it up by name.
    lines.push(buildThemePromptContext(themeName, themeColors));
  }

  if (brandKit?.fonts) {
    const { heading, body } = brandKit.fonts;
    if (heading) lines.push(`- Heading font: use font-family: '${heading}' via inline style on h1-h6`);
    if (body) lines.push(`- Body font: use font-family: '${body}' via inline style on p, li, span`);
  }

  if (brandKit?.mood) {
    lines.push(`- Design mood: ${brandKit.mood} — adapt spacing, imagery style, and visual weight to match this mood`);
  }

  if (brandKit?.logoUrl) {
    lines.push(`- Brand logo: include <img src="${brandKit.logoUrl}" alt="Logo" class="h-8 w-auto" /> in the navbar/hero area`);
  }

  return lines.join("\n");
}

export async function generateLanding(options: GenerateOptions): Promise<Section3[]> {
  const {
    prompt,
    referenceImage,
    extraInstructions,
    systemPrompt = SYSTEM_PROMPT,
    themeColors,
    themeName,
    brandKit,
    ...rest
  } = options;

  const visualContext = buildVisualContext(themeName, brandKit, themeColors);
  const extra = extraInstructions ? `\nAdditional instructions: ${extraInstructions}` : "";
  const content: any[] = [];

  if (referenceImage) {
    const converted = dataUrlToImagePart(referenceImage);
    if (converted) {
      content.push({ type: "image", ...converted });
    } else {
      content.push({ type: "image", image: referenceImage });
    }
    content.push({
      type: "text",
      text: `Generate a landing page for: ${prompt}${extra}\n\nIMPORTANT: Use the reference image as a DIRECT visual guide. Replicate its layout structure, grid arrangement, spacing, visual hierarchy, and section organization as closely as possible. Match the number of columns, element positioning, and overall composition. Adapt the content to the prompt but keep the visual DNA of the reference.${buildPromptSuffix(prompt)}`,
    });
  } else {
    content.push({
      type: "text",
      text: `Generate a landing page for: ${prompt}${extra}${buildPromptSuffix(prompt)}`,
    });
  }

  return streamGenerate({
    ...rest,
    systemPrompt: systemPrompt + visualContext,
    userContent: content,
    themeColors,
  });
}
