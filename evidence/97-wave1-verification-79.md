# #97 verification — #79 (extension token/frame logging)

Run 2026-09-08, static verification against a real **production** build (`pnpm build`,
`.output/chrome-mv3/`) — the dev server the extension had been running under doesn't exercise
this fix at all, since `debugLog()` is gated on `import.meta.env.DEV`, which is `true` in dev
mode. The acceptance criteria are about what ships, so the production build is the only build
that matters here.

## Build-time backstop

`pnpm build` succeeded. The Vite plugin added in #79 (`wxt.config.ts`) throws and fails the
build if any raw `console.log`/`console.debug` call exists in `src/` outside the documented
allowlist. A clean build is itself a real, whole-codebase assertion — not a sample of one
session — that no new leak exists anywhere in scope, as of `dev` tip.

## Bundled output audit

```
$ grep -o "console\.\(log\|debug\)" .output/chrome-mv3/background.js | sort | uniq -c
2 console.log
$ grep -o "console\.\(log\|debug\)" .output/chrome-mv3/chunks/sidepanel-*.js | sort | uniq -c
4 console.log
```

- The 2 in `background.js` trace to `check-first-sync.ts:209,235` (allowlisted) — logged
  content is `frame_sizes` (byte counts), `scan_id`, verdict/confidence summary. No
  `frameDataUrl`, no tokens.
- The 4 in the sidepanel chunk trace to `@supabase/supabase-js`'s bundled `realtime-js`
  internals (deprecation notices, JSON-parse-failure fallback) — vendored library code, not
  app code, and gated behind that library's own `debug`/`logger` option, which
  `src/lib/supabase/client.ts` never sets. Confirmed the client config: `autoRefreshToken`,
  `persistSession`, `detectSessionInUrl: false`, no `debug: true`.

## Source audit — item 1 (no token material)

`message-handlers.ts`'s top-level dispatch logs `message.type` only (`debugLog`, DEV-gated).
The `SUPABASE_SESSION` handler (`message-handlers.ts:111-124`) calls `storeSupabaseSession(message.session)`
and never logs `message.session` or any field of it. No `access_token`/`refresh_token` string
appears in any `console.*` call across `background/` or `content/`.

## Source audit — item 2 (no frame data URLs)

`verification-flow.ts:847`: `debugLog('[ODIN] Starting verification for:', { mediaUrl, hasFrame:
!!frameDataUrl, signature })` — boolean flag, not the data URL itself, matching the #79 commit.
No `console.*` call anywhere in `content/` includes `frameDataUrl` directly; the two
`console.warn` calls that log objects (`verification-flow.ts:578,615`) only include `video_uuid`
strings.

## Item 3 — scanning/sign-in/history/billing still work

Confirmed via #78's session (same run): the user's real sign-in produced a valid token,
one real scan completed end-to-end with a verdict, and `GET /v1/me/checks` returned real
history. **Billing itself (checkout/portal flow) was not separately exercised** — the account
used already has a card on file (it passed the `card_required` gate), so this only confirms an
*existing* billed account keeps working, not that the checkout/portal UI itself is intact.

## Not verified this run — the one live gap

No live screenshot of the actual loaded **production** build's service-worker console during a
real OAuth round trip was captured. The static audit above covers every code path that could log
a token across the whole `src/` tree (enforced by the build-time guard, not just the files #79
touched), which is broader coverage than a single screenshot would give — but it is not the same
as watching the real console output live. Flagging per this domain's evidence standard rather
than checking the box on inference alone.
