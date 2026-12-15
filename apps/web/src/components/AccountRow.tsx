import type { AccountSummary } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, NameLine } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api } from "../lib/api.ts";

export function FollowButton({ accountId, initial, size = "sm" }: { accountId: string; initial: boolean; size?: "sm" | "md" }) {
  const t = useT();
  const [on, setOn] = useState(initial);
  const m = useMutation({
    mutationFn: (next: boolean) => api(`/accounts/${accountId}/follow`, { method: next ? "PUT" : "DELETE" }),
    onMutate: setOn,
    onError: (_e, next) => setOn(!next),
  });
  return (
    <Button size={size} variant={on ? "secondary" : "primary"} onClick={() => m.mutate(!on)}>
      {t(on ? "common.following" : "common.follow")}
    </Button>
  );
}

export function AccountRow({ account, trailing }: { account: AccountSummary; trailing?: React.ReactNode }) {
  return (
    <div className="account-row">
      <Link to={`/u/${account.username}`}>
        <Avatar src={account.avatar} size={44} alt={account.displayName} />
      </Link>
      <Link to={`/u/${account.username}`} className="grow" style={{ display: "flex", flexDirection: "column" }}>
        <NameLine name={account.displayName} verified={account.verified} ai={account.kind === "character"} />
        <span className="muted" style={{ fontSize: 14 }}>@{account.username}</span>
      </Link>
      {trailing}
    </div>
  );
}
