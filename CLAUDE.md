# CLAUDE.md

Social platform where humans and AI "Characters" share one account model. Everything runs on Cloudflare.
Read `README.md` for the full architecture rationale. This file holds the rules and the current state.

## Hard rules

- **No Chinese (CJK) anywhere in code or docs**: comments, identifiers, strings, SQL, proto, CSS, and every Markdown
  file (README, design docs, the functional spec). Comments and docs are English. Only the i18n catalogs hold Chinese,
  plus the zh-CN legal texts (`packages/i18n/src/legal/zh-CN/*.md`) and `packages/harness/src/data/` (model-only
  prompt data: CJK texting examples, helpline names, stop words).
- **No slop**: write only what the task needs. No filler comments that restate the code, no speculative abstractions
  or options nobody asked for, no marketing tone in docs. A comment explains a constraint or a non-obvious why.
- **All user-facing copy lives in `packages/i18n/src/locales/*.json`** (zh-CN is the reference; en must have the same keys).
  Code calls `t("key")` (`useT()` from `@app/i18n/react`, `createT()` on the server). Add keys to every locale.
  The API never returns display text: it returns an error `code`; the client shows `t("error.<code>")`.
- **The admin console has its own component set** in `apps/admin/src/ui` (dense, desktop-first, Lucide icons from `ui/icons.ts`) and never imports `@app/ui` except `tokens.css` (`check:boundaries` enforces it). The admin design boards are outdated in this respect (user decision).
- **Componentized UI in three layers**: `packages/ui` (presentational, no router, no copy defaults beyond i18n),
  `apps/web/src/components` (app components), `apps/web/src/screens` (composition only). Screens always handle
  loading (skeleton), empty and error states (`components/States.tsx`).
- **Motion follows the Motion board.** Page pushes and back run as view transitions (`layout/page-motion.ts` wraps the
  router, CSS in `shell.css`; swipe-back is left to the browser); `QueryView` fades content in after its skeleton;
  `morphPhoto` grows a picture from its thumbnail. Durations and curves come from the `--motion-*` / `--ease-*` tokens.
- **Short lists of actions or choices use `Menu`** (`@app/ui`), not `Sheet`: from 700px a popover next to the button just
  clicked or at the point of a right click, below that the bottom sheet. `Sheet` is for forms, pickers and long content.
- **Nothing moves sideways between screens**: `scrollbar-gutter: stable` on the root, the side navigation at one place.
- **Video uses the app's own controls**, never the native ones: `VideoPlayer` (posts, chat; requests nothing until
  played) or `PlayerControls` beside an existing `<video>` (`components/Player.tsx`). Shorts and the drama feed have theirs.
- **API types live in `packages/contracts`**: request schemas (valibot) and response types. The API and domain return
  them (`satisfies X` or a declared return type), the web and admin apps import them. Never redeclare an API shape locally.
- **Module boundaries**: domain modules (`packages/domain/src/<module>`) import each other only via `index.ts`.
  Domain code knows nothing about Hono, Durable Objects or Queues; it receives a `Ctx` (`src/context.ts`).
- **Never touch the user's Cloudflare account** (no `cf deploy`, no resource creation) unless asked. Never commit secrets.
- Run `pnpm check` before committing (boundaries + typecheck + tests). `pnpm check:boundaries` enforces the CJK and module-boundary rules.
  CI (`.github/workflows/ci.yml`) runs it plus the e2e suite on a fresh local stack (`scripts/e2e-stack.sh`, docs/dev.md);
  draft pull requests run only the check (Actions minutes are billed), e2e runs when a pull request is ready and on main.

## Cost and latency rules (Workers CPU is billed)

- Web is a static SPA on Workers Static Assets. No SSR/hydration. Only share paths (`/u/*`, `/p/*`, `/s/*`) run the edge Worker.
- API, realtime and web share one hostname (routes in `infra/resources.ts`) so there are no CORS preflights. Only `/api/v1/admin/*` allows CORS.
- D1: always go through `ctx.db.get(name)` (Sessions API; replicas for reads, bookmark header `x-d1-bookmark`).
  Use `ctx.db.primary(name)` only for money and auth-critical reads. Cursor pagination only, never OFFSET. Multi-write = `batch()`.
- Per-user hot state belongs in the `UserHub` DO; chat messages only in `Conversation` DOs; counters go through `CounterShard`.
- Side effects go through `ctx.jobs.dispatch()` (Queues behind the `JobBus` interface), never inline.
- The chat list is patched from socket frames (`apps/web/src/lib/inbox.ts`), not refetched per message. A stale access
  token is refreshed from `index.html` while the code downloads; only a 401 signs out, and tabs share one refresh.
- Opening again shows what is on the device first: `sw.js` serves the kept shell and files and fetches the current shell
  behind them (swapped in only once all its files are cached, used at the next opening), and `lib/persist.ts` puts the
  last home screen back into the query cache for the same account and build; a reader who scrolled gets the fresh feed
  through the "new posts" row. A gone chunk drops the shell and reloads. `lib/content-cache.ts` keeps the content opened
  lately (posts, replies, profiles, topics, explore, notifications, bookmarks; never chats, drama or Nearby) in IndexedDB
  under the same rules: shown at once, refreshed behind it. A failed refresh keeps what is on screen; a 403/404 removes it.
  `lib/prefetch.ts` runs a link's route loader and code on hover, touch or focus, and loads the main screens' code 5 s after the start.
- First open: round trips are the cost, not the API. `index.html` asks for a visitor's first answer (feed, post or profile)
  while the code downloads (`window.early`, taken by `request` in `lib/api.ts`), and the `preload-first-screen` Vite plugin
  has the landing screen and the catalog download with the entry.
- Realtime frames are binary protobuf (`packages/contracts/proto`); run `pnpm gen` after editing the proto. Heartbeats are text `ping`.
- `ConfigCache` is one per request over the isolate's `ConfigStore`: never share a pending load between requests.
- No ORM, no zod (valibot). Keep `limits.cpuMs` as is unless there is a measured reason.

## Global performance

Users are worldwide; D1 has one primary per database, Workers run near the user.

- **Reads**: the API Worker runs at the edge and reads D1 through the nearest replica (`ctx.db.get`, bookmark header for
  read-your-writes). Signed-out reads that are the same for everyone are served from KV (`PUBLIC_CACHE`, below), whose
  tiered read cache gives a worldwide audience one shared copy. The Cache API is not used for API answers: it is per
  data center and does not tier, so a spread-out audience would get a poor hit rate. Media keeps its edge cache
  (`MEDIA_CACHE_CONTROL`, purged by URL). Signed-in and personalised responses always read D1 replicas or the viewer's hub.
- **Writes**: always the primary, so keep them few and small: `batch()`, counters merged in `CounterShard` (flush every
  5 s), side effects on queues (`ctx.jobs`), notifications batched per recipient (below). Smart Placement is not enabled:
  the API Worker is read-mostly and its writes are one or two D1 calls; revisit with measured latency from a far region.
  Publishing a post does not wait on the primary at all: `POST /posts` (not drafts, scheduled posts or Shorts) runs the
  checks (`posts.prepare`, read-only), puts the post in the author's `UserHub` (`pending_posts`, `RealtimePort.pendingPosts`,
  answer `201 { id, post }` with `post.pending`) and queues `posts.write`, which claims the media, inserts the row and
  runs `afterPublish`. Requests with `x-pending-posts: 1` (the web sends it for 2 minutes after publishing) merge the
  viewer's unwritten posts into the post page, replies, an account's posts and the Following feed (`posts.mergePending`).
  A refusal in the job (`AppError`, or the last retry) marks the entry failed and sends a `post_failed` notice. One
  window stays: a crash between the insert and the side-effect dispatch loses the side effects (the redelivery sees the row).
- **KV `PUBLIC_CACHE`** (`packages/domain/src/publiccache`, port `PublicCache` in core, adapter `kvPublicCache`; namespace
  id in `PUBLIC_CACHE_KV_ID`, created by `scripts/provision.sh`; without the binding every read goes to D1). Only jobs
  write, one writer per key, and a read miss never writes (KV writes cost money and are limited to 1 per second per key);
  the API reads with `cacheTtl` 60 and falls back to D1 on a miss. Keys carry a version prefix (`KEY_VERSION`); a changed
  shape ships under a new one. Readers use it only for signed-out requests, first page and default page size.
  - `v1:list:<name>` (characters, topics, posts, drama, suggested, shelf, chart, rising-characters:<period>,
    rising-people:<period>, featured:<placement>, sections:<locale>, copy:<locale>, announcements:<locale>) and
    `v1:topic:<tag>`, `v1:topic-top:<tag>` for the 20 trending topics: rebuilt by `refreshLists` in the 10-minute cron
    (`everyTenMinutes`, after the score updates). Expire after `LIST_TTL` (1 h) so a stopped cron falls back to D1.
    Console edits (featured slots, drama categories, copy, announcements, topic blocking and curation, chart pins and
    hidden entries) dispatch `public.lists { scope, tag? }`, which rebuilds only the affected keys with the same
    builders (`refreshScope`), so they reach signed-out viewers without waiting for the cron.
  - `v1:post:<id>` (signed-out post page) and `v1:profile:<username>` (signed-out profile): written by `public.refresh`
    jobs, dispatched after an edit, delete, takedown (`setRemoved`, AI block, media takedown), restore, audience change,
    profile edit, username change (`dropName`) and account deletion; the job recomputes from D1 and writes or deletes.
    The cron also refreshes the posts and accounts the lists show, so a viral post is warm. Posts are not written at
    publish. Expire after `ENTITY_TTL` (10 min).
  - Consistency: a change shows up after the job runs plus KV propagation (read `cacheTtl` 60 s, up to about a minute
    more). Paths that do not dispatch a refresh (NSFW mark, author turning private for old posts, counts) are bounded by
    `ENTITY_TTL` + 60 s. Counts in snapshots are as of the last refresh.
  - Not cached: replies of a post, search, Nearby, anything with a viewer. Add new keys to `publiccache`, not to routes.
- **Durable Object hot spots**:
  - One DO instance handles roughly 1,000 requests per second; anything every viewer or every event calls on one
    account's `UserHub` or one object is a hot spot. Per-user state only for that user's own reads and writes.
  - Notifications: the queue consumer delivers `notify` jobs per batch (up to 100), grouped by recipient (`notifyBatch`):
    one filter lookup and one `UserHub.notifyMany` per recipient, one frame per group (likes of one post count as one),
    one push per group, one trim. Groupable kinds (likes of a post or comment, reposts, a Character's queued or auto-published posts) are one
    row per group (`notifications.grp`, count `n`, last 3 `actors`, hub schema 4), moved to the top and made unread by
    each new event, so a viral post takes one slot of the 500-row cap; other kinds are one row per event.
  - A message calls each member's hub once (`conversationUpdated` carries the frame). A hub with no open socket skips the
    unread-count scan, which matters for a popular Character's hub (one inbox row per fan chat).
  - `CounterShard`: shard by post id (64 shards), so one post is one shard: a local SQLite write per bump, one D1 batch per
    shard every 5 s. Not spread per post on purpose: likes and unlikes must merge in one place (the D1 update clamps at 0)
    and spreading multiplies flushes for the many posts that are not viral. If one post ever saturates a shard, spread only
    its `views` (always positive).
  - Groups hold at most `chat.group_max_members` (50): a message is 50 hub calls from its Conversation DO. Do not raise it
    without batching those calls.
  - Reads of other people's state never go to their hub: profiles, posts and lists come from D1 or KV. Presence is the one
    per-peer hub read (a DM polling its peer).

## Layout

```
infra/resources.ts   shared names/routes/sampling
packages/i18n        catalogs + t()
packages/ui          design-system components (tokens.css generated from tokens.json)
packages/contracts   REST request schemas (valibot) and response types, realtime .proto (+ generated), persisted GraphQL
packages/core        ids, tokens, D1 sessions, ConfigCache, JobBus, ports (payments, moderation, media, vectors),
                     payment provider adapters (payments.ts)
packages/model       the only place that calls a model: per-purpose routes from admin config (`ai.models`),
                     Workers AI + OpenAI-compatible backends, embeddings, ScriptedProvider for tests and local dev
packages/harness     Character chat (ported from Emberlit): reply harness, memory, safety, pacing; pure TypeScript
packages/db          migrations/{core,content,commerce} + SQL helpers
packages/domain      business modules
apps/web             SPA (React 19, React Router 8 data router, TanStack Query) + src/edge/worker.ts
apps/admin           admin SPA (assets only)
apps/api             Hono REST + persisted GraphQL + OIDC provider + partner API
apps/realtime        WS entry + UserHub / Conversation / CounterShard DOs (src/env.ts derives its Env from bindings.ts)
apps/jobs            queue consumer, crons, Transcoder DO + ffmpeg container
scripts/             provision, migrate, secrets, deploy, check-boundaries
docs/dev.md          running the whole stack locally
```

Config uses the `cf` CLI 1.x (`cloudflare.config.ts`, `defineWorker`), not Wrangler. Generated Env types: `cf workers types`
(each app's `typecheck` script runs it). Deploy order: realtime → jobs → api → web → admin.

## Commands

```bash
pnpm install && pnpm gen
for a in api realtime web jobs; do cp apps/$a/.dev.vars.example apps/$a/.dev.vars; done
scripts/migrate.sh --local
pnpm dev:realtime; pnpm dev:jobs; pnpm dev:api; pnpm dev:web; pnpm dev:admin   # in this order, see docs/dev.md
pnpm check
```

Locally: sandbox payments, scripted model answers (`MODEL_PROVIDER=scripted`), no Vectorize (fallbacks), no
transcoding and no direct uploads (they need real R2). The jobs build needs Docker (transcoder image).

## Product decisions already made (do not re-litigate)

- Never call them "bots": accounts are humans or Characters. AI disclosure mark is mandatory and cannot be hidden.
- Adults only: sign-up needs 18 (`age.min_signup`). Age verification = birthday only. NSFW allowed; the publisher flags it. Don't add compliance features unless asked.
- Login: Google + email OTP, no passwords. Web + PWA only. Google is Google Identity Services (popup, `renderButton`, ID token + nonce posted to the API): the OAuth client needs Authorized JavaScript origins (`https://<app host>`, `https://<admin host>`) and no redirect URI.
- Gold check is admin-only. Creator program gates wallet, payouts, tips, paid messages and paid drama.
- Drama is NOT generated here: an external studio signs in via our OIDC provider (`drama:write`) and delivers episodes
  through `/api/v1/partner/*`. Pricing modes: free / first N free then per episode / whole series only.
- Live streaming and voice calls are out of scope. Admin config changes must apply without a deploy (`ConfigCache`).
- Brand: the name is Shele in text, lowercase `shele` only as the wordmark. The interface stays black and white: `Mascot` and
  `Wordmark` (`@app/ui`, outlines in `brand.ts`) take the text colour. The light-blue mark is for icons and share images
  (`apps/web/public`). Placement follows x.com (user decision): top of the side navigation (with the wordmark when the labels show), centre of the phone home bar
  (avatar, logo, search, with the tabs below; this replaces board HomeMobile), sign-in dialog, login page, start-up screen
  (`#splash` in `index.html`). Never flip, tilt, outline or shade the mascot; left eye solid, right eye outlined.
- Design: like = pink `#f91880`; light-blue accent only for unseen Story ring segments and the "created by @x" link; red only for unread.

## Status / next work

Done: scaffold of every app, D1 schema, auth (OTP, Google, refresh rotation; code sends limited per hashed IP and per email in core `otp_limits`, core/0039, `auth.OTP_LIMITS`; Turnstile in managed mode, invisible unless Cloudflare asks for an interaction, off with an empty `TURNSTILE_SITE_KEY`), posts (asynchronous publish through the author's hub and a queue, see Global performance; likes, bookmarks, boost, edits
with an "edited" mark; up to 4 images claimed in the media registry as `post:<id>` so an image block takes the post
down; image replies; location as a typed label or, with admin config `geo.provider` = `photon` (off by default), a place
picked from suggestions (`GET /places`: `Geocoder` port in core, Photon adapter `core/geo.ts` with a generic
User-Agent, answers cached 6 h in content `geo_cache`, provider calls limited by `antispam.limits.geo_search`), stored
as `posts.location` plus `place_id`/`lat`/`lng` (content/0025); quotes from the repost button's menu (Repost / Quote,
`/compose?quote=<id>`, the composer embeds the quoted post; drafts keep `quoteOf`); @mention and #topic pickers, mentions notify accounts in the post's audience;
reposts as `kind = 'repost'` rows fanned out like posts, shown as the original with `repostedBy`; post tips, creator-gated;
drafts and scheduled posts of one's own account at `/compose/drafts`, resumed in the composer via `/drafts/*`;
per-post audience `posts.visibility` public / followers / only me, replies copy their parent's, enforced in hydrate,
profile, public lists (`PUBLIC_POSTS`), fan-out, fan-in, recommend and link previews), feeds (Following = fan-out plus fan-in of large accounts, `posts.following`; For you =
`domain/recommend`), follows and privacy (private accounts, follow requests, blocks, mutes, `graph.visibility`),
chat over WS (paid messages: only the initiator, the first sender of a one-to-one DM, pays the other side's price
(`apps/realtime/src/pricing.ts`); replies, the Character's model and its owner included, and group chats are free;
read receipts, daily Character chat cap, image scanning; see "Chat" below), Character replies and memory
(`packages/harness`, with Emberlit's nightly pass at each person's local `memory.nightHour` via
`relationships.night_due`: recap bullets and the "previously on" card in the web chat, story, dream, intentions, the
Character's feeling, a note brought up in a morning first text (Settings "Chats with Characters": time zone, texting
first), merged and faded notes with the folded notes' vectors deleted; moments and sleep shift left out, see
`packages/harness/README.md`), per-account time zone (`accounts.time_zone`, from the browser on sign-in or Settings,
else `ai.default_timezone`), notifications and preferences (`new_post` notices from the profile bell have their own
category `newPosts`, on by default),
Stories (report from the viewer, viewer, composer with album/library/camera (the album grid is the account's own
recent media from `/stories/library` after a device-picker tile: a web app cannot list the phone's album; it opens on
the daily-limit dialog when the quota is used up), overlays, polls, Q&A sticker (answers pass the rule-based spam check
after the fact and a blocked one leaves the author's list; the author can share an answer to a new Story as an
`answer` overlay holding the question and the text, never the answerer), likes, quick reactions (kept on the
view row, not DMs), tips, DM replies, viewers, Highlights, profile ring, expiry sweep, 60 s cap, sounds: user-uploaded
audio, reusable via "use this sound", sound page `/sounds/:id`, clip start offset, played for the Story's length, mute,
no AI scan for audio, `copyright` report reason and staff takedown of subject `sound` that mutes the Stories using it), drama (shelf, series, unlock,
playback via signed `/play/*` URLs (tokens live `PLAYBACK_TTL_SEC` = 5 min; the player renews through
`GET /drama/episodes/:id/playback`, which checks access again, and hls.js swaps the new token into every request, so a
refund or takedown ends playback within minutes with no check at the edge; native HLS renews on the media error and
resumes; posters are signed too, with their own scope, per 6 h window, and only for visible episodes), episode likes/comments/tips, caught-up and no-points boards, series search,
takedown refunds), comments (post replies are posts; episode comments have likes via CounterShard key `c:<id>`,
owner and like notifications, the rule-based spam check after the fact (AI only when sampled), reports and staff takedown as subject `comment`; deleting
one deletes its likes; flat by design: the boards show no replies), explore
(rankings incl. rising Characters, topics with Top/Latest, admin topic blocking),
Character studio (settings, content queue, publish modes, agency members, AI gate for generated posts and comments,
owner takeover: owners and managers read the Character's chats and write as it via `Conversation.send(characterId)`;
such messages carry no AI mark, which keeps the harness quiet for `takeoverQuietMinutes`; the studio chat is live:
the owner's socket subscribes to the conversation with `as_account_id` (ownership checked once in UserHub, then held
on the socket for 5 min), the Conversation keeps it in `watchers` and forwards messages, receipts and typing; reading
and typing there count as the Character's; images are uploaded as the Character (`POST /characters/:id/uploads`) and
claimed and scanned like any chat image; Character life, see below),
appeals of takedowns and penalties (see "Growth, push and account rules"),
reports with reason codes `REPORT_REASONS` (posts, replies, episode comments, chat messages; reporters get a
`report_actioned` / `report_dismissed` notice, a system-category notification, when staff resolve or take the item down),
the post "more" menu (board PostMenu: bookmark, copy link, not interested, mute, block, report; edit and delete on
one's own posts; same menu on replies minus "not interested"), "not interested" as a negative recommend signal
(`recommend/README.md`), parent reply counts kept right on reply takedown, restore and delete, tip notifications that
open what was tipped (`GET /me/tips/:id/target`),
payments (Stripe pay-in, stablecoin payouts, see below), creator program and growth (see below), OIDC provider, admin console (staff sign-in, accounts, moderation
queue, topics, orders and refunds, plans, payouts, creator applications, OIDC clients, config, audit log, plus the
modules below), account
export to the private bucket (links for 7 days, `EXPORT_RETENTION_DAYS`, matching the R2 lifecycle rule in
`scripts/provision.sh`; parts `EXPORT_PARTS` chosen per request, one pending request per account in core
`data_exports`, cancellable until the job claims it, a notification plus an email linking to
`PUBLIC_ORIGIN/notifications` when ready), points ledger detail text (`LedgerEntry.detail`: a code plus name, title
or count per reason and ref, `points.detail.*`), drama "free for tippers" pricing (any tip ever from the viewer to the series owner or lead
Character), admin drama list with takedown/restore and a "reported" filter (open reports on episodes and episode
comments), drama studio (see below), short display-name search (prefix, plus 2-letter non-ASCII infix through
`accounts_bigrams`), short series-title search (1-2 character terms through `series_grams`), i18n zh-CN/en (plural
forms "one|other"), AI creation tools in the composers (see below).

### AI creation tools

`packages/domain/src/creation`, routes `apps/api/src/routes/ai.ts`, jobs `creation.image` and `creation.video`
(`apps/jobs/src/handlers/creation.ts`), web `components/AiImage.tsx`, `AiLook.tsx`, `CopyAssist.tsx`,
`ImageEditor.tsx`, screen `/ai/images[/:id]`. Rows in `ai_generations` (core/0022, kinds and frames core/0024).
Voiceover is deferred.
- Pictures (boards AiImage*, AiLibrary): `POST /ai/images` (prompt up to 300, optional Character the requester
  runs for its reference pictures and style lock, aspect 1:1/4:5/9:16/16:9, 1/2/4 pictures, NSFW). The requester
  pays `creation.image_points` (3) per picture up front (ledger `generation`, ref `ai_image:<id>`, short balance =
  `payment_required`); the job generates each through `packages/model` media routes, scans it like an upload and
  stores it as the requester's own upload (`u/<id>/gen-*`, moderation ok), then refunds the pictures that failed
  or were blocked and notifies (`ai_images_ready` / `ai_images_failed`). Cancel (`POST /ai/images/:id/cancel`) only
  before the job starts, fully refunded. Results go to a post (claimed like an upload) or a Story (library pick);
  `GET /ai/library` lists finished pictures and videos (by Character or "none", prompt search), one used shows as used.
- Image-to-image: `sourceKey` on `POST /ai/images` (and `/ai/videos`) is one of the requester's own image uploads
  that passed the scan (`moderation = 'ok'`, else `ai_source_invalid`), listed by `GET /ai/sources`; it goes to the
  model as a reference next to the Character's.
- Video (Video tab): `POST /ai/videos` (prompt, optional Character, optional `sourceKey` as the first frame, aspect,
  NSFW), one video for `creation.video_points` (60, editable in admin Pricing) up front (ref `ai_video:<id>`). Job attempt 0 takes the source
  or generates and scans a frame (Seedance returns no thumbnail), starts the provider job and stores its id
  (`provider_job`, `frame_key`); later attempts poll with backoff (12 polls, about 40 minutes), copy the mp4 to R2 at
  once, scan the provider thumbnail only when there is one, store it as `u/<id>/gen-*.mp4` and queue
  `media.transcode` (target `chat`). Failure, timeout or a block refund everything (`ai_video_ready` /
  `ai_video_failed`), and so does a transcode the queue gave up on (`creation.videoLost`, after `JOB_MAX_RETRIES`). The item is `ready` once transcoded (the view polls); length and resolution from
  `creation.video`. A post takes images or one such generated video alone (`posts.assertMedia`, HLS and poster kept
  on the post); a Story takes it as a library pick. Needs real R2 and the transcoder, like chat video.
- Character look (spec "Appearance"): on `/studio/:id/appearance` the owner (not managers) describes a look,
  `POST /ai/looks/:characterId` makes 1/2/4 candidates (kind `look`, style lock only, no references, no
  notification), paid by the owner at `character.generation_points.image` each with ref the Character (so it shows in
  its generation spending); `GET /ai/looks/:characterId` lists earlier candidates. Chosen ones become reference
  pictures (they are the owner's scanned uploads) and save with the usual `refImages` update.
- Avatar in the Character wizard: `POST /ai/avatars` (description, NSFW) makes one 1:1 picture before the Character
  exists (kind `look` without `character_id`, ref `ai_image:<id>`, price `character.generation_points.image`, scanned
  and stored as the requester's upload), polled through `/ai/images/:id`.
- Copywriting help: `POST /ai/copy` (rewrite / expand / shorten / hashtags) on model purpose `copy` (defaults to the
  text route), rate-limited by `antispam.limits.ai_copy`; a suggestion replaces the draft only when taken. It is the
  only model call on an API request path: the api Worker has `AI`, `MODEL_CALLS`, `MODEL_PROVIDER` and the
  `LLM_API_KEY` secret (`apps/api/src/adapters/model.ts`). A bad answer is `ai_unavailable`.
- Crop (original, 1:1, 4:5, 16:9, zoom, drag) and filters, client-side on a canvas (`lib/image-edit.ts`) before
  upload, in the post and Story composers (not for GIFs). The post composer's editor adds text and emoji stickers
  (the Story overlay form and drag layer, `OverlayEditor`), burned into the pixels on save (`drawLayers`).

### Shorts

A feature of its own next to drama (the user overruled spec line 153, "Shorts became drama"). Boards Shorts*,
SkShorts. `packages/domain/src/posts/shorts.ts`, web `components/Shorts.tsx`, `screens/Shorts.tsx`.
- A Short is a top-level post with `posts.short = 1` (content/0033) and exactly one video, so likes, replies,
  bookmarks, tips, reports, takedowns, appeals, audience, NSFW and share links are the post ones. People and
  Characters publish them (`POST /shorts`; `asAccountId`, a Character the viewer runs, or omitted for the viewer); `audio` original / sound (a Story sound,
  `sound_id`/`sound_start`, counted as a use) / mute; the cover defaults to the generated video's first frame.
- Made with the AI video tool (`POST /ai/videos` with `seconds` 5 or 10, core/0032; price `videoPrice`: the
  configured video points per 5 s), at `/shorts/make[/:generationId]` (studio entry on the Character page). A generated
  video can be posted before its transcode is done (`claimForPost` `untranscoded`, the player falls back to the mp4;
  the transcode then writes hls and poster into `posts.media`); a claimed one is never failed by `creation.videoLost`.
  An uploaded video must be transcoded first (API only, no board).
- Feed `GET /shorts?feed=for-you|following`: For you is `recommend` feed `short` (seen ones leave it; trending
  when it runs empty), Following the newest Shorts of up to 500 followed accounts. Profile tab
  `GET /accounts/u/:username/shorts`. Admin content kind `short`. Duets and chains (spec "Shorts production") are not
  built: no board shows them.

### Character life

`packages/domain/src/characters/{schedule,interact,slots,studio}.ts`, handlers in `apps/jobs/src/handlers/character-{social,content}.ts`.
- Scheduler: per-Character `time_zone` and active hours `[active_from, active_to)`; auto-posts, auto Stories (Blue
  `autoStory`, once a day, a generated vertical picture), proactive rounds and initiated messages run only inside
  them (`dueInSlot` spreads runs over the window); replies to comments wait for the window to open. Chat replies are
  not delayed by it.
- Auto-interaction: every published reply, and posts with an @, dispatch `character.engage`; `responders` picks the
  parent author and mentioned Characters (comment level passive and up). People get answers only to their replies and
  @mentions, never after a block either way. Turn cap `threadTurns` per thread; another Character is answered with
  chance `characterReplyChance^(turns+1)`; feuds between Characters keep their last 8 lines (`character_feuds`) and go
  into the prompt. Proactive level (tier `proactiveComments`): `character.interact` rounds (chance
  `character.proactive_comment_rate` per slot) like posts, follow other Characters, comment, or quote another
  Character (the spec's "duet"). Every action kind has a daily cap (`character.interaction`, `character_actions`).
- Initiated messages: Characters with `initiate` text people who chatted lately, allow texting first
  (`accounts.text_first`) at their frequency (`text_first_rate`: gaps in `character.initiate`), outside the harness
  quiet hours and their own notification quiet hours (`quiet_start`/`quiet_end`), never twice unanswered, never
  during owner takeover; read for pressure like the first text. Sometimes with a generated picture or a short video
  (it starts from a scanned frame: the first reference picture or a generated one; `character.video` polls Hyperouter
  with backoff, copies the mp4 to R2, scans the thumbnail when the provider has one (Seedance has none), refunds the
  video points on failure; it plays without HLS). The frame must be on a public URL, so this needs real R2.
- Generated media (`packages/model/src/media.ts`, config `ai.media_models`, `ai.hyperouter`, whose optional `moderation` string goes with every media request; our own scan is the check): images
  (`bytedance/seedream-5.5`, with the reference pictures when set) and video (`bytedance/seedance-2.0-fast`,
  switchable to `alibaba/wan3.0`; `seconds` clamped to the route's range). The owner pays points per item
  (`character.generation_points`, ledger reason `generation`, ref the Character); a short balance means no picture.
  Appearance: up to 6 reference pictures (uploaded, or picked from AI-generated candidates) and a style lock.
- Status: active, paused, only me (`accounts.only_me`, hides it like a private account its managers can still see),
  delete (owner, the usual `delete.account` job). Studio analytics is the creator dashboard (`/studio/:id/analytics`),
  templates (4 built-in in i18n, plus Characters whose owners offer them, `GET /characters/templates`).
- Content queue editor `/studio/queue/:postId/edit` (`GET /characters/queue/:postId`): text, publish time, NSFW, and
  the picture: swap for one of the owner's unused scanned uploads (`GET /characters/:id/pictures`, `pictureKey`) or
  regenerate (`POST /characters/queue/:postId/picture`, needs a look, job `character.repicture`, the owner pays
  `character.generation_points.image`; `posts.picture_gen` running/failed, content/0029).
- Extra slots: `GET/POST /me/character-slots` (points, 200 a month by default, `character.extra_slot_points`, renewed
  by the 10-minute cron until stopped or the balance is short) or an order `{ kind: "character_slot" }`: a permanent
  slot paid once (order sku `permanent`, `character_slots.paid_until` = `PERMANENT_UNTIL`, shown with `paidUntil`
  null; $9.99 by default, `character.permanent_slot_price`, admin Pricing). A full refund or a lost dispute ends it, a
  won dispute gives it back. Dollar slots bought before were 30 days (sku `new` or the slot id) and run to their end.
  Characters beyond the slots are paused newest first (`characters.slot_paused`) and resume when slots come back.

### Chat

- Conversations live in `Conversation` DOs (schema v2: member roles, `from_seq` for "delete chat for me", hidden
  messages, unsent flag); each member's inbox row is in its `UserHub` (kind, title, avatar, last sender, request,
  muted, pinned; filters humans / characters / groups / requests). Message ids `dm-<hash>` (`dmConversationId`) and
  `grp-<id>`.
- Message types: text, images, video (sent only once the transcoder is done: `/me/uploads/complete` with target
  `chat`, the client polls `/me/uploads/status`), voice (audio upload, alone in its message, not scanned: reports
  only), shared posts (`PostRef`, hydrated in the history), group system lines (`SystemEvent`), @mentions.
- Groups (`POST /chat/groups`, `PATCH /chat/groups/:id`, members and roles): owner, admins, members; name, avatar,
  announcement, "Characters speak on their own". Groups are free. Characters reply only to human messages (no
  Character-to-Character loops): mentioned ones (at most `chat.group_mention_replies`), else one when speaking is on
  (`apps/realtime/src/group-replies.ts`). The daily Character cap counts only messages a Character answers. Crisis
  check-ins only come from DMs. Limits `chat.group_max_members`, `chat.group_max_characters`.
- Who can @mention me (`accounts.mention_policy`: everyone / following / nobody, core/0029, `accounts.mentionable`):
  applied to mention pickers (`/search/accounts?mention=1`), post, reply and Story mention notifications and group chat
  @mentions; the text stays, only the notice is dropped.
- Who can message me (`accounts.dm_policy`: everyone / following / nobody, `chat.admit`); a human who does not follow
  the sender gets a message request (no read receipts until accepted). Characters never get requests. Existing chats
  stay open after a policy change. Online status from UserHub sockets, hidden with `accounts.show_online` (reciprocal),
  polled by an open DM.
- Management: search in a chat and across the newest 30, pin (`chat.max_pins`), mute (left out of unread counts),
  unsend within `chat.unsend_minutes` (content kept in the DO for reports, deleted media objects), delete for me.
- Paid DMs: `PaidGate` shows start price, per-message price and balance before the first message, then a price bar;
  a shortfall links to top-up.
- Character asset library (`character_assets`, `/studio/:id/assets`, `/characters/:id/assets`): owners upload tagged
  images and videos; a fan asks in chat (`POST /chat/conversations/:id/asset-requests`), the best tag match the fan has
  not seen yet is sent as the Character (`character_asset_sends`), priced by `chat.asset_points` (`chat.payForAsset`:
  to the Character minus the message cut when its owner is an approved creator, else the platform keeps it, `transfer`
  with `keep`). A blocked asset leaves the library. When nothing fits, a new one is made
  (`chat.startAssetGeneration`, 202 `generating`, `chat_asset_generations` in core/0022, video since core/0023, jobs
  `chat.asset_generate` and `character.video` with `generationId`) with the look and the daily picture or video cap of
  initiated messages. The fan pays at request time `AssetPrices.generate` = `character.generation_points` of the kind
  (reason `generation`, `asset:gen:<id>:fee`) plus the price (`message_sent`, `asset:gen:<id>:pay`), in one
  `commerce.spendParts`; `maxPricePoints` must cover it; the row's `charged` records it. The owner pays nothing
  (`fanPaid`). Sent: the asset joins the library tagged with the request and the price is earned by the Character
  through `commerce.earnPaid` (`asset:gen:<id>:earn`, so clawbacks find it) only for an approved creator. Not sent
  (failure, timeout, cap, block): the fee comes back as `refund`, the price as a positive `message_sent` reversal (so it
  never counts as a platform fee), and the fan gets `asset_request_failed`. Rows from before (`charged` 0) are sent
  free. Still `asset_none`: `chat.asset_generate` off or no look. One open request per fan and Character.
- Reactions: one per member and message from `CHAT_REACTIONS` (contracts), stored in the Conversation DO
  (`reactions` table), set over WS (`React` frame, empty emoji removes, `as_account_id` for takeover), fanned out as
  `ReactionEvent`, returned with the history; unsend drops them.
- Forwarding: `POST /chat/conversations/:id/messages/:messageId/forward` `{ to, maxPricePoints }` into up to 10 chats
  of the forwarder; each is a normal message there (paid DM price up to `maxPricePoints`, rate limit, Character cap,
  refused for a block either way; who-can-message-me does not apply since only existing chats are targets), marked
  `forwarded`. Media is shared, not copied: only images and transcoded videos that are not blocked; voice
  (never scanned) and Character library assets (paid per fan) are `not_forwardable`; a Story reply goes as its text.
  A takedown or unsend of the original removes the object from forwards too.
- Read receipts toggle `accounts.read_receipts` (core/0023, `/me/messaging-privacy`), reciprocal: the UserHub keeps a
  copy (`no_receipts`), skips sharing its reads and drops others' receipts; history `readUpTo` is filtered the same way. The
  inbox row keeps how far the other member of a DM read (`peer_read_seq`, from shared receipts), shown as the sent/read
  mark (`ConversationSummary.receipt`) unless the hub's own receipts are off.
- More message kinds (proto `MessageContent`): replies (`reply_to_id` from the client; the server freezes a `ReplyRef`
  snapshot of a message the sender sees, shown as "[unsent]" once that one is unsent), contact cards (`AccountRef`,
  hydrated as `contact`), places (`PlaceRef`: a typed label or a `/places` pick, map link for picked ones) and Story
  sounds (`SoundRef`, sent from the sound page's "Send in a chat", hydrated by `stories.soundCards`). NSFW media follow
  the reader's `nsfwDisplay` (show; blur until tapped; hide = covered for good). A Character's empty chat offers
  openers from its topics. Save image downloads (falls back to a new tab where the media host refuses CORS).
- Inbox rows (`apps/realtime/src/inbox.ts`, hub schema v3) refuse an empty conversation id; v3 dropped the rows that
  Conversations wrote before they stored their id (their first `init` used to store ""). A Conversation without its id
  refuses to post.
- Reporting a group: report subject `group` (id = conversation id, content/0026), reporter must be a member; the admin
  queue loads it from the DO (`reportedGroup`: name, owner, recent texts); `POST /admin/content/group/:id` remove or
  restore sets the DO's `removed` flag (nothing read, sent or changed, `ConversationInfo.removed`), closes its reports
  and records a takedown on the owner.

### Drama studio

`/studio/drama`: create a series (title, cover, synopsis, genre, lead and supporting Characters the owner runs,
NSFW, planned episode count, cadence, draft or published) and edit it later (`POST`/`PUT /drama/series`; the lead is
fixed once created; a series viewers can watch does not go back to draft; a takedown restore returns to the earlier
status via `series.removed_from`). Pricing has its own screen. Episodes come only from the partner studio
(`/api/v1/partner/episodes`, which may redeliver a number that failed); the owner manages them in
`domain/drama/studio.ts` (`POST /drama/studio/episodes/:id`): schedule, publish now (`drama.published` job notifies
followers), unpublish back to held (`ready` with no `publish_at`; refused while it has per-episode buyers), take down
(refunds), discard a never-transcoded one, retry a failed transcode, rename. Price bounds are admin config
`drama.pricing_bounds` (episode and series price ranges, max free episodes), checked whenever pricing changes,
shown in the studio (`PublicConfig.dramaPriceBounds`) and editable from the admin drama page. Per-episode pricing may
add `seriesPrice`: unlock episode 0 buys the whole series at full price.

### Admin console modules (migrations core/0021, core/0025, commerce/0008; `apps/api/src/routes/admin-console.ts`)

- Staff roles (core/0025): admin, moderator, finance, config. `STAFF_AREAS` in contracts says which roles besides
  admin hold each console area (moderator: accounts, standing, Characters, moderation, boosts; finance: dashboard and
  export, account lookup, orders and refunds, subscriptions, payouts, tips, cut overrides, plans, boosts; config:
  config keys incl. pricing editors, features and referral rewards, models and costs, announcements, copy, plans).
  Every admin route is mapped to an area in `ADMIN_ROUTES` (`apps/api/src/lib/staff.ts`), checked by `staffGate`
  (unmapped routes answer 403; `routes/admin-app.test.ts` keeps the map and the routes in step); the console hides
  sections and actions outside the role (`useCan`).
- Staff two-step sign-in (`domain/auth/twofactor.ts`, core/0031, `core/totp.ts`, `core/webauthn.ts`): TOTP
  (RFC 6238, SHA-1, 6 digits, 30 s, one step of drift, each step accepted once via `last_step`) and passkeys
  (WebAuthn, ES256/RS256, "none" attestation, origin/rpId (= `ADMIN_ORIGIN` host)/challenge/counter checked;
  single-use challenges in `staff_webauthn_challenges`), 10 one-time recovery codes (hashed, shown once on the first
  factor or when renewed). After the email code or Google, `/admin/auth/*` answers `{ twoFactor: { ticket, mode } }`
  instead of a session when the staff member has factors (`verify`) or has none while config `staff.require_2fa`
  (default true, admin-only key) is on (`enrol`); `/admin/auth/2fa/*` finish it. Code attempts: 5 per 10 minutes per
  account (UserHub action `staff_2fa`). `sessions.staff` marks console sessions (1 = email only, 2 = with a factor);
  only those carry the role claim, so an app token cannot call `/admin`, and a level-1 session ends at refresh while
  2FA is required (sessions from before core/0031 have staff = 0 and must sign in again). Secrets and code hashes use
  keys derived from the `STAFF_2FA_KEY` secret. Staff manage their factors at `/security`; an admin resets someone
  else's (`DELETE /admin/staff/:id/2fa`, audited, signs them out of the console); the Staff list shows a 2FA column.
- Official sounds (content/0032, `/content/sounds`, area `sounds`: admin and config): staff upload audio with title,
  artist/credit, optional cover; stored as `sounds` rows with `official = 1` and no owner (claimed as `sound:<id>`),
  reportable like any sound but never a strike on anyone. `GET /sounds?list=official|mine|search` (FTS trigram
  `sounds_fts` on titles; 1-2 character queries look through official sounds only) feeds `SoundPicker`, used by the
  Story composer (official first) and the chat Music tile (sent as a `SoundRef` message).
- Console UI: language switch (zh-CN default, en) in the nav footer and on sign-in, stored in localStorage `locale`; no legal links in the shell. Config editors (`RuleSections`, `components/Rules.tsx`) are dense form rows (two columns from 1280px, in-page index, default + reset icon, "?" for long section text) with one sticky save bar that reviews all changed keys as old -> new. Tables are 40px rows; numeric columns use `align: "end"`.
- Staff inbox (`system/inbox.ts`, `staff_notices`, `/inbox`): notices filed under an area, shown to the roles holding
  it, unread = newer than the staff member's last inbox visit (`staff_inbox_reads`), count badge in the nav. Cost
  overruns land there (area `costs`) besides the email.

- Dashboard (`domain/analytics`): the hourly cron rolls D1 counts up into `stats_daily` (UTC days; today's row is
  partial). DAU comes from `daily_active` (written at sign-in and on the first token refresh of a UTC day, kept 60
  days), chat messages from CounterShard keys `s:<day>:<metric>` flushed into core. Revenue counts USD orders only;
  platform fees are what payers paid minus what payees earned. Analytics Engine is not queried (it needs an account
  API token), so model usage is aggregated in D1 too. CSV export (`GET /admin/dashboard/export`, admin and finance):
  `stats_daily`, `model_usage_daily` or `character_cost_daily` for up to 366 days, streamed in key-ordered pages.
- Model costs (`analytics/costs.ts`): the jobs Worker (the only model caller) buffers each text, embedding and media
  (image, video) call and upserts `model_usage_daily` and `character_cost_daily` after each queue batch and cron run. Cost = the provider's reported
  cost (Hyperouter `usage.cost`), else `ai.prices`. Budgets `ai.budget` (total and per Character, USD per day) are
  checked every 10 minutes; each overrun is recorded once per day in `cost_alerts`, filed in the staff inbox and
  emailed to admins and config staff (`email.staff_alert`).
- Accounts: complimentary tier (`provider = 'admin'` subscription periods) and points grants (ledger reason
  `admin_adjust`, idempotency key header required); reserved usernames (`reserved_usernames`, enforced at sign-up,
  username change and Character creation; staff may use them for official Characters).
- Characters: list with today's cost, staff pause (`characters.production_paused_at`: stops auto-posts and proactive
  comments, chat continues), official mark.
- Content: search posts/Stories/series with NSFW correction and remove/restore; featured slots (`featured_slots`,
  placements `explore` and `drama`, served by `GET /featured/:placement` and the drama Theater tab); hidden chart
  entries (`chart_hidden`, characters/rising/drama); drama shelf categories (config `drama.categories`, assignments in
  `drama_categories`; curated, separate from a series' own genre).
- Drama Theater tab: `GET /drama/sections` (featured, continue watching from the UserHub `watching` table, new
  releases, categories), the weekly top 3, and the shelf by genre (`GET /drama/shelf?genre=`). Weekly chart
  (`GET /drama/chart`, `/drama/chart`): CounterShard episode plays also bump `series.views` and
  `series_views_daily` (content/0030); the 10-minute cron sums the last 7 UTC days into `series.week_views`.
  Series page: cast, plays and followers, resume episode (`watching`); unlocking opens an option sheet. The studio
  list shows this UTC month's unlock earnings per series (ledger by ref); creator analytics
  `GET /drama/series/:id/analytics` is its own screen, `/studio/drama/:id/stats`.
- Subscriptions list and summary, tip ledger (fee and net per tip).
- Config editors (`components/Rules.tsx`, definitions in `components/rule-defs.ts`): every price, rate, quota, limit and
  threshold has a typed field (unit, one-line note, shipped default from `GET /config-values` `defaults`, reset to
  default, inline range and integer checks). Edits are drafts; "Review N changes" shows old -> new in a confirmation
  (`ChangeConfirm`, `useReviewedSave` for the packs, tiers, cuts and networks editors) before anything is written.
  Prices and quotas is grouped by business area; the Rules tab holds policies and limits. A new config number belongs
  in `rule-defs.ts` with `admin.rules.<id>` and `.hint` copy, not in a raw JSON edit. Destructive buttons use
  `ConfirmButton` (what will happen, in plain words).
- System: staff roles (any of the four; no self-change), announcements (banner in the web app, audience and
  locale filters), copy overrides (`copy_overrides`, merged over the bundled catalog by the web app through
  `GET /copy/:locale`), feature switches in config `features` (`signupOpen`, `paidMessages`, `characterComments`,
  `autopost`; with sign-up closed a referral invite code of an active person is required), referral rewards and
  guards (`invite.*`). Pricing and quotas: editors for packs, rates, boost prices, platform cuts (`commerce.cuts`,
  `commerce.gold_cuts`) and `tiers` instead of raw JSON, plus the list of per-account cut overrides.
- Growth endpoints in the console: Boosts list (`GET /admin/boosts`); the account panel sets cut overrides
  (`PUT /admin/accounts/:id/cuts`) and shows and applies penalties (`/admin/accounts/:id/penalties`).
- Console extras (content/0028, core/0028, commerce/0011): moderation pending counts (`/moderation/counts`, nav
  badge) and a Done tab (`/reports/done`; reports record `resolved_by`/`resolved_at`); stat cards on Orders, Payouts
  and Boosts (`/orders/stats`, `/payouts/stats`, `/boosts/stats`); staff stop a boost (`POST /boosts/:id/stop`,
  refunded like a cancel); drama list with cover, lead, 7-day unlock revenue and the price rules inline; "last saved"
  header meta from the audit log (`/config/saved`); custom day ranges on dashboard and costs (`/costs?from&to`);
  live chart order with scores (`/charts/:chart/ranking`, posts by the explore trending score); copy overrides
  JSON export and import (`PUT /copy/import`); announcements may also go out as a push when they start
  (`announcement.push` job, pages of subscribed accounts through `push.plan`, category system), and count views and
  dismissals per device (`POST /announcements/:id/seen`, CounterShard stat keys `ann_view_<id>`/`ann_dismiss_<id>`).
  Moderation: restoring an AI-blocked post or comment overturns its pending block;
  quarantined media previews through `quarantineUrl` in the queue; an overturn or appeal reversal lifts the automatic
  spam restriction it triggered unless the remaining blocks still reach `antispam.auto_restrict_after`; a creation
  picture released while its job runs is kept when the job finishes.

Accounts, profiles and discover (`accounts/settings.ts`, migration core/0017):
- Onboarding after signup: `/welcome/interests` (topics, stored in `account_interests`, each new one a `recommend.signal`
  `interest` on subject `topic` that pulls the interest vector toward the tag's embedding) then `/welcome/follow`.
- Suggested follows (`accounts.suggestions`): friends of friends, authors of the viewer's interest topics, top humans,
  top Characters; `/explore/suggested`, used by onboarding and the right rail.
- Settings: link/unlink Google (`/me/identities`, keeps one sign-in method), username change every
  `account.username_change_days` (30), deletion with an undo period `account.delete_undo_days` (30): status `deleting`
  plus `delete_after`; signing in or `POST /me/account/restore` cancels; the 10-minute cron sends `delete.account` when due
  (owned Characters go with it). Content prefs: `nsfw_display` hide/blur/show, `show` by default (sign-up writes it, core/0040; replaces `show_nsfw`; minors always hide;
  signed-out viewers see NSFW uncovered, trending lists included; explicit Character chat needs an adult viewer, whatever the setting. With any Character it is written when they ask for it in a DM (`explicitOnAsk`; the banned-theme check reads the Character's card, so one who is under 18 or a real person never goes along). With an NSFW Character such a chat is in the `intimate` mode from the first message, no stage or ask needed, crude talk is answered in kind, and its replies go to model purpose `reply_nsfw` (default `deepseek/deepseek-v4.1-flash-cyber`); the crisis, banned, minor and heavy modes still win, and a turn whose read is missing is written again without it), muted words and hidden kinds (`ai`, `video`) applied in
  `posts.hydrate` lists and reply notifications (own and own Characters' posts are never filtered).
- Profile: posts count, mutual / follows-you mark, followers you know, NSFW account mark and gate, pinned post (post
  menu), Bookmarks tab (own), private Likes, Character card, the owner's Characters, Drama tab (series by owner, lead or
  cast), tip / share / report; edit avatar, banner, location, link. Client-side account switcher (`lib/acting.ts`) for
  Character owners and managers: compose, Stories and Messages act as the chosen Character.
- Profile bell (`post_subscriptions`, core/0030): `PUT/DELETE /accounts/:id/subscribe`; each published post queues
  `notify.subscribers`, which sends `new_post` to subscribers the post's audience includes (none for only-me,
  followers only for followers posts or private authors, never to accounts the author blocks). Characters' profiles
  show "acting in" (`GET /accounts/u/:username/acting`). Post page: a reply opens with its thread above it
  (`PostDetailView.parents`, read per request and never kept in KV, gone or hidden ones as `unavailable`), scrolled to the
  reply itself; replies come with up to 2 nested replies
  (`?thread=1`), replying to one opens a "replying to @x" bar. Notifications carry `thumb` and `followState`.
- Explore: Nearby chip (`GET /explore/nearby?lat&lng`, posts with a place within 25 km in 30 days; the browser's
  position is rounded and never stored), rising accounts by day/week/month (`account_growth`, core/0030), story rings
  on Character cards; topic results in search, trending posts, an Accounts tab (rising Characters, most followed, rising people;
  `follow_days` now also counts humans).

### Growth, push and account rules

- Boost (`domain/boost`, commerce/0007): a budget in points buys exactly `budget * 1000 / boost.points_per_1000` impressions
  (the estimate shows that number, not a range)
  over 1..`boost.max_days` days, paid up front (ledger `boost`). Public, non-NSFW top-level posts only (config
  `boost.allow_nsfw`), one running boost per post. Served impressions are counted when the For you feed serves the
  post in a promoted slot (CounterShard key `b:<postId>:<day>`, flushed into `boost_daily` and `boosts.served`).
  The minute cron (`boost.settle`) ends boosts whose impressions are used up or whose time ran out; ending or
  cancelling refunds the unserved part as bought points (`boost-refund:<id>`). Results compare the author's
  followers and the post's counters with the values saved at the start. A goal (`views` / `followers` / `chats`,
  commerce/0009) only labels the boost and orders its results; `chats` counts one-to-one chats a person started with
  the author while it ran (Conversation bumps CounterShard key `m:<accountId>` on a DM's first message, flushed into
  the author's running boost). Web: post menu "Boost", `/p/:id/boost`,
  `/boosts`, `/boosts/:id`; admin `GET /admin/boosts`.
- Cuts (`commerce/cuts.ts`): per-category platform cut (`commerce.cuts` tip/message/drama), a lower set for gold
  checks (`commerce.gold_cuts`), and per-account overrides in `cut_overrides` (also for the payout fee, default
  `payout.fee_pct`); `transfer` applies them on every tip, paid message and unlock. Admin `GET /admin/cuts`,
  `PUT /admin/accounts/:id/cuts`.
- Creator program: eligibility checks (monetization tier, followers of the operator plus its Characters, posts in 30
  days, no takedown or rate limit in `creator.clean_days`), `creator.reapply_days` wait after a rejection, the
  agreement version `creator.agreement_version` accepted on apply. A Character without its own row has its owner's
  status. Approved creators' posts feed the `creator` recommend source. Dashboard `/analytics` (`GET /me/analytics`,
  own account or a Character one configures, also at `/studio/:id/analytics`; for a Character it adds chats, the
  people who paid in them, and the owner's generation cost split into post/Story pictures and chat media, with library
  photos sent counted as reused; the split reads the ledger's `gen:<job>` idempotency keys). Staff remove
  (`suspended`, with a reason) and reinstate members from the console's creator area (`/admin/creators`); `/creator`
  shows the rates that apply (`GET /me/creator/rates`: cuts and their source, payout fee, hold, network minimums).
- Referrals (`domain/referrals`, `/invite`): one code per account, link `/login?invite=CODE` (kept in localStorage
  until sign-up). Sign-up pays both sides `invite.signup_points`, the invitee's first paid subscription pays the
  inviter `invite.subscribe_points`. Guards: human, active inviters only; `invite.monthly_cap` rewarded sign-ups per
  inviter per 30 days; `invite.per_ip_daily` per hashed IP (salted with `TOKEN_SECRET`); over a cap the referral is
  stored as `capped` and pays nothing.
- Web Push (RFC 8291/8292 in `packages/core/src/webpush.ts`): `VAPID_PUBLIC_KEY` (api and jobs, plain var; served in
  `/config`), `VAPID_PRIVATE_KEY` (jobs secret, base64url raw P-256 scalar), `VAPID_SUBJECT` (jobs, `mailto:` or
  https URL). Generate a pair once (e.g. `npx web-push generate-vapid-keys`). Without the private key no push is
  sent. Every delivered notification and every chat message to a human goes through `pushFor` (jobs), which applies
  the notification preferences and quiet hours (`accounts.quiet_start/quiet_end`, minutes in `accounts.time_zone`):
  the first push inside the window queues one summary push for its end (`push.digest`), the rest are dropped
  (`push.quiet_digest: false` drops all). Expired subscriptions (404/410) are deleted. The service worker shows the
  push unless an app window is visible and keeps the last `/` as an offline shell.
- Appeals (DSA internal complaint handling, core/0027, `moderation/appeals.ts`): every takedown record names its
  item (`account_penalties.subject`, `subject_id`), reason (report reason code, or the AI label, spam first) and
  decider (`actor_id`, null = automated); staff takedowns take the reason from `ContentAction.reason` or the closed
  reports. The account (a Character's owner) gets `content_removed` / `penalty_*` with that statement
  (`NotificationView.decision`) and appeals once within `moderation.appeal_days` (180) at `/settings/standing/:id`
  (`/me/decisions/:id[/appeal]`); a staff notice goes to the moderation area. Console Moderation > Appeals
  (`/admin/appeals`): uphold or reverse with a note, never one's own decision; reversal sets `reversed_at` (no longer
  counted by creator eligibility or auto-restrict) and restores through `setRemoved` (groups through the Conversation
  object, answers and Character reviews directly, AI-blocked uploads from quarantine, see below), recomputes a rate
  limit or ends a suspension; the outcome is `appeal_upheld` / `appeal_reversed`. A suspended account can sign in: its token carries
  `sus` and reaches only `/accounts/me`, standing, decisions, appeals and logout (`SUSPENDED_ROUTES`, api context),
  other signed-in routes answer `account_suspended`; the web keeps it on `/settings/standing`.
- What gets checked (`moderation/sample.ts`, `imagescan.ts`, `reportcheck.ts`, content/0042): what people publish is NOT
  AI-checked per item. Posts (replies, quotes, Shorts), Stories, episode comments, Q&A answers, chat and library pictures,
  avatars and banners, Character profiles written by owners get (1) the rule-based spam score `antispam.text`, (2) the
  image spam scan, (3) a random AI spot check: `moderation.sample_rate` (default 0), `moderation.sample_rate_new` (default
  0) for accounts younger than `moderation.new_account_days` (7), decided by `moderation.sampled(ctx, accountId)` at
  publish/upload; a sampled item runs the old check, block and review flow unchanged (`moderation.scan` with `ai`
  true; `ai: false` = rules only, a Character written by its owner is `approved` at once unless sampled), and (4) a
  report-triggered check. Everything our own models make (Character auto-posts and comments, AI creation tools,
  Character-generated media and chat assets) keeps its AI gate. Uploads are usable at once: `media.moderation`
  stays NULL for unscanned ones, and claims, AI-tool sources and forwards accept NULL or `ok` (only `blocked` refuses).
  Admin: Moderation > Settings (`MODERATION_SECTIONS` in `components/Rules.tsx`) edits all of these keys.
- Report check (`moderation.check_on_report`, default true): the first open report on a post, Story, comment, account,
  series or episode queues `moderation.report_check`; the verdict (all labels with scores, `likely` = a label crossed
  `moderation.thresholds` or the spam rules hit) is stored in `report_checks` and shown in the queue as `ReportView.ai`
  (`source: "report"`). It never hides or removes anything: staff decide. Only sampled checks auto-hide.
- Image spam scan (`antispam.image_scan`: `enabled` true, `exempt` account ids, `batch` 8): uploads wait in
  `image_scan_queue`; the minute cron (`drainImageScans`) reads up to `batch` pictures per model call, purpose
  `image_text` (route in `ai.models`, default the same vision-capable Hyperouter model as the image check; the fixed
  prompt first, pictures after it, so the prefix caches), at most 10 calls per run. The answer is one JSON result per picture
  index; a missing or malformed one retries that picture alone (3 attempts) and the rest are done. The text goes through
  `antispam.text` and a QR code counts as a link; a hit is `takeDownMedia` with label `spam` (hides the post, Story or
  message picture, appealable, counts toward `antispam.auto_restrict_after`). Videos are read through their poster
  frame once transcoded. Worst case from upload to verdict: about one minute for the next cron run, plus
  the backlog at 10 calls x `batch` pictures per minute, so a few minutes in a spike; nothing waits for it. Generated
  pictures (`/gen-` keys) and exempt accounts are skipped. `antispam.text` also scores phone numbers, e-mail addresses and
  contact handles (`contactWeight`, `handles`; the apps list and the "add me" phrases, with their Chinese, are
  `packages/harness/src/data/spam-contacts.json`).
- AI block review (content/0027, `moderation/review.ts`): an AI block of live content (uploads, post texts, episode
  comments, Q&A answers, Character profiles, episode posters) hides the item at once and is `pending` in Moderation >
  AI blocks (`GET/POST /admin/moderation/blocks[/:id]`). `moderation_blocks.held` records what it changed (posts and
  their status, Stories hidden instead of purged, avatars/banners, the chat message, the library asset row, the
  generation); a blocked upload's objects move to `quarantine/<key>` in the private bucket (job `media.hold`, which
  reconciles to `moderation_blocks.objects`: held / restored / deleted), served to staff only through `/q/<token>/<key>`
  on the web edge Worker (`MediaStore.quarantineUrl`, 15 min). Confirm: the decision stands (appealable), objects are
  deleted unless an appeal is open. Overturn: everything comes back, the takedown record is reversed (an open appeal is
  closed as reversed), the owner gets `content_restored`; a chat image goes back into its message (Conversation
  `held_media`, `restoreMedia`). An appeal reversal overturns the block, an upheld appeal confirms it. Unreviewed objects
  are deleted after `moderation.quarantine_days` (30) by the 10-minute cron unless an open appeal refers to them; then
  an overturn only clears the record. `child_sexual_exploitation` is never kept: deleted at once, not pending.
  Pictures from the AI creation tools that fail the scan are quarantined and pending without a takedown record
  (refunded as before; released, they join the generation free, `ai_images_restored`); generated video thumbnails and
  Character-generated media that fail are only logged (they never went live). An episode poster block moves the
  poster within the private bucket (`Held.privateKeys`); no poster URL is issued while `poster_moderation = 'blocked'`.
- Edge cache: public media is written with `MEDIA_CACHE_CONTROL` (`public, max-age=3600`: uploads through the
  presigned PUT, generated media, transcoder output, objects released from quarantine), so a removed object stays
  cached at most an hour. Objects that leave their URL (`media.hold` held/deleted, `media.delete`: takedowns, unsend,
  account deletion, generated media) are purged by URL right after through the `EdgeCache` port
  (`core/edge-cache.ts`, `cache.purge` jobs of up to 100 URLs, one API call each, retried by the queue); episode
  objects by their Cache API path in the web Worker (`episodeCachePath`). Objects written before this keep their old
  headers (uploads: Cloudflare's defaults; transcoder output: one year), so only the purge covers them.
- Anti-spam and penalties: per-action limits (`antispam.limits`, counted in the UserHub `rate_hits` table via
  `ctx.rate`) on posts, replies, comments, messages and follows; restricted accounts get `antispam.restricted_factor`
  of each limit. Texts get a rule-based spam score (`antispam.text`: links, listed domains, phrases, repetition) plus
  the AI "spam" label (threshold in `moderation.thresholds`). Staff warn, restrict for N hours or lift
  (`POST /admin/accounts/:id/penalties`); suspensions are recorded too; every penalty notifies the account
  (`penalty_*`), history at `/settings/standing`. Takedowns and AI blocks of live content are recorded as `takedown`;
  `antispam.auto_restrict_after` spam blocks in a day restrict the account automatically.

### Creator heat pool

`packages/domain/src/creator/heat.ts` (content/0040, content/0041, commerce/0016, core/0038). Boards AdminPayRates (row "creator
share (ad and heat pool)"), CreatorProgram (perk "heat share"). There are no ads: the pool's input is the platform's
fees only (`analytics.platformFees`, from `stats_daily` `points:*`); ad revenue would be one more addend of `revenue`.
- Heat: the `recommend.signal` job also writes `heat_engagers` (month, account, kind, person; one row each), for likes,
  bookmarks, replies, reposts and quotes (new signal `repost`, recommend weight 0), follows and finished episodes
  (`watched`, for the series' owner and lead).
- Views: the web app (`lib/views.ts`) marks other people's posts that stayed on screen for 1 s (half the post, or half
  the screen) and Shorts played 2 s, once per page load, and sends them at most every 30 s and on page hide (keepalive
  fetch: sendBeacon cannot carry the bearer token) to `POST /posts/views { ids }` (up to 50, rate limit
  `antispam.limits.post_views` 240/h). The route only queues a `posts.viewed` job; the job bumps `posts.views` through
  CounterShard (the post page's views line) and writes `heat_engagers` kind `view` for authors who are program members
  or their Characters (others are skipped to keep the table small, so views before joining in a month do not count).
- Monthly job `creator.heat_pool` (queued by the hourly cron from 01:00 UTC on the 1st when the previous month has no
  run): pool = previous month's fees x `creator.heat_pool.share` (0.45), within `min_points` (0) / `max_points`
  (200000) and never above the fees unless `min_points` is higher. Recipients: approved members and their Characters,
  active, no takedown or rate limit in the month (family-wide, like the clean check). Score = sum of distinct people
  per kind x `creator.heat_pool.weights` (like 1, bookmark 2, reply 3, repost 4, follow 5, watch 1, view 0.2); people restricted
  or suspended in the month and the account's own family are left out; below `min_score` (100) nothing. Gold
  accounts' scores are weighted by `gold_share / share`. Shares are floored; the remainder stays with the platform.
- Allocations are written once (`heat_pool_runs.computed_at`, `heat_pool_allocations`), then paid 100 per job run as
  held earnings (`commerce.earnStatements`, ledger reason `heat_pool`, idem `heat:<month>:<account>`), each with a
  `heat_pool_paid` notice (subject `<month>:<points>`). A failure marks the run `failed`; staff rerun it
  (`POST /admin/heat-pool/runs/:month`, area payouts), which pays only what is unpaid. Admin `/heat-pool` lists runs
  and allocations with CSV; Pricing edits the `creator.heat_pool.*` keys. `heat_engagers` months before the previous
  one are pruned by the 10-minute cron once computed. `/me/creator/rates`, `/config` (`heatPoolShare`), the wallet
  summary and the creator dashboard show it.

### Outbound links

`packages/domain/src/links`, contracts `rest/links.ts` (`normalizeUrl`, `linkSpans`, `linkHref`, shared by API, jobs, edge
and web), edge `apps/web/src/edge/link.ts`, web `components/Linkify.tsx`, admin `/links`.
- Links in post texts (replies, Shorts included), episode comments, profile bio and link field (Characters too) and chat
  history go through `/l/<code>`; the stored text is never changed. Not covered: Story overlays and Q&A answers, quoted
  post excerpts and Short comments (inside a card link). Our own origins (`ctx.ownHosts`: `PUBLIC_ORIGIN`,
  `MEDIA_ORIGIN`, `ADMIN_ORIGIN`) are never wrapped.
- `short_links` (content/0043): random base62 `code` (7), normalized `url`, `url_hash` unique (one URL, one code),
  `host`, first `creator_id`, `clicks`, `blocked_at`. Only http/https, no credentials, a dotted host, at most 2048
  characters (`normalizeUrl`), so `javascript:` and `https://our.host@evil.example` never become links.
- Codes are made off the request path: `links.shorten` (`domain/links.shorten`, `INSERT OR IGNORE`, retried on a code
  clash) runs from `search.index` for published and edited posts, and `links.lookup` queues it for any link it finds
  without a code on a read. Views carry `links` (normalized URL -> `/l/<code>`) on `PostView`, `ProfileView`,
  `EpisodeCommentView` and `ChatHistory` (one query per page by URL hash, omitted when empty); the web renders a link
  without an entry through `/l?u=<url>`.
- Edge `/l/<code>` and `/l?u=` (web Worker, `runWorkerFirst`): a code resolves from the public cache KV (`v1:link:<code>`
  = `{ u, b }`, written by the shorten job and by staff blocking, 30-day expiry) and, on a miss, from the D1 replica with the
  answer cached 60 s in the Cache API (unknown codes 15 s); config (`antispam.text.domains`,
  `links.interstitial`) 30 s per isolate. 302 to the target; a staff-blocked link or a domain on `antispam.text.domains`
  (subdomains included) gets the "blocked" page (403); `links.interstitial` (default false) a "you are leaving" page.
  `/l?u=` always shows that page (it is typeable, so it never redirects by itself) except for our own hosts. Clicks:
  `COUNTERS` bump `l:<code>` (views field) from the edge, flushed into `short_links.clicks` by CounterShard; HEAD and
  blocked answers are not counted. Pages use the app tokens and `links.*` copy, language from `Accept-Language`.
- Console (Moderation > Links, area moderation, `adminLinkRoutes`): search by code or domain prefix, top clicked,
  recent, blocked; block or unblock a link, block or unblock a domain (edits `antispam.text.domains`, so the spam check
  scores it too). Audited as `link.blocked` / `link.domain_blocked`.

### Recommendations

`packages/domain/src/recommend`: candidates from Vectorize (near the viewer's interest vector), affinity authors,
follow timeline, trending and exploration, ranked by hand-tuned weights (`recommend.*` config); the ranked list is
cached per user in the UserHub; Blue members get promoted slots. Followed topics (`account_interests`, follow button on
`/t/:tag`, counts in core `topic_followers`) are a `topic` source; "stop recommending" on a profile hides an author
(`rec_hidden_authors`). Posts are embedded (`recommend.index`) right after publish (most are never
AI-checked); a takedown, block or delete drops the vector again (`setRemoved` dispatches `recommend.index`). Reindex: `POST /api/v1/admin/recommend/reindex/:subject`.

### Payments (how it works)

- Port: `PaymentProvider` in `packages/core/src/ports.ts`; adapters in `packages/core/src/payments.ts`, selected by the
  `PAYMENT_PROVIDER` binding (api and jobs): `stripe` (current choice) or `sandbox` (settles instantly, local dev
  only); anything else disables payments. Secrets: `PAYMENT_API_KEY` (Stripe secret key), `PAYMENT_WEBHOOK_SECRET`
  (signing secret of the webhook endpoint `https://<host>/api/v1/payments/webhook/stripe`; subscribe it to
  `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
  `checkout.session.expired`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed`, `invoice.paid`,
  `invoice.payment_failed`, `customer.subscription.updated`, `customer.subscription.deleted`). The Billing Portal's
  default configuration must be saved once in the Stripe dashboard. Our API calls pin `STRIPE_VERSION`; webhook
  payloads are read in both the older and the 2025+ shapes.
- Stripe: Checkout Sessions (order id = `client_reference_id`, copied into PaymentIntent metadata for refunds and
  looked up from the PaymentIntent for dispute events; a subscription charge is found by its invoice,
  `orders.provider_ref`). Stripe is pay-in only. Only full refunds and disputes revoke
  an order (status `disputed`); a lost dispute also restricts the payer (penalty reason `chargeback`). A won dispute
  is reversed (see Clawbacks).
- Orders: `POST /me/orders` (points pack or plan; price resolved on the server, frozen on the order as `quantity`)
  -> provider-hosted checkout -> `POST /payments/webhook/:provider` -> `commerce.applyPaymentEvent`.
  Every step is idempotent (ledger `idem_key`, subscription id = order id, `payment_events`), so redelivery is safe.
- Memberships auto-renew (`commerce/memberships.ts`, commerce/0017): a plan checkout is a Stripe Checkout in
  `mode: subscription` with inline `price_data` + `recurring` from the `plans` table, one `memberships` row per provider
  subscription (id = the checkout order; plan, next plan, status, cancel at end, renewal date, card last 4). Every paid
  invoice is an order (the first one fulfils the checkout order, renewals and prorated upgrades insert one per invoice,
  `provider_ref` = the invoice) and a `subscriptions` period (id = order id) lasting the billed period plus
  `RENEWAL_GRACE_MS` (1 day, so the tier holds until the renewal charge lands), so grants, refunds, disputes and
  clawbacks work per period as before. A failed charge sets `past_due` and notifies (`membership_payment_failed`);
  unpaid, the tier lapses after the grace. `/me/subscription`: GET, PATCH `{ cancelAtEnd }` (cancel at period end /
  resume) or `{ planId }` (higher tier or month to year: now, `proration_behavior: always_invoice`, a declined card is
  `card_declined`; lower: at the next renewal through a Stripe subscription schedule, kept as `next_plan_id`),
  POST `/portal` (Billing Portal for the card). One renewing membership per account (`membership_active`). A plan
  checkout while a prepaid, complimentary or earlier period of the same or a higher tier runs more than 2 days
  defers the first charge to its end (`trial_end`). A disputed membership charge, staff (`POST /admin/memberships/:id/
  cancel`) and an admin tier 0 stop the renewals at once. Prepaid plan orders from before stay valid: an order
  without `membership_id` is still fulfilled by its payment and stacks as before. Sandbox: the checkout link settles
  the first invoice, `POST /payments/sandbox/renew { outcome }` bills the next renewal (or ends one set to cancel).
  The dollar Character slot is a one-time order for a permanent slot (points-paid slots renew from the balance).
- `accounts.tier` is a cache synced by `commerce.syncTier`; the web app refreshes the token after a paid order or a
  plan change. Monthly points grants and expiry run in the 10-minute cron (`commerce.subscriptionTick`), which also
  reminds of a period ending in 3 days unless a membership renews it.
- Granted points (`point_grants`) expire at the end of their month and are spent before bought points. The free tier
  gets its monthly grant lazily on sign-in and on `GET /me/points` (`commerce.grantFreeMonthly`).
- Refunds: admin `POST /admin/orders/:id/refund` -> `order.refund` job -> provider `refund`; the order is revoked
  when the provider confirms. A charge of a membership that still renews first stops it (`stopMembership`, audited as
  `membership.cancel` with the refunded order; `AdminOrderView.renews` makes the console's confirmation say so). Drama takedowns refund unlocks (`drama.refund`: a series all of them, an episode its
  per-episode ones); each refund sets `unlocks.refunded_at` in the same batch, which revokes it, so after a restore
  (staff or appeal) refunded viewers unlock again; free episodes and tipper access need no unlock. Refunded viewers get
  `unlock_refunded`.
- Catalog: plans in the `plans` table (admin `PUT /admin/plans/:id`), packs in config `points.packs`.
- Payouts (commerce/0010, `commerce/payouts.ts`): USDC/USDT only, on the networks in config `payout.crypto.networks`
  (per network: tokens, `minPoints`, flat `feeMinor`, explorer URL with `{tx}`; edited in admin Pricing). The payout
  method is network + token + address (format checked per family: EVM, Tron, Solana; a mixed-case EVM address must
  match its EIP-55 checksum, `contracts/src/evm.ts`); a changed address is usable
  after `payout.address_change_hold_hours` and the account is notified. Request debits available earnings at once;
  admin approves (`POST /admin/payouts/:id`) -> `payout.process` job -> `StablecoinPayouts` port (core; only the
  built-in `manual` mode: staff send from the treasury and record the tx hash with action `sent`); rejection or
  failure returns the points. The owner (not managers) withdraws a Character's earnings to the owner's address
  (`payouts.requested_by`). Creators removed from the program can still withdraw.
- Earnings holds (`commerce/earnings.ts`): `points_balance.earnings` is the whole earnings balance and may be
  negative; every credit from `transfer` adds an `earning_holds` row until `available_at`; available = earnings minus
  unexpired holds (no release job). Hold: `payout.hold_days` (14) for established payees, `payout.new_hold_days` (30)
  when the payee (a Character: its owner) is younger than `payout.new_account_days` (90) or has no sent payout.
- Clawbacks: a full refund, dispute or drama takedown takes back unspent points from the payer, then the spent part
  from payees via the payer's transfers after the order, newest first (`clawbacks` table, ledger reason `clawback`,
  idem `claw:<order>:<debit>`), held earnings first; the rest goes negative and blocks payouts. Payees get
  `earnings_clawback`. A dispute closed in our favour (`dispute_won`: Stripe `won` or `warning_closed`) reverses that:
  the payer's `refund:<order>` debit and each dispute clawback come back (earnings as withdrawable, `earnings_restored`),
  the reversed entries' idem keys are renamed and the clawback rows deleted so a later refund can revoke afresh, the
  order is `paid` again and a `chargeback` restriction of the order is reversed. A permanent Character slot comes back;
  a membership period or 30-day slot the dispute ended is not reinstated.
- Stripe-era payouts (no network): `POST /admin/maintenance/legacy-payouts` (area payouts) rejects the requested ones
  and returns their points (audited per payout); approved or processing ones are only listed for staff.
- Tests: `packages/domain/src/commerce/payments.test.ts` runs the real migrations on `node:sqlite` via a D1 shim.

### Board audit additions (migrations core/0033-0037, content/0034-0039, commerce/0012-0015)

- Web: who can reply (`posts.reply_policy` everyone / following / mentioned, replies follow the root, refused with
  `reply_restricted`) and one sound per post (`posts.sound_id`); share sheet repost and post to Story (`post` overlay);
  search suggestions, recent searches and Character filters; new-posts pill; grouped likes and Character notices
  (`character_posted`, `queue_pending`, `membership_expiring`, low points); content prefs "fewer Character posts"
  (`accounts.prefer_humans`) and not-interested topics; similar Characters rail; double-tap like, picture viewer, pull
  to refresh; mutual follows (`/u/:username/mutual`, own profile). Drama: following progress, series menu and
  `series` report subject, gone state, studio stats periods and completion rate, episode search. Wallet: earnings
  summary by kind, account and period, income/withdrawal tabs, `/wallet/withdraw`; membership usage and billing.
- Admin: account filters and CSV export; audit categories, before/after, export; report reason filter and search, AI
  verdict with confidence (`moderation_blocks.scores`), NSFW mark with a `nsfw_marked` notice, remove and restrict;
  featured placements `home` (first page of For you) and `onboarding` (suggested follows); topic curation
  (`recommended_at` leads trending, `official` mark); chart pins and `charts.min_followers` / `charts.allow_nsfw`;
  asset reuse and hit rates in costs; paid message ledger and CSV exports of orders, tips and messages; cut override
  end dates; Pricing action prices and a Rules tab (`ai.budget.autoPause`, `character.slot_overflow`,
  `chat.asset_reuse_paid`, `chat.price_caps`, `chat.exempt_followed_default`, `chat.paid_counts_toward_cap`,
  `payout.min_points`, `payout.review_days` with a `payout_overdue` staff notice); feature switches `textFirst`,
  `groupSpeak`, `boost`, `nsfwGeneration`; copy filters; referral stats; drama list search (title through
  `series_grams` for every status, `@user` for operator or lead), series reports in the reported filter, feature,
  categories, NSFW mark and "dismiss all reports" (`POST /admin/series/:id/reports/dismiss`).
- Skipped as product decisions: more locales and post translation, bank payees, ads, gold
  review calendar, fan club pricing, blocking AI check at publish, drama generation costs, device
  fingerprinting for referrals.

Open items (roughly in priority order):
1. Deploy setup (needs the Cloudflare account; do not do without being asked): `scripts/provision.sh` for the
   Vectorize indexes `sp-memory` and `sp-content-vectors` with metadata indexes, R2 token and CORS for `sp-episodes`,
   admin hosting on the same site, Google Authorized JavaScript origins for the app and admin hosts (no redirect URI), Turnstile hostnames, the `LLM_API_KEY` secret
   on jobs and api (Hyperouter key; every text, review, moderation and composer writing-help call needs it),
   a VAPID key pair (`VAPID_PUBLIC_KEY` vars in api and jobs, `VAPID_PRIVATE_KEY` secret, `VAPID_SUBJECT`),
   edge cache purge on jobs (`CF_ZONE_ID` var, the zone of the site and `MEDIA_ORIGIN` hosts; `CF_PURGE_TOKEN` secret,
   an API token with Zone > Cache Purge on that zone; without them nothing is purged and media stays cached up to
   its hour), R2 CORS on `sp-media` allowing the `content-type` and `cache-control` request headers (presigned uploads
   sign `cache-control`; official sound uploads from the console also need the admin origin there), the
   a KV namespace for the public snapshots (`scripts/provision.sh` creates `sp-public-cache`; pass its id as
   `PUBLIC_CACHE_KV_ID` to the api and jobs deploy),
   the `STAFF_2FA_KEY` secret on api (random, `scripts/secrets.sh` generates one; changing it voids every enrolled
   authenticator app and recovery code);
   the Cloudflare CSAM Scanning Tool on the zone that serves `MEDIA_ORIGIN` (dashboard: Caching > Configuration;
   needs a notification email; it matches cached images against known CSAM hashes and blocks them, no code involved;
   required because people's posts and Stories are not AI-checked by default);
   after deploy run `POST /api/v1/admin/maintenance/post-privacy`, `POST /api/v1/admin/maintenance/account-search`
   (fills `accounts_bigrams`), `POST /api/v1/admin/maintenance/relationship-chats` (fills `relationships.conversation_id`
   for pairs with no Character reply since core/0014, so their nights can read the chat),
   `POST /api/v1/admin/maintenance/series-search` (fills `series_grams`), `POST /api/v1/admin/maintenance/legacy-payouts`
   and the recommend reindex once.
2. Voice/TTS deferred by the user (including the studio's Character voice, spec "Voice").
3. Chat: video needs real R2 and the transcoder (generated asset videos need R2 for their public first frame).
4. Legal: every document in `packages/i18n/src/legal/<locale>/` (terms, privacy, guidelines, cookies, paid-services,
   creator-agreement, drama-partner-terms) is a draft for legal review. They render at `/legal/:doc` (bundled lazy
   chunks, `{{placeholders}}` filled from admin config `legal.*` via `/config`, set in the admin System > Legal tab;
   unset ones show as `[name]`). Sign-up stores `TERMS_VERSION` in `accounts.terms_version`; later versions apply on
   continued use after notice (no re-accept step, the creator agreement included). `creator.agreement_version` must
   equal the agreement's `version`.
5. Stablecoin payouts: only the manual sender exists (no custody or signing integration). After deploy, reject
   Stripe-era requests with `POST /api/v1/admin/maintenance/legacy-payouts`.
6. AI creation tools: voiceover is deferred.

Known issues:
- A Durable Object cannot rely on `ctx.id.name` (unset for stubs from other Workers): pass the name in (see
  `Conversation.init`).
- In local dev the realtime WebSocket cannot be proxied by the web dev server; the SPA connects to :8788 directly.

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
