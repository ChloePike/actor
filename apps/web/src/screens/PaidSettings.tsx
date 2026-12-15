import type { AccountSummary, MessagePricing, PublicConfig, StudioCharacter } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, TextField } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { Empty, ListSkeleton, QueryView } from "../components/States.tsx";
import { SaveError, ToggleRow } from "../components/Studio.tsx";
import { api } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

const points = (v: string) => Math.max(0, Math.floor(Number(v) || 0));

/** /settings/messaging: what messaging costs, for the viewer or a Character they configure (board PaidSettings) */
export function PaidSettings() {
  const t = useT();
  const { me } = useSession();
  const [params, setParams] = useSearchParams();
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const mine = useApi<{ items: StudioCharacter[] }>(["me", "characters"], "/me/characters");
  const accounts: Array<Pick<AccountSummary, "id" | "displayName" | "avatar">> = [...(me ? [me] : []), ...(mine.data?.items.filter((c) => c.role !== "editor").map((c) => c.account) ?? [])];
  const id = params.get("account") ?? me?.id ?? "";
  const target = accounts.find((a) => a.id === id) ?? me;
  const pricing = useApi<MessagePricing>(["pricing", id], `/chat/pricing/${id}`, !!id);
  if (cfg.data?.features.paidMessages === false) {
    return (
      <>
        <PageHeader back title={t("settings.messaging")} />
        <Empty icon="message" title="messaging.paused" />
      </>
    );
  }
  const picker =
    accounts.length > 1 ? (
        <>
          <div className="wizard-label" style={{ paddingTop: 8 }}>{t("messaging.forAccount")}</div>
          <div className="pay-accounts" role="group" aria-label={t("messaging.forAccount")}>
            {accounts.map((a) => (
              <button key={a.id} type="button" className="pay-account" aria-pressed={a.id === id} onClick={() => setParams({ account: a.id }, { replace: true })}>
                <span><Avatar src={a.avatar} size={48} alt="" /></span>
                <span>{a.displayName}</span>
              </button>
            ))}
          </div>
        </>
      ) : null;
  return (
    <QueryView
      query={pricing}
      skeleton={
        <>
          <PageHeader back title={t("settings.messaging")} />
          {picker}
          <ListSkeleton rows={3} lines={2} avatar={36} />
        </>
      }
    >
      {(p) => <PricingForm key={id} accountId={id} name={target?.displayName ?? ""} initial={p} cut={cfg.data?.cuts.message} picker={picker} />}
    </QueryView>
  );
}

function PricingForm({ accountId, name, initial, cut, picker }: { accountId: string; name: string; initial: MessagePricing; cut?: number; picker: React.ReactNode }) {
  const t = useT();
  const qc = useQueryClient();
  const [on, setOn] = useState(initial.startPrice > 0 || initial.perMessage > 0);
  const [start, setStart] = useState(String(initial.startPrice));
  const [per, setPer] = useState(String(initial.perMessage));
  const [exempt, setExempt] = useState(initial.exemptFollowed);
  const save = useMutation({
    mutationFn: () => api("/me/message-pricing", { method: "PUT", body: { accountId, startPrice: on ? points(start) : 0, perMessage: on ? points(per) : 0, exemptFollowed: exempt } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["pricing", accountId] }),
  });
  return (
    <>
      <PageHeader
        back
        title={t("settings.messaging")}
        trailing={<Button size="sm" disabled={save.isPending} onClick={() => save.mutate()}>{save.isSuccess ? t("common.saved") : t("common.save")}</Button>}
      />
      {picker}
      <ToggleRow icon="points" label={t("messaging.enable")} hint={t("messaging.enable.hint", { name })} checked={on} onChange={setOn} />
      {on ? (
        <>
          <div className="wizard-field"><TextField label={t("chat.paid.startPrice")} hint={t("messaging.points")} inputMode="numeric" value={start} onChange={setStart} /></div>
          <div className="wizard-field"><TextField label={t("chat.paid.perMessage")} hint={t("messaging.points")} inputMode="numeric" value={per} onChange={setPer} /></div>
          <div style={{ height: 12 }} />
        </>
      ) : null}
      <ToggleRow icon="people" label={t("messaging.exemptFollowed")} hint={t("messaging.exemptFollowed.hint")} checked={exempt} onChange={setExempt} />
      <ToggleRow icon="comment" label={t("messaging.groupsFree")} hint={t("messaging.groupsFree.hint")} checked disabled onChange={() => {}} />
      <div className="set-note">{t("messaging.note", { pct: cut ?? 0 })}</div>
      <div className="page-section"><SaveError error={save.error} /></div>
    </>
  );
}
