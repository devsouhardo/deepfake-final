# Product

## Register

brand

## Users

People mid-scroll on YouTube, TikTok, and X — about to believe, react to, or
reshare a video — who can no longer tell on sight whether a face or voice is
real. The range runs from everyday viewers to the trust-sensitive: a journalist
verifying a clip before citing it, a moderator, a researcher, a parent, anyone
who has already been fooled by a convincing fake. Their context is the worst
case for careful thinking: a fast feed, emotionally charged content, one tap
from amplifying it. They want a plain answer in the moment, not a forensic
report an hour later.

## Product Purpose

Odin is a Chrome extension that watches the video you are already watching
and tells you plainly whether it is **Real**, a **Deepfake**, or **Not Sure** —
live, while it plays. It captures frames at 4fps in 20-frame batches, checks a
shared global database first so already-seen clips resolve in under a second,
and marks the seekbar so you can see exactly which stretch is suspect. Verdicts
are backed by AI analysis plus cryptographic / blockchain provenance so a
result can be trusted and re-checked, not just asserted. Success looks like a
viewer pausing before sharing a fake — and trusting the green when it is real.

## Brand Personality

Precise, forensic, calm, honest. The voice of a good instrument: it states what
it measured and how sure it is, and it says "Not Sure" out loud instead of
bluffing. Confident, never fear-mongering. Three words: **precise, honest,
unshakeable.** The interface should evoke the relief of certainty and the
credibility of a scientific tool — not the adrenaline of a threat dashboard.

## Anti-references

- Cyberpunk / neon / Matrix / glitch-as-decoration. The product detects
  glitches; it must not wear them as costume.
- Retro / synthwave / terminal-green nostalgia.
- Generic dark-SaaS gradient-mesh background + Inter (the second-order AI
  reflex). The current page's smoky gradient is exactly this; escape it.
- Fear-mongering security-vendor aesthetics: blanket red alerts, threat
  counters, FUD.
- Crypto-bro blockchain clichés: gold coins, hexagon grids, "web3" purple.

## Design Principles

1. **Show the verdict, don't claim it.** The product's real behavior — scan,
   then resolve to a verdict — is the hero. Demonstrate; never merely assert.
2. **Honest about uncertainty.** "Not Sure" is a first-class verdict and a
   trust feature. Never hide it to look more capable than it is.
3. **Resolution is the motif.** Every signature motion moves from noise to
   signal, distortion to clarity. The page performs what the product does.
4. **Optical, not neon.** Light behaves like a precision instrument — coherent
   lines, lensing, bloom — never diffuse cyberpunk glow.
5. **Confident restraint.** One heavy moment per view, editorial calm around
   it. Focus creates impact; competing spectacles create noise.

## Accessibility & Inclusion

WCAG 2.1 AA. Body text ≥4.5:1 and large text ≥3:1, verified on both the
obsidian and the pearl surfaces. Every animation — the WebGL field, the
preloader, the chromatic resolve, the scroll choreography — has a static
`prefers-reduced-motion` alternative that still looks finished. Sound is off by
default behind a visible toggle. The custom cursor is additive and falls back to
the system cursor on touch / coarse pointers. Verdicts never rely on color
alone: each pairs a color with an icon (✓ / ✕ / ?) and a word. Keyboard
navigable end to end, with visible focus rings.
