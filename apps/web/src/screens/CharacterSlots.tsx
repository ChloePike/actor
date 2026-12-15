import type { CharacterSlots, CheckoutView, OrderItem } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, MenuRow, Switch } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ListSkeleton, QueryView } from "../components/States.tsx";
import { api, ApiError } from "../lib/api.ts";
import { money, shortDate } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";
import { LegalLink } from "../components/LegalLink.tsx";

/** /studio/slots: Character slots in use, extra slots and their renewal, buying one with points or paying directly. */
export default function CharacterSlotsScreen() {
  const t = useT();
  const qc = useQueryClient();
  const q = useApi<CharacterSlots>(["me", "character-slots"], "/me/character-slots");
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["me", "character-slots"] });
    void qc.invalidateQueries({ queryKey: ["me", "characters"] });
  };
  const withPoints = useMutation({ mutationFn: () => api("/me/character-slots", { method: "POST" }), onSuccess: refresh });
  const renewal = useMutation({ mutationFn: ({ id, renew }: { id: string; renew: boolean }) => api(`/me/character-slots/${id}`, { method: "PATCH", body: { renew } }), onSuccess: refresh });
  const checkout = useMutation({
    // locale names the purchase on the provider's checkout page
    mutationFn: (item: OrderItem) => api<CheckoutView>("/me/orders", { method: "POST", body: { item, locale: document.documentElement.lang } }),
    onSuccess: (r) => window.location.assign(r.redirectUrl),
  });
  const error = withPoints.error ?? renewal.error ?? checkout.error;
  return (
    <>
      <PageHeader back title={t("slots.title")} />
      <QueryView query={q} skeleton={<ListSkeleton rows={3} lines={2} avatar={0} />}>
        {(s) => {
          const total = s.included + s.extra.length;
          return (
            <>
              <div className="page-section stack">
                <b style={{ fontSize: 22 }}>{t("slots.used", { used: s.used, total })}</b>
                <span className="muted" style={{ fontSize: 13 }}>{t("slots.included", { n: s.included })}</span>
                <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("slots.hint")}</p>
                <LegalLink doc="paid-services" />
                <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <Button disabled={withPoints.isPending} onClick={() => withPoints.mutate()}>{t("slots.buyPoints", { n: s.pricePoints })}</Button>
                  <Button variant="secondary" disabled={checkout.isPending} onClick={() => checkout.mutate({ kind: "character_slot" })}>{t("slots.buyMoney", { price: money(s.priceMinor, s.currency) })}</Button>
                </div>
                {error instanceof ApiError ? <div role="alert" style={{ color: "var(--unread)" }}>{t(error.messageKey)}</div> : null}
              </div>
              {s.extra.length ? <div className="section-head"><h2>{t("slots.extra")}</h2></div> : null}
              {s.extra.map((x) =>
                x.method === "points" ? (
                  <MenuRow
                    key={x.id}
                    description={t(x.renew ? "slots.renewsOn" : "slots.endsOn", { date: shortDate(x.paidUntil) })}
                    trailing={<Switch label={t("slots.renew")} checked={x.renew} disabled={renewal.isPending} onChange={(renew) => renewal.mutate({ id: x.id, renew })} />}
                  >
                    {t("slots.pointsSlot", { n: s.pricePoints })}
                  </MenuRow>
                ) : (
                  <MenuRow
                    key={x.id}
                    description={t("slots.endsOn", { date: shortDate(x.paidUntil) })}
                    trailing={<Button size="sm" variant="secondary" disabled={checkout.isPending} onClick={() => checkout.mutate({ kind: "character_slot", slotId: x.id })}>{t("slots.extend")}</Button>}
                  >
                    {t("slots.paidSlot")}
                  </MenuRow>
                ),
              )}
            </>
          );
        }}
      </QueryView>
    </>
  );
}
