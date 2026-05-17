# Product

## Register

product

## Users

- **Extension installers:** YouTube viewers who installed the Chrome extension and need a short account setup before their first in-player check.
- **Homepage scanners:** Skeptical viewers who paste a link on the marketing site to try analysis without installing anything yet.

Both use the product at a desk under normal indoor light. They are not security engineers; they want a fast, understandable verdict or a clear path to activation.

## Product Purpose

DeepCheck AI helps people decide whether to trust a YouTube video before they share or act on it. The homepage demonstrates value with a link scan; onboarding unlocks the extension workflow with auth, optional phone verification, and a trial subscription. Success is the user's first confident extension check after onboarding completes.

## Brand Personality

**Clear, grounded, vigilant.** The tone is direct and calm, not alarmist or hype-driven. It should feel like a careful tool, not a generic "AI security" dashboard.

## Anti-references

- Generic dark-mode SaaS with teal accent and glowing gradients ("AI security" template)
- Identical icon + heading + text card grids repeated four times
- Decorative glassmorphism and backdrop blur on every panel
- Raw database enums shown to users (`card_required`, `trialing`)
- Patronizing onboarding tours that block the product

## Design Principles

1. **Time to value:** Onboarding exists to reach the first real check, not to teach every feature.
2. **Show the verdict:** Use plain language for outcomes (Real, Deepfake, Not Sure) and next steps.
3. **Earned familiarity:** Product surfaces follow expected patterns (forms, steppers, primary actions).
4. **Honest uncertainty:** When the system cannot decide, say so clearly without false confidence.
5. **One visual system:** Landing and onboarding share tokens; marketing can be slightly more atmospheric, onboarding stays task-focused.

## Accessibility & Inclusion

- Target WCAG 2.1 AA contrast for text and interactive controls
- Respect `prefers-reduced-motion` for ambient backgrounds and progress animations
- Visible focus rings on all interactive elements; errors announced via `role="alert"`
