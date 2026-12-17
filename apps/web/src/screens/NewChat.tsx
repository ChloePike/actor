import type { AccountSummary, ConversationInfo } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, Dialog, Icon, IconButton, MenuRow, NameLine, Sheet, Switch, TextField } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { AccountPicker } from "../components/AccountPicker.tsx";
import { ReportSheet } from "../components/Report.tsx";
import { ErrorView, ListSkeleton } from "../components/States.tsx";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { probe, upload, completeUpload } from "../lib/upload.ts";
import { goBack, PageHeader } from "../layout/AppShell.tsx";

function toggle(list: AccountSummary[], a: AccountSummary): AccountSummary[] {
  return list.some((x) => x.id === a.id) ? list.filter((x) => x.id !== a.id) : [...list, a];
}

/** /messages/new: one person makes a DM; several make a group (people and Characters). */
export function NewChat() {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { me } = useSession();
  const [selected, setSelected] = useState<AccountSummary[]>([]);
  const [error, setError] = useState<ApiError | null>(null);
  const group = selected.length > 1;
  const start = useMutation({
    // A new group is named after its first members; the owner can rename it in its settings.
    mutationFn: async () =>
      group
        ? (await api<{ id: string }>("/chat/groups", { method: "POST", body: { name: [me?.displayName ?? "", ...selected.map((a) => a.displayName)].filter(Boolean).join(", ").slice(0, 40), memberIds: selected.map((a) => a.id) } })).id
        : (await api<{ id: string }>("/chat/conversations", { method: "POST", body: { with: selected[0]!.id } })).id,
    onSuccess: (id) => {
      void qc.invalidateQueries({ queryKey: ["conversations"] });
      navigate(`/messages/${id}`, { replace: true });
    },
    onError: (e) => setError(e instanceof ApiError ? e : null),
  });
  return (
    <>
      <header className="pick-top">
        <IconButton variant="plain" icon="back" label={t("common.back")} onClick={() => goBack(navigate, "/messages")} />
        <h1>{t("messages.newChat")}</h1>
        <Button size="sm" disabled={!selected.length || start.isPending} onClick={() => start.mutate()}>
          {group ? t("chat.group.createCount", { n: selected.length }) : t("chat.start")}
        </Button>
      </header>
      {error ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t(error.messageKey)}</div> : null}
      <AccountPicker
        selected={selected}
        onToggle={(a) => setSelected((s) => toggle(s, a))}
        chips={
          selected.length ? (
            <div className="pick-chips">
              {selected.map((a) => <Chip key={a.id} selected aria-label={t("chat.pick.remove", { name: a.displayName })} onClick={() => setSelected((s) => toggle(s, a))}>{a.displayName}</Chip>)}
            </div>
          ) : null
        }
      />
      <p className="pick-hint">{t("chat.new.hint")}</p>
    </>
  );
}

/** /messages/:id/settings: a group's name, avatar, announcement, members and roles, mute, reporting it, and leaving. */
export function GroupSettings() {
  const t = useT();
  const { id = "" } = useParams();
  const { me } = useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const info = useApi<ConversationInfo>(["chat", id, "info"], `/chat/conversations/${id}`);
  const [error, setError] = useState<ApiError | null>(null);
  const [adding, setAdding] = useState<AccountSummary[] | null>(null);
  const [member, setMember] = useState<{ account: AccountSummary; role: string } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const call = useMutation({
    mutationFn: (r: { path: string; method: "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown }) => api(r.path, { method: r.method, body: r.body }),
    onSuccess: () => {
      setError(null);
      void info.refetch();
      void qc.invalidateQueries({ queryKey: ["conversations"] });
      // Changes add system lines to the history, which the chat screen does not receive while it is closed
      void qc.invalidateQueries({ queryKey: ["chat", id], exact: true });
    },
    onError: (e) => setError(e instanceof ApiError ? e : null),
  });
  const head = (
    <header className="pick-top">
      <IconButton variant="plain" icon="back" label={t("common.back")} onClick={() => goBack(navigate, "/messages")} />
      <h1>{t("chat.group.settings")}</h1>
    </header>
  );
  if (info.isPending) return <>{head}<ListSkeleton avatar={40} /></>;
  if (info.error) return <>{head}<ErrorView error={info.error} onRetry={() => void info.refetch()} /></>;
  const c = info.data;
  const manage = c.myRole !== "member";
  const characters = c.members.filter((m) => m.account.kind === "character").length;
  const patch = (body: unknown) => call.mutate({ path: `/chat/groups/${id}`, method: "PATCH", body });

  const pickAvatar = async (file: File) => {
    try {
      const meta = await probe(file);
      const up = await upload(file, meta);
      await completeUpload(up);
      patch({ avatarKey: up.key });
    } catch (e) {
      if (e instanceof ApiError) setError(e);
    }
  };

  return (
    <div className="gs">
      {head}
      <div className="gs-info">
        <Avatar src={c.avatar} size={52} alt={c.name} />
        <div className="grow">
          <div className="gs-info__name" dir="auto">{c.name}</div>
          <div className="gs-info__count">{t("chat.group.count", { n: c.members.length, characters })}</div>
        </div>
        {manage ? <IconButton variant="plain" icon="edit" label={t("chat.group.edit")} onClick={() => setEditing(true)} /> : null}
      </div>
      {c.announcement ? (
        <div className="gs-note"><b>{t("chat.group.announcement")}</b> <span dir="auto">{c.announcement}</span></div>
      ) : null}
      <div className="gs-sep" />
      <div className="gs-toggle">
        <span className="gs-toggle__icon"><Icon name="bell" size={18} /></span>
        <div className="grow">
          <div className="gs-toggle__title">{t("chat.mute")}</div>
          <div className="gs-toggle__text">{t("chat.group.muteHint")}</div>
        </div>
        <Switch checked={c.muted} label={t("chat.mute")} onChange={(on) => call.mutate({ path: `/chat/conversations/${id}/mute`, method: "PUT", body: { on } })} />
      </div>
      <div className="gs-toggle">
        <span className="gs-toggle__icon"><Icon name="character" size={18} /></span>
        <div className="grow">
          <div className="gs-toggle__title">{t("chat.group.speak")}</div>
          <div className="gs-toggle__text">{t("chat.group.speakHint")}</div>
        </div>
        <Switch checked={c.charactersSpeak} disabled={!manage} label={t("chat.group.speak")} onChange={(on) => patch({ charactersSpeak: on })} />
      </div>
      {error ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t(error.messageKey)}</div> : null}
      <div className="pick-head">{t("chat.group.members")}</div>
      <button type="button" className="gs-member gs-add" onClick={() => setAdding([])}>
        <span className="gs-add__icon"><Icon name="add" size={20} /></span>
        {t("chat.group.add")}
      </button>
      {c.members.map((m) => {
        const canManage = m.account.id !== me?.id && manage && m.role !== "owner" && (c.myRole === "owner" || m.role === "member");
        return (
          <div key={m.account.id} className="gs-member">
            <Avatar src={m.account.avatar} size={40} alt={m.account.displayName} />
            <Link to={`/u/${m.account.username}`} className="grow" style={{ minWidth: 0, color: "inherit", textDecoration: "none" }}>
              <NameLine name={m.account.displayName} verified={m.account.verified} ai={m.account.kind === "character"} />
            </Link>
            <span className="gs-member__role">
              {m.role === "member" ? (m.account.id === me?.id ? t("chat.you") : "") : t(m.account.id === me?.id ? `chat.group.role.${m.role}Self` : `chat.group.role.${m.role}`)}
            </span>
            {canManage ? <IconButton variant="plain" icon="more" label={t("chat.menu")} onClick={() => setMember(m)} /> : null}
          </div>
        );
      })}
      <div className="grow" />
      <div className="gs-sep" />
      <MenuRow onClick={() => setReporting(true)}>{t("chat.group.reportThis")}</MenuRow>
      <MenuRow onClick={() => setLeaving(true)}>{t("chat.group.leave")}</MenuRow>
      {editing ? (
        <Sheet title={t("chat.group.edit")} onClose={() => setEditing(false)}>
          <div className="stack" style={{ padding: "8px 20px 20px" }}>
            <label className="row" style={{ cursor: "pointer" }}>
              <Avatar src={c.avatar} size={52} alt={c.name} />
              <span>{t("chat.group.avatar")}</span>
              <input type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void pickAvatar(f); }} />
            </label>
            <TextField label={t("chat.group.name")} value={name ?? c.name} onChange={setName} />
            <TextField label={t("chat.group.announcement")} multiline value={announcement ?? c.announcement} onChange={setAnnouncement} />
            <Button
              disabled={call.isPending || (name === null && announcement === null) || (name !== null && !name.trim())}
              onClick={() => {
                patch({ ...(name !== null && name.trim() ? { name: name.trim() } : {}), ...(announcement !== null ? { announcement } : {}) });
                setEditing(false);
              }}
            >
              {t("common.save")}
            </Button>
          </div>
        </Sheet>
      ) : null}
      {member ? (
        <Dialog title={member.account.displayName} onClose={() => setMember(null)}>
          {c.myRole === "owner" && member.account.kind === "human" ? (
            <Button variant="secondary" onClick={() => { call.mutate({ path: `/chat/groups/${id}/members/${member.account.id}/role`, method: "PUT", body: { role: member.role === "admin" ? "member" : "admin" } }); setMember(null); }}>
              {t(member.role === "admin" ? "chat.group.unmakeAdmin" : "chat.group.makeAdmin")}
            </Button>
          ) : null}
          <Button onClick={() => { call.mutate({ path: `/chat/groups/${id}/members/${member.account.id}`, method: "DELETE" }); setMember(null); }}>{t("chat.group.remove")}</Button>
          <Button variant="secondary" onClick={() => setMember(null)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
      {reporting ? <ReportSheet subject="group" id={id} onClose={() => setReporting(false)} /> : null}
      {leaving ? (
        <Dialog title={t("chat.group.leave")} text={t("chat.group.leaveText")} onClose={() => setLeaving(false)}>
          <Button
            onClick={() =>
              void api(`/chat/groups/${id}/members/${me?.id}`, { method: "DELETE" }).then(() => {
                void qc.invalidateQueries({ queryKey: ["conversations"] });
                navigate("/messages", { replace: true });
              })
            }
          >
            {t("chat.group.leave")}
          </Button>
          <Button variant="secondary" onClick={() => setLeaving(false)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
      {adding ? (
        <div className="overlay-page" role="dialog" aria-label={t("chat.group.add")}>
          <PageHeader
            title={t("chat.group.add")}
            trailing={
              <span className="row" style={{ gap: 8 }}>
                <Button size="sm" variant="secondary" onClick={() => setAdding(null)}>{t("common.cancel")}</Button>
                <Button size="sm" disabled={!adding.length} onClick={() => { call.mutate({ path: `/chat/groups/${id}/members`, method: "POST", body: { accountIds: adding.map((a) => a.id) } }); setAdding(null); }}>{t("chat.group.add")}</Button>
              </span>
            }
          />
          <AccountPicker selected={adding} onToggle={(a) => setAdding((s) => toggle(s ?? [], a))} exclude={new Set(c.members.map((m) => m.account.id))} />
        </div>
      ) : null}
    </div>
  );
}
