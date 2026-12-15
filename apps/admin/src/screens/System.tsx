import { ANNOUNCEMENT_AUDIENCES, STAFF_ROLES, type AnnouncementView, type CopyOverrideView, type FeatureFlags, type Page, type ReservedUsernameView, type StaffArea, type StaffRole, type StaffView } from "@app/contracts";
import { LOCALES, type Locale } from "@app/i18n";
import { useLocale, useT } from "@app/i18n/react";
import { Button, Chip, DataTable, SearchField, Sheet, Switch, Tabs, Tag, TextField } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, PagedView, QueryView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useConfigValues, useSaveConfig } from "../lib/config.ts";
import { useDebounced } from "../lib/debounce.ts";
import { dateTime } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { useCan, useSession } from "../lib/session.tsx";

const TABS = [
  { key: "flags", area: "config" },
  { key: "staff", area: "system" },
  { key: "announcements", area: "announcements" },
  { key: "copy", area: "copy" },
  { key: "reserved", area: "system" },
  { key: "legal", area: "config" },
] as const satisfies ReadonlyArray<{ key: string; area: StaffArea }>;
const FLAGS: Array<keyof FeatureFlags> = ["signupOpen", "paidMessages", "characterComments", "autopost"];
const LOCALE_KEYS = Object.keys(LOCALES) as Locale[];

export default function System() {
  const t = useT();
  const can = { config: useCan("config"), system: useCan("system"), announcements: useCan("announcements"), copy: useCan("copy") };
  const tabs = TABS.filter((x) => can[x.area]).map((x) => x.key);
  const [tab, setTab] = useState(0);
  const key = tabs[tab] ?? tabs[0];
  return (
    <>
      <PageHeader title="admin.nav.system" />
      <div className="adm-tabs">
        <Tabs items={tabs.map((k) => t(`admin.sys.tab.${k}`))} active={tab} onChange={setTab} />
      </div>
      {key === "flags" ? <Flags /> : key === "staff" ? <Staff /> : key === "announcements" ? <Announcements /> : key === "copy" ? <Copy /> : key === "legal" ? <Legal /> : <Reserved />}
    </>
  );
}

const REFERRAL_KEYS = ["invite.signup_points", "invite.subscribe_points", "invite.monthly_cap", "invite.per_ip_daily"] as const;
type ReferralKey = (typeof REFERRAL_KEYS)[number];

/** Switches in config `features`, plus the referral rewards and guards (domain/referrals). */
function Flags() {
  const t = useT();
  const q = useConfigValues<{ features: FeatureFlags } & Record<ReferralKey, number>>(["features", ...REFERRAL_KEYS]);
  const save = useSaveConfig();
  const [draft, setDraft] = useState<Partial<Record<ReferralKey, string>>>({});
  return (
    <QueryView query={q} skeleton={<TableSkeleton rows={4} cols={2} />}>
      {(v) => (
        <div className="adm-section stack" style={{ gap: 12, maxWidth: 640 }}>
          {FLAGS.map((f) => (
            <div key={f} className="adm-check">
              <div>
                <div className="adm-strong">{t(`admin.flag.${f}`)}</div>
                <div className="muted">{t(`admin.flag.${f}.hint`)}</div>
              </div>
              <Switch label={t(`admin.flag.${f}`)} checked={v.features[f] !== false} disabled={save.isPending} onChange={(on) => save.mutate({ key: "features", value: { ...v.features, [f]: on } })} />
            </div>
          ))}
          <h2 style={{ margin: "12px 0 0", fontSize: 16 }}>{t("admin.sys.referrals")}</h2>
          {REFERRAL_KEYS.map((k) => {
            const value = draft[k] ?? String(v[k]);
            return (
              <div key={k} className="adm-inline">
                <TextField label={t(`admin.sys.${k}`)} inputMode="numeric" value={value} onChange={(x) => setDraft({ ...draft, [k]: x })} />
                <Button style={{ flex: "none" }} disabled={draft[k] === undefined || !/^\d+$/.test(value) || save.isPending} onClick={() => save.mutate({ key: k, value: Number(value) }, { onSuccess: () => setDraft((d) => ({ ...d, [k]: undefined })) })}>{t("common.save")}</Button>
              </div>
            );
          })}
          <ErrorLine error={save.error} />
        </div>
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
  const locale = useLocale();
  const me = useSession().account;
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["staff"], queryFn: () => adminApi<{ items: StaffView[] }>("/staff") });
  const [account, setAccount] = useState("");
  const [role, setRole] = useState<StaffRole>("moderator");
  const [editing, setEditing] = useState<StaffView | null>(null);
  const set = useMutation({
    mutationFn: (b: { account: string; role: StaffRole | null }) => adminApi("/staff", { method: "PUT", body: b }),
    onSuccess: () => { setAccount(""); setEditing(null); void qc.invalidateQueries({ queryKey: ["staff"] }); },
  });
  return (
    <>
      <p className="muted adm-section" style={{ paddingBottom: 0 }}>{t("admin.staff.hint")}</p>
      <div className="adm-section adm-inline">
        <TextField label={t("admin.staff.account")} value={account} onChange={setAccount} />
        <Button disabled={!account.trim() || set.isPending} onClick={() => set.mutate({ account: account.trim(), role })}>{t("admin.staff.add")}</Button>
      </div>
      <div className="adm-section row" style={{ gap: 8, paddingTop: 0 }}>
        {STAFF_ROLES.map((r) => <Chip key={r} selected={role === r} onClick={() => setRole(r)}>{t(`admin.role.${r}`)}</Chip>)}
      </div>
      <ErrorLine error={set.error} />
      <QueryView query={q} skeleton={<TableSkeleton />} isEmpty={(d) => !d.items.length} empty={<Empty icon="people" title="admin.staff.empty" />}>
        {(d) => (
          <div className="adm-table-pad">
            <DataTable
              rows={d.items}
              rowKey={(s) => s.id}
              columns={[
                { key: "name", header: t("admin.col.name"), render: (s) => <Link to={`/accounts?id=${s.id}`}>{s.displayName || (s.username ? `@${s.username}` : s.id)}</Link> },
                { key: "username", header: t("admin.col.username"), render: (s) => (s.username ? `@${s.username}` : "-") },
                { key: "role", header: t("admin.staff.role"), render: (s) => <Tag>{t(`admin.role.${s.role}`)}</Tag> },
                { key: "active", header: t("admin.staff.lastActive"), render: (s) => (s.lastActiveAt ? dateTime(s.lastActiveAt, locale) : "-") },
                {
                  key: "actions",
                  header: "",
                  align: "end",
                  render: (s) =>
                    s.id === me?.id ? null : (
                      <div className="row" style={{ gap: 8, justifyContent: "flex-end" }}>
                        <Button size="sm" variant="secondary" disabled={set.isPending} onClick={() => setEditing(s)}>{t("admin.staff.changeRole")}</Button>
                        <Button size="sm" variant="secondary" disabled={set.isPending} onClick={() => set.mutate({ account: s.id, role: null })}>{t("admin.staff.remove")}</Button>
                      </div>
                    ),
                },
              ]}
            />
          </div>
        )}
      </QueryView>
      {editing ? (
        <Sheet title={t("admin.staff.changeRole")} onClose={() => setEditing(null)}>
          <div className="adm-form">
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              {STAFF_ROLES.map((r) => <Chip key={r} selected={editing.role === r} disabled={set.isPending} onClick={() => set.mutate({ account: editing.id, role: r })}>{t(`admin.role.${r}`)}</Chip>)}
            </div>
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
      <div className="adm-section row" style={{ justifyContent: "space-between", paddingBottom: 0 }}>
        <p className="muted" style={{ margin: 0 }}>{t("admin.ann.hint")}</p>
        <Button size="sm" onClick={() => setEditing("new")}>{t("admin.ann.new")}</Button>
      </div>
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
                { key: "window", header: t("admin.ann.window"), render: (a) => `${dateTime(a.startsAt, locale)} - ${a.endsAt ? dateTime(a.endsAt, locale) : t("admin.ann.noEnd")}` },
                { key: "state", header: t("admin.col.status"), render: (a) => <Tag strong={state(a) === "live"}>{t(`admin.ann.state.${state(a)}`)}</Tag> },
                { key: "actions", header: "", align: "end", render: (a) => (a.cancelledAt ? null : <Button size="sm" variant="secondary" disabled={cancel.isPending} onClick={(e) => { e.stopPropagation(); cancel.mutate(a.id); }}>{t("admin.ann.cancel")}</Button>) },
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
  });
  const input = { title: f.title.trim(), body: f.body.trim(), linkUrl: f.linkUrl.trim() || null, audience: f.audience, locale: f.locale || null, startsAt: fromLocalInput(f.startsAt), endsAt: f.endsAt ? fromLocalInput(f.endsAt) : null };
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
        <ErrorLine error={save.error} />
        <Button block disabled={!valid || save.isPending} onClick={() => save.mutate()}>{t("common.save")}</Button>
      </div>
    </Sheet>
  );
}

/** Admin-edited copy laid over the bundled catalogs in the web app; only keys that exist can be overridden. */
function Copy() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const [lang, setLang] = useState<Locale>(locale);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<{ key: string; value: string } | null>(null);
  const q = useQuery({ queryKey: ["copy"], queryFn: () => adminApi<{ items: CopyOverrideView[] }>("/copy") });
  const set = useMutation({
    mutationFn: (b: { key: string; value: string | null }) => adminApi("/copy", { method: "PUT", body: { locale: lang, ...b } }),
    onSuccess: () => { setEditing(null); void qc.invalidateQueries({ queryKey: ["copy"] }); },
  });
  const catalog = LOCALES[lang].catalog as Record<string, string>;
  const needle = search.trim().toLowerCase();
  const matches = needle.length >= 2 ? Object.entries(catalog).filter(([k, v]) => k.toLowerCase().includes(needle) || v.toLowerCase().includes(needle)).slice(0, 30) : [];
  return (
    <>
      <p className="muted adm-section" style={{ paddingBottom: 0 }}>{t("admin.copy.hint")}</p>
      <div className="adm-toolbar">
        {LOCALE_KEYS.map((l) => <Chip key={l} selected={lang === l} onClick={() => setLang(l)}>{LOCALES[l].name}</Chip>)}
        <SearchField placeholder={t("admin.copy.search")} value={search} onChange={setSearch} />
      </div>
      <ErrorLine error={set.error} />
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
                { key: "bundled", header: t("admin.copy.bundled"), render: (o) => catalog[o.key] ?? "-" },
                { key: "value", header: t("admin.copy.override"), render: (o) => o.value },
                { key: "updated", header: t("admin.config.updated"), render: (o) => dateTime(o.updatedAt, locale) },
                { key: "x", header: "", align: "end", render: (o) => <Button size="sm" variant="secondary" disabled={set.isPending} onClick={(e) => { e.stopPropagation(); set.mutate({ key: o.key, value: null }); }}>{t("admin.copy.reset")}</Button> },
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
      <p className="muted adm-section" style={{ paddingBottom: 0 }}>{t("admin.reserved.hint")}</p>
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
                { key: "note", header: t("admin.note"), render: (r) => r.note ?? "-" },
                { key: "created", header: t("admin.col.created"), render: (r) => dateTime(r.createdAt, locale) },
                { key: "x", header: "", align: "end", render: (r) => <Button size="sm" variant="secondary" disabled={release.isPending} onClick={() => release.mutate(r.name)}>{t("admin.reserved.release")}</Button> },
              ]}
            />
          </div>
        )}
      </PagedView>
    </>
  );
}
