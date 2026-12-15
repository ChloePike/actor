import { REPORT_REASONS, type AdminAccountDetail, type ReportReason } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useLocale, useT } from "@app/i18n/react";
import { Avatar, Button, Chip, NameLine, Switch, Tag } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { adminApi } from "../lib/api.ts";
import { useEscape } from "../lib/escape.ts";
import { date } from "../lib/format.ts";
import { useCan, useSession } from "../lib/session.tsx";
import { PointsSheet, TierSheet } from "./AccountGrants.tsx";
import { CutSheet, Penalties } from "./AccountStanding.tsx";
import { Confirm } from "./Confirm.tsx";
import { ErrorLine, PanelSkeleton, QueryView } from "./States.tsx";

export const tierKey = (tier: number) => `membership.tier${Math.min(tier, 2)}` as MessageKey;

/** Account detail with the staff actions of the viewer's areas: standing (suspend, penalties), grants, orders, cuts. */
export function AccountPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useT();
  const locale = useLocale();
  const can = { standing: useCan("standing"), grants: useCan("grants"), orders: useCan("orders"), cuts: useCan("cuts"), audit: useCan("audit"), admin: useSession().account?.role === "admin" };
  const me = useSession().account;
  const qc = useQueryClient();
  useEscape(onClose);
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
    <aside aria-label={t("admin.account.title")}>
      <div className="adm-panel__head">
        <h2>{t("admin.account.title")}</h2>
        <Button size="sm" variant="secondary" onClick={onClose}>{t("common.close")}</Button>
      </div>
      <QueryView query={q} skeleton={<PanelSkeleton />}>
        {(a) => {
          const canSuspend = can.standing && a.id !== me?.id && (!a.role || can.admin) && (a.status === "active" || a.status === "suspended");
          return (
            <div className="stack" style={{ gap: 16, padding: 16 }}>
              <div className="adm-who adm-who--lg">
                <Avatar size={52} />
                <div style={{ minWidth: 0 }}>
                  <NameLine name={a.displayName || "—"} verified={a.verified} ai={a.kind === "character"} />
                  <div className="adm-sub">{a.username ? `@${a.username}` : a.id} · {date(a.createdAt, locale)}</div>
                </div>
              </div>
              <div>
                <div className="row" style={{ gap: 6 }}>
                  <Tag>{t(`admin.kind.${a.kind}`)}</Tag>
                  <Tag strong={a.status !== "active"}>{t(`admin.status.${a.status}`)}</Tag>
                  {a.verified ? <Tag>{t(a.verified === "gold" ? "badge.gold" : "badge.verified")}</Tag> : null}
                  {a.role ? <Tag>{t(`admin.role.${a.role}`)}</Tag> : null}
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
                <div className="adm-check">
                  <span>{t("badge.gold")}</span>
                  <Switch label={t("badge.gold")} checked={a.verified === "gold"} disabled={gold.isPending} onChange={(on) => gold.mutate(on)} />
                </div>
              ) : null}
              <ErrorLine error={gold.error ?? (confirm ? null : status.error)} />
              <div className="adm-actions">
                {canSuspend ? (
                  a.status === "active" ? (
                    <Button variant="secondary" size="sm" onClick={() => setConfirm(true)}>{t("admin.account.suspend")}</Button>
                  ) : (
                    <Button size="sm" disabled={status.isPending} onClick={() => status.mutate({ status: "active" })}>{t("admin.account.restore")}</Button>
                  )
                ) : null}
                {can.orders ? <Link to={`/orders?account=${a.id}`} className="sui-btn sui-btn--secondary sui-btn--sm">{t("admin.account.orders")}</Link> : null}
                {can.audit ? <Link to={`/audit?target=${a.id}`} className="sui-btn sui-btn--secondary sui-btn--sm">{t("admin.account.audit")}</Link> : null}
                {can.grants && a.kind === "human" ? <Button variant="secondary" size="sm" onClick={() => setSheet("tier")}>{t("admin.grant.tierTitle")}</Button> : null}
                {can.grants ? <Button variant="secondary" size="sm" onClick={() => setSheet("points")}>{t("admin.grant.pointsTitle")}</Button> : null}
                {can.cuts ? <Button variant="secondary" size="sm" onClick={() => setSheet("cuts")}>{t("admin.cut.title")}</Button> : null}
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
                  withNote
                  pending={status.isPending}
                  error={status.error}
                  onConfirm={(note) => status.mutate({ status: "suspended", note })}
                  onClose={() => setConfirm(false)}
                >
                  <div className="row" role="group" aria-label={t("admin.account.suspendReason")} style={{ gap: 6, flexWrap: "wrap" }}>
                    {REPORT_REASONS.map((r) => <Chip key={r} selected={suspendReason === r} onClick={() => setSuspendReason(r)}>{t(`report.reason.${r}`)}</Chip>)}
                  </div>
                </Confirm>
              ) : null}
            </div>
          );
        }}
      </QueryView>
    </aside>
  );
}
