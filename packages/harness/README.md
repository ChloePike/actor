# packages/harness

How a Character writes back in chat, and what it remembers. Ported from Emberlit (same owner) with the same
algorithms, prompts and rules; only what this product does not have was cut. Pure TypeScript: no Hono, D1, Durable
Objects or Queues. The Cloudflare side lives in `apps/jobs/src/adapters` and `apps/jobs/src/handlers`.

## Layout

| Directory      | What                                                                                   | Emberlit source                    |
|----------------|----------------------------------------------------------------------------------------|------------------------------------|
| `harness/`     | reply prompt, turn modes, classifier read, review, stages, texting style, bubbles      | `backend/src/harness/*`            |
| `memory/`      | extraction prompt and parser, merge/dedupe, core selection, recall pool, scrub, vectors | `backend/src/memory/*`, `services/vectors.ts` (`noteRecall`) |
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
   the Character's own words, story summary, the verbatim window (moves in chunks), and last the per-turn
   "Right now" block (clock, gap, stage, recall candidates, language and texting style, reply shape, mode).
3. `labelTurn` (purpose `classify`) reads the turn while the reply is written; `writeReply` reviews the draft
   (role breaks, language, crisis line, history support; at most two extra calls) and writes again in a safety mode
   the read caught. High-risk turns are checked against the constitution.
4. Texts go to the Conversation DO with their times (`scheduleReply`, queue in `apps/realtime/src/reply-queue.ts`); its alarm shows typing and sends each one.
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
- Time zone: accounts have none yet, so the person's local day uses admin config `ai.default_timezone`.
- Crisis country: the stated country (`ai_user_signals`, read by the classifier) and the latest session's country.
- Relationship summary: Emberlit's nightly "dream" pass rewrote it with much else. Here only the summary is kept,
  from the same instruction (`data/prompts/memory/summary.md`), rewritten by the memory job every
  `summaryEveryMessages` messages.
- Nightly pass (`memory/night.ts`): from Emberlit's recap only the story summary (`data/prompts/memory/story.md`),
  from its dream only the sorting of notes (`sort.md`: merge, fade, weigh, applied inside the same guards). Both on
  the `night` model purpose. The jobs Worker queues it once a day at `memory.nightHour` of `ai.default_timezone`
  for relationships the person wrote in within `nightActiveHours`: a scan job pages through them, one job each.
  A gist keeps its originals' ids in `memories.merged_from`; they are hidden from prompts while it stands, and
  deleting one of them deletes the gist. The dream's first text, mood, intentions, moments and "bring up" are not ported.
- Owner takeover: a message from the Character that `postAsCharacter` did not write counts as its owner writing.
  The chat has no way yet for an owner to write as their Character (the realtime ticket is only ever for the
  signed-in account), so this holds back nothing until that path exists; it must send through `Conversation.send`.
- Character studio fields (speaking style, topics, appearance) go on the card.
- Model calls go through `packages/model` (`ModelProvider`, per-purpose routes).
- Dates are stored as epoch milliseconds, the repo convention; the harness works in ISO strings.

## Left out

Sparks and billing, stickers, photos and image generation, voice and calls, sleep and status, story mode, group
chats, relays, homes, the dream's first texts, moods and moments, recap cards, reply-speed settings, dark-theme regions, evals.
Prompts and rules that only served those were deleted rather than kept unused.

## Config

`CONFIG_KEYS` maps each section to an admin config key: `ai.stages`, `ai.harness`, `ai.quiet_hours`,
`ai.late_night`, `ai.pacing`, `ai.safety`, `memory.settings`. A stored object is merged over the defaults one level
deep (`applyConfig`), before each job.

## Tests

`pnpm --filter @app/harness test`: prompt order and cache stability, turn modes, minors, stages, bubbles and window,
crisis lines and check-ins, memory extraction, selection, recall pool and vectors, pacing.
