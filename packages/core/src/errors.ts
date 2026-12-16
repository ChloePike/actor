export type ErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rate_limited"
  | "payment_required"
  | "story_limit"
  | "story_video_too_long"
  | "sound_too_large"
  | "media_in_use"
  | "chat_limit"
  | "tier_required"
  | "creator_program_required"
  | "age_restricted"
  | "private_account"
  | "export_expired"
  | "username_reserved"
  | "invite_required"
  | "dm_closed"
  | "group_full"
  | "unsend_expired"
  | "asset_none"
  | "not_forwardable"
  | "group_removed"
  | "username_change_too_soon"
  | "last_sign_in_method"
  | "identity_in_use"
  | "likes_private"
  | "boost_not_eligible"
  | "creator_not_eligible"
  | "price_out_of_range"
  | "episode_has_unlocks"
  | "series_published"
  | "character_slots_full"
  | "ai_unavailable"
  | "ai_source_invalid"
  | "character_no_look"
  | "account_suspended"
  | "appeal_closed"
  | "appeal_exists"
  | "appeal_own_decision"
  | "payout_method_missing"
  | "payout_method_on_hold"
  | "payout_address_invalid"
  | "payout_below_minimum"
  | "tx_hash_invalid"
  | "two_factor_invalid"
  | "two_factor_required"
  | "topic_follow_limit"
  | "story_post_no_image"
  | "reply_restricted"
  | "membership_active"
  | "card_declined"
  | "heat_pool_disabled"
  | "internal";

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  payment_required: 402,
  story_limit: 402,
  story_video_too_long: 400,
  sound_too_large: 400,
  media_in_use: 409,
  chat_limit: 429,
  tier_required: 402,
  creator_program_required: 403,
  age_restricted: 403,
  private_account: 403,
  export_expired: 410,
  username_reserved: 409,
  invite_required: 403,
  dm_closed: 403,
  group_full: 409,
  unsend_expired: 410,
  asset_none: 404,
  not_forwardable: 422,
  group_removed: 403,
  username_change_too_soon: 409,
  last_sign_in_method: 409,
  identity_in_use: 409,
  likes_private: 403,
  boost_not_eligible: 403,
  topic_follow_limit: 409,
  creator_not_eligible: 403,
  price_out_of_range: 400,
  episode_has_unlocks: 409,
  series_published: 409,
  character_slots_full: 402,
  ai_unavailable: 503,
  ai_source_invalid: 400,
  character_no_look: 409,
  account_suspended: 403,
  appeal_closed: 410,
  appeal_exists: 409,
  appeal_own_decision: 403,
  payout_method_missing: 409,
  payout_method_on_hold: 409,
  payout_address_invalid: 400,
  payout_below_minimum: 400,
  tx_hash_invalid: 400,
  two_factor_invalid: 400,
  two_factor_required: 409,
  story_post_no_image: 422,
  reply_restricted: 403,
  membership_active: 409,
  card_declined: 402,
  heat_pool_disabled: 409,
  internal: 500,
};

/** Domain error with a stable code; clients switch on the code, never on the message */
export class AppError extends Error {
  readonly status: number;
  constructor(readonly code: ErrorCode, message?: string, readonly details?: unknown) {
    super(message ?? code);
    this.status = STATUS[code];
  }
}

export const fail = (code: ErrorCode, message?: string, details?: unknown): never => {
  throw new AppError(code, message, details);
};
