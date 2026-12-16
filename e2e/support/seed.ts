import type { Session } from "./auth.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(what: string, f: () => Promise<T | null | undefined>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(1000);
  }
}

export interface Me {
  id: string;
  username: string;
  tier: number;
}

export const me = (s: Session) => s.api<Me>("GET", "/accounts/me");

/**
 * Reach `tier` with a monthly plan from the sandbox payment provider: a plan change when a membership already renews,
 * else a checkout. The token is renewed for the new claim.
 */
export async function ensureTier(s: Session, tier: 1 | 2) {
  if ((await me(s)).tier >= tier) return;
  const planId = tier === 1 ? "basic_month" : "blue_month";
  const { membership } = await s.api<{ membership: { id: string } | null }>("GET", "/me/subscription");
  if (membership) await s.api("PATCH", "/me/subscription", { planId });
  else await subscribe(s, planId);
  await s.fresh(true);
}

/** Membership checkout through the sandbox: opening the checkout link settles the first invoice */
export async function subscribe(s: Session, planId: string) {
  const { orderId, redirectUrl } = await s.api<{ orderId: string; redirectUrl: string }>("POST", "/me/orders", { item: { kind: "subscription", planId } });
  await fetch(redirectUrl, { redirect: "manual" });
  await until("paid order", async () => (await s.api<{ status: string }>("GET", `/me/orders/${orderId}`)).status === "paid");
}

/** Staff stop the account's renewing membership, if any (accounts outlive runs) */
export async function stopMembership(s: Session, staff: Session) {
  const { membership } = await s.api<{ membership: { id: string } | null }>("GET", "/me/subscription");
  if (membership) await staff.api("POST", `/admin/memberships/${membership.id}/cancel`);
}

/**
 * A picture in the account's upload library. Direct uploads need real R2, so the first call generates one picture
 * with the AI image tool (scripted locally: a 1x1 pixel, written to local R2); later runs reuse it.
 */
export async function libraryImage(s: Session): Promise<string> {
  const lib = await s.api<{ items: { key: string; kind: string }[] }>("GET", "/stories/library?limit=5");
  const hit = lib.items.find((i) => i.kind === "image");
  if (hit) return hit.key;
  const { id } = await s.api<{ id: string }>("POST", "/ai/images", { prompt: "e2e test background", aspect: "9:16", count: 1 });
  const done = await until("generated picture", async () => {
    const g = await s.api<{ status: string; items: { key: string }[] }>("GET", `/ai/images/${id}`);
    if (g.status === "failed" || g.status === "cancelled") throw new Error(`generation ${g.status}`);
    return g.status === "done" ? g : null;
  }, 120_000);
  return done.items[0]!.key;
}

/** Delete the account's live Stories, so the daily quota does not carry over between runs. */
export async function clearStories(s: Session, username = s.username) {
  const reel = await s.api<{ items: { id: string }[] }>("GET", `/stories/u/${username}`).catch(() => ({ items: [] }));
  for (const st of reel.items) await s.api("DELETE", `/stories/${st.id}`);
}

export async function story(s: Session, key: string, overlays: unknown[] = []) {
  return s.api<{ id: string }>("POST", "/stories", { library: key, overlays, nsfw: false });
}

export { until, sleep };

/** Top up bought points through the sandbox until the balance reaches `min`. */
export async function ensurePoints(s: Session, min: number) {
  for (let i = 0; i < 5; i++) {
    const { balance } = await s.api<{ balance: number }>("GET", "/me/points");
    if (balance >= min) return balance;
    const { orderId, redirectUrl } = await s.api<{ orderId: string; redirectUrl: string }>("POST", "/me/orders", { item: { kind: "points", sku: "p500" } });
    await fetch(redirectUrl, { redirect: "manual" });
    await until("paid order", async () => (await s.api<{ status: string }>("GET", `/me/orders/${orderId}`)).status === "paid");
  }
  throw new Error("could not top up");
}

/**
 * Creator program membership for `s` (paid messages, tips and the wallet are creator-gated). Applying needs the Blue
 * plan, 1000 followers and 10 posts in 30 days; the staff session lowers the two counts for the moment of applying and
 * restores them, then approves. Done once per account: approval is permanent.
 */
export async function ensureCreator(s: Session, staff: Session) {
  const view = await s.api<{ status: string; agreement: string }>("GET", "/me/creator");
  if (view.status === "approved") return;
  await ensureTier(s, 2);
  const keys = ["creator.min_followers", "creator.min_posts_30d"];
  const before = new Map((await staff.api<{ items: { key: string; value: string }[] }>("GET", "/admin/config")).items.map((e) => [e.key, e.value]));
  try {
    for (const k of keys) await staff.api("PUT", `/admin/config/${k}`, { value: 0 });
    await s.api("POST", "/me/creator/apply", { agreement: view.agreement });
  } finally {
    for (const k of keys) {
      const old = before.get(k);
      if (old === undefined) await staff.api("DELETE", `/admin/config/${k}`);
      else await staff.api("PUT", `/admin/config/${k}`, { value: JSON.parse(old) });
    }
  }
  await staff.api("POST", `/admin/creator-applications/${s.id}`, { approve: true });
}

export interface CharacterRef {
  id: string;
  username: string;
  displayName: string;
}

/** A Character owned by `owner`, username `<owner>_<key>`, created on first use. */
export async function ensureCharacter(owner: Session, key: string, displayName = key): Promise<CharacterRef> {
  const username = `${owner.username}_${key}`.slice(0, 30);
  const mine = await owner.api<{ items: { account: CharacterRef }[] }>("GET", "/me/characters");
  const hit = mine.items.find((c) => c.account.username === username);
  if (hit) return hit.account;
  const { id } = await owner.api<{ id: string }>("POST", "/characters", {
    username,
    displayName,
    persona: "A cheerful test Character who answers briefly and kindly.",
    greeting: "",
  });
  return { id, username, displayName };
}

/** The one-to-one chat between `s` and `other`, opened if needed. */
export const openDm = async (s: Session, otherId: string) => (await s.api<{ id: string }>("POST", "/chat/conversations", { with: otherId })).id;

/**
 * Publish through the API and wait until the queue has written the post to D1 (posts.publishAsync answers before
 * that), so other accounts can open it. The session sends no `x-pending-posts`, so the read only sees D1.
 */
export async function publish(s: Session, body: Record<string, unknown>): Promise<{ id: string }> {
  const { id } = await s.api<{ id: string }>("POST", "/posts", body);
  await until(`post ${id} written`, () => s.api("GET", `/posts/${id}`).then(() => true, () => null), 30_000);
  return { id };
}
