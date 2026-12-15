import { DM_POLICIES, type BlockedAccountView, type FollowRequestView, type MessagingPrivacy } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Icon, MenuRow, Sheet, Switch, Tabs } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { AccountRow } from "../components/AccountRow.tsx";
import { PagedList } from "../components/PagedList.tsx";
import { Empty, ListSkeleton } from "../components/States.tsx";
import { api } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

export function PrivacySettings() {
  const t = useT();
  const navigate = useNavigate();
  const { me } = useSession();
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: (patch: { isPrivate: boolean } | { likesPrivate: boolean }) => api(`/accounts/${me?.id}/profile`, { method: "PATCH", body: patch }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }),
  });
  const pending = toggle.isPending ? toggle.variables : undefined;
  const isPrivate = pending && "isPrivate" in pending ? pending.isPrivate : !!me?.isPrivate;
  const likesPrivate = pending && "likesPrivate" in pending ? pending.likesPrivate : !!me?.likesPrivate;
  const go = (to: string) => () => navigate(to);
  return (
    <>
      <PageHeader back title={t("settings.privacy")} />
      <MenuRow description={t("settings.privateHint")} trailing={<Switch checked={isPrivate} disabled={toggle.isPending} onChange={(v) => toggle.mutate({ isPrivate: v })} label={t("settings.private")} />}>
        <span className="row"><Icon name="lock" size={20} />{t("settings.private")}</span>
      </MenuRow>
      <MessagingPrivacyRows />
      <MenuRow description={t("settings.likesPrivateHint")} trailing={<Switch checked={likesPrivate} disabled={toggle.isPending} onChange={(v) => toggle.mutate({ likesPrivate: v })} label={t("settings.likesPrivate")} />}>
        <span className="row"><Icon name="heart" size={20} />{t("settings.likesPrivate")}</span>
      </MenuRow>
      <MenuRow onClick={go("/settings/follow-requests")} trailing={<Icon name="back" size={18} className="flip" />}>
        <span className="row"><Icon name="people" size={20} />{t("follow.requests")}</span>
      </MenuRow>
      <MenuRow onClick={go("/settings/blocked")} trailing={<Icon name="back" size={18} className="flip" />}>
        <span className="row"><Icon name="shield" size={20} />{t("settings.blockedList")}</span>
      </MenuRow>
      <MenuRow onClick={go("/settings/content")} description={t("settings.mutedWords.hint")} trailing={<Icon name="back" size={18} className="flip" />}>
        <span className="row"><Icon name="eye-off" size={20} />{t("settings.mutedWords")}</span>
      </MenuRow>
    </>
  );
}

/** Who can message me (strangers land in message requests under "everyone"), whether others see me online and my read receipts. */
function MessagingPrivacyRows() {
  const t = useT();
  const qc = useQueryClient();
  const q = useApi<MessagingPrivacy>(["messaging-privacy"], "/me/messaging-privacy");
  const [picking, setPicking] = useState(false);
  const save = useMutation({
    mutationFn: (patch: Partial<MessagingPrivacy>) => api<MessagingPrivacy>("/me/messaging-privacy", { method: "PUT", body: patch }),
    onSuccess: (next) => qc.setQueryData(["messaging-privacy"], next),
  });
  const p = q.data;
  return (
    <>
      <MenuRow onClick={() => setPicking(true)} description={p ? t(`privacy.dm.${p.dmPolicy}`) : undefined} trailing={<Icon name="back" size={18} className="flip" />}>
        <span className="row"><Icon name="message" size={20} />{t("privacy.dm.title")}</span>
      </MenuRow>
      <MenuRow description={t("privacy.online.hint")} trailing={<Switch checked={p?.showOnline ?? true} disabled={!p || save.isPending} onChange={(v) => save.mutate({ showOnline: v })} label={t("privacy.online.title")} />}>
        <span className="row"><Icon name="eye-off" size={20} />{t("privacy.online.title")}</span>
      </MenuRow>
      <MenuRow description={t("privacy.receipts.hint")} trailing={<Switch checked={p?.readReceipts ?? true} disabled={!p || save.isPending} onChange={(v) => save.mutate({ readReceipts: v })} label={t("privacy.receipts.title")} />}>
        <span className="row"><Icon name="read" size={20} />{t("privacy.receipts.title")}</span>
      </MenuRow>
      {picking ? (
        <Sheet title={t("privacy.dm.title")} onClose={() => setPicking(false)}>
          {DM_POLICIES.map((policy) => (
            <MenuRow key={policy} description={t(`privacy.dm.${policy}Hint`)} trailing={<span className={p?.dmPolicy === policy ? "radio radio--on" : "radio"} />} onClick={() => { save.mutate({ dmPolicy: policy }); setPicking(false); }}>
              {t(`privacy.dm.${policy}`)}
            </MenuRow>
          ))}
        </Sheet>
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
