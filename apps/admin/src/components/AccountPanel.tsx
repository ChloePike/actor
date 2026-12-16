import { REPORT_REASONS, type AdminAccountDetail, type ReportReason } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useLocale, useT } from "@app/i18n/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { adminApi } from "../lib/api.ts";
import { date } from "../lib/format.ts";
import { useCan, useSession } from "../lib/session.tsx";
import { PointsSheet, TierSheet } from "./AccountGrants.tsx";
import { CutSheet, Penalties } from "./AccountStanding.tsx";
import { Confirm } from "./Confirm.tsx";
import { ErrorLine, PanelSkeleton, QueryView } from "./States.tsx";
import { Avatar, Badge, Button, buttonClass, Drawer, Field, FormRow, Icon, NameLine, Select, Toggle } from "../ui/index.ts";

export const tierKey = (tier: number) => `membership.tier${Math.min(tier, 2)}` as MessageKey;

/** Account detail with the staff actions of the viewer's areas: standing (suspend, penalties), grants, orders, cuts. */
export function AccountPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useT();
  const locale = useLocale();
  const can = { standing: useCan("standing"), grants: useCan("grants"), orders: useCan("orders"), cuts: useCan("cuts"), audit: useCan("audit"), admin: useSession().account?.role === "admin" };
  const me = useSession().account;
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["account", id], queryFn: () => adminApi<AdminAccountDetail>(`/accounts/${id}`) });
  const [confirm, setConfirm] = useState(false);
  const [sheet, setSheet] = useState<"tier" | "points" | "cuts" | null>(null);
  const done = () => {
    setConfirm(false);
    setSheet(null);
    void qc.invalidateQueries({ queryKey: ["account", id] });
    void qc.invalidateQueries({ queryKey: ["accounts"] });
  };
  const [suspendReason, setSuspendReason] = useState<ReportReason>("other");
  const status = useMutation({
    mutationFn: (v: { status: "active" | "suspended"; note?: string }) => adminApi(`/accounts/${id}/status`, { method: "PUT", body: v.status === "suspended" ? { ...v, reason: suspendReason, note: v.note || undefined } : v }),
    onSuccess: done,
  });
  const gold = useMutation({ mutationFn: (on: boolean) => adminApi(`/accounts/${id}/verified`, { method: "PUT", body: { verified: on ? "gold" : null } }), onSuccess: done });

  return (
    <Drawer title={t("admin.account.title")} onClose={onClose}>
      <QueryView query={q} skeleton={<PanelSkeleton />}>
        {(a) => {
          const canSuspend = can.standing && a.id !== me?.id && (!a.role || can.admin) && (a.status === "active" || a.status === "suspended");
          return (
            <div className="stack" style={{ gap: 16, padding: 16 }}>
              <div className="adm-who adm-who--lg">
                <Avatar size={44} name={a.displayName} />
                <div style={{ minWidth: 0 }}>
                  <NameLine name={a.displayName || "—"} verified={a.verified} ai={a.kind === "character"} />
                  <div className="adm-sub">{a.username ? `@${a.username}` : a.id} · {date(a.createdAt, locale)}</div>
                </div>
              </div>
              <div>
                <div className="row" style={{ gap: 6 }}>
                  <Badge>{t(`admin.kind.${a.kind}`)}</Badge>
                  <Badge tone={a.status === "active" ? "success" : a.status === "suspended" ? "danger" : "warning"}>{t(`admin.status.${a.status}`)}</Badge>
                  {a.verified ? <Badge tone="info">{t(a.verified === "gold" ? "badge.gold" : "badge.verified")}</Badge> : null}
                  {a.role ? <Badge>{t(`admin.role.${a.role}`)}</Badge> : null}
                </div>
              </div>
              <dl className="adm-facts">
                <dt>{t("admin.account.id")}</dt>
                <dd className="adm-mono">{a.id}</dd>
                {a.kind === "human" ? (
                  <>
                    <dt>{t("admin.account.emails")}</dt>
                    <dd>{a.emails.length ? a.emails.join(", ") : "—"}</dd>
                    <dt>{t("admin.account.birthday")}</dt>
                    <dd>{a.birthday ?? "—"}</dd>
                    <dt>{t("admin.col.tier")}</dt>
                    <dd>{t(tierKey(a.tier))}</dd>
                    <dt>{t("admin.account.characters")}</dt>
                    <dd>{a.characters}</dd>
                  </>
                ) : null}
                {a.character ? (
                  <>
                    <dt>{t("admin.account.owner")}</dt>
                    <dd>{a.character.owner ? <Link to={`/accounts?id=${a.character.owner.id}`}>{a.character.owner.username ? `@${a.character.owner.username}` : a.character.owner.id}</Link> : "—"}</dd>
                    <dt>{t("admin.account.review")}</dt>
                    <dd>{t(`admin.review.${a.character.reviewStatus}`)}{a.character.reviewNote ? ` (${a.character.reviewNote})` : ""}</dd>
                    <dt>NSFW</dt>
                    <dd>{t(a.character.nsfw ? "admin.yes" : "admin.no")}</dd>
                  </>
                ) : null}
                <dt>{t("admin.col.followers")}</dt>
                <dd>{a.followers.toLocaleString(locale)}</dd>
                <dt>{t("admin.account.points")}</dt>
                <dd>{a.points.balance.toLocaleString(locale)}</dd>
                <dt>{t("admin.account.earnings")}</dt>
                <dd>{a.points.earnings.toLocaleString(locale)}</dd>
                <dt>{t("admin.account.creator")}</dt>
                <dd>{t(`admin.creator.${a.creator}`)}</dd>
                <dt>{t("admin.account.reports")}</dt>
                <dd>{a.openReports}</dd>
              </dl>
              {can.grants ? (
                <FormRow label={t("badge.gold")}><Toggle label={t("badge.gold")} checked={a.verified === "gold"} disabled={gold.isPending} onChange={(on) => gold.mutate(on)} /></FormRow>
              ) : null}
              <ErrorLine error={gold.error ?? (confirm ? null : status.error)} />
              <div className="adm-actions">
                {canSuspend ? (
                  a.status === "active" ? (
                    <Button variant="secondary" size="sm" icon="block" onClick={() => setConfirm(true)}>{t("admin.account.suspend")}</Button>
                  ) : (
                    <Button size="sm" icon="restore" loading={status.isPending} onClick={() => status.mutate({ status: "active" })}>{t("admin.account.restore")}</Button>
                  )
                ) : null}
                {can.orders ? <Link to={`/orders?account=${a.id}`} className={buttonClass()}><Icon name="orders" />{t("admin.account.orders")}</Link> : null}
                {can.audit ? <Link to={`/audit?target=${a.id}`} className={buttonClass()}><Icon name="audit" />{t("admin.account.audit")}</Link> : null}
                {can.grants && a.kind === "human" ? <Button variant="secondary" size="sm" icon="subscriptions" onClick={() => setSheet("tier")}>{t("admin.grant.tierTitle")}</Button> : null}
                {can.grants ? <Button variant="secondary" size="sm" icon="coins" onClick={() => setSheet("points")}>{t("admin.grant.pointsTitle")}</Button> : null}
                {can.cuts ? <Button variant="secondary" size="sm" icon="pricing" onClick={() => setSheet("cuts")}>{t("admin.cut.title")}</Button> : null}
              </div>
              {can.standing && a.id !== me?.id ? <Penalties id={a.id} /> : null}
              {sheet === "tier" ? <TierSheet id={a.id} tier={a.tier} onDone={done} onClose={() => setSheet(null)} /> : null}
              {sheet === "points" ? <PointsSheet id={a.id} onDone={done} onClose={() => setSheet(null)} /> : null}
              {sheet === "cuts" ? <CutSheet id={a.id} onDone={() => { done(); void qc.invalidateQueries({ queryKey: ["cuts"] }); }} onClose={() => setSheet(null)} /> : null}
              {confirm ? (
                <Confirm
                  title={t("admin.account.suspendTitle", { name: a.username ? `@${a.username}` : a.id })}
                  text={t("admin.account.suspendText")}
                  confirmLabel={t("admin.account.suspend")}
                  danger
                  withNote
                  pending={status.isPending}
                  error={status.error}
                  onConfirm={(note) => status.mutate({ status: "suspended", note })}
                  onClose={() => setConfirm(false)}
                >
                  <Field label={t("admin.account.suspendReason")}>
                    {(id) => <Select id={id} value={suspendReason} onChange={(v) => setSuspendReason(v as ReportReason)}>{REPORT_REASONS.map((r) => <option key={r} value={r}>{t(`report.reason.${r}`)}</option>)}</Select>}
                  </Field>
                </Confirm>
              ) : null}
            </div>
          );
        }}
      </QueryView>
    </Drawer>
  );
}
