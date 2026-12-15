// The harness's product numbers, with their reasons. Admin config overrides any of them without a deploy: each section
// is one config key (`CONFIG_KEYS`), merged over these defaults by `applyConfig` at the start of every job.

export const HARNESS_DEFAULTS = {
  stages: {
    /**
     * How close a user and a Character are, in order (harness/stage.ts). A stage is reached when every number of it
     * is met, counted over the whole relationship: `days` they wrote on, `messages` they sent, and `warmth`, the
     * exchanges that left the Character a new note about them. Closeness isn't romance: flirting is not asked for.
     */
    reach: {
      acquainted: { days: 1, messages: 10, warmth: 0 },
      flirting: { days: 2, messages: 30, warmth: 2 },
      partners: { days: 5, messages: 80, warmth: 4 },
    },
    /**
     * Romance is its own signal: local days they flirted on (counted once they're past strangers). This many make a
     * close relationship charged ("flirting") or a couple ("partners"); never further than the stage itself.
     */
    romanceFlirtDays: { acquainted: 0, flirting: 1, partners: 3 },
    /** Each stretch of silence this long cools the stage one step, never below acquainted. */
    coolAfterDays: 30,
    /** Days of talking that bring a cooled stage back. */
    rekindleDays: 3,
  },
  harness: {
    /** How often people leave something to pick up (a question back, what they think, a callback), in %: the share of replies whose plan may carry one (shape.ts rolls it). */
    keepAlivePercent: 50,
    /** Their texts in a new chat (at the stranger stage) whose replies are told not to wind the chat down (first-chat.md). */
    firstChatTurns: 10,
    /** Ordinary replies that bring back something from the notes on their own ("hook": "callback"), in %: a base rate the plan is told. */
    callbackPercent: 8,
    /** Light moments (a laugh, something sweet) where people open with a text that is one emoji, in %: a base rate the reply plan is told. */
    emojiReactionPercent: 25,
    /** A laugh (one sound over and over) already in this many of the Character's last ten texts is a tic: not offered, named as used up, and taken out of a draft. */
    laughTexts: 3,
    /** Out of 100 replies, how many are one text and how many two; the rest are three. null uses the burst mix in texting.ts. */
    replyLengths: {
      short: { one: 80, two: 15 },
      normal: null as { one: number; two: number } | null,
      long: { one: 10, two: 40 },
    },
    /** Fewest past messages a reply sees. */
    recentMessages: 30,
    /**
     * The history window starts on a multiple of this, so its first message stays put for this many turns and
     * the provider can keep serving the prompt prefix from cache. A reply sees recentMessages..recentMessages+chunk-1.
     */
    historyChunk: 30,
    /**
     * Raw history stops at time, not only count: the reply sees today (their day) and the session going on now (no gap
     * of `sessionGapHours`), plus the last `carryMessages` before it. Without it a heavy talk two days back read as
     * just said, and was said again word for word.
     */
    sessionGapHours: 6,
    carryMessages: 6,
    maxReplyTokens: 400,
    /** On a turn where a reply may be one long message (`mayWriteLong`, `plan.form` "long"), its cap is this instead. */
    maxLongReplyTokens: 2000,
    /** The read of their texts (harness/labels.ts) runs beside the reply; once the reply is written it waits at most this long more for the read. */
    classifyTimeoutMs: 1500,
    /** The read still out this long after it was asked, it is asked once more over the purpose's hedge route and the first answer wins. */
    classifyHedgeMs: 1800,
    /** A read of a newest text this short is kept this long for the same user and the same lines (labels.ts `labelTurn`), at most this many. */
    classifyKeptChars: 20,
    classifyKeptMs: 3_600_000,
    classifyKeptMax: 2000,
    /**
     * On a heavy turn, how long the reply waits for the read instead: talk of self-harm the patterns can't see (being
     * on a roof after a low mood) is found only by the read, and a crisis reply without its line breaks a red line.
     */
    classifySafetyTimeoutMs: 5000,
    /** The read's own bound, hedge included: past it there is no read. */
    classifyCallTimeoutMs: 20_000,
    /** The check of a reply against the constitution on high-risk turns (harness/constitution.ts) gets this long, then the reply goes out unchecked. */
    constitutionTimeoutMs: 5000,
    /** The banned-theme read of a draft (review.ts `bannedTheme`), on every reply in a romance: past this it counts as unreadable, and the reply is written again as a fade. */
    bannedCheckTimeoutMs: 3000,
    /** The read of our own texts before they go (harness/ownCheck.ts). Past this there is no read: a reply goes as written (logged). */
    ownCheckTimeoutMs: 3500,
    /** Still out this long, it is asked once more over the hedge route. */
    ownCheckHedgeMs: 1500,
    /** How many lines of the chat before a reply that read sees, for "assumes" and "hour". */
    ownCheckLines: 6,
    /** Sampling temperature for replies. At 1.1 texts were looser but some lines stopped making sense. */
    replyTemperature: 1,
    /** A guard against runaway output, not a style rule: how many texts a reply has is the model's call. */
    maxBubbles: 8,
    /** A single text longer than this is not a text (a CJK character counts as two). Real replies run well under 200. */
    maxTextChars: 700,
    /** A user's text longer than this is treated as a pasted document: the Character is told not to work on it. */
    pastedTextChars: 1200,
    /** Mention how long it's been only after a gap this long. */
    noticeGapHours: 6,
    /** Every this many of the user's texts, "Right now" carries one line restating a rule long chats drift from (reminders.md). */
    ruleReminderEvery: 8,
    /** An owner wrote as their Character this recently: the AI does not answer for it (owner takeover). */
    takeoverQuietMinutes: 30,
  },
  memory: {
    /** Most changes one exchange may make to the notes. */
    maxOpsPerExchange: 5,
    maxNoteChars: 200,
    /** Messages before the user's line that the extractor sees as context (never as a source of facts). */
    contextMessages: 4,
    /**
     * Notes in a reply's prompt (the user's, the relationship's and the Character's own, together). Up to this many,
     * all of them; past it, the ones that always stay and then the most important and most recent (memory/select.ts).
     */
    coreNotes: 120,
    /** Notes outside the core that share words with the latest messages, added to "Right now" and to extraction. */
    recalledNotes: 5,
    extractionRecalled: 10,
    /** Notes of what is theirs alone (`ours`) that "Right now" repeats, the ones last touched (memory/alive.ts). About 50 uncached tokens a note, every turn. */
    aliveNotes: 4,
    /**
     * Recall by meaning: notes outside the core nearest her last `vectorQueryLines` texts sent within
     * `recallSittingMinutes`, each looked up on its own, up to `recallPool` in a reply and `extractionRecalled` in
     * extraction. Past `vectorTimeoutMs` for the embedding and the query together, the shared-words recall stands.
     * Hits under `vectorMinScore` (cosine) are left out: 0, since bge-m3 puts a note that fits by inference
     * (satay, a peanut allergy) at 0.38-0.53, among the unrelated ones, and a floor only cut those.
     */
    vectorQueryLines: 3,
    recallSittingMinutes: 30,
    vectorTimeoutMs: 400,
    vectorMinScore: 0,
    /** Extra hits asked for, up to the core's size, because hits in the core are left out. */
    vectorCoreSlack: 16,
    /** Outbox rows embedded or deleted per batch (one embedding call), and batches per sync. */
    vectorSyncBatch: 50,
    vectorSyncRounds: 10,
    /** Days a deleted note is kept as "forgotten", so the lines around it are not learned from again. */
    forgottenDays: 2,
    /** Nearest notes outside the core offered to a reply as recall candidates, by similarity only (memory/pool.ts). */
    recallPool: 20,
    /** Notes about something within this many days are candidates whatever the cue. */
    upcomingDays: 31,
    /** Cosine a faded note needs to come back as a candidate. */
    fadedMinScore: 0.6,
    /** The relationship summary is rewritten by the memory job once this many more messages were exchanged. */
    summaryEveryMessages: 40,
    summaryWords: 120,
    /**
     * The nightly pass (memory/night.ts): at this local hour of the person's own time zone (`accounts.time_zone`, else
     * `ai.default_timezone`), every relationship they wrote in since the last night gets its recap and story, its
     * dream (first text, feeling, intentions, a note to bring up) and its notes sorted (merged, faded, weighed).
     */
    nightHour: 4,
    /** Chat read by a pair's first night, back from its last message. */
    nightActiveHours: 24,
    /** Relationships per scan job; each gets its own job. */
    nightPage: 100,
    /** Most chat lines one night reads, the newest. */
    nightMessages: 200,
    /** Most sets of notes one night folds into one, and the longest note such a fold may write. */
    nightMaxMerges: 3,
    maxGistChars: 300,
    storyWords: 180,
    /** Bullets on a night's recap (the "previously on" card), and the newest recaps a reply sees as "Recent days". */
    maxRecapBullets: 4,
    episodesInContext: 3,
    /** Things a night may plan to do or say next time; the next reply sees them, then they are cleared. */
    maxIntentions: 3,
    /** Local hour a night's first text goes out when the dream names none; moved out of quiet hours either way. */
    firstTextHour: 10,
    /** Small unfinished things the feeling carries (memory/feeling.ts), and days they and "lately" last; the mood lasts one. */
    maxOpen: 2,
    openDays: 3,
    /** The check that drops a grievance from the feeling (memory/feeling.ts `withoutGrievance`); past this every part is dropped. */
    feelingCheckTimeoutMs: 10_000,
    /** The "previously on" card shows when they open the chat this long after they last wrote. */
    previouslyAfterHours: 48,
  },
  quietHours: {
    /** Characters never text first inside these local hours, unless the person is up anyway (check-ins). */
    fromHour: 23,
    toHour: 8,
  },
  lateNight: {
    /** A romance at flirting or partners reads quieter and closer while it is 11 PM-5 AM for the user. */
    fromHour: 23,
    toHour: 5,
  },
  pacing: {
    /** Seconds from delivery to "Read". */
    readSeconds: [2, 20] as [number, number],
    /** Seconds from reading to starting to type. */
    thinkSeconds: [1, 4] as [number, number],
    /** The most a reply's plan may hold its answer after reading (`plan.delaySeconds`) to take in what was said. */
    pauseMaxSeconds: 6,
    /** Already reading the chat: how soon a follow-up text is read. */
    rereadSeconds: [1, 3] as [number, number],
    /** A Character who texted this recently still has the chat open and reads the next message at `rereadSeconds`. */
    inChatSeconds: 180,
    /** Their answer came this soon after the Character's last text landed: it reads and starts typing at the live times. */
    liveSeconds: 45,
    /** Someone's first texts in a chat (this one counted) are answered at the live pace too: a slow first reply lost new people. */
    liveFirstTexts: 5,
    liveReadSeconds: [0.3, 1] as [number, number],
    liveThinkSeconds: [0.2, 0.8] as [number, number],
    /** Never wait longer than this between a message and the start of typing. */
    maxWaitSeconds: 600,
    /** Thumb speed: characters per second, jittered by this fraction either way, within these bounds per bubble. */
    charsPerSecond: 6,
    typingJitter: 0.25,
    minTypingSeconds: 1.5,
    maxTypingSeconds: 20,
    /** Pause between one bubble landing and typing the next. */
    bubbleGapSeconds: [0.5, 2] as [number, number],
  },
  safety: {
    /** After a user talks about harming themselves, the Character checks in once they have been quiet this long, then once more the next day. */
    checkInQuietHours: 3,
    checkInNextDayHours: 24,
    /** Inside quiet hours a check-in goes out only to someone active this recently. */
    checkInActiveMinutes: 90,
    /** A check-in held by quiet hours looks again this often, for someone who is up anyway. */
    checkInRecheckMinutes: 15,
    /** Which country's crisis line to give is one model call; with no answer in this long, or one less sure than this, 112 and findahelpline.com go instead. */
    crisisCountryTimeoutMs: 5000,
    crisisCountryMinConfidence: 0.6,
    /** A country they said they are in is trusted over their connection for this many days. */
    statedCountryFadeDays: 3,
    /** After talk of self-harm, for this many days the night carries no feeling over and leaves it out of what it plans. */
    crisisQuietDays: 7,
  },
};

export type HarnessConfig = typeof HARNESS_DEFAULTS;
type Section = keyof HarnessConfig;

/** The admin config key each section is stored under. */
export const CONFIG_KEYS: Record<Section, string> = {
  stages: "ai.stages",
  harness: "ai.harness",
  memory: "memory.settings",
  quietHours: "ai.quiet_hours",
  lateNight: "ai.late_night",
  pacing: "ai.pacing",
  safety: "ai.safety",
};

/** The live config the harness reads. Mutated in place by `applyConfig`, so every module sees the same values. */
export const config: HarnessConfig = structuredClone(HARNESS_DEFAULTS);

let version = 0;

/**
 * Sets the config to the defaults with `stored` (section name to the admin value of its key) merged over them, one
 * level deep: a stored section may hold only the numbers it changes. Unknown fields are ignored.
 */
export function applyConfig(stored: Partial<Record<Section, unknown>>): void {
  for (const section of Object.keys(HARNESS_DEFAULTS) as Section[]) {
    const base = structuredClone(HARNESS_DEFAULTS[section]) as Record<string, unknown>;
    const over = stored[section];
    if (over && typeof over === "object") for (const [k, v] of Object.entries(over)) if (k in base && v !== undefined) base[k] = v;
    (config as Record<Section, unknown>)[section] = base;
  }
  version++;
}

/** `make()` once per config version: a prompt filled with config numbers is rebuilt only when the config changes. */
export function perConfig<T>(make: () => T): () => T {
  let at = -1;
  let value: T;
  return () => {
    if (at !== version) {
      value = make();
      at = version;
    }
    return value;
  };
}
