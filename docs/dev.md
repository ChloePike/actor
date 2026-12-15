# Local development

Everything runs on your machine with `cf dev` (the Cloudflare Vite plugin on workerd). Nothing here touches a
Cloudflare account.

## How the local stack fits together

- Each app is its own `cf dev` process on a fixed port (`infra/dev.ts`, `DEV_PORTS`):

  | App      | Command             | Port |
  | -------- | ------------------- | ---- |
  | realtime | `pnpm dev:realtime` | 8788 |
  | jobs     | `pnpm dev:jobs`     | 8789 |
  | api      | `pnpm dev:api`      | 8787 |
  | web      | `pnpm dev:web`      | 5173 |
  | admin    | `pnpm dev:admin`    | 5174 |

- All processes share one state directory, `<repo>/.cloudflare/state` (D1, R2, Durable Objects), and bind each D1
  database by a fixed local ID (`LOCAL_D1_IDS` in `infra/dev.ts`). Without this, every process would see its own
  empty databases.
- Durable Object bindings to another Worker (api -> realtime) and the queue (api/realtime -> jobs) work across
  processes through the local dev registry, so start realtime and jobs before api.
- The web dev server proxies `/api`, `/oauth` and `/.well-known` to the api (same origin, as in production). WebSocket
  upgrades cannot be proxied there (the Workers plugin owns them), so in dev the SPA connects straight to
  `ws://localhost:8788` (`VITE_REALTIME_ORIGIN`, set only by `vite serve`). The admin dev server proxies `/api`.
- These overrides live in each app's `vite.config.ts` via `cloudflareDev(command)` and apply only to `vite serve`;
  builds and deploys are unchanged.

## First run

```bash
pnpm install && pnpm gen
for a in api realtime web jobs; do cp apps/$a/.dev.vars.example apps/$a/.dev.vars; done
scripts/migrate.sh --local        # applies core, content and commerce; safe to re-run
```

Then, each in its own terminal and in this order:

```bash
pnpm dev:realtime
pnpm dev:jobs
pnpm dev:api
pnpm dev:web
pnpm dev:admin                    # optional
```

Open http://localhost:5173.

`.dev.vars` holds local secrets, and it may also override text bindings of `cloudflare.config.ts` (for example
`PUBLIC_ORIGIN=http://localhost:5173`, `PAYMENT_PROVIDER=sandbox`). `TOKEN_SECRET` must match between api and
realtime, `PLAYBACK_SECRET` between api and web. The examples already do.

## Signing in

- Email OTP: the api queues the mail, jobs "sends" it through the local email binding, which prints the message to
  the jobs terminal and writes the body to `apps/jobs/.cloudflare/tmp/email/**`. The code is in the subject line.
- Turnstile: the example `.dev.vars` uses Cloudflare's always-pass test keys. With that test secret the api skips the
  siteverify call, so sign-in works offline; any token string is accepted.
- Google sign-in needs real OAuth credentials (`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.dev.vars`).
- Auth endpoints are rate limited (10 per minute per IP), also locally.
- To make an account staff:

  ```bash
  apps/api/node_modules/.bin/cf d1 raw 00000000-0000-4000-8000-000000000001 --local --persist-to .cloudflare/state \
    --sql "UPDATE accounts SET role = 'admin' WHERE username = '<username>'"
  ```

  then sign in again (the role is a token claim).

## What does not work locally

- Workers AI (Character replies, AI moderation): it only runs remotely. The binding is removed in dev unless
  `CLOUDFLARE_API_TOKEN` is set, and setting the token uses (and bills) a real account. The example jobs `.dev.vars`
  sets `MODEL_PROVIDER=scripted` instead: every model call gets a canned answer (`ScriptedProvider` in
  `packages/model`), so replies, memory, moderation and recommendation embeddings run end to end offline. The api
  `.dev.vars` does the same for the composer's writing help (`POST /ai/copy`); generated pictures come out as a
  1x1 pixel (`ScriptedMedia`).
- Transcoding: the ffmpeg container needs Docker and a long image build, so it is left out in dev. Run
  `DEV_CONTAINERS=1 pnpm dev:jobs` with Docker running to include it (not exercised yet). `cf build` of jobs always
  needs Docker.
- Direct uploads (posts, Stories, studio sources) are presigned S3 URLs against real R2; they need
  `R2_ACCOUNT_ID`/`R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY` of a dev bucket. Public media URLs point at
  `MEDIA_ORIGIN`, which nothing serves locally.
- Cron triggers do not fire on their own. Invoke one through the local explorer of the jobs server:
  `POST http://localhost:8789/cdn-cgi/local/explorer/api/local/scheduled?worker=sp-jobs` (the jobs terminal prints
  the full list of local explorer routes).
- Payments: `PAYMENT_PROVIDER=sandbox` settles orders instantly; Stripe needs real keys and a webhook tunnel.

## Resetting

Stop the servers, `rm -rf .cloudflare/state`, run `scripts/migrate.sh --local` again.
