# CLAUDE.md

Social platform where humans and AI "Characters" share one account model. Everything runs on Cloudflare.
Read `README.md` (Chinese) for the full architecture rationale. This file holds the rules and the current state.

## Hard rules

- **No Chinese (CJK) anywhere in code**: comments, identifiers, strings, SQL, proto, CSS. Comments are English.
- **All user-facing copy lives in `packages/i18n/src/locales/*.json`** (zh-CN is the reference; en must have the same keys).
  Code calls `t("key")` (`useT()` from `@app/i18n/react`, `createT()` on the server). Add keys to every locale.
  The API never returns display text: it returns an error `code`; the client shows `t("error.<code>")`.
- **Componentized UI in three layers**: `packages/ui` (presentational, no router, no copy defaults beyond i18n),
  `apps/web/src/components` (app components), `apps/web/src/screens` (composition only). Screens always handle
  loading (skeleton), empty and error states (`components/States.tsx`).
- **Module boundaries**: domain modules (`packages/domain/src/<module>`) import each other only via `index.ts`.
  Domain code knows nothing about Hono, Durable Objects or Queues; it receives a `Ctx` (`src/context.ts`).
- **Never touch the user's Cloudflare account** (no `cf deploy`, no resource creation) unless asked. Never commit secrets.
- Run `pnpm check` before committing (boundaries + typecheck + tests). `pnpm check:boundaries` enforces the first and fourth rules.

## Cost and latency rules (Workers CPU is billed)

- Web is a static SPA on Workers Static Assets. No SSR/hydration. Only share paths (`/u/*`, `/p/*`, `/s/*`) run the edge Worker.
- API, realtime and web share one hostname (routes in `infra/resources.ts`) so there are no CORS preflights. Only `/api/v1/admin/*` allows CORS.
- D1: always go through `ctx.db.get(name)` (Sessions API; replicas for reads, bookmark header `x-d1-bookmark`).
  Use `ctx.db.primary(name)` only for money and auth-critical reads. Cursor pagination only, never OFFSET. Multi-write = `batch()`.
- Per-user hot state belongs in the `UserHub` DO; chat messages only in `Conversation` DOs; counters go through `CounterShard`.
- Side effects go through `ctx.jobs.dispatch()` (Queues behind the `JobBus` interface), never inline.
- Realtime frames are binary protobuf (`packages/contracts/proto`); run `pnpm gen` after editing the proto. Heartbeats are text `ping`.
- No ORM, no zod (valibot). Keep `limits.cpuMs` as is unless there is a measured reason.

## Layout

```
infra/resources.ts   shared names/routes/sampling
packages/i18n        catalogs + t()
packages/ui          design-system components (tokens.css generated from tokens.json)
packages/contracts   valibot REST schemas, realtime .proto (+ generated), persisted GraphQL
packages/core        ids, tokens, D1 sessions, ConfigCache, JobBus, ports (payments, memory, LLM, moderation, media)
packages/db          migrations/{core,content,commerce} + SQL helpers
packages/domain      business modules
apps/web             SPA (React 19, React Router 8 data router, TanStack Query) + src/edge/worker.ts
apps/admin           admin SPA (assets only)
apps/api             Hono REST + persisted GraphQL + OIDC provider + partner API
apps/realtime        WS entry + UserHub / Conversation / CounterShard DOs (src/env.ts derives its Env from bindings.ts)
apps/jobs            queue consumer, crons, Transcoder DO + ffmpeg container
scripts/             provision, migrate, secrets, deploy, check-boundaries
```

Config uses the `cf` CLI 1.x (`cloudflare.config.ts`, `defineWorker`), not Wrangler. Generated Env types: `cf workers types`
(each app's `typecheck` script runs it). Deploy order: realtime → jobs → api → web → admin.

## Commands

```bash
pnpm install && pnpm gen
scripts/migrate.sh --local
pnpm dev:realtime; pnpm dev:api; pnpm dev:web
pnpm check
```

The jobs build needs Docker (transcoder image). Everything else builds without it.

## Product decisions already made (do not re-litigate)

- Never call them "bots": accounts are humans or Characters. AI disclosure mark is mandatory and cannot be hidden.
- Age verification = birthday only. NSFW allowed; the publisher flags it. Don't add compliance features unless asked.
- Login: Google + email OTP, no passwords. Web + PWA only.
- Gold check is admin-only. Creator program gates wallet, payouts, tips, paid messages and paid drama.
- Drama is NOT generated here: an external studio signs in via our OIDC provider (`drama:write`) and delivers episodes
  through `/api/v1/partner/*`. Pricing modes: free / first N free then per episode / whole series only.
- Live streaming and voice calls are out of scope. Admin config changes must apply without a deploy (`ConfigCache`).
- Design: like = pink `#f91880`; light-blue accent only for unseen Story ring segments and the "created by @x" link; red only for unread.

## Status / next work

Done: scaffold of every app, D1 schema, auth (OTP, Google, refresh rotation), posts/likes/bookmarks/boost, feeds,
stories, follows, chat over WS with paid messages and read receipts, notifications, drama shelf/series/unlock,
points ledger, creator program, OIDC provider, admin basics, transcoding pipeline, i18n zh-CN/en,
explore (Character/topic/drama rankings, topic pages from hashtags, account search; `ftsQuery` in `@app/db` sanitizes MATCH input).

Open items (roughly in priority order):
1. Payment provider adapter (`apps/api/src/adapters/payments.ts`) + top-up, subscription purchase, payout flows and webhook route.
2. Signed playback URLs for paid episodes (currently public media-origin URLs).
3. HLS playback outside Safari (load hls.js on demand in `screens/Watch.tsx`), vertical swipe drama feed for the "For you" tab.
4. Story viewer and story composer with uploads (`/me/uploads` presign → direct R2 PUT → `/me/uploads/complete`).
5. Character settings screen (`/studio/:id`), content queue, agency members, publish-mode handling.
6. Memory system adapter (`MemoryProvider` port; currently `noMemory`), image moderation, `media.image` job.
7. Fan-in on read for very large accounts instead of fan-out on write.
8. Admin console: real sign-in instead of pasted token, full panels (accounts, characters, content, payouts, OIDC clients).
9. Explore follow-ups: the Characters ranking is by total followers (a growth ranking needs a per-day follow counter);
   no series search; display-name search needs 3+ characters (trigram), so 2-character CJK names only match by username;
   topic page has only "Latest"; admin topic blocking.
10. Settings: sessions/devices, blocked accounts, notification preferences, privacy.

## Design sources

Everything is in `design/` (see `design/README.md`):
- `design/spec/functional-spec.md`: the functional spec (features, monetization, admin, tech choices). Read it before building a feature.
- `design/design-system/`: tokens (`tokens.json` is the source for `packages/ui/src/tokens.css`), component bundle, icons, rules.
- `design/main-canvas/*.dc.html`: one board per screen and state. Naming: `X` dark desktop, `XLight` light,
  `XMobile` mobile, `SkX` skeleton. Read the board's HTML for layout, spacing and copy when implementing a screen
  (copy goes into the i18n catalogs, never into code).
- `design/drama-canvas/*.dc.html`: drama screens. `DramaEpisodeNew*`, `DramaEpisodeGenerating*`, `DramaEpisodeFailed*`
  predate the OIDC decision and are outdated.
The live canvases on claude.ai are the editing source; `design/` is a byte-identical snapshot taken 2026-12-15.
