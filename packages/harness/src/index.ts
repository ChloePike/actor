/// <reference path="./md.d.ts" />
// The reply harness, memory, safety and pacing ported from Emberlit (README.md). Pure code: the apps bring the model,
// the database and the vector store.

export { applyConfig, config, CONFIG_KEYS, HARNESS_DEFAULTS, type HarnessConfig } from "./config";
export type { CharacterProfile, ChatLine, Memory, UserContext } from "./types";
export { addDays, isTimeZone, localDay, localHour, nextLocalTime, todayFor } from "./time";

export { buildReplyPrompt, buildCheckInPrompt, characterCard, countryName, mayDelay, type ReplyContextInput } from "./harness/context";
export { baseLayer, PLATFORM_RULES, heavyTurn } from "./harness/rules";
export { labelTurn, ownFixed, writeReply, type Label, type Labels } from "./harness/labels";
export { fillLines, withLine, type Reviewed } from "./harness/review";
export { parseReply, plannedDelay } from "./harness/reply";
export { classify, type Mode } from "./harness/turn";
export { historyWindowStart, sessionWindowStart } from "./harness/window";
export { splitBubbles, plainText } from "./harness/bubbles";
export { advance, cooled, emptyStage, romance, STAGES, type Stage, type StageState } from "./harness/stage";
export { readOwnTexts, unsendable } from "./harness/ownCheck";
export { noteLanguage } from "./harness/language";

export { buildExtractionPrompt, parseExtraction, planMemoryChanges, type MemoryChanges, type MemoryOp } from "./memory/extract";
export { coreNotes, recall, noteLine, weekdayDate } from "./memory/select";
export { recallPool } from "./memory/pool";
export { noteRecall } from "./memory/recall";
export { buildScrubPrompt, mentioning, parseScrub } from "./memory/scrub";
export { buildSummaryPrompt, parseSummary } from "./memory/summary";
export { consolidate, firstTextAt, gistOf, guarded, nightPass, type Consolidation, type NightInput, type NightResult } from "./memory/night";
export { feelingOn, readFeeling, type Feeling, type FeelingNow } from "./memory/feeling";
export { LocalVectorStore, within, type NoteVector, type VectorHit, type VectorStore } from "./memory/vectors";

export { crisisCountry, type Whereabouts } from "./safety/crisisCountry";
export { checkInDue, checkInStep, type CheckIn } from "./safety/checkin";
export { HELPLINES, FALLBACK_PHONE } from "./safety/helplines";

export { bubbleTimes, isLive, pacer, plan, type Pacer } from "./pacing/pacing";
