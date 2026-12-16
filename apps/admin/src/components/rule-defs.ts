import { HEAT_KINDS } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import type { Rule, RuleSection, RuleText } from "./Rules.tsx";

type Opts = { path?: string; min?: number; max?: number; int?: boolean; factor?: number; label?: RuleText; hint?: MessageKey };
type Unit = Extract<Rule, { kind: "number" }>["unit"];
const num = (id: string, key: string, unit?: Unit, o: Opts = {}): Rule => ({ id, key, kind: "number", unit, ...o });
const bool = (id: string, key: string, path?: string): Rule => ({ id, key, path, kind: "bool" });
const pct = (id: string, key: string, path?: string): Rule => num(id, key, "percent", { path, factor: 100, min: 0, max: 100 });

/** Anti-spam limits: actions allowed per window, per kind (config antispam.limits) */
export const LIMIT_ACTIONS = ["post", "reply", "comment", "message", "follow", "ai_copy", "geo_search", "post_views"] as const;

export const SIGNUP_RULES: Rule[] = [
  num("minAge", "age.min_signup", "years", { min: 1, max: 100 }),
  num("minNsfw", "age.min_nsfw", "years", { min: 1, max: 100 }),
  num("usernameDays", "account.username_change_days", "days"),
  num("deleteUndo", "account.delete_undo_days", "days"),
];

export const INVITE_SECTION: RuleSection = {
  title: "invite",
  rules: [
    num("inviteSignup", "invite.signup_points", "points"),
    num("inviteSubscribe", "invite.subscribe_points", "points"),
    num("inviteCap", "invite.monthly_cap", "count"),
    num("invitePerIp", "invite.per_ip_daily", "count"),
  ],
};

/** The Rules tab: switches, policies and limits that are not prices */
export const RULE_SECTIONS: RuleSection[] = [
  { title: "signup", rules: SIGNUP_RULES },
  {
    title: "character",
    rules: [
      num("costCap", "ai.budget", "usd", { path: "perCharacterDailyUsd", min: 0 }),
      bool("autoPause", "ai.budget", "autoPause"),
      { id: "overflow", key: "character.slot_overflow", kind: "choice", options: ["pause", "keep"] },
      bool("reusePaid", "chat.asset_reuse_paid"),
    ],
  },
  { title: "boost", rules: [bool("boostNsfw", "boost.allow_nsfw")] },
  { title: "messages", rules: [bool("paidCounts", "chat.paid_counts_toward_cap"), bool("exemptDefault", "chat.exempt_followed_default")] },
  {
    title: "content",
    rules: [
      num("storyTtl", "story.ttl_hours", "hours", { min: 1, max: 168 }),
      num("storyVideo", "story.max_video_seconds", "seconds", { min: 1, max: 600 }),
      num("soundMb", "sound.max_bytes", "mb", { factor: 1 / 1048576, min: 1, max: 100 }),
      num("soundSeconds", "sound.max_seconds", "seconds", { min: 1, max: 3600 }),
      num("fanIn", "feed.fan_in_followers", "count", { min: 100 }),
      num("promotedEvery", "recommend.promoted_every", "count"),
    ],
  },
  {
    title: "limits",
    rules: [
      ...LIMIT_ACTIONS.flatMap((a): Rule[] => [
        num(`limit_${a}`, "antispam.limits", "count", { path: `${a}.max`, label: (t) => t("admin.rules.limit", { action: t(`admin.rules.limitAction.${a}`) }), hint: "admin.rules.limit.hint" }),
        num(`window_${a}`, "antispam.limits", "minutes", { path: `${a}.minutes`, min: 1, max: 10080, label: (t) => t("admin.rules.window", { action: t(`admin.rules.limitAction.${a}`) }), hint: "admin.rules.window.hint" }),
      ]),
      pct("restrictedFactor", "antispam.restricted_factor"),
    ],
  },
  {
    title: "creatorProgram",
    rules: [
      num("creatorFollowers", "creator.min_followers", "count"),
      num("creatorPosts", "creator.min_posts_30d", "count"),
      num("creatorClean", "creator.clean_days", "days"),
      num("creatorReapply", "creator.reapply_days", "days"),
    ],
  },
];

/** The Prices tab, by business area. Specialised editors (packs, tiers, cuts, networks) render below their area's fields. */
export const PRICE_SECTIONS: RuleSection[] = [
  { title: "pricePacks", rules: [num("usdPerPoint", "points.usd_cents_per_point", "usdCents", { min: 1 })] },
  {
    title: "priceChat",
    rules: [
      num("startCap", "chat.price_caps", "points", { path: "start" }),
      num("perCap", "chat.price_caps", "points", { path: "perMessage" }),
      num("assetImage", "chat.asset_points", "points", { path: "image" }),
      num("assetVideo", "chat.asset_points", "points", { path: "video" }),
      num("unsendMinutes", "chat.unsend_minutes", "minutes"),
      num("maxPins", "chat.max_pins", "count", { min: 1, max: 50 }),
      num("groupMax", "chat.group_max_members", "count", { min: 2, max: 100 }),
      num("groupChars", "chat.group_max_characters", "count", { min: 0, max: 20 }),
      num("groupMentions", "chat.group_mention_replies", "count", { min: 1, max: 10 }),
    ],
  },
  { title: "priceDrama", rules: [] },
  {
    title: "priceCharacters",
    rules: [
      num("slotPoints", "character.extra_slot_points", "points"),
      num("genImage", "character.generation_points", "points", { path: "image" }),
      num("genVideo", "character.generation_points", "points", { path: "video" }),
      pct("postImageChance", "character.post_image_chance"),
      pct("proactiveRate", "character.proactive_comment_rate"),
      num("characterVideoSeconds", "character.video", "seconds", { path: "seconds", min: 1, max: 30 }),
      num("threadTurns", "character.interaction", "count", { path: "threadTurns", min: 1, max: 20 }),
      num("commentsPerDay", "character.interaction", "perDay", { path: "commentsPerDay" }),
      num("replies", "character.interaction", "perDay", { path: "repliesPerDay" }),
      num("likesPerDay", "character.interaction", "perDay", { path: "likesPerDay" }),
      num("followsPerDay", "character.interaction", "perDay", { path: "followsPerDay" }),
      num("quotesPerDay", "character.interaction", "perDay", { path: "quotesPerDay" }),
      num("dmsPerDay", "character.interaction", "perDay", { path: "dmsPerDay" }),
      num("imagesPerDay", "character.interaction", "perDay", { path: "imagesPerDay" }),
      num("videosPerDay", "character.interaction", "perDay", { path: "videosPerDay" }),
      pct("characterReplyChance", "character.interaction", "characterReplyChance"),
      num("gapLow", "character.initiate", "hours", { path: "gapHours.low", min: 1 }),
      num("gapNormal", "character.initiate", "hours", { path: "gapHours.normal", min: 1 }),
      num("gapOften", "character.initiate", "hours", { path: "gapHours.often", min: 1 }),
      num("initiateRecent", "character.initiate", "days", { path: "recentDays", min: 1, max: 365 }),
      num("initiatePerRun", "character.initiate", "count", { path: "perRun" }),
      pct("initiateImage", "character.initiate", "imageChance"),
      pct("initiateVideo", "character.initiate", "videoChance"),
    ],
  },
  {
    title: "priceCreation",
    rules: [
      num("creationImage", "creation.image_points", "points"),
      num("creationVideo", "creation.video_points", "points"),
      num("creationVideoSeconds", "creation.video", "seconds", { path: "seconds", min: 1, max: 30 }),
    ],
  },
  {
    title: "priceBoost",
    rules: [
      num("boostPer1000", "boost.points_per_1000", "points", { min: 1 }),
      num("boostMin", "boost.min_points", "points"),
      num("boostMax", "boost.max_points", "points"),
      num("boostDays", "boost.max_days", "days", { min: 1, max: 30 }),
    ],
  },
  {
    title: "pricePayout",
    rules: [
      num("payoutFee", "payout.fee_pct", "percent", { max: 100, int: false }),
      num("holdDays", "payout.hold_days", "days"),
      num("newHoldDays", "payout.new_hold_days", "days"),
      num("payeeNewDays", "payout.new_account_days", "days"),
      num("addressHours", "payout.address_change_hold_hours", "hours"),
      num("payoutMin", "payout.min_points", "points"),
      num("reviewDays", "payout.review_days", "days"),
    ],
  },
  {
    title: "priceHeat",
    rules: [
      bool("heatEnabled", "creator.heat_pool.enabled"),
      pct("heatShare", "creator.heat_pool.share"),
      pct("heatGold", "creator.heat_pool.gold_share"),
      num("heatMin", "creator.heat_pool.min_points", "points"),
      num("heatMax", "creator.heat_pool.max_points", "points"),
      num("heatScore", "creator.heat_pool.min_score", "score", { int: true }),
      ...HEAT_KINDS.map((k) => num(`heatW_${k}`, "creator.heat_pool.weights", "score", { path: k, min: 0, label: (t) => t("admin.pricing.heatWeight", { kind: t(`admin.heat.kind.${k}`) }), hint: "admin.rules.heatW.hint" })),
    ],
  },
  { ...INVITE_SECTION, title: "priceInvite" },
];
