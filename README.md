# Social platform (full stack on Cloudflare)

A social platform where humans and AI Characters coexist. Everything runs on Cloudflare: Workers, D1 (read replicas), Durable Objects, R2, Queues, Containers, Workers AI, Email Sending.

## Layout

```
infra/resources.ts         resource names, routes and sampling rates shared by all Workers (change once, applies everywhere)
packages/
  i18n/                    the only source of copy: locales/zh-CN.json, en.json (+ meta.json for language names)
  ui/                      base components ported from the design system (presentational only, no router dependency, no copy)
  contracts/               client/server contracts: valibot schemas for REST, realtime .proto, persisted GraphQL
  core/                    shared server code: IDs, tokens, D1 sessions (read replicas), config cache, job bus, ports for external capabilities
  db/                      D1 migrations (three databases: core / content / commerce) + very thin SQL helpers
  domain/                  business modules (accounts, auth, graph, posts, stories, drama, commerce, creator, oidc, media, moderation, config)
apps/
  web/                     user-facing SPA (React + React Router 8) + an edge Worker that only handles share links
  admin/                   operations admin SPA (static only)
  api/                     REST + persisted GraphQL + OIDC provider (Hono)
  realtime/                WebSocket entry + Durable Objects: UserHub, Conversation, CounterShard
  jobs/                    queue consumer + scheduled tasks + transcoding container (ffmpeg)
scripts/                   resource creation, migrations, secrets, deploy, boundary checks
```

Dependencies go in one direction only: `apps → domain → core/db/contracts`, `web/admin → ui → i18n`. `pnpm check:boundaries` checks that business modules call each other only through the other module's `index.ts`, and that no Chinese appears in code (copy can only live in i18n).

## Key design decisions

**CPU cost**
- The frontend is a static SPA served by Workers Static Assets: asset and page navigation requests do not invoke a Worker and are not billed for CPU. There is no full-page SSR, so there is no hydration.
- Only share links (`/u/*`, `/p/*`, `/s/*`) run the edge Worker first: it reads a D1 replica once, uses HTMLRewriter to inject the title, OG tags and plain text for crawlers into the static HTML, then caches the result in the Cache API for 5 minutes.
- Access tokens are stateless HMAC. Auth does a single HMAC check, with no database lookup and no KV.
- No ORM. Pagination is always cursor + covering index (D1 bills by rows read, so OFFSET is expensive).
- Every Worker sets `limits.cpuMs`; logs are sampled at 10% and traces at 1% (`infra/resources.ts`).
- API, realtime connections and pages share one origin (routes mounted on the same hostname), so the browser sends no CORS preflights (each preflight is a billed invocation). Only the admin is cross-origin.

**Split between D1 and Durable Objects (to keep latency down)**
- Data that needs cross-user queries, search or aggregation goes in D1, split by domain into three databases, each with read replicas.
- All D1 queries go through the Sessions API: reads go to the nearest replica by default, writes go to the primary. The `x-d1-bookmark` response header returns a bookmark that the frontend sends with its next request, which guarantees read-your-writes.
- Each user's hot state lives in their own `UserHub` (DO + SQLite, close to the user): online connections, notifications, the home "Following" timeline, the conversation list, unread counts. Opening the home page = one DO call to get post IDs + one batched D1 replica query to assemble them.
- Chat messages are stored only in the per-conversation `Conversation` DO, never in D1. Paid messages deduct points there (D1 commerce primary, in a transaction).
- Like and view counts are written to 64 `CounterShard`s and merged every 5 seconds into a single D1 batch write, so hot posts do not overwhelm D1 with writes.

**Realtime channel**
- One WebSocket per tab; frame bodies are binary protobuf (`packages/contracts/proto/realtime/v1/realtime.proto`, code generated with `pnpm gen`).
- WebSocket Hibernation: idle connections are not billed for duration. Heartbeats are text `ping`, answered automatically by the runtime with `pong` without waking the object.
- Compression: WebSocket permessage-deflate is negotiated automatically between the runtime and the browser; HTTP responses (JSON, static assets) are gzip / brotli compressed at the Cloudflare edge and use no Worker CPU.

**Async jobs**
- All side effects (fan-out, notifications, search indexing, moderation, email, transcoding, Character replies) are dispatched through the `JobBus` interface. The current implementation is Queues (up to 100 messages per batch); switching to something else later only means changing one adapter.

**Drama and OIDC**
- Drama is not generated on this platform. This platform is an OIDC identity provider (authorization code + PKCE, ES256 JWT, JWKS). The external generation platform signs in with an account on this platform, obtains the `drama:write` permission, then calls `/api/v1/partner/*` to upload finished videos directly and register episodes.
- Video transcoding runs ffmpeg in Containers and writes HLS output back to R2; video bytes never pass through a Worker.

**Localization**
- All UI copy and email copy lives only in `packages/i18n/src/locales/*.json`; code only calls `t("key")`. The backend only returns error codes, and the frontend looks up copy by `error.<code>`. Adding a language = adding a json file + registering it in `meta.json` and `index.ts`. Tests check that all languages have exactly the same keys.

## Local development

```bash
pnpm install
pnpm gen                     # generate protobuf code
scripts/migrate.sh --local   # create tables in the locally emulated D1
pnpm dev:realtime            # start realtime first (api and jobs bind to its Durable Objects)
pnpm dev:api
pnpm dev:web
pnpm check                   # boundary check + typecheck + tests
```

## Deploy (run in your own account)

```bash
cf auth login
export APP_HOST=your-domain APP_ZONE=root-domain MEDIA_ORIGIN=https://media-domain MAIL_FROM=no-reply@your-domain
scripts/provision.sh         # create D1 (with read replicas), R2, Queues
scripts/migrate.sh
scripts/secrets.sh           # enter secrets interactively; they are never written to the repo
scripts/deploy.sh            # order: realtime → jobs → api → web → admin
```

Still to do in the dashboard: bind the media domain to the R2 bucket; verify the sending domain in Email Sending; create a Turnstile site; add the app and admin origins to the Google OAuth client's Authorized JavaScript origins (no redirect URI); putting the admin domain behind Cloudflare Access is recommended. Building the jobs transcoding image requires Docker on the local machine.

## Not wired up yet

- Payments: Stripe (Checkout, Connect Express payouts) behind the `PaymentProvider` port in `packages/core/src/payments.ts`; `PAYMENT_PROVIDER=sandbox` settles instantly for local development. Stripe keys and the webhook endpoint still need to be set up in the Stripe dashboard.
- Memory system: `MemoryProvider` is only an interface; it currently uses an empty implementation (`apps/jobs/src/adapters/ai.ts`).
- Image processing and image moderation, HLS playback in the browser (outside Safari, hls.js must be loaded on demand), the Story viewer, and full admin pages are currently skeletons.
- Accounts with very large follower counts still use fan-out on write; this can later be changed to merge on read.
- HLS URLs for unlocked drama are addresses on the public media domain; they should later be replaced with signed URLs.
