import { DM_POLICIES, MENTION_POLICIES, type BlockedAccountView, type ContentPrefs, type FollowRequestView, type MessagingPrivacy } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Menu, Tabs } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AccountRow } from "../components/AccountRow.tsx";
import { PagedList } from "../components/PagedList.tsx";
import { SetGroup, SetLink, SetRadio, SetSwitch } from "../components/SettingsRows.tsx";
import { Empty, ListSkeleton } from "../components/States.tsx";
import { api } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

/** Board SetPrivacy: private account and who can reach me, Characters texting first and chat signals, blocked and muted. */
export function PrivacySettings() {
  const t = useT();
  const { me } = useSession();
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: (patch: { isPrivate: boolean } | { likesPrivate: boolean } | { textFirst: boolean }) => api(`/accounts/${me?.id}/profile`, { method: "PATCH", body: patch }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }),
  });
  const q = useApi<MessagingPrivacy>(["messaging-privacy"], "/me/messaging-privacy");
  const prefs = useApi<ContentPrefs>(["content-prefs"], "/me/content-prefs");
  const [picking, setPicking] = useState<"dm" | "mention" | null>(null);
  const save = useMutation({
    mutationFn: (patch: Partial<MessagingPrivacy>) => api<MessagingPrivacy>("/me/messaging-privacy", { method: "PUT", body: patch }),
    onSuccess: (next) => qc.setQueryData(["messaging-privacy"], next),
  });
  const pending = toggle.isPending ? toggle.variables : undefined;
  const isPrivate = pending && "isPrivate" in pending ? pending.isPrivate : !!me?.isPrivate;
  const likesPrivate = pending && "likesPrivate" in pending ? pending.likesPrivate : !!me?.likesPrivate;
  const textFirst = pending && "textFirst" in pending ? pending.textFirst : !!me?.textFirst;
  const p = q.data;
  return (
    <>
      <PageHeader back title={t("settings.privacy")} />
      <SetGroup>
        <SetSwitch icon="lock" title={t("settings.private")} sub={t("settings.privateHint")} checked={isPrivate} disabled={toggle.isPending} onChange={(v) => toggle.mutate({ isPrivate: v })} />
        {isPrivate ? <SetLink to="/settings/follow-requests" icon="people" title={t("follow.requests")} /> : null}
        <SetLink icon="message" title={t("privacy.dm.title")} value={p ? t(`privacy.dm.${p.dmPolicy}`) : null} disabled={!p} onClick={() => setPicking("dm")} />
        <SetLink icon="comment" title={t("privacy.mention.title")} value={p ? t(`privacy.mention.${p.mentionPolicy}`) : null} disabled={!p} onClick={() => setPicking("mention")} />
        <SetSwitch icon="heart" title={t("settings.likesPrivate")} sub={t("settings.likesPrivateHint")} checked={likesPrivate} disabled={toggle.isPending} onChange={(v) => toggle.mutate({ likesPrivate: v })} />
      </SetGroup>
      <SetGroup>
        <SetSwitch icon="character" title={t("settings.textFirst")} sub={t("settings.textFirstHint")} checked={textFirst} disabled={toggle.isPending || !me} onChange={(v) => toggle.mutate({ textFirst: v })} />
        <SetSwitch icon="read" title={t("privacy.receipts.title")} sub={t("privacy.receipts.hint")} checked={p?.readReceipts ?? true} disabled={!p || save.isPending} onChange={(v) => save.mutate({ readReceipts: v })} />
        <SetSwitch icon="profile" title={t("privacy.online.title")} sub={t("privacy.online.hint")} checked={p?.showOnline ?? true} disabled={!p || save.isPending} onChange={(v) => save.mutate({ showOnline: v })} />
      </SetGroup>
      <SetGroup>
        <SetLink to="/settings/blocked" icon="people" title={t("settings.blockedList")} />
        <SetLink to="/settings/content" icon="eye-off" title={t("settings.mutedWords")} value={prefs.data ? prefs.data.mutedWords.length : null} />
      </SetGroup>
      <div style={{ height: 24 }} />
      {picking === "dm" ? (
        <Menu label={t("privacy.dm.title")} title={t("privacy.dm.title")} onClose={() => setPicking(null)}>
          <div role="radiogroup" aria-label={t("privacy.dm.title")}>
            {DM_POLICIES.map((policy) => (
              <SetRadio key={policy} checked={p?.dmPolicy === policy} title={t(`privacy.dm.${policy}`)} sub={t(`privacy.dm.${policy}Hint`)} onSelect={() => { save.mutate({ dmPolicy: policy }); setPicking(null); }} />
            ))}
          </div>
        </Menu>
      ) : picking === "mention" ? (
        <Menu label={t("privacy.mention.title")} title={t("privacy.mention.title")} onClose={() => setPicking(null)}>
          <div role="radiogroup" aria-label={t("privacy.mention.title")}>
            {MENTION_POLICIES.map((policy) => (
              <SetRadio key={policy} checked={p?.mentionPolicy === policy} title={t(`privacy.mention.${policy}`)} sub={t(`privacy.mention.${policy}Hint`)} onSelect={() => { save.mutate({ mentionPolicy: policy }); setPicking(null); }} />
            ))}
          </div>
        </Menu>
      ) : null}
    </>
  );
}

/** Pending requests to follow the signed-in account; answered rows disappear from the list. */
export function FollowRequests() {
  const t = useT();
  const { me } = useSession();
  const [answered, setAnswered] = useState<Set<string>>(new Set());
  const answer = useMutation({
    mutationFn: ({ id, approve }: { id: string; approve: boolean }) => api(`/accounts/${me?.id}/follow-requests/${id}/${approve ? "approve" : "decline"}`, { method: "POST" }),
    onSuccess: (_r, { id }) => setAnswered((s) => new Set(s).add(id)),
  });
  return (
    <>
      <PageHeader back title={t("follow.requests")} />
      <PagedList<FollowRequestView>
        queryKey={["follow-requests", me?.id]}
        path={`/accounts/${me?.id}/follow-requests`}
        skeleton={<ListSkeleton />}
        empty={<Empty icon="people" title="follow.requests.empty" />}
      >
        {(r) =>
          answered.has(r.account.id) ? null : (
            <AccountRow
              key={r.account.id}
              account={r.account}
              trailing={
                <div className="row" style={{ gap: 8 }}>
                  <Button size="sm" disabled={answer.isPending} onClick={() => answer.mutate({ id: r.account.id, approve: true })}>{t("follow.approve")}</Button>
                  <Button size="sm" variant="secondary" disabled={answer.isPending} onClick={() => answer.mutate({ id: r.account.id, approve: false })}>{t("follow.decline")}</Button>
                </div>
              }
            />
          )
        }
      </PagedList>
    </>
  );
}

const KINDS = ["block", "mute"] as const;

/** Blocked and muted accounts, one tab each, with undo per row. */
export function BlockedAccounts() {
  const t = useT();
  const [tab, setTab] = useState(0);
  const kind = KINDS[tab]!;
  const [undone, setUndone] = useState<Set<string>>(new Set());
  const undo = useMutation({
    mutationFn: (b: BlockedAccountView) => api(`/accounts/${b.account.id}/${b.kind}`, { method: "DELETE" }),
    onSuccess: (_r, b) => setUndone((s) => new Set(s).add(`${b.kind}:${b.account.id}`)),
  });
  return (
    <>
      <PageHeader back title={t("settings.blockedList")}>
        <Tabs items={[t("settings.blocked"), t("settings.muted")]} active={tab} onChange={setTab} />
      </PageHeader>
      <PagedList<BlockedAccountView>
        key={kind}
        queryKey={["blocks", kind]}
        path={`/me/blocks?kind=${kind}`}
        skeleton={<ListSkeleton />}
        empty={<Empty icon="shield" title={kind === "block" ? "settings.blockedEmpty" : "settings.mutedEmpty"} />}
      >
        {(b) =>
          undone.has(`${b.kind}:${b.account.id}`) ? null : (
            <AccountRow
              key={b.account.id}
              account={b.account}
              trailing={
                <Button size="sm" variant="secondary" disabled={undo.isPending} onClick={() => undo.mutate(b)}>
                  {t(b.kind === "block" ? "profile.unblock" : "profile.unmute")}
                </Button>
              }
            />
          )
        }
      </PagedList>
    </>
  );
}
