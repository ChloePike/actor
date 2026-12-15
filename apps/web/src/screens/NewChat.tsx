import type { AccountSummary, ConversationInfo } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, Dialog, Icon, MenuRow, Switch, TextField } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { AccountPicker } from "../components/AccountPicker.tsx";
import { AccountRow } from "../components/AccountRow.tsx";
import { ReportSheet } from "../components/Report.tsx";
import { ErrorView, ListSkeleton } from "../components/States.tsx";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { probe, upload, completeUpload } from "../lib/upload.ts";
import { PageHeader } from "../layout/AppShell.tsx";

function toggle(list: AccountSummary[], a: AccountSummary): AccountSummary[] {
  return list.some((x) => x.id === a.id) ? list.filter((x) => x.id !== a.id) : [...list, a];
}

/** /messages/new: one person makes a DM; several make a group (people and Characters). */
export function NewChat() {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<AccountSummary[]>([]);
  const [name, setName] = useState("");
  const [error, setError] = useState<ApiError | null>(null);
  const group = selected.length > 1;
  const start = useMutation({
    mutationFn: async () =>
      group
        ? (await api<{ id: string }>("/chat/groups", { method: "POST", body: { name: name.trim(), memberIds: selected.map((a) => a.id) } })).id
        : (await api<{ id: string }>("/chat/conversations", { method: "POST", body: { with: selected[0]!.id } })).id,
    onSuccess: (id) => {
      void qc.invalidateQueries({ queryKey: ["conversations"] });
      navigate(`/messages/${id}`, { replace: true });
    },
    onError: (e) => setError(e instanceof ApiError ? e : null),
  });
  return (
    <>
      <PageHeader
        back
        title={t("chat.new")}
        trailing={<Button size="sm" disabled={!selected.length || (group && !name.trim()) || start.isPending} onClick={() => start.mutate()}>{t(group ? "chat.group.create" : "chat.start")}</Button>}
      />
      {selected.length ? (
        <div className="row page-section" style={{ gap: 6, flexWrap: "wrap" }}>
          {selected.map((a) => <Chip key={a.id} selected onClick={() => setSelected((s) => toggle(s, a))}>{a.displayName} <Icon name="close" size={12} /></Chip>)}
        </div>
      ) : null}
      {group ? (
        <div className="page-section">
          <TextField label={t("chat.group.name")} value={name} onChange={setName} />
        </div>
      ) : null}
      {error ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t(error.messageKey)}</div> : null}
      <p className="page-section muted">{t("chat.new.hint")}</p>
      <AccountPicker selected={selected} onToggle={(a) => setSelected((s) => toggle(s, a))} />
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
  if (info.isPending) return <><PageHeader back title={t("chat.group.settings")} /><ListSkeleton /></>;
  if (info.error) return <><PageHeader back title={t("chat.group.settings")} /><ErrorView error={info.error} onRetry={() => void info.refetch()} /></>;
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
    <>
      <PageHeader back title={t("chat.group.settings")} />
      <div className="page-section stack" style={{ alignItems: "center" }}>
        <label style={{ cursor: manage ? "pointer" : undefined }}>
          <Avatar src={c.avatar} size={72} alt={c.name} />
          {manage ? <input type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void pickAvatar(f); }} /> : null}
        </label>
        <b>{c.name}</b>
        <span className="muted">{t("chat.group.count", { n: c.members.length, characters })}</span>
      </div>
      {manage ? (
        <div className="page-section stack">
          <TextField label={t("chat.group.name")} value={name ?? c.name} onChange={setName} />
          <TextField label={t("chat.group.announcement")} multiline value={announcement ?? c.announcement} onChange={setAnnouncement} />
          <Button
            size="sm"
            disabled={call.isPending || (name === null && announcement === null)}
            onClick={() => patch({ ...(name !== null && name.trim() ? { name: name.trim() } : {}), ...(announcement !== null ? { announcement } : {}) })}
          >
            {t("common.save")}
          </Button>
        </div>
      ) : c.announcement ? (
        <div className="page-section stack" style={{ gap: 4 }}><b>{t("chat.group.announcement")}</b><span dir="auto">{c.announcement}</span></div>
      ) : null}
      <MenuRow description={t("chat.muteHint")} trailing={<Switch checked={c.muted} label={t("chat.mute")} onChange={(on) => call.mutate({ path: `/chat/conversations/${id}/mute`, method: "PUT", body: { on } })} />}>
        <span className="row"><Icon name="bell" size={20} />{t("chat.mute")}</span>
      </MenuRow>
      <MenuRow description={t("chat.group.speakHint")} trailing={<Switch checked={c.charactersSpeak} disabled={!manage} label={t("chat.group.speak")} onChange={(on) => patch({ charactersSpeak: on })} />}>
        <span className="row"><Icon name="character" size={20} />{t("chat.group.speak")}</span>
      </MenuRow>
      {error ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t(error.messageKey)}</div> : null}
      <div className="section-head"><h2>{t("chat.group.members")}</h2></div>
      <MenuRow onClick={() => setAdding([])}>
        <span className="row"><Icon name="invite" size={20} />{t("chat.group.add")}</span>
      </MenuRow>
      {c.members.map((m) => (
        <AccountRow
          key={m.account.id}
          account={m.account}
          detail={m.role === "member" ? undefined : t(m.account.id === me?.id ? `chat.group.role.${m.role}Self` : `chat.group.role.${m.role}`)}
          trailing={
            m.account.id !== me?.id && manage && m.role !== "owner" && (c.myRole === "owner" || m.role === "member") ? (
              <button type="button" className="chat-row__more" aria-label={t("chat.menu")} onClick={() => setMember(m)}><Icon name="more" size={18} /></button>
            ) : undefined
          }
        />
      ))}
      <MenuRow onClick={() => setReporting(true)}>
        <span className="row"><Icon name="shield" size={20} />{t("chat.group.report")}</span>
      </MenuRow>
      <MenuRow onClick={() => setLeaving(true)}>
        <span className="row" style={{ color: "var(--unread)" }}><Icon name="logout" size={20} />{t("chat.group.leave")}</span>
      </MenuRow>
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
    </>
  );
}
