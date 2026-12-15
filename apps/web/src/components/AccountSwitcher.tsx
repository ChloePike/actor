import type { AccountSummary, StudioCharacter } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, MenuRow, NameLine, Sheet } from "@app/ui";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { setActing, useActing } from "../lib/acting.ts";
import { useSession } from "../lib/session.tsx";

type Who = Pick<AccountSummary, "displayName" | "avatar" | "verified" | "kind">;

function Row({ account, note, on, onPick }: { account: Who; note: string; on: boolean; onPick: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={on} className="switch-row" onClick={onPick}>
      <Avatar src={account.avatar} size={40} alt="" />
      <span className="grow">
        <NameLine name={account.displayName} verified={account.verified} ai={account.kind === "character"} />
        <span className="switch-row__note">{note}</span>
      </span>
      <span className={on ? "radio radio--on" : "radio"} aria-hidden />
    </button>
  );
}

/**
 * The person and the Characters they own or manage as radio rows (boards SwitchAccount, ComposeAccount);
 * `current` is the chosen Character's id, null for the person.
 */
export function AccountSheet({ title, current, onPick, onClose, children }: { title: string; current: string | null; onPick: (id: string | null, username: string) => void; onClose: () => void; children?: React.ReactNode }) {
  const t = useT();
  const { me } = useSession();
  const { characters } = useActing();
  if (!me?.username) return null;
  const note = (c: StudioCharacter) => {
    const kind = t(c.role ? "switch.managed" : "switch.character");
    if (c.slotPaused) return `${kind} · ${t("character.state.slotPaused")}`;
    return c.status === "active" ? kind : `${kind} · ${t(`character.state.${c.status}`)}`;
  };
  return createPortal(
    <Sheet label={title} title={title} onClose={onClose}>
      <div role="radiogroup" aria-label={title}>
        <Row account={{ displayName: me.displayName, avatar: me.avatar, verified: me.verified, kind: "human" }} note={t("switch.you")} on={!current} onPick={() => onPick(null, me.username!)} />
        {characters.map((c) => (
          <Row key={c.account.id} account={c.account} note={note(c)} on={current === c.account.id} onPick={() => onPick(c.account.id, c.account.username)} />
        ))}
      </div>
      {children}
    </Sheet>,
    document.body,
  );
}

/** Board SwitchAccount: one tap between the person and the Characters they own or manage. */
export function AccountSwitcher({ onClose }: { onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const { acting } = useActing();
  return (
    <AccountSheet
      title={t("switch.title")}
      current={acting?.account.id ?? null}
      onClose={onClose}
      onPick={(id, username) => {
        setActing(id);
        onClose();
        void navigate(`/u/${username}`);
      }}
    >
      <MenuRow onClick={() => { onClose(); void navigate("/studio/new"); }}>{t("switch.add")}</MenuRow>
    </AccountSheet>
  );
}
