import type { AccountSummary } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Icon, MenuRow, NameLine, Sheet } from "@app/ui";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { setActing, useActing } from "../lib/acting.ts";
import { useSession } from "../lib/session.tsx";

function Who({ account, note }: { account: Pick<AccountSummary, "displayName" | "avatar" | "verified" | "kind" | "username">; note: string }) {
  return (
    <span className="row" style={{ minWidth: 0 }}>
      <Avatar src={account.avatar} size={40} alt={account.displayName} />
      <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
        <NameLine name={account.displayName} verified={account.verified} ai={account.kind === "character"} />
        <span className="muted ellipsis" style={{ fontSize: 13 }}>@{account.username} · {note}</span>
      </span>
    </span>
  );
}

/** Board SwitchAccount: one tap between the person and the Characters they own or manage. */
export function AccountSwitcher({ onClose }: { onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const { me } = useSession();
  const { characters, acting } = useActing();
  if (!me?.username) return null;
  const go = (id: string | null, username: string) => {
    setActing(id);
    onClose();
    navigate(`/u/${username}`);
  };
  const check = (on: boolean) => (on ? <Icon name="read" size={18} /> : null);
  return createPortal(
    <Sheet label={t("switch.title")} title={t("switch.title")} onClose={onClose}>
      <MenuRow onClick={() => go(null, me.username!)} trailing={check(!acting)}>
        <Who account={{ displayName: me.displayName, avatar: me.avatar, verified: me.verified, kind: "human", username: me.username }} note={t("switch.you")} />
      </MenuRow>
      {characters.map((c) => (
        <MenuRow key={c.account.id} onClick={() => go(c.account.id, c.account.username)} trailing={check(acting?.account.id === c.account.id)}>
          <Who account={c.account} note={t(c.role ? "switch.managed" : "switch.character")} />
        </MenuRow>
      ))}
      <MenuRow onClick={() => { onClose(); navigate("/studio/new"); }}>
        <span className="row"><Icon name="add" size={20} />{t("switch.add")}</span>
      </MenuRow>
      <MenuRow onClick={() => { onClose(); navigate("/settings"); }}>
        <span className="row"><Icon name="settings" size={20} />{t("settings.title")}</span>
      </MenuRow>
    </Sheet>,
    document.body,
  );
}
