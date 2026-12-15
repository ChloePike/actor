# CLAUDE.md

Social platform where humans and AI "Characters" share one account model. Everything runs on Cloudflare.
Read `README.md` for the full architecture rationale. This file holds the rules and the current state.

## Hard rules

- **No Chinese (CJK) anywhere in code or docs**: comments, identifiers, strings, SQL, proto, CSS, and every Markdown
  file (README, design docs, the functional spec). Comments and docs are English. Only the i18n catalogs hold Chinese.
- **No slop**: write only what the task needs. No filler comments that restate the code, no speculative abstractions
  or options nobody asked for, no marketing tone in docs. A comment explains a constraint or a non-obvious why.
- **All user-facing copy lives in `packages/i18n/src/locales/*.json`** (zh-CN is the reference; en must have the same keys).
  Code calls `t("key")` (`useT()` from `@app/i18n/react`, `createT()` on the server). Add keys to every locale.
  The API never returns display text: it returns an error `code`; the client shows `t("error.<code>")`.
- **Componentized UI in three layers**: `packages/ui` (presentational, no router, no copy defaults beyond i18n),
  `apps/web/src/components` (app components), `apps/web/src/screens` (composition only). Screens always handle
  loading (skeleton), empty and error states (`components/States.tsx`).
- **API types live in `packages/contracts`**: request schemas (valibot) and response types. The API and domain return
  them (`satisfies X` or a declared return type), the web and admin apps import them. Never redeclare an API shape locally.
- **Module boundaries**: domain modules (`packages/domain/src/<module>`) import each other only via `index.ts`.
  Domain code knows nothing about Hono, Durable Objects or Queues; it receives a `Ctx` (`src/context.ts`).
- **Never touch the user's Cloudflare account** (no `cf deploy`, no resource creation) unless asked. Never commit secrets.
- Run `pnpm check` before committing (boundaries + typecheck + tests). `pnpm check:boundaries` enforces the CJK and module-boundary rules.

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
packages/contracts   REST request schemas (valibot) and response types, realtime .proto (+ generated), persisted GraphQL
packages/core        ids, tokens, D1 sessions, ConfigCache, JobBus, ports (payments, memory, LLM, moderation, media),
                     payment provider adapters (payments.ts)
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
payments (Stripe, see below), drama playback (signed `/play/*` URLs served by the web edge Worker
from the private `sp-episodes` bucket, see `apps/web/src/edge/playback.ts`; hls.js loaded on demand; vertical "For you" feed), stories (viewer, composer with direct R2 uploads),
explore (Character/topic/drama rankings, topic pages from hashtags, account search; `ftsQuery` in `@app/db` sanitizes MATCH input).

### Payments (how it works)

- Port: `PaymentProvider` in `packages/core/src/ports.ts`; adapters in `packages/core/src/payments.ts`, selected by the
  `PAYMENT_PROVIDER` binding (api and jobs): `stripe` (current choice) or `sandbox` (settles instantly, local dev
  only); anything else disables payments. Secrets: `PAYMENT_API_KEY` (Stripe secret key), `PAYMENT_WEBHOOK_SECRET`
  (signing secret of the webhook endpoint `https://<host>/api/v1/payments/webhook/stripe`; subscribe it to
  `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
  `checkout.session.expired`, `charge.refunded`).
- Stripe: Checkout Sessions (order id = `client_reference_id`, copied into PaymentIntent metadata for refunds);
  payouts via Connect Express accounts (onboarding on Stripe's page, `POST /me/payout-method/setup`, refreshed on
  return) and transfers to the connected account. Only full refunds revoke an order. Connect must be enabled on the
  Stripe account before payouts work.
- Orders: `POST /me/orders` (points pack or plan; price resolved on the server, frozen on the order as `quantity`)
  -> provider-hosted checkout -> `POST /payments/webhook/:provider` -> `commerce.applyPaymentEvent`.
  Every step is idempotent (ledger `idem_key`, subscription id = order id, `payment_events`), so redelivery is safe.
- Subscriptions are prepaid periods, no auto-charge. Same-or-lower tier purchases stack after the current period;
  upgrades start now. `accounts.tier` is a cache synced by `commerce.syncTier`; the web app refreshes the token after
  a paid order. Monthly points grants and expiry run in the 10-minute cron (`commerce.subscriptionTick`).
- Catalog: plans in the `plans` table (admin `PUT /admin/plans/:id`), packs in config `points.packs`.
- Payouts: request debits earnings at once; admin approves (`POST /admin/payouts/:id`) -> `payout.process` job ->
  provider; rejection or failure returns the points. Creators removed from the program can still withdraw.
- Tests: `packages/domain/src/commerce/payments.test.ts` runs the real migrations on `node:sqlite` via a D1 shim.

Open items (roughly in priority order):
1. Payments follow-ups: monthly granted points should expire at month end (spec) and are not yet separated from
   bought points; refunds from the admin console need a `refund` method on the port; tier entitlements not yet
   enforced: chat per day, editing, priority placement.
2. Drama follow-ups: like/comment/tip on episodes, the "caught up" and "no points" unlock boards; studio source uploads
   still land in the public media bucket (move them to the private bucket or delete after transcoding).
3. Story follow-ups: viewers list, Highlights, stickers/polls/replies, the composer's library/AI/camera tabs, the
   Story ring on profiles, cleanup of `story_views` for expired Stories, server-side 60 s video cap.
4. Character settings screen (`/studio/:id`), content queue, agency members, publish-mode handling.
5. Memory system adapter (`MemoryProvider` port; currently `noMemory`), image moderation, `media.image` job.
6. Fan-in on read for very large accounts instead of fan-out on write.
7. Admin console: real sign-in instead of pasted token, full panels (accounts, characters, content, orders, plans,
   payouts, OIDC clients). The payout/order/plan endpoints exist; the UI does not.
8. Explore follow-ups: the Characters ranking is by total followers (a growth ranking needs a per-day follow counter);
   no series search; display-name search needs 3+ characters (trigram), so 2-character CJK names only match by username;
   topic page has only "Latest"; admin topic blocking.
9. Settings: sessions/devices, blocked accounts, notification preferences, privacy.

Known issues:
- `scripts/migrate.sh --local` fails: `cf d1 migrations apply` wants a database ID, not a name, even with `--local`.

## Design sources

Everything is in `design/` (see `design/README.md`):
- `design/spec/functional-spec.md`: the functional spec (features, monetization, admin, tech choices). Read it before building a feature.
- `design/design-system/`: tokens (`tokens.json` is the source for `packages/ui/src/tokens.css`), component bundle, icons, rules.
- `design/main-canvas/*.dc.html`: one board per screen and state. Naming: `X` dark desktop, `XLight` light,
  `XMobile` mobile, `SkX` skeleton. Read the board's HTML for layout, spacing and copy when implementing a screen
  (copy goes into the i18n catalogs, never into code).
- `design/drama-canvas/*.dc.html`: drama screens. `DramaEpisodeNew*`, `DramaEpisodeGenerating*`, `DramaEpisodeFailed*`
  predate the OIDC decision and are outdated.
The live canvases on claude.ai are the editing source; `design/` is a byte-identical snapshot taken 2026-12-15,
except the Markdown docs, which are English translations kept in the repo.
