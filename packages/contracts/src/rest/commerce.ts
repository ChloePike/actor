import * as v from "valibot";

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

export type OrderStatus = "pending" | "paid" | "failed" | "refunded";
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
 * balance is everything spendable. granted is the part of it from monthly membership grants, spent first;
 * the rest was bought. nextExpiry is the earliest date granted points expire and how many expire then.
 */
export interface PointsBalance { balance: number; earnings: number; granted: number; nextExpiry: { points: number; at: number } | null }
/** GET /me/earnings?from=&to= (ms): earned points per ledger reason in the range, for the wallet's income tab */
export interface EarningsSummary { items: Array<{ reason: string; points: number }>; total: number }
export interface LedgerEntry { id: string; delta: number; bucket: "balance" | "earnings"; reason: string; refType: string | null; refId: string | null; createdAt: number }

/** Where a tip notification leads: what was tipped, or the tipper's profile when the tip was for the account. */
export type TipTarget =
  | { kind: "story"; storyId: string; username: string }
  | { kind: "episode"; seriesId: string; idx: number }
  | { kind: "post"; postId: string }
  | { kind: "account"; username: string };

export type CreatorStatus = "none" | "applied" | "approved" | "rejected" | "suspended";

export type PayoutStatus = "requested" | "approved" | "processing" | "paid" | "rejected" | "failed";
export interface PayoutView {
  id: string;
  accountId: string;
  points: number;
  amountMinor: number;
  feeMinor: number;
  currency: string;
  status: PayoutStatus;
  note: string | null;
  createdAt: number;
  updatedAt: number;
}
export type PayoutMethodKind = "bank_account" | "card";
/** method is null until the provider onboarding is finished */
export interface PayoutMethodView { method: PayoutMethodKind | null; masked: string; ready: boolean }
export interface PayoutQuote { amountMinor: number; feeMinor: number; currency: string; minPoints: number }
export interface PayoutList { items: PayoutView[]; minPoints: number; currency: string }
