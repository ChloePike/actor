import type { AccountSummary, StudioCharacter } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Dialog, Menu, MenuRow, NameLine, Sheet } from "@app/ui";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { setActing, useActing } from "../lib/acting.ts";
import { signOut, useSession } from "../lib/session.tsx";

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
function AccountRows({ title, current, onPick }: { title: string; current: string | null; onPick: (id: string | null, username: string) => void }) {
  const t = useT();
  const { me } = useSession();
  const { characters } = useActing();
  if (!me?.username) return null;
  const note = (c: StudioCharacter) => {
    const kind = t(c.role ? "switch.managed" : "switch.character");
    if (c.slotPaused) return `${kind} · ${t("character.state.slotPaused")}`;
    return c.status === "active" ? kind : `${kind} · ${t(`character.state.${c.status}`)}`;
  };
  return (
    <div role="radiogroup" aria-label={title}>
      <Row account={{ displayName: me.displayName, avatar: me.avatar, verified: me.verified, kind: "human" }} note={t("switch.you")} on={!current} onPick={() => onPick(null, me.username!)} />
      {characters.map((c) => (
        <Row key={c.account.id} account={c.account} note={note(c)} on={current === c.account.id} onPick={() => onPick(c.account.id, c.account.username)} />
      ))}
    </div>
  );
}

export function AccountSheet({ onClose, ...rows }: Parameters<typeof AccountRows>[0] & { onClose: () => void }) {
  return createPortal(
    <Sheet label={rows.title} title={rows.title} onClose={onClose}>
      <AccountRows {...rows} />
    </Sheet>,
    document.body,
  );
}

export function SignOutDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const { characters } = useActing();
  const leave = async () => {
    await signOut();
    onClose();
    navigate("/login");
  };
  return createPortal(
    <Dialog title={t("settings.logoutTitle")} text={characters.length ? t("settings.logoutText") : undefined} onClose={onClose}>
      <Button onClick={() => void leave()}>{t("settings.logoutConfirm")}</Button>
      <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
    </Dialog>,
    document.body,
  );
}

/** The account button's menu, like x.com's: switch between the person and their Characters (board SwitchAccount), add one, sign out */
export function AccountMenu({ anchor, onClose }: { anchor: HTMLElement; onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const { me } = useSession();
  const { acting } = useActing();
  const [leaving, setLeaving] = useState(false);
  if (leaving) return <SignOutDialog onClose={onClose} />;
  return createPortal(
    <Menu anchor={anchor} label={t("switch.title")} onClose={onClose}>
      <AccountRows
        title={t("switch.title")}
        current={acting?.account.id ?? null}
        onPick={(id, username) => {
          setActing(id);
          onClose();
          void navigate(`/u/${username}`);
        }}
      />
      <div className="menu-sep" aria-hidden />
      <MenuRow onClick={() => { onClose(); void navigate("/studio/new"); }}>{t("switch.add")}</MenuRow>
      <MenuRow onClick={() => setLeaving(true)}>{t("switch.signOut", { username: me?.username ?? "" })}</MenuRow>
    </Menu>,
    document.body,
  );
}
