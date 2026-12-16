import * as v from "valibot";
import { evmChecksumOk } from "../evm.ts";

/** Per-tier entitlements (admin config `tiers`). chatPerDay null = unlimited. */
export interface TierEntitlements {
  characterSlots: number;
  storiesPerDay: number;
  autoPostsPerDay: number;
  autoStory: boolean;
  proactiveComments: boolean;
  chatPerDay: number | null;
  monthlyPoints: number;
  editContent: boolean;
  priority: boolean;
  monetization: boolean;
  blueCheck: boolean;
}

/** The tier that carries the blue check; gold check accounts get its entitlements */
export const BLUE_TIER = 2;

/** Tier used for entitlements (and carried in access tokens) */
export function effectiveTier(tier: number, verified: string | null): number {
  return verified === "gold" ? Math.max(tier, BLUE_TIER) : tier;
}

export interface PointsPack { sku: string; points: number; priceMinor: number; currency: string }
export interface Plan { id: string; tier: number; period: "month" | "year"; periodDays: number; priceMinor: number; currency: string }
export interface Catalog { packs: PointsPack[]; plans: Plan[] }

export const OrderItem = v.variant("kind", [
  v.object({ kind: v.literal("points"), sku: v.string() }),
  v.object({ kind: v.literal("subscription"), planId: v.string() }),
  /** One more 30-day period of an extra Character slot paid directly; slotId renews an existing one */
  v.object({ kind: v.literal("character_slot"), slotId: v.optional(v.string()) }),
]);
export type OrderItem = v.InferOutput<typeof OrderItem>;
/** locale names the purchase on the provider's checkout page */
export const CreateOrder = v.object({ item: OrderItem, locale: v.optional(v.string()) });
export interface CheckoutView { orderId: string; redirectUrl: string }

/** disputed: the card payment was disputed; the points it bought were clawed back */
export type OrderStatus = "pending" | "paid" | "failed" | "refunded" | "disputed";
export interface OrderView {
  id: string;
  kind: "points" | "subscription" | "character_slot";
  sku: string;
  /** Points for a pack, days for a plan */
  quantity: number;
  amountMinor: number;
  currency: string;
  status: OrderStatus;
  createdAt: number;
  paidAt: number | null;
}

export interface SubscriptionView { id: string; planId: string; tier: number; start: number; end: number }

/**
 * GET /me/subscription: the auto-renewing membership (a provider subscription), null without one. renewsAt is the next
 * charge, or the end of the paid time when cancelAtEnd. nextPlanId is a downgrade that starts at that renewal.
 * past_due: the last renewal charge failed; the provider retries, and the membership lapses when the paid time ends.
 */
export interface MembershipView {
  id: string;
  planId: string;
  tier: number;
  period: Plan["period"];
  priceMinor: number;
  currency: string;
  status: "active" | "past_due";
  cancelAtEnd: boolean;
  renewsAt: number;
  nextPlanId: string | null;
  cardLast4: string | null;
}
/** PATCH /me/subscription: cancel at the end of the paid time or resume before then, or change the plan */
export const ChangeMembership = v.union([
  v.object({ cancelAtEnd: v.boolean() }),
  /** locale names the new plan on the provider's invoices */
  v.object({ planId: v.pipe(v.string(), v.maxLength(64)), locale: v.optional(v.string()) }),
]);
export type ChangeMembership = v.InferOutput<typeof ChangeMembership>;
/** GET /me/membership/usage: what the tier allows and what is used of it (Stories: the last 24 hours; points: this UTC month) */
export interface MembershipUsage {
  characters: { used: number; slots: number };
  stories: { used: number; limit: number };
  grantedPoints: number;
}

/**
 * Earnings of one account. available can be withdrawn; pending is still in the holding period and
 * nextRelease is the earliest date some of it becomes available (see HoldView). available is negative after a clawback that took
 * more than the account had; payouts stay blocked until later earnings cover it.
 */
/** The holding period new earnings of an account get, and why: established payee, young account, or no payout yet */
export interface HoldView { days: number; reason: "established" | "new_account" | "first_payout" }
export interface EarningsView { available: number; pending: number; nextRelease: { points: number; at: number } | null }

/**
 * balance is everything spendable. granted is the part of it from monthly membership grants, spent first;
 * the rest was bought. nextExpiry is the earliest date granted points expire and how many expire then.
 * earnings is the withdrawable part of the earnings (EarningsView.available), pending the held part.
 */
export interface PointsBalance {
  balance: number;
  earnings: number;
  pending: number;
  nextRelease: EarningsView["nextRelease"];
  granted: number;
  nextExpiry: { points: number; at: number } | null;
}
export const EARNING_REASONS = ["tip_received", "message_received", "unlock_earned", "heat_pool"] as const;
export type EarningReason = (typeof EARNING_REASONS)[number];
/**
 * GET /me/earnings?from=&to= (ms): what the requester and the Characters it owns earned in the range, per ledger reason.
 * points = what reached the earnings (net), gross = what payers paid; fee = the platform's part (gross - net).
 * accounts: net per earning account, most first.
 */
export interface EarningsSummary {
  items: Array<{ reason: EarningReason; points: number; gross: number }>;
  total: number;
  gross: number;
  fee: number;
  accounts: Array<{ accountId: string; username: string; displayName: string; avatar: string | null; character: boolean; points: number }>;
}
/**
 * What a ledger row was for, shown instead of the bare reason: a code (i18n `points.detail.<code>`) and its params.
 * name: the other account (or the Character a generation was for); title: a series, or the month of a heat pool
 * share; n: pictures in a generation.
 */
export const LEDGER_DETAILS = [
  "tip_sent", "tip_received", "message_sent", "message_received", "asset_bought", "asset_sold", "unlock_paid", "unlock_earned",
  "generation_images", "generation_images_by", "generation_video", "generation_character", "refund_generation", "refund_character", "refund_unlock", "invite_reward", "heat_pool",
] as const;
export type LedgerDetailCode = (typeof LEDGER_DETAILS)[number];
export interface LedgerDetail { code: LedgerDetailCode; params: { name?: string; title?: string; n?: number } }
export interface LedgerEntry { id: string; delta: number; bucket: "balance" | "earnings"; reason: string; refType: string | null; refId: string | null; detail: LedgerDetail | null; createdAt: number }

/** Where a tip notification leads: what was tipped, or the tipper's profile when the tip was for the account. */
export type TipTarget =
  | { kind: "story"; storyId: string; username: string }
  | { kind: "episode"; seriesId: string; idx: number }
  | { kind: "post"; postId: string }
  | { kind: "account"; username: string };

export type CreatorStatus = "none" | "applied" | "approved" | "rejected" | "suspended";

// ---------- Payouts (stablecoins) ----------

export const STABLE_TOKENS = ["USDC", "USDT"] as const;
export type StableToken = (typeof STABLE_TOKENS)[number];
export const CHAIN_FAMILIES = ["evm", "tron", "solana"] as const;
export type ChainFamily = (typeof CHAIN_FAMILIES)[number];

const BASE58 = "[1-9A-HJ-NP-Za-km-z]";
/** Address formats per chain family. EVM checksums (EIP-55) are verified; Tron and Solana ones are not, so staff check those before sending */
const ADDRESS: Record<ChainFamily, RegExp> = {
  evm: /^0x[0-9a-fA-F]{40}$/,
  tron: new RegExp(`^T${BASE58}{33}$`),
  solana: new RegExp(`^${BASE58}{32,44}$`),
};
const TX_HASH: Record<ChainFamily, RegExp> = {
  evm: /^0x[0-9a-fA-F]{64}$/,
  tron: /^[0-9a-fA-F]{64}$/,
  solana: new RegExp(`^${BASE58}{64,90}$`),
};
export const isPayoutAddress = (family: ChainFamily, address: string) => ADDRESS[family].test(address) && (family !== "evm" || evmChecksumOk(address));
export const isTxHash = (family: ChainFamily, hash: string) => TX_HASH[family].test(hash);

/**
 * One payout network (admin config payout.crypto.networks, keyed by network id): the tokens paid on it, the smallest
 * payout in points, a flat network fee in USD cents taken from each payout, and the explorer link with {tx} for the
 * transaction hash.
 */
export const PayoutNetwork = v.object({
  name: v.pipe(v.string(), v.minLength(1), v.maxLength(40)),
  family: v.picklist(CHAIN_FAMILIES),
  tokens: v.pipe(v.array(v.picklist(STABLE_TOKENS)), v.minLength(1)),
  minPoints: v.pipe(v.number(), v.integer(), v.minValue(1)),
  feeMinor: v.pipe(v.number(), v.integer(), v.minValue(0)),
  explorer: v.pipe(v.string(), v.url(), v.includes("{tx}")),
});
export type PayoutNetwork = v.InferOutput<typeof PayoutNetwork>;
export const PayoutNetworks = v.record(v.pipe(v.string(), v.regex(/^[a-z0-9_-]{1,32}$/)), PayoutNetwork);
export type PayoutNetworks = v.InferOutput<typeof PayoutNetworks>;
export const validPayoutNetworks = (x: unknown): x is PayoutNetworks => v.safeParse(PayoutNetworks, x).success;
export interface PayoutNetworkView extends Omit<PayoutNetwork, "explorer"> { id: string }

/** requested -> approved (staff) -> sent (tx hash recorded) | failed, or requested -> rejected */
export type PayoutStatus = "requested" | "approved" | "processing" | "sent" | "rejected" | "failed";
export interface PayoutView {
  id: string;
  /** Whose earnings were withdrawn: the requester or one of their Characters */
  accountId: string;
  requestedBy: string;
  points: number;
  amountMinor: number;
  /** Payout fee plus the network fee; the requester receives amountMinor - feeMinor */
  feeMinor: number;
  currency: string;
  /** null on payouts made before stablecoin payouts */
  network: string | null;
  token: StableToken | null;
  address: string | null;
  txHash: string | null;
  explorerUrl: string | null;
  status: PayoutStatus;
  note: string | null;
  createdAt: number;
  updatedAt: number;
}
/** A changed address can be used from usableAt (payout.address_change_hold_hours later) */
export interface PayoutMethodView { network: string; token: StableToken; address: string; usableAt: number }
export const SetPayoutMethod = v.object({
  network: v.pipe(v.string(), v.maxLength(32)),
  token: v.picklist(STABLE_TOKENS),
  address: v.pipe(v.string(), v.trim(), v.maxLength(100)),
});
export interface PayoutQuote { amountMinor: number; feeMinor: number; networkFeeMinor: number; currency: string; minPoints: number }
/** GET /me/payouts: payouts of the account (the viewer, or ?account= one of the viewer's Characters) */
export interface PayoutList { items: PayoutView[]; earnings: EarningsView; networks: PayoutNetworkView[]; hold: HoldView }
/** GET /me/payouts/sources: the viewer and the Characters they own, with their earnings */
export interface PayoutSource { accountId: string; username: string; displayName: string; character: boolean; earnings: EarningsView }
/** accountId: one of the requester's own Characters; default the requester */
export const RequestPayout = v.object({ points: v.pipe(v.number(), v.integer(), v.minValue(1)), accountId: v.optional(v.string()) });
