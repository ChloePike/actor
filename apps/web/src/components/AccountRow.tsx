import type { AccountSummary, FollowState } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, NameLine } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api } from "../lib/api.ts";

const FOLLOW_LABEL = { none: "common.follow", requested: "follow.requested", following: "common.following" } as const;

/**
 * Follow / unfollow; on a private account a follow becomes a pending request, and tapping again withdraws it.
 * outline: the right rail draws "Follow" as a secondary button too. back: "Follow back" (a follower's notice).
 */
export function FollowButton({ accountId, initial, size = "sm", outline, back, onChange }: { accountId: string; initial: FollowState; size?: "sm" | "md"; outline?: boolean; back?: boolean; onChange?: (state: FollowState) => void }) {
  const t = useT();
  const [state, setState] = useState(initial);
  const m = useMutation({
    mutationFn: async (follow: boolean): Promise<FollowState> =>
      follow ? (await api<{ state: FollowState }>(`/accounts/${accountId}/follow`, { method: "PUT" })).state : (await api(`/accounts/${accountId}/follow`, { method: "DELETE" }), "none"),
    onSuccess: (next) => {
      setState(next);
      onChange?.(next);
    },
  });
  return (
    <Button size={size} variant={state === "none" && !outline ? "primary" : "secondary"} disabled={m.isPending} onClick={() => m.mutate(state === "none")}>
      {t(back && state === "none" ? "common.followBack" : FOLLOW_LABEL[state])}
    </Button>
  );
}

/** detail: a line of the account's own text under the handle (a Story answer) */
export function AccountRow({ account, detail, trailing }: { account: AccountSummary; detail?: string; trailing?: React.ReactNode }) {
  return (
    <div className="account-row">
      <Link to={`/u/${account.username}`}>
        <Avatar src={account.avatar} size={44} alt={account.displayName} />
      </Link>
      <Link to={`/u/${account.username}`} className="grow" style={{ display: "flex", flexDirection: "column" }}>
        <NameLine name={account.displayName} verified={account.verified} ai={account.kind === "character"} />
        <span className="muted" style={{ fontSize: 14 }}>@{account.username}</span>
        {detail ? <span dir="auto" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{detail}</span> : null}
      </Link>
      {trailing}
    </div>
  );
}
