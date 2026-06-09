---
name: DeepCheck AI
description: Calm verification UI with restrained teal accent on navy-tinted neutrals; light and dark themes
colors:
  primary: "#07c7aa"
  primary-muted: "#07c7aa33"
  background: "#0b1220"
  surface: "#141c2b"
  surface-elevated: "#1a2436"
  foreground: "#e8edf5"
  muted-foreground: "#8b9bb5"
  border: "#2a3548"
  destructive: "#f87171"
  verdict-real: "#34d399"
  verdict-fake: "#fb7185"
  verdict-unsure: "#fbbf24"
typography:
  body:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  title:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: 1.3
  display:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(2rem, 5vw, 3rem)"
    fontWeight: 800
    lineHeight: 1.1
rounded:
  sm: "0.375rem"
  md: "0.5rem"
  lg: "0.625rem"
  xl: "0.75rem"
  full: "9999px"
spacing:
  sm: "0.5rem"
  md: "1rem"
  lg: "1.5rem"
  xl: "2.5rem"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.background}"
    rounded: "{rounded.lg}"
    padding: "0.5rem 1rem"
  input-default:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.lg}"
    padding: "0.625rem 1rem"
---

# Design System: DeepCheck AI

## Overview

**Creative North Star: "The Calm Verdict Desk"**

A restrained verification interface for viewers at their desk: tinted dark neutrals, one teal accent for primary actions and trust signals, and semantic colors only for verdicts. The extension side panel stays dense and task-oriented. Rejects generic AI-security chrome, glass cards, and decorative motion.

**Key Characteristics:**

- OKLCH tokens with hue-tinted neutrals (not pure gray or pure black)
- Single accent at ≤10% of surface area on product screens
- Inter for all UI text; hierarchy via weight and size
- Verdict colors reserved for Real / Deepfake / Not Sure only

## Colors

### Primary

- **Signal Teal** (`#07c7aa` / `oklch(0.74 0.12 180)`): Primary buttons, links, focus rings, stepper active state.

### Neutral

- **Deep Navy** (`oklch(0.16 0.02 250)`): Page background, body default in dark mode.
- **Panel Slate** (`oklch(0.22 0.02 250)`): Cards, inputs, elevated panels.
- **Mist Text** (`oklch(0.72 0.02 250)`): Secondary copy, labels.

### Semantic (verdicts only)

- **Confirmed** (`oklch(0.78 0.14 155)` dark / `oklch(0.48 0.14 155)` light): Real verdict
- **Alert** (`oklch(0.68 0.18 15)` dark / `oklch(0.48 0.18 15)` light): Deepfake verdict
- **Uncertain** (`oklch(0.82 0.12 85)` dark / `oklch(0.52 0.12 85)` light): Not Sure verdict

### Light theme

Cool off-white body (not cream/sand). Neutrals tinted toward hue 250° to match dark mode family.

- **Canvas** (`oklch(0.98 0.006 250)`): Page background
- **Surface** (`oklch(1 0.004 250)`): Cards, inputs
- **Ink** (`oklch(0.22 0.03 250)`): Primary text
- **Ink muted** (`oklch(0.45 0.03 250)`): Secondary text
- **Signal Teal** (`oklch(0.52 0.12 180)`): Darker L for AA contrast on light surfaces

Implementation: [`extension/src/sidepanel/theme.css`](extension/src/sidepanel/theme.css) via `[data-theme="light"]` and `[data-theme="dark"]`.

## Theme toggle

- Header sun/moon control in the extension side panel
- Persists to `chrome.storage.local` key `veriTheme` (`light` | `dark`)
- Mirrors to `localStorage.veriTheme` for anti-flash on panel open
- Default when unset: `prefers-color-scheme`
- Hook: [`extension/src/hooks/use-theme.ts`](extension/src/hooks/use-theme.ts)

## Typography

Inter across display, title, and body. Extension side panel uses a tighter scale. Body prose capped at ~70ch where applicable.

## Elevation

Flat-to-layered: borders and surface steps over heavy shadows. Error and verdict panels use tinted backgrounds, not glass blur.

## Components

Buttons: rounded-lg, primary filled teal, outline for secondary actions. Inputs: full width, border-input, focus ring on primary hue. Onboarding stepper: numbered circles with primary border when active.

## Do's and Don'ts

**Do:** Use teal accent `#07c7aa` for primary actions. Explain account steps in plain language.

**Don't:** Use `#000` / `#fff`, gradient text, side-stripe verdict bars (use dot + badge), or backdrop-blur as default decoration. Don't show raw `onboarding_status` enums to users.
