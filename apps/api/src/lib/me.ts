import type { MeView } from "@app/contracts";
import { AppError } from "@app/core";
import type { Ctx } from "@app/domain/context";
import * as accounts from "@app/domain/accounts";

/** The signed-in account's own view: `GET /accounts/me`, and returned with a token refresh to save the web app a round trip */
export async function meView(ctx: Ctx, id: string): Promise<MeView> {
  const [a, minAge, days] = await Promise.all([accounts.byId(ctx, id), ctx.config.get<number>("age.min_nsfw", 18), accounts.usernameChangeDays(ctx)]);
  if (!a) throw new AppError("not_found");
  const changeAt = accounts.usernameChangeableAt(a.username_changed_at, days);
  return {
    id: a.id,
    username: a.username,
    displayName: a.display_name,
    tier: a.tier,
    verified: a.verified,
    status: a.status,
    role: a.role,
    isPrivate: !!a.is_private,
    avatar: a.avatar_key ? ctx.media.publicUrl(a.avatar_key) : null,
    nsfwAllowed: accounts.nsfwAllowed(a.birthday, minAge, ctx.now),
    nsfwDisplay: accounts.nsfwDisplayOf(a.birthday, a.nsfw_display, minAge, ctx.now),
    nsfwAccount: !!a.nsfw_account,
    likesPrivate: !!a.likes_private,
    deleteAfter: a.status === "deleting" && a.delete_after ? new Date(a.delete_after).toISOString() : null,
    usernameChangeableAt: changeAt && changeAt > ctx.now ? new Date(changeAt).toISOString() : null,
    usernameChangeDays: days,
    birthday: a.birthday,
    timeZone: a.time_zone,
    textFirst: !!a.text_first,
    textFirstRate: a.text_first_rate,
  };
}
