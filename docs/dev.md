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
- Google sign-in needs real OAuth credentials (`GOOGLE_CLIENT_ID` in `.dev.vars`; the button is Google Identity Services in a popup, so the OAuth client needs `http://localhost:<port>` under Authorized JavaScript origins and no redirect URI).
- Auth endpoints are rate limited (10 per minute per IP), also locally.
- Console two-step sign-in: `STAFF_2FA_KEY` must be in `apps/api/.dev.vars` (the example has one; without it TOTP and
  recovery codes answer `internal`). `staff.require_2fa` is on by default, so the first console sign-in asks to set up
  an authenticator app or a passkey (passkeys work on `localhost`). To skip it locally, turn the switch off on the
  console's Staff page and remove your factors on the Security page.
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
  `DEV_CONTAINERS=1 pnpm dev:jobs` with Docker running to include it (not exercised yet). `cf build` of jobs needs
  Docker too, unless `NO_CONTAINERS=1` leaves the transcoder out (CI does this to check that the Worker builds; never
  for a deploy).
- Direct uploads (posts, Stories, studio sources) are presigned S3 URLs against real R2; they need
  `R2_ACCOUNT_ID`/`R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY` of a dev bucket. Public media URLs point at
  `MEDIA_ORIGIN`, which nothing serves locally.
- Cron triggers do not fire on their own. Invoke one through the local explorer of the jobs server:
  `POST http://localhost:8789/cdn-cgi/local/explorer/api/local/scheduled?worker=sp-jobs` (the jobs terminal prints
  the full list of local explorer routes).
- Payments: `PAYMENT_PROVIDER=sandbox` settles orders instantly; Stripe needs real keys and a webhook tunnel.
- Edge cache purge: jobs purges Cloudflare's cache by URL after a takedown, quarantine or deletion only with the
  `CF_PURGE_TOKEN` secret and the `CF_ZONE_ID` var. Leave both empty locally: the jobs Worker logs once that purging
  is off and skips it (there is no edge cache in dev).

## End-to-end tests

`e2e/` holds a Playwright suite that drives the web app and the admin console against a running local stack. It
does not start anything: run the five servers first (see "First run"), with the jobs output written to a file so the
suite can read sign-in codes from it, and with one account made admin (see "Signing in").

```bash
pnpm dev:jobs 2>&1 | tee /tmp/jobs.log          # instead of plain pnpm dev:jobs
E2E_ADMIN_EMAIL=<admin email> pnpm e2e           # whole suite
pnpm e2e stories --trace on                      # one spec file, with a trace for debugging
```

Settings (environment variables):

- `E2E_BASE_URL` (default `http://localhost:5173`) and `E2E_ADMIN_URL` (default `http://localhost:5174`).
- `E2E_JOBS_LOG` (default `/tmp/jobs.log`): the jobs output with the sign-in mails.
- `E2E_ADMIN_EMAIL` (default `carol@example.test`): a staff account with role `admin`.
- `E2E_PREFIX` (default `e2e`): accounts are `<prefix>.<key>@example.test` with username `<prefix>_<key>`.
- `E2E_CHROMIUM`: path of a Chromium binary when Playwright's own browsers are not installed.
- Console 2FA: the suite's first admin sign-in enrols an authenticator app for the staff account and keeps its secret
  and recovery codes in `e2e/.auth/sessions.json`; later sign-ins compute the code (waiting for the next 30 s step
  when the last one was used). If that file is lost while the account still has factors, have another admin reset
  them (Staff page) or reset the local state.

How it behaves:

- Each spec seeds what it needs through the API under its own accounts and unique names. Accounts are kept between
  runs: their refresh tokens are cached in `e2e/.auth/sessions.json` (gitignored) because sign-in is limited to 10
  per minute per IP. Delete the file after a reset of `.cloudflare/state`. Refresh tokens rotate, so the suite runs
  on one worker.
- Turnstile is stubbed in the browser (the dev keys accept any token).
- Payments go through the sandbox provider (`PAYMENT_PROVIDER=sandbox`); tiers and points are bought that way.
- Creator-gated specs make an account a creator: the seed lowers `creator.min_followers` and
  `creator.min_posts_30d` to 0 for the moment of the application and puts the previous values back.
- Stories use an AI-generated picture from the library (direct uploads need real R2); one is generated only when the
  account has none. The AI picture test generates one picture. Both are real provider calls when jobs runs with a
  model key instead of `MODEL_PROVIDER=scripted`; leave the test out with `--grep-invert "picture tool"`.
- Skipped: watching and unlocking a single drama episode (episodes need real R2 and the transcoder).

### A stack just for the suite

`scripts/e2e-stack.sh` does the whole setup in the background: copies the missing `.dev.vars` from the examples
(scripted model answers, sandbox payments), applies the migrations, starts the five servers in the order above with
their output in `$E2E_LOGS` (default `.cloudflare/e2e`, the jobs log is `jobs.log` there), waits for each port, signs
up `E2E_ADMIN_EMAIL` (`e2e/admin-account.ts`) and makes it admin. `scripts/e2e-stack.sh stop` stops the servers.

```bash
scripts/e2e-stack.sh
E2E_JOBS_LOG=.cloudflare/e2e/jobs.log pnpm e2e --trace off
```

To run it next to a stack that is already up, shift the ports and give it its own dev registry (otherwise the two
sets of Workers find each other by name). Its local state is the checkout's own `.cloudflare/state`, so use another
worktree. `DEV_PORT_OFFSET` also rewrites `PUBLIC_ORIGIN`/`ADMIN_ORIGIN` in that checkout's `apps/api/.dev.vars`.

```bash
DEV_PORT_OFFSET=1000 CLOUDFLARE_DEV_REGISTRY_PATH=/tmp/e2e-registry scripts/e2e-stack.sh
E2E_BASE_URL=http://localhost:6173 E2E_ADMIN_URL=http://localhost:6174 E2E_JOBS_LOG=.cloudflare/e2e/jobs.log pnpm e2e --trace off
```

## CI

`.github/workflows/ci.yml` runs on pull requests and pushes to `main`. Job `check`: `pnpm install --frozen-lockfile`,
`pnpm gen`, `pnpm check` and `NO_CONTAINERS=1 pnpm build`. Job `e2e`: `scripts/e2e-stack.sh` on a fresh state, then
the whole suite, AI picture test included (the scripted provider makes it free), each test retried once (`CI`
is set; the local processes sharing one SQLite state hit `SQLITE_BUSY` now and then); on failure the server logs and
Playwright results are uploaded as the `e2e-logs` artifact. Node comes from `engines` in `package.json`, pnpm from
`packageManager`.

## Resetting

Stop the servers, `rm -rf .cloudflare/state`, run `scripts/migrate.sh --local` again.
