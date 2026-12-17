# packages/harness

How a Character writes back in chat, and what it remembers. Ported from Emberlit (same owner) with the same
algorithms, prompts and rules; only what this product does not have was cut. Pure TypeScript: no Hono, D1, Durable
Objects or Queues. The Cloudflare side lives in `apps/jobs/src/adapters` and `apps/jobs/src/handlers`.

## Layout

| Directory      | What                                                                                   | Emberlit source                    |
|----------------|----------------------------------------------------------------------------------------|------------------------------------|
| `harness/`     | reply prompt, turn modes, classifier read, review, stages, texting style, bubbles      | `backend/src/harness/*`            |
| `memory/`      | extraction prompt and parser, merge/dedupe, core selection, recall pool, scrub, vectors, the nightly pass and the feeling | `backend/src/memory/*`, `services/vectors.ts` (`noteRecall`), `dream/*` |
| `safety/`      | helplines, crisis country, check-ins                                                   | `backend/src/safety/*`             |
| `pacing/`      | read, think and typing times                                                           | `backend/src/pacing/pacing.ts`     |
| `data/`        | prompts (`prompts/**/*.md`), texting table, helpline texts, stop words                 | `backend/src/prompts`, inline tables |
| `config.ts`    | every number, overridable from admin config                                            | `backend/src/config.ts`            |

`data/` is the one directory exempt from the no-CJK rule (`scripts/check-boundaries.mjs`): it holds examples of how
people text in Chinese, Japanese and Korean, local helpline names and stop words. It is read by models only; no user
sees it. Code outside it writes such characters as `\u` escapes.

## How a reply is made

1. `apps/jobs` `character.reply` loads the chat from the Conversation DO, skips the job when a newer message from the
   person arrived (that job answers both), or when the owner wrote as the Character in the last
   `takeoverQuietMinutes`.
2. The prompt is laid out for provider prompt caching: base layer, platform rules, crisis lines, card, memory by month,
   the Character's own words, last night's intentions, story summary, the newest nightly recaps ("Recent days"), the
   verbatim window (moves in chunks), and last the per-turn "Right now" block (clock, gap, stage, recall candidates,
   the Character's feeling on a normal turn, language and texting style, reply shape, mode). A reply that goes out
   clears the intentions.
3. `labelTurn` (purpose `classify`) reads the turn while the reply is written; `writeReply` reviews the draft
   (role breaks, language, crisis line, history support; at most two extra calls) and writes again in a safety mode
   the read caught. High-risk turns are checked against the constitution.
4. Texts go to the Conversation DO with their times (`scheduleReply`, queue in `apps/realtime/src/reply-queue.ts`); its alarm shows typing (booked before the reply is written, so it shows while the model works) and sends each one.
   Alarms beat delayed queue messages here: one DO wake per step, against a queue operation, a Worker invocation and
   an RPC per text. A new message from the person drops what is still waiting.
5. After the last text, `memory.extract` runs as a delayed queue job.

## Safety (red line)

- A turn read as talk of self-harm is in crisis mode: no delay, the crisis prompt, and the reply never goes out
  without a real line (`withLine`): the country's line from `safety/helplines.ts`, else 112 and findahelpline.com,
  written in the reply's language. Invented numbers are replaced.
- Check-ins: `character.checkin` (delayed queue job) after a few quiet hours, once more the next day, never in quiet
  hours unless they are up, and an unasked text that pressures is never sent.
- Viewers under 18 (from the birthday): the minor line every turn, romance capped at acquainted, nothing explicit.
  Explicit scenes need an NSFW Character, an adult viewer with NSFW shown, partners in a romance, and a plain ask.

## Adapted

- Character card: this product has one free-text persona, so the card is the display name, username and persona
  (no traits, world, exchanges, age or nationality fields).
- Relationship stages count days, messages and warmth; Emberlit's sparks and gifts are not here.
- Time zone: `accounts.time_zone`, taken from the browser on the first sign-in that sends one (validated against
  Intl on the server; one it does not know is dropped, never a failed sign-in) and changed in Settings, "Chats with
  Characters". Accounts without one use admin config `ai.default_timezone`.
- Crisis country: the stated country (`ai_user_signals`, read by the classifier) and the latest session's country.
- Relationship summary: Emberlit's nightly dream rewrote it. Here the memory job rewrites it from the same
  instruction (`data/prompts/memory/summary.md`) every `summaryEveryMessages` messages, and the dream is not asked for it.
- Nightly pass (`memory/night.ts`, `memory/feeling.ts`), on the `night` model purpose, as Emberlit's recap and dream:
  - The recap (`recap.md`) writes the "previously on" bullets (`episodes`, one row per local day, in the app's
    language) and the story so far. The newest `episodesInContext` go into replies as "Recent days"; the newest one is
    the card at the top of the web chat after `previouslyAfterHours` away (`GET /chat/conversations/:id/previously`).
  - The dream (`dream.md`, `bring-up.md`) writes the dream (shown once on that card), up to `maxIntentions`
    intentions, a first text with the hour of their day it fits, the feeling (mood, lately, open; `feeling-check.md`
    drops a grievance about how they left or wrote, and with no read drops it all), the note sorting (merge, fade,
    weigh, applied inside the guards) and one note to bring up, which the first text is about. A first text that
    pressures them (the own-texts read) is dropped, and so is one about a note that may not be brought up: on a heavy
    day, after talk of self-harm within `crisisQuietDays` (`relationships.crisis_at`), or a note that hurt.
  - Scheduling: each reply sets `relationships.night_due` to the person's next local `memory.nightHour`. The 10-minute
    cron reads one indexed row to see whether any night is due; a scan job takes due pairs a page at a time, one
    night job each. The first text is a queue job for `firstTextAt` (moved out of quiet hours), re-queued past the
    12-hour queue delay; it is sent only if they allow Characters to text first (`accounts.text_first`), nobody wrote
    in the chat since the night, and the owner is not writing as the Character.
  - A gist keeps its originals' ids in `memories.merged_from`; they are hidden from prompts while it stands, their
    vectors are deleted through `vector_outbox` (triggers in migration core/0015, which bring them back if the gist
    goes and leaves them uncovered), and deleting one of them deletes the gist. "Forget that" rewrites the story,
    summary, intentions and recaps without the note and clears the feeling.
- Owner takeover: a message from the Character that `postAsCharacter` did not write counts as its owner writing.
  The chat has no way yet for an owner to write as their Character (the realtime ticket is only ever for the
  signed-in account), so this holds back nothing until that path exists; it must send through `Conversation.send`.
- Character studio fields (speaking style, topics, appearance) go on the card.
- Model calls go through `packages/model` (`ModelProvider`, per-purpose routes).
- Dates are stored as epoch milliseconds, the repo convention; the harness works in ISO strings.

## Left out

Sparks and billing, stickers, photos and image generation, voice and calls, sleep and status, story mode, group
chats, relays, homes, reply-speed settings, dark-theme regions, evals. From the dream: its "For you" moments (this
product has no post only one person sees; adding one is a product decision) and its sleep shift (Characters here keep
no night of their own to move).
Prompts and rules that only served those were deleted rather than kept unused.

## Config

`CONFIG_KEYS` maps each section to an admin config key: `ai.stages`, `ai.harness`, `ai.quiet_hours`,
`ai.late_night`, `ai.pacing`, `ai.safety`, `memory.settings`. A stored object is merged over the defaults one level
deep (`applyConfig`), before each job.

## Tests

`pnpm --filter @app/harness test`: prompt order and cache stability, turn modes, minors, stages, bubbles and window,
crisis lines and check-ins, memory extraction, selection, recall pool and vectors, the nightly pass and the feeling,
pacing. `pnpm --filter @app/jobs test` runs the night's D1 writes, scheduling and the chat-id backfill on the real
migrations.
