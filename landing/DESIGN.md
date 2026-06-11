# Design

Visual system for the Odin landing page. Design name: **Forensic Lens** —
a precision optical instrument that sees through synthetic media. The page
performs the product's core act: distortion resolving into a clear verdict.

## Theme

Dark, obsidian-based, optical. Not cyberpunk, not retro, not gradient-mesh SaaS.
The reference points are a high-end camera / optical bench and a calm security
lab, crossed with editorial restraint. Light is treated as a coherent
instrument (thin lines, lens bloom, chromatic split that *resolves*), never as
diffuse neon glow. One heavy WebGL moment; quiet around it.

Color strategy: **Committed dark** — obsidian carries the surface, a single
luminous aqua (`#3DF7FF`) carries the brand as optical light, the verdict
semantics (green / red / amber) appear only where the product would actually
return them. A luminous "pearl" light surface is used for one or two mid-page
sections so the page breathes and the spectral reads as a jewel, not wallpaper.

## Color

OKLCH throughout. Tokens live in `src/styles/tokens.css`.

### Aqua — the brand's optical light
- `--aqua` `oklch(0.86 0.15 195)` — the `#3DF7FF` anchor. Scan light, accents,
  focus.
- `--aqua-bright` `oklch(0.92 0.13 195)` — bloom highlights.
- `--accent-on-light` `oklch(0.6 0.13 210)` — darkened aqua for AA text/edges on
  pearl.

### Spectral ramp (used sparingly, as refracted light, never as a wash)
aqua → mint `oklch(0.88 0.13 168)` → periwinkle `oklch(0.74 0.15 255)` →
violet `oklch(0.68 0.19 295)` → magenta `oklch(0.72 0.2 340)`. Reserved for the
chromatic-aberration split and lens dispersion. The page is overwhelmingly
aqua-on-obsidian; the full ramp only appears in the "unresolved" instant.

### Obsidian base (cool ink, reads as a dark instrument)
`--ink-900 0.16` · `--ink-850 0.19` · `--ink-800 0.22` · `--ink-700 0.29`, all
at hue 264, low chroma. Glass: `--ink-glass oklch(0.22 0.03 264 / 0.5)`. Never
pure `#000`.

### Pearl (legible light surface)
`--pearl-50 0.985` → `--pearl-300 0.88`, hue ~220, near-zero chroma.

### Verdict semantics (carried from the extension theme)
- Real / green `--verdict-real oklch(0.78 0.19 155)`
- Deepfake / red `--verdict-fake oklch(0.72 0.24 15)`
- Not Sure / amber `--verdict-unsure oklch(0.82 0.17 85)`
- Plus `-soft` 16%-alpha fills for backgrounds.

### Ink on each surface (contrast-checked)
On dark: `--on-dark 0.96` (AAA), `--on-dark-muted 0.78` (AA body),
`--on-dark-subtle 0.62` (large/labels only). On light: `--on-light 0.24`,
`--on-light-muted 0.44`, `--on-light-subtle 0.56`.

## Typography

Three families, each earning its axis of contrast. None on the impeccable
reflex-reject list.

- **Display — Clash Display** (Fontshare), weights 400–700. Big, confident,
  slightly mechanical. Headlines, the verdict words, hero. Letter-spacing
  `-0.025em` on headings; floor respected (never tighter than -0.04em).
- **Body — General Sans** (Fontshare), 400–600. Clean humanist sans for prose.
  Body cap 65–75ch.
- **Mono — Geist Mono**, 400–500. Telemetry, frame counters, verdict
  confidence, metadata labels. The "instrument readout" voice.

Fluid modular scale, ratio ~1.28, `clamp()`. Display max ≈ 5.5rem (≤6rem
ceiling honored). Steps `--step--1` … `--step-5` in tokens. `text-wrap: balance`
on h1–h3, `pretty` on prose.

The named brand element is a single mono kicker with a glowing aqua dot
(`.kicker`) — used deliberately and sparingly, **not** as an eyebrow above every
section.

## Layout

- Shell: `min(100% - 2*gutter, 1240px)`, fluid gutter `clamp(1.25rem, …,
  2.5rem)`, fluid `--section-y clamp(5rem, …, 9rem)`.
- Asymmetric where it earns emphasis (hero copy vs. scan viewport). Flex for 1D,
  grid for 2D; `repeat(auto-fit, minmax(...))` for breakpoint-free card rows.
- Cards used only where they are the right affordance; no identical-card grids,
  no nested cards. Feature surface uses a varied, intentional composition.
- Radii: `--r-sm 10` · `--r-md 16` · `--r-lg 24` · `--r-xl 34` · `--r-full`.
- Semantic z-scale: bg → base → nav → overlay → cursor → preloader.

## Components

- **Optical-Field background** (R3F shader): obsidian + thin drifting aqua
  interference/contour lines + lens vignette + film grain, gently lensed toward
  the cursor. CSS fallback paints first; reduced motion = one static frame.
- **Scan Viewport**: the product demo. An abstract subject (no real likeness)
  under chromatic-aberration + displacement that **resolves** to sharp as a scan
  line sweeps and a verdict chip springs in. Seekbar with verdict markers,
  mono telemetry. Doubles as the interactive "scan it yourself" surface.
- **Verdict chip**: color + icon (✓ ✕ ?) + word + mono confidence. The atomic
  unit of trust.
- **Magnetic button** (`.btn`): primary = aqua fill with `--accent-ink` text;
  ghost = hairline. Pointer-magnetic, static under reduced motion.
- **Custom cursor**: a focusing reticle that tightens near interactive
  elements; hidden on coarse pointers.
- **Preloader**: wordmark resolves chromatic→sharp, verdict tick, curtain lift.

## Motion

- Easing: `--ease-out-expo cubic-bezier(0.16,1,0.3,1)` and
  `--ease-out-quart`. No bounce, no elastic.
- The **resolve**: chromatic RGB-split + noise displacement driven by a single
  `resolve` value 1→0 (glitched→clear). Recurs in the preloader, hero headline,
  scan viewport, and section reveals — the page's signature.
- Lenis smooth scroll driven by the GSAP ticker; GSAP ScrollTrigger for
  scroll-linked choreography; Framer Motion for component reveals and springs.
- Stagger lists; vary reveals to fit content (avoid the uniform fade reflex).
- Every motion has a `prefers-reduced-motion` static alternative; content is
  visible by default and never gated behind a class-triggered transition.

## Sound (opt-in)

Web Audio, **off by default**, behind a visible toggle. Subtle, tuned sonic
feedback on the verdict resolve and a few key interactions. Never autoplay;
requires a user gesture.

## Imagery

The "imagery" is generative: the WebGL optical field and the canvas/SVG Scan
Viewport are the hero visuals (valid imagery per the brand register). No stock
photos of real people — showing a real face being "deepfaked" would be both
ethically wrong and off-brand. Subjects are abstract and procedurally drawn.
