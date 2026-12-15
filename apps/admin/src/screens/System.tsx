import { ANNOUNCEMENT_AUDIENCES, STAFF_ROLES, type AnnouncementView, type AuditEntryView, type CopyOverrideView, type FeatureFlags, type Page, type ReferralStats, type ReservedUsernameView, type StaffList, type StaffRole, type StaffView } from "@app/contracts";
import { LOCALES, type Locale } from "@app/i18n";
import { useLocale, useT } from "@app/i18n/react";
import { Button, Chip, DataTable, SearchField, Sheet, Switch, Tag, TextField } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { Stat } from "../components/Charts.tsx";
import { Confirm } from "../components/Confirm.tsx";
import { SavedMeta } from "../components/SavedMeta.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, PagedView, QueryView, TableSkeleton } from "../components/States.tsx";
import { adminApi, ApiError } from "../lib/api.ts";
import { useConfigValues, useSaveConfig } from "../lib/config.ts";
import { useDebounced } from "../lib/debounce.ts";
import { dateTime, useShortDate } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { useCan, useSession } from "../lib/session.tsx";

const FLAGS: Array<keyof FeatureFlags> = ["signupOpen", "paidMessages", "characterComments", "autopost", "textFirst", "groupSpeak", "boost", "nsfwGeneration"];
const LOCALE_KEYS = Object.keys(LOCALES) as Locale[];

export default function System() {
  const { tab } = useParams();
  return (
    <>
      {tab === "staff" || tab === "announcements" ? null : (
        <PageHeader meta={tab === "invite" ? <SavedMeta keys={REFERRAL_KEYS} /> : tab === "legal" ? <SavedMeta keys={LEGAL_KEYS} /> : tab === undefined ? <SavedMeta keys={["features"]} /> : undefined} />
      )}
      {tab === "staff" ? <Staff /> : tab === "invite" ? <Invite /> : tab === "announcements" ? <Announcements /> : tab === "copy" ? <Copy /> : tab === "reserved" ? <Reserved /> : tab === "legal" ? <Legal /> : <Flags />}
    </>
  );
}

/** Switches in config `features`; with the audit area, the latest staff changes beside them. */
function Flags() {
  const t = useT();
  const short = useShortDate();
  const locale = useLocale();
  const q = useConfigValues<{ features: FeatureFlags }>(["features"]);
  const save = useSaveConfig();
  const audit = useCan("audit");
  const recent = useQuery({ queryKey: ["audit", "recent"], queryFn: () => adminApi<Page<AuditEntryView>>("/audit", { query: { limit: 8 } }), enabled: audit });
  return (
    <div className="adm-grid2" style={{ marginTop: 16 }}>
      <QueryView query={q} skeleton={<TableSkeleton rows={4} cols={2} />}>
        {(v) => (
          <div className="adm-switches">
            {FLAGS.map((f) => (
              <div key={f} className="adm-switch-row">
                <div>
                  <div>{t(`admin.flag.${f}`)}</div>
                  <div className="adm-switch-row__hint">{t(`admin.flag.${f}.hint`)}</div>
                </div>
                <Switch label={t(`admin.flag.${f}`)} checked={v.features[f] !== false} disabled={save.isPending} onChange={(on) => save.mutate({ key: "features", value: { ...v.features, [f]: on } })} />
              </div>
            ))}
            <ErrorLine error={save.error} />
          </div>
        )}
      </QueryView>
      {audit ? (
        <section className="adm-section" style={{ paddingTop: 16 }}>
          <h2>{t("admin.sys.recent")}</h2>
          <QueryView query={recent} skeleton={<TableSkeleton rows={4} cols={3} />} isEmpty={(d) => !d.items.length} empty={<p className="muted">{t("admin.audit.empty")}</p>}>
            {(d) => (
              <DataTable
                rows={d.items}
                rowKey={(e) => e.id}
                columns={[
                  { key: "created", header: t("admin.col.time"), render: (e) => short(e.createdAt) },
                  { key: "actor", header: t("admin.col.actor"), render: (e) => e.actorUsername ?? e.actorId },
                  { key: "action", header: t("admin.col.action"), render: (e) => <span className="adm-mono">{e.action}{e.target ? ` ${e.target}` : ""}</span> },
                ]}
              />
            )}
          </QueryView>
        </section>
      ) : null}
    </div>
  );
}

const REFERRAL_KEYS = ["invite.signup_points", "invite.subscribe_points", "invite.monthly_cap", "invite.per_ip_daily"] as const;
type ReferralKey = (typeof REFERRAL_KEYS)[number];

/** Referral rewards and guards (domain/referrals) */
function Invite() {
  const locale = useLocale();
  const t = useT();
  const q = useConfigValues<Record<ReferralKey, number>>([...REFERRAL_KEYS]);
  const save = useSaveConfig();
  const [draft, setDraft] = useState<Partial<Record<ReferralKey, string>>>({});
  const stats = useQuery({ queryKey: ["referral-stats"], queryFn: () => adminApi<ReferralStats>("/referrals/stats") }).data;
  const n = (x: number) => x.toLocaleString(locale);
  return (
    <QueryView query={q} skeleton={<TableSkeleton rows={4} cols={3} />}>
      {(v) => (
        <section className="adm-section">
          {stats ? (
            <div className="adm-stats">
              <Stat label={t("admin.invite.stat.joined")} value={n(stats.joined)} />
              <Stat label={t("admin.invite.stat.subscribed")} value={n(stats.subscribed)} note={stats.joined ? `${((stats.subscribed / stats.joined) * 100).toFixed(1)}%` : undefined} />
              <Stat label={t("admin.invite.stat.rewards")} value={n(stats.rewardPoints)} note={t("common.points")} />
              <Stat label={t("admin.invite.stat.capped")} value={n(stats.capped)} note={t("admin.invite.stat.cappedNote")} />
            </div>
          ) : null}
          <h2>{t("admin.sys.referrals")}</h2>
          <DataTable
            rows={[...REFERRAL_KEYS]}
            rowKey={(k) => k}
            columns={[
              { key: "rule", header: t("admin.sys.rule"), render: (k) => t(`admin.sys.${k}`) },
              {
                key: "value",
                header: t("admin.sys.value"),
                render: (k) => (
                  <div className="row" style={{ flexWrap: "nowrap" }}>
                    <span className="adm-num"><TextField label={t(`admin.sys.${k}`)} inputMode="numeric" value={draft[k] ?? String(v[k])} onChange={(x) => setDraft({ ...draft, [k]: x })} /></span>
                    {draft[k] !== undefined ? (
                      <Button size="sm" className="adm-btn" disabled={!/^\d+$/.test(draft[k]!) || save.isPending} onClick={() => save.mutate({ key: k, value: Number(draft[k]) }, { onSuccess: () => setDraft((d) => ({ ...d, [k]: undefined })) })}>{t("common.save")}</Button>
                    ) : null}
                  </div>
                ),
              },
            ]}
          />
          <ErrorLine error={save.error} />
        </section>
      )}
    </QueryView>
  );
}

const LEGAL_KEYS = ["legal.service_name", "legal.company", "legal.address", "legal.jurisdiction", "legal.contact_email", "legal.effective_date"] as const;
type LegalKey = (typeof LEGAL_KEYS)[number];

/** Operator details filled into the legal documents' placeholders; an empty one shows as [name] in the documents. */
function Legal() {
  const t = useT();
  const q = useConfigValues<Record<LegalKey, string>>([...LEGAL_KEYS]);
  const save = useSaveConfig();
  const [draft, setDraft] = useState<Partial<Record<LegalKey, string>>>({});
  return (
    <QueryView query={q} skeleton={<TableSkeleton rows={6} cols={2} />}>
      {(v) => (
        <div className="adm-section stack" style={{ gap: 12, maxWidth: 640 }}>
          <p className="muted" style={{ margin: 0 }}>{t("admin.legal.hint")}</p>
          {LEGAL_KEYS.map((k) => {
            const value = draft[k] ?? v[k] ?? "";
            return (
              <div key={k} className="adm-inline">
                <TextField label={t(`admin.${k}`)} hint={t(`admin.${k}.hint`)} value={value} onChange={(x) => setDraft({ ...draft, [k]: x })} multiline={k === "legal.address"} />
                <Button style={{ flex: "none" }} disabled={draft[k] === undefined || save.isPending} onClick={() => save.mutate({ key: k, value: value.trim() }, { onSuccess: () => setDraft((d) => ({ ...d, [k]: undefined })) })}>{t("common.save")}</Button>
              </div>
            );
          })}
          <ErrorLine error={save.error} />
        </div>
      )}
    </QueryView>
  );
}

function Staff() {
  const t = useT();
  const short = useShortDate();
  const locale = useLocale();
  const me = useSession().account;
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["staff"], queryFn: () => adminApi<StaffList>("/staff") });
  const [resetting, setResetting] = useState<StaffView | null>(null);
  const reset = useMutation({ mutationFn: (id: string) => adminApi(`/staff/${id}/2fa`, { method: "DELETE" }), onSuccess: () => { setResetting(null); void qc.invalidateQueries({ queryKey: ["staff"] }); } });
  const require2fa = useMutation({ mutationFn: (on: boolean) => adminApi("/config/staff.require_2fa", { method: "PUT", body: { value: on } }), onSuccess: () => void qc.invalidateQueries({ queryKey: ["staff"] }) });
  const [adding, setAdding] = useState(false);
  const [account, setAccount] = useState("");
  const [role, setRole] = useState<StaffRole>("moderator");
  const [editing, setEditing] = useState<StaffView | null>(null);
  const set = useMutation({
    mutationFn: (b: { account: string; role: StaffRole | null }) => adminApi("/staff", { method: "PUT", body: b }),
    onSuccess: () => { setAccount(""); setAdding(false); setEditing(null); void qc.invalidateQueries({ queryKey: ["staff"] }); },
  });
  return (
    <>
      <PageHeader>
        <Button size="sm" variant="secondary" onClick={() => { set.reset(); setAdding(true); }}>{t("admin.staff.addTitle")}</Button>
      </PageHeader>
      <ErrorLine error={adding || editing ? null : (set.error ?? require2fa.error)} />
      <QueryView query={q} skeleton={<TableSkeleton />} isEmpty={(d) => !d.items.length} empty={<Empty icon="people" title="admin.staff.empty" />}>
        {(d) => (
          <div className="adm-table-pad" style={{ marginTop: 16 }}>
            <div className="adm-switch-row">
              <span>
                <span>{t("admin.staff.require2fa")}</span>
                <span className="adm-switch-row__hint" style={{ display: "block" }}>{t("admin.staff.require2faHint")}</span>
              </span>
              <Switch label={t("admin.staff.require2fa")} checked={d.require2fa} disabled={require2fa.isPending} onChange={(on) => require2fa.mutate(on)} />
            </div>
            <DataTable
              rows={d.items}
              rowKey={(s) => s.id}
              columns={[
                { key: "name", header: t("admin.staff.member"), render: (s) => <Link to={`/accounts?id=${s.id}`}>{s.username ?? (s.displayName || s.id)}</Link> },
                { key: "role", header: t("admin.staff.role"), render: (s) => <Tag>{t(`admin.role.${s.role}`)}</Tag> },
                { key: "areas", header: t("admin.staff.areas"), render: (s) => <span className="adm-wrap">{t(`admin.staff.areas.${s.role}`)}</span> },
                { key: "tfa", header: t("admin.staff.2fa"), render: (s) => <Tag>{t(s.twoFactor ? "admin.staff.2faOn" : "admin.staff.2faOff")}</Tag> },
                { key: "active", header: t("admin.staff.lastActive"), render: (s) => (s.lastActiveAt ? short(s.lastActiveAt) : "—") },
                {
                  key: "actions",
                  header: t("admin.col.actions"),
                  render: (s) =>
                    s.id === me?.id ? "—" : (
                      <div className="row">
                        <Button size="sm" variant="secondary" disabled={set.isPending} onClick={() => { set.reset(); setEditing(s); }}>{t("admin.staff.changeRole")}</Button>
                        <Button size="sm" variant="secondary" disabled={set.isPending} onClick={() => set.mutate({ account: s.id, role: null })}>{t("admin.staff.remove")}</Button>
                        {s.twoFactor ? <Button size="sm" variant="secondary" onClick={() => { reset.reset(); setResetting(s); }}>{t("admin.staff.reset2fa")}</Button> : null}
                      </div>
                    ),
                },
              ]}
            />
          </div>
        )}
      </QueryView>
      <p className="adm-note">{t("admin.staff.hint")}</p>
      {resetting ? (
        <Confirm
          title={t("admin.staff.reset2faTitle", { name: resetting.username ?? (resetting.displayName || resetting.id) })}
          text={t("admin.staff.reset2faText")}
          confirmLabel={t("admin.staff.reset2fa")}
          pending={reset.isPending}
          error={reset.error}
          onConfirm={() => reset.mutate(resetting.id)}
          onClose={() => setResetting(null)}
        />
      ) : null}
      {adding ? (
        <Sheet title={t("admin.staff.addTitle")} onClose={() => setAdding(false)}>
          <div className="adm-form">
            <TextField label={t("admin.staff.account")} value={account} onChange={setAccount} />
            <div className="row" style={{ gap: 8 }}>
              {STAFF_ROLES.map((r) => <Chip key={r} selected={role === r} onClick={() => setRole(r)}>{t(`admin.role.${r}`)}</Chip>)}
            </div>
            <div className="muted">{t(`admin.staff.areas.${role}`)}</div>
            <ErrorLine error={set.error} />
            <Button block disabled={!account.trim() || set.isPending} onClick={() => set.mutate({ account: account.trim(), role })}>{t("admin.staff.add")}</Button>
          </div>
        </Sheet>
      ) : null}
      {editing ? (
        <Sheet title={t("admin.staff.changeRole")} onClose={() => setEditing(null)}>
          <div className="adm-form">
            <div className="row" style={{ gap: 8 }}>
              {STAFF_ROLES.map((r) => <Chip key={r} selected={editing.role === r} disabled={set.isPending} onClick={() => set.mutate({ account: editing.id, role: r })}>{t(`admin.role.${r}`)}</Chip>)}
            </div>
            <div className="muted">{t(`admin.staff.areas.${editing.role}`)}</div>
            <ErrorLine error={set.error} />
          </div>
        </Sheet>
      ) : null}
    </>
  );
}

function Announcements() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["announcements"], queryFn: () => adminApi<{ items: AnnouncementView[] }>("/announcements") });
  const [editing, setEditing] = useState<AnnouncementView | "new" | null>(null);
  const cancel = useMutation({ mutationFn: (id: string) => adminApi(`/announcements/${id}`, { method: "DELETE" }), onSuccess: () => void qc.invalidateQueries({ queryKey: ["announcements"] }) });
  const now = Date.now();
  const state = (a: AnnouncementView) => (a.cancelledAt ? "cancelled" : a.endsAt !== null && a.endsAt <= now ? "ended" : a.startsAt > now ? "scheduled" : "live");
  return (
    <>
      <PageHeader>
        <Button size="sm" variant="secondary" onClick={() => setEditing("new")}>{t("admin.ann.new")}</Button>
      </PageHeader>
      <p className="adm-note">{t("admin.ann.hint")}</p>
      <ErrorLine error={cancel.error} />
      <QueryView query={q} skeleton={<TableSkeleton />} isEmpty={(d) => !d.items.length} empty={<Empty icon="bell" title="admin.ann.empty" />}>
        {(d) => (
          <div className="adm-table-pad">
            <DataTable
              rows={d.items}
              rowKey={(a) => a.id}
              onRowClick={(a) => (a.cancelledAt ? undefined : setEditing(a))}
              columns={[
                { key: "title", header: t("admin.ann.title"), render: (a) => a.title },
                { key: "audience", header: t("admin.ann.audience"), render: (a) => t(`admin.ann.audience.${a.audience}`) },
                { key: "locale", header: t("admin.ann.locale"), render: (a) => (a.locale ? LOCALES[a.locale as Locale]?.name ?? a.locale : t("admin.ann.allLocales")) },
                { key: "method", header: t("admin.ann.method"), render: (a) => t(a.push ? "admin.ann.method.push" : "admin.ann.method.banner") },
                { key: "window", header: t("admin.ann.window"), render: (a) => `${dateTime(a.startsAt, locale)} - ${a.endsAt ? dateTime(a.endsAt, locale) : t("admin.ann.noEnd")}` },
                { key: "views", header: t("admin.ann.views"), render: (a) => (a.views ? a.views.toLocaleString(locale) : "—") },
                { key: "dismissals", header: t("admin.ann.dismissals"), render: (a) => (a.dismissals ? a.dismissals.toLocaleString(locale) : "—") },
                { key: "state", header: t("admin.col.status"), render: (a) => <Tag strong={state(a) === "live"}>{t(`admin.ann.state.${state(a)}`)}</Tag> },
                { key: "actions", header: t("admin.col.actions"), render: (a) => (a.cancelledAt ? null : <Button size="sm" variant="secondary" disabled={cancel.isPending} onClick={(e) => { e.stopPropagation(); cancel.mutate(a.id); }}>{t("admin.ann.cancel")}</Button>) },
              ]}
            />
          </div>
        )}
      </QueryView>
      {editing ? <AnnouncementForm item={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void qc.invalidateQueries({ queryKey: ["announcements"] }); }} /> : null}
    </>
  );
}

/** datetime-local works in local time; the API stores epoch ms. */
const toLocalInput = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const fromLocalInput = (s: string) => (s ? new Date(s).getTime() : NaN);

function AnnouncementForm({ item, onClose, onSaved }: { item: AnnouncementView | null; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const [f, setF] = useState({
    title: item?.title ?? "",
    body: item?.body ?? "",
    linkUrl: item?.linkUrl ?? "",
    audience: item?.audience ?? "all",
    locale: item?.locale ?? "",
    startsAt: toLocalInput(item?.startsAt ?? Date.now()),
    endsAt: item?.endsAt ? toLocalInput(item.endsAt) : "",
    push: item?.push ?? false,
  });
  const input = { title: f.title.trim(), body: f.body.trim(), linkUrl: f.linkUrl.trim() || null, audience: f.audience, locale: f.locale || null, startsAt: fromLocalInput(f.startsAt), endsAt: f.endsAt ? fromLocalInput(f.endsAt) : null, push: f.push };
  const valid = input.title && Number.isFinite(input.startsAt) && (input.endsAt === null || (Number.isFinite(input.endsAt) && input.endsAt > input.startsAt)) && (!input.linkUrl || input.linkUrl.startsWith("https://"));
  const save = useMutation({ mutationFn: () => adminApi(item ? `/announcements/${item.id}` : "/announcements", { method: item ? "PUT" : "POST", body: input }), onSuccess: onSaved });
  return (
    <Sheet title={t(item ? "admin.ann.edit" : "admin.ann.new")} onClose={onClose}>
      <div className="adm-form">
        <TextField label={t("admin.ann.title")} value={f.title} onChange={(title) => setF({ ...f, title })} />
        <TextField label={t("admin.ann.body")} value={f.body} onChange={(body) => setF({ ...f, body })} multiline />
        <TextField label={t("admin.ann.link")} hint={t("admin.ann.linkHint")} value={f.linkUrl} onChange={(linkUrl) => setF({ ...f, linkUrl })} />
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {ANNOUNCEMENT_AUDIENCES.map((a) => <Chip key={a} selected={f.audience === a} onClick={() => setF({ ...f, audience: a })}>{t(`admin.ann.audience.${a}`)}</Chip>)}
        </div>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <Chip selected={!f.locale} onClick={() => setF({ ...f, locale: "" })}>{t("admin.ann.allLocales")}</Chip>
          {LOCALE_KEYS.map((l) => <Chip key={l} selected={f.locale === l} onClick={() => setF({ ...f, locale: l })}>{LOCALES[l].name}</Chip>)}
        </div>
        <TextField label={t("admin.ann.starts")} type="datetime-local" value={f.startsAt} onChange={(startsAt) => setF({ ...f, startsAt })} />
        <TextField label={t("admin.ann.ends")} hint={t("admin.ann.endsHint")} type="datetime-local" value={f.endsAt} onChange={(endsAt) => setF({ ...f, endsAt })} />
        <Switch label={t("admin.ann.push")} checked={f.push} disabled={!!item?.pushedAt} onChange={(push) => setF({ ...f, push })} />
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t(item?.pushedAt ? "admin.ann.pushSent" : "admin.ann.pushHint")}</p>
        <ErrorLine error={save.error} />
        <Button block disabled={!valid || save.isPending} onClick={() => save.mutate()}>{t("common.save")}</Button>
      </div>
    </Sheet>
  );
}

/** Admin-edited copy laid over the bundled catalogs in the web app; only keys that exist can be overridden. */
function Copy() {
  const t = useT();
  const short = useShortDate();
  const locale = useLocale();
  const qc = useQueryClient();
  const [lang, setLang] = useState<Locale>(locale);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"all" | "missing" | "recent">("all");
  const [editing, setEditing] = useState<{ key: string; value: string } | null>(null);
  const q = useQuery({ queryKey: ["copy"], queryFn: () => adminApi<{ items: CopyOverrideView[] }>("/copy") });
  const set = useMutation({
    mutationFn: (b: { key: string; value: string | null }) => adminApi("/copy", { method: "PUT", body: { locale: lang, ...b } }),
    onSuccess: () => { setEditing(null); void qc.invalidateQueries({ queryKey: ["copy"] }); },
  });
  const importFile = useMutation({
    mutationFn: async (file: File) => {
      let body: unknown;
      try {
        body = JSON.parse(await file.text());
      } catch {
        throw new ApiError(400, "bad_request", "invalid JSON");
      }
      return adminApi("/copy/import", { method: "PUT", body });
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["copy"] }),
  });
  const exportAll = () => {
    const out: Record<string, Record<string, string>> = {};
    for (const o of q.data?.items ?? []) (out[o.locale] ??= {})[o.key] = o.value;
    const url = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: "application/json" }));
    Object.assign(document.createElement("a"), { href: url, download: "copy-overrides.json" }).click();
    setTimeout(() => URL.revokeObjectURL(url));
  };
  const catalog = LOCALES[lang].catalog as Record<string, string>;
  const needle = search.trim().toLowerCase();
  const matches = needle.length >= 2 ? Object.entries(catalog).filter(([k, v]) => k.toLowerCase().includes(needle) || v.toLowerCase().includes(needle)).slice(0, 30) : [];
  // Board AdminSysI18n filters: keys some locale lacks (bundled and overrides together), and overrides changed lately
  const overridden = (l: Locale, k: string) => q.data?.items.some((o) => o.locale === l && o.key === k) ?? false;
  const has = (l: Locale, k: string) => k in (LOCALES[l].catalog as Record<string, string>) || overridden(l, k);
  const allKeys = [...new Set(LOCALE_KEYS.flatMap((l) => Object.keys(LOCALES[l].catalog)))];
  const missing = view === "missing" ? allKeys.filter((k) => LOCALE_KEYS.some((l) => !has(l, k))).slice(0, 200) : [];
  const recent = view === "recent" ? [...(q.data?.items ?? [])].filter((o) => o.updatedAt > Date.now() - 7 * 86_400_000).sort((a, b) => b.updatedAt - a.updatedAt) : [];
  return (
    <>
      <p className="adm-note">{t("admin.copy.hint")}</p>
      <div className="adm-toolbar">
        {LOCALE_KEYS.map((l) => <Chip key={l} selected={lang === l} onClick={() => setLang(l)}>{LOCALES[l].name}</Chip>)}
        <SearchField placeholder={t("admin.copy.search")} value={search} onChange={setSearch} />
        {(["all", "missing", "recent"] as const).map((v) => <Chip key={v} selected={view === v} onClick={() => setView(v)}>{t(`admin.copy.view.${v}`)}</Chip>)}
        <label className="sui-btn sui-btn--secondary sui-btn--sm">
          {t("admin.copy.import")}
          <input
            type="file"
            accept="application/json,.json"
            hidden
            disabled={importFile.isPending}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) importFile.mutate(file);
            }}
          />
        </label>
        <Button size="sm" variant="secondary" disabled={!q.data?.items.length} onClick={exportAll}>{t("admin.copy.export")}</Button>
      </div>
      <p className="adm-note">{t("admin.copy.importHint")}</p>
      <ErrorLine error={set.error ?? importFile.error} overrides={{ bad_request: "admin.copy.importInvalid" }} />
      {matches.length ? (
        <div className="adm-table-pad">
          <DataTable
            rows={matches}
            rowKey={(m) => m[0]}
            onRowClick={(m) => setEditing({ key: m[0], value: q.data?.items.find((o) => o.locale === lang && o.key === m[0])?.value ?? m[1] })}
            columns={[
              { key: "key", header: t("admin.copy.key"), render: (m) => <span className="adm-mono">{m[0]}</span> },
              { key: "value", header: t("admin.copy.bundled"), render: (m) => m[1] },
            ]}
          />
        </div>
      ) : null}
      {view === "missing" ? (
        <section className="adm-section">
          <h2>{t("admin.copy.view.missing")}</h2>
          {missing.length ? (
            <DataTable
              rows={missing}
              rowKey={(k) => k}
              onRowClick={(k) => setEditing({ key: k, value: catalog[k] ?? "" })}
              columns={[
                { key: "key", header: t("admin.copy.key"), render: (k) => <span className="adm-mono">{k}</span> },
                ...LOCALE_KEYS.map((l) => ({ key: l, header: LOCALES[l].name, render: (k: string) => (LOCALES[l].catalog as Record<string, string>)[k] ?? "\u2014" })),
                { key: "status", header: t("admin.copy.status"), render: (k: string) => <Tag strong>{t("admin.copy.missingN", { n: LOCALE_KEYS.filter((l) => !has(l, k)).length })}</Tag> },
              ]}
            />
          ) : (
            <p className="adm-hint">{t("admin.copy.noneMissing")}</p>
          )}
        </section>
      ) : null}
      {view === "recent" ? (
        <section className="adm-section">
          <h2>{t("admin.copy.view.recent")}</h2>
          {recent.length ? (
            <DataTable
              rows={recent}
              rowKey={(o) => `${o.locale}:${o.key}`}
              columns={[
                { key: "key", header: t("admin.copy.key"), render: (o) => <span className="adm-mono">{o.key}</span> },
                { key: "locale", header: t("admin.ann.locale"), render: (o) => LOCALES[o.locale as Locale]?.name ?? o.locale },
                { key: "value", header: t("admin.copy.override"), render: (o) => o.value },
                { key: "updated", header: t("admin.config.updated"), render: (o) => short(o.updatedAt) },
              ]}
            />
          ) : (
            <p className="adm-hint">{t("admin.copy.noneRecent")}</p>
          )}
        </section>
      ) : null}
      <section className="adm-section">
        <h2>{t("admin.copy.overrides")}</h2>
        <QueryView query={q} skeleton={<TableSkeleton rows={3} />} isEmpty={(d) => !d.items.some((o) => o.locale === lang)} empty={<Empty icon="edit" title="admin.copy.empty" />}>
          {(d) => (
            <DataTable
              rows={d.items.filter((o) => o.locale === lang)}
              rowKey={(o) => o.key}
              onRowClick={(o) => setEditing({ key: o.key, value: o.value })}
              columns={[
                { key: "key", header: t("admin.copy.key"), render: (o) => <span className="adm-mono">{o.key}</span> },
                { key: "bundled", header: t("admin.copy.bundled"), render: (o) => catalog[o.key] ?? "—" },
                { key: "value", header: t("admin.copy.override"), render: (o) => o.value },
                { key: "updated", header: t("admin.config.updated"), render: (o) => short(o.updatedAt) },
                { key: "x", header: t("admin.col.actions"), render: (o) => <Button size="sm" variant="secondary" disabled={set.isPending} onClick={(e) => { e.stopPropagation(); set.mutate({ key: o.key, value: null }); }}>{t("admin.copy.reset")}</Button> },
              ]}
            />
          )}
        </QueryView>
      </section>
      {editing ? (
        <Sheet title={editing.key} onClose={() => setEditing(null)}>
          <div className="adm-form">
            <div className="muted">{t("admin.copy.bundled")}: {catalog[editing.key]}</div>
            <TextField label={t("admin.copy.override")} hint={t("admin.copy.varsHint")} value={editing.value} onChange={(value) => setEditing({ ...editing, value })} multiline />
            <ErrorLine error={set.error} />
            <Button block disabled={!editing.value.trim() || set.isPending} onClick={() => set.mutate({ key: editing.key, value: editing.value })}>{t("common.save")}</Button>
          </div>
        </Sheet>
      ) : null}
    </>
  );
}

function Reserved() {
  const t = useT();
  const short = useShortDate();
  const locale = useLocale();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const prefix = useDebounced(search.trim());
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const list = usePaged(["reserved", prefix], (cursor) => adminApi<Page<ReservedUsernameView>>("/reserved-usernames", { query: { q: prefix, cursor } }));
  const refresh = () => void qc.invalidateQueries({ queryKey: ["reserved"] });
  const add = useMutation({ mutationFn: () => adminApi("/reserved-usernames", { method: "PUT", body: { name: name.trim().replace(/^@/, ""), note: note.trim() || undefined } }), onSuccess: () => { setName(""); setNote(""); refresh(); } });
  const release = useMutation({ mutationFn: (n: string) => adminApi(`/reserved-usernames/${encodeURIComponent(n)}`, { method: "DELETE" }), onSuccess: refresh });
  return (
    <>
      <p className="adm-note">{t("admin.reserved.hint")}</p>
      <div className="adm-section adm-inline">
        <TextField label={t("admin.col.username")} value={name} onChange={setName} />
        <TextField label={t("admin.note")} value={note} onChange={setNote} />
        <Button disabled={!name.trim() || add.isPending} onClick={() => add.mutate()}>{t("admin.reserved.add")}</Button>
      </div>
      <ErrorLine error={add.error ?? release.error} overrides={{ bad_request: "admin.reserved.invalid" }} />
      <div className="adm-toolbar">
        <SearchField placeholder={t("admin.reserved.search")} value={search} onChange={setSearch} />
      </div>
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="lock" title="admin.reserved.empty" />}>
        {(rows) => (
          <div className="adm-table-pad">
            <DataTable
              rows={rows}
              rowKey={(r) => r.name}
              columns={[
                { key: "name", header: t("admin.col.username"), render: (r) => `@${r.name}` },
                { key: "note", header: t("admin.note"), render: (r) => r.note ?? "—" },
                { key: "created", header: t("admin.col.created"), render: (r) => short(r.createdAt) },
                { key: "x", header: t("admin.col.actions"), render: (r) => <Button size="sm" variant="secondary" disabled={release.isPending} onClick={() => release.mutate(r.name)}>{t("admin.reserved.release")}</Button> },
              ]}
            />
          </div>
        )}
      </PagedView>
    </>
  );
}
