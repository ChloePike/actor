import { HIDDEN_KINDS, MAX_MUTED_WORDS, NSFW_DISPLAYS, type ContentPrefs, type IdentityView, type MeView, type ProfileView, type PublicConfig } from "@app/contracts";
import { LOCALES, type Locale, type MessageKey } from "@app/i18n";
import { useLocale, useT } from "@app/i18n/react";
import { Avatar, Button, Chip, Dialog, Icon, MenuRow, SearchField, Switch, TextField, type IconName } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { ImagePicker, SaveError } from "../components/Studio.tsx";
import { ErrorView, ListSkeleton, QueryView } from "../components/States.tsx";
import { isValidUsername, UsernameField } from "../components/UsernameField.tsx";
import { api, ApiError, setAccessToken } from "../lib/api.ts";
import { shortDate } from "../lib/format.ts";
import { startGoogle } from "../lib/google.ts";
import { useApi } from "../lib/hooks.ts";
import { saveLocale } from "../lib/locale.ts";
import { deviceTimeZone } from "../lib/timezone.ts";
import { useSession } from "../lib/session.tsx";
import { getTheme, setTheme, type Theme } from "../lib/theme.ts";
import { useLocaleSwitch } from "../app/LocaleSwitch.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

const SECTIONS: Array<{ to: string; icon: IconName; label: MessageKey; hint?: MessageKey }> = [
  { to: "/settings/profile", icon: "edit", label: "profile.edit" },
  { to: "/settings/privacy", icon: "lock", label: "settings.privacy", hint: "settings.privacyHint" },
  { to: "/settings/notifications", icon: "bell", label: "settings.notifications", hint: "settings.notificationsHint" },
  { to: "/settings/content", icon: "eye-off", label: "settings.content", hint: "settings.contentHint" },
  { to: "/settings/display", icon: "settings", label: "settings.display" },
  { to: "/settings/language", icon: "language", label: "settings.language" },
  { to: "/settings/character-chats", icon: "character", label: "settings.characterChats", hint: "settings.characterChatsHint" },
  { to: "/settings/messaging", icon: "cash", label: "settings.messaging" },
  { to: "/wallet", icon: "wallet", label: "wallet.title" },
  { to: "/boosts", icon: "trend", label: "boost.list.title" },
  { to: "/invite", icon: "invite", label: "invite.title" },
  { to: "/settings/standing", icon: "help", label: "standing.title" },
  { to: "/settings/account", icon: "shield", label: "settings.account" },
];

export function SettingsIndex() {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const logout = async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    setAccessToken(null);
    qc.clear();
    navigate("/login");
  };
  return (
    <>
      <PageHeader title={t("settings.title")} />
      {SECTIONS.map((s) => (
        <MenuRow key={s.to} onClick={() => navigate(s.to)} description={s.hint ? t(s.hint) : undefined} trailing={<Icon name="back" size={18} className="flip" />}>
          <span className="row"><Icon name={s.icon} size={20} />{t(s.label)}</span>
        </MenuRow>
      ))}
      <MenuRow onClick={() => void logout()}><span className="row"><Icon name="logout" size={20} />{t("settings.logout")}</span></MenuRow>
    </>
  );
}

export function DisplaySettings() {
  const t = useT();
  const [theme, set] = useState<Theme>(getTheme());
  const choose = (v: Theme) => {
    setTheme(v);
    set(v);
  };
  return (
    <>
      <PageHeader back title={t("settings.display")} />
      <div className="page-section row" style={{ flexWrap: "wrap" }}>
        {(["system", "dark", "light"] as const).map((v) => (
          <Chip key={v} selected={theme === v} onClick={() => choose(v)}>{t(`settings.theme.${v}`)}</Chip>
        ))}
      </div>
    </>
  );
}

export function LanguageSettings() {
  const t = useT();
  const current = useLocale();
  const setLocale = useLocaleSwitch();
  return (
    <>
      <PageHeader back title={t("settings.language")} />
      {(Object.entries(LOCALES) as Array<[Locale, (typeof LOCALES)[Locale]]>).map(([code, l]) => (
        <MenuRow key={code} onClick={() => { saveLocale(code); setLocale(code); }} trailing={current === code ? <Icon name="read" size={18} /> : null}>
          {l.flag} {l.name}
        </MenuRow>
      ))}
    </>
  );
}

/** Most zones listed at once; the search narrows the rest. */
const ZONES_SHOWN = 30;

/** Chats with Characters: the time zone their day and nights go by, and whether they may text first. */
export function CharacterChatSettings() {
  const t = useT();
  const { me } = useSession();
  const qc = useQueryClient();
  const [query, setQuery] = useState("");
  const save = useMutation({
    mutationFn: (patch: { timeZone?: string; textFirst?: boolean }) => api(`/accounts/${me?.id}/profile`, { method: "PATCH", body: patch }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }),
  });
  const device = deviceTimeZone();
  const zone = save.isPending && save.variables.timeZone ? save.variables.timeZone : me?.timeZone;
  const textFirst = save.isPending && save.variables.textFirst !== undefined ? save.variables.textFirst : !!me?.textFirst;
  const q = query.trim().toLowerCase().replace(/\s+/g, "_");
  const zones = q ? Intl.supportedValuesOf("timeZone").filter((z) => z.toLowerCase().includes(q)).slice(0, ZONES_SHOWN) : [];
  return (
    <>
      <PageHeader back title={t("settings.characterChats")} />
      <MenuRow description={t("settings.textFirstHint")} trailing={<Switch checked={textFirst} disabled={save.isPending} onChange={(v) => save.mutate({ textFirst: v })} label={t("settings.textFirst")} />}>
        <span className="row"><Icon name="message" size={20} />{t("settings.textFirst")}</span>
      </MenuRow>
      <MenuRow description={t("settings.timeZoneHint")} trailing={<span className="muted">{zone ?? t("settings.timeZoneNone")}</span>}>
        <span className="row"><Icon name="calendar" size={20} />{t("settings.timeZone")}</span>
      </MenuRow>
      {device && device !== zone ? (
        <MenuRow onClick={() => save.mutate({ timeZone: device })}>{t("settings.timeZoneDevice", { zone: device })}</MenuRow>
      ) : null}
      {save.error ? <div className="page-section" role="alert" style={{ color: "var(--unread)" }}>{t("error.bad_request")}</div> : null}
      <div className="page-section">
        <SearchField label={t("settings.timeZoneSearch")} placeholder={t("settings.timeZoneSearch")} value={query} onChange={setQuery} />
      </div>
      {zones.map((z) => (
        <MenuRow key={z} onClick={() => { save.mutate({ timeZone: z }); setQuery(""); }} trailing={z === zone ? <Icon name="read" size={18} /> : null}>
          {z}
        </MenuRow>
      ))}
    </>
  );
}

export function MessagingSettings() {
  const t = useT();
  const { me } = useSession();
  const [start, setStart] = useState("0");
  const [per, setPer] = useState("0");
  const [exempt, setExempt] = useState(true);
  const save = useMutation({ mutationFn: () => api("/me/message-pricing", { method: "PUT", body: { accountId: me?.id, startPrice: Number(start) || 0, perMessage: Number(per) || 0, exemptFollowed: exempt } }) });
  return (
    <>
      <PageHeader back title={t("settings.messaging")} />
      <div className="page-section stack">
        <TextField label={t("messaging.startPrice")} inputMode="numeric" value={start} onChange={setStart} />
        <TextField label={t("messaging.perMessage")} inputMode="numeric" value={per} onChange={setPer} />
        <label className="row"><Switch checked={exempt} onChange={setExempt} label={t("messaging.exemptFollowed")} />{t("messaging.exemptFollowed")}</label>
        {save.error ? <div role="alert" style={{ color: "var(--unread)" }}>{t("error.creator_program_required")}</div> : null}
        <Button onClick={() => save.mutate()} disabled={save.isPending}>{t("common.save")}</Button>
      </div>
    </>
  );
}

const LINK_ERRORS = new Set(["identity_in_use", "unauthorized"]);

/** Board SetAccount: sign-in methods (link / unlink Google, keep at least one), devices, export, deletion. */
export function AccountSettings() {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { me } = useSession();
  const { state } = useLocation() as { state: { linkError?: string } | null };
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const ids = useApi<{ items: IdentityView[] }>(["identities"], "/me/identities");
  const [confirm, setConfirm] = useState<"delete" | "unlink" | null>(null);
  const unlink = useMutation({
    mutationFn: () => api("/me/identities/google", { method: "DELETE" }),
    onSuccess: () => {
      setConfirm(null);
      void qc.invalidateQueries({ queryKey: ["identities"] });
    },
  });
  const remove = useMutation({
    mutationFn: () => api("/me/account", { method: "DELETE" }),
    onSuccess: () => {
      setConfirm(null);
      void qc.invalidateQueries({ queryKey: ["me"] });
    },
  });
  const restore = useMutation({ mutationFn: () => api("/me/account/restore", { method: "POST" }), onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }) });
  const items = ids.data?.items ?? [];
  const google = items.find((i) => i.provider === "google");
  const email = items.find((i) => i.provider === "email");
  const linkError = state?.linkError ? (LINK_ERRORS.has(state.linkError) ? `error.${state.linkError}` : "error.internal") : null;
  return (
    <>
      <PageHeader back title={t("settings.account")} />
      {me?.deleteAfter ? (
        <div className="page-section stack" role="status" style={{ gap: 8 }}>
          <b>{t("settings.deleteScheduled", { date: shortDate(Date.parse(me.deleteAfter)) })}</b>
          <span className="muted">{t("settings.deleteScheduledHint")}</span>
          <Button disabled={restore.isPending} onClick={() => restore.mutate()}>{t("settings.deleteCancel")}</Button>
        </div>
      ) : null}
      <div className="section-head"><h2>{t("settings.signIn")}</h2></div>
      {ids.isPending ? <ListSkeleton rows={2} lines={2} avatar={24} /> : ids.error ? <ErrorView error={ids.error} onRetry={() => void ids.refetch()} /> : (
        <>
          <MenuRow description={email?.email ?? t("settings.signIn.emailNone")}>
            <span className="row"><Icon name="message" size={20} />{t("settings.signIn.email")}</span>
          </MenuRow>
          <MenuRow
            description={google ? google.email ?? t("settings.signIn.linked") : t("settings.signIn.googleHint")}
            trailing={
              google ? (
                <Button size="sm" variant="secondary" disabled={items.length < 2} onClick={() => setConfirm("unlink")}>{t("settings.signIn.unlink")}</Button>
              ) : (
                <Button size="sm" disabled={!cfg.data} onClick={() => cfg.data && startGoogle(cfg.data.googleClientId, "link")}>{t("settings.signIn.link")}</Button>
              )
            }
          >
            <span className="row"><Icon name="profile" size={20} />{t("settings.signIn.google")}</span>
          </MenuRow>
          <p className="page-section muted" style={{ margin: 0, fontSize: 13 }}>{t("settings.signIn.hint")}</p>
          {linkError ? <div className="page-section" role="alert" style={{ color: "var(--unread)" }}>{t(linkError as MessageKey)}</div> : null}
          <SaveError error={unlink.error} />
        </>
      )}
      <div className="section-head"><h2>{t("settings.more")}</h2></div>
      <MenuRow onClick={() => navigate("/settings/sessions")} description={t("settings.sessionsHint")} trailing={<Icon name="back" size={18} className="flip" />}>
        <span className="row"><Icon name="phone" size={20} />{t("settings.sessions")}</span>
      </MenuRow>
      <MenuRow onClick={() => void api("/me/export", { method: "POST" })} description={t("settings.exportHint")}>
        <span className="row"><Icon name="export" size={20} />{t("settings.export")}</span>
      </MenuRow>
      {me?.deleteAfter ? null : (
        <MenuRow onClick={() => setConfirm("delete")}>
          <span className="row" style={{ color: "var(--unread)" }}><Icon name="delete" size={20} />{t("settings.delete")}</span>
        </MenuRow>
      )}
      {confirm === "delete" ? (
        <Dialog title={t("settings.delete")} text={t("settings.deleteConfirm")} onClose={() => setConfirm(null)}>
          <Button disabled={remove.isPending} onClick={() => remove.mutate()}>{t("settings.delete")}</Button>
          <Button variant="secondary" onClick={() => setConfirm(null)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
      {confirm === "unlink" ? (
        <Dialog title={t("settings.signIn.unlinkTitle")} text={t("settings.signIn.unlinkText")} onClose={() => setConfirm(null)}>
          <Button disabled={unlink.isPending} onClick={() => unlink.mutate()}>{t("settings.signIn.unlink")}</Button>
          <Button variant="secondary" onClick={() => setConfirm(null)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
    </>
  );
}

/** Board EditProfile: avatar, banner, name, username (limited changes), bio, location, link; NSFW account mark. */
export function ProfileSettings() {
  const t = useT();
  const { me } = useSession();
  const q = useApi<ProfileView>(["profile", me?.username], `/accounts/u/${me?.username}`, !!me?.username);
  return (
    <>
      <PageHeader back title={t("profile.edit")} />
      <QueryView query={q} skeleton={<ListSkeleton rows={4} lines={2} avatar={0} />}>{(p) => (me ? <ProfileForm p={p} me={me} /> : null)}</QueryView>
    </>
  );
}

function ProfileForm({ p, me }: { p: ProfileView; me: MeView }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [form, setForm] = useState({ displayName: p.displayName, bio: p.bio, location: p.location ?? "", link: p.link ?? "", nsfwAccount: p.nsfw });
  const [username, setUsername] = useState(p.username);
  const [avatar, setAvatar] = useState<{ key: string; url: string } | null>(null);
  const [banner, setBanner] = useState<{ key: string; url: string } | null>(null);
  const set = (k: keyof typeof form) => (v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));
  const linkValue = form.link.trim() && !/^https?:\/\//i.test(form.link.trim()) ? `https://${form.link.trim()}` : form.link.trim();
  const save = useMutation({
    mutationFn: async () => {
      if (username !== p.username) await api(`/accounts/${me.id}/username`, { method: "PUT", body: { username } });
      await api(`/accounts/${me.id}/profile`, {
        method: "PATCH",
        body: { displayName: form.displayName, bio: form.bio, location: form.location.trim() || null, link: linkValue || null, nsfwAccount: form.nsfwAccount, avatarKey: avatar?.key, bannerKey: banner?.key },
      });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["me"] });
      await qc.invalidateQueries({ queryKey: ["profile"] });
      navigate(`/u/${username}`, { replace: true });
    },
  });
  const locked = !!me.usernameChangeableAt;
  const bannerUrl = banner?.url ?? p.banner;
  return (
    <form className="page-section stack" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <div className="profile__banner" style={{ borderRadius: 12, backgroundImage: bannerUrl ? `url("${bannerUrl}")` : undefined }} />
      <div className="row" style={{ flexWrap: "wrap" }}>
        <Avatar src={avatar?.url ?? p.avatar} size={74} alt={p.displayName} />
        <ImagePicker label={t("character.changeAvatar")} onPicked={(key, url) => setAvatar({ key, url })} />
        <ImagePicker label={t("character.changeBanner")} onPicked={(key, url) => setBanner({ key, url })} />
      </div>
      <TextField label={t("signup.displayName")} hint={`${form.displayName.length} / 50`} value={form.displayName} onChange={set("displayName")} />
      {locked ? (
        <MenuRow description={t("profile.usernameLocked", { date: shortDate(Date.parse(me.usernameChangeableAt!)) })}>@{p.username}</MenuRow>
      ) : (
        <>
          <UsernameField value={username} onChange={setUsername} taken={save.error instanceof ApiError && save.error.code === "conflict"} />
          {username !== p.username ? <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("profile.usernameChangeHint")}</p> : null}
        </>
      )}
      <TextField label={t("character.bio")} hint={`${form.bio.length} / 300`} value={form.bio} onChange={set("bio")} multiline />
      <TextField label={t("profile.location")} hint={`${form.location.length} / 60`} value={form.location} onChange={set("location")} />
      <TextField label={t("profile.link")} type="url" value={form.link} onChange={set("link")} />
      <MenuRow description={t("settings.nsfwAccountHint")} trailing={<Switch checked={form.nsfwAccount} onChange={set("nsfwAccount")} label={t("settings.nsfwAccount")} />}>
        {t("settings.nsfwAccount")}
      </MenuRow>
      <SaveError error={save.error} />
      <Button type="submit" disabled={save.isPending || !form.displayName.trim() || (username !== p.username && !isValidUsername(username))}>{t("common.save")}</Button>
    </form>
  );
}

/** Board SetContent: how NSFW shows (adults only), muted words and topics, hidden content kinds, interests. */
export function ContentSettings() {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useApi<ContentPrefs>(["content-prefs"], "/me/content-prefs");
  const [word, setWord] = useState("");
  const save = useMutation({
    mutationFn: (patch: Partial<Pick<ContentPrefs, "nsfwDisplay" | "mutedWords" | "hiddenKinds">>) => api<ContentPrefs>("/me/content-prefs", { method: "PUT", body: patch }),
    onSuccess: (next) => {
      qc.setQueryData(["content-prefs"], next);
      void qc.invalidateQueries({ queryKey: ["me"] });
      // Lists already loaded were filtered with the old settings.
      void qc.invalidateQueries({ queryKey: ["feed"] });
    },
  });
  return (
    <>
      <PageHeader back title={t("settings.content")} />
      <QueryView query={q} skeleton={<ListSkeleton rows={5} lines={2} avatar={0} />}>
        {(c) => (
          <>
            <div className="section-head"><h2>{t("settings.nsfw")}</h2></div>
            {c.nsfwAllowed ? (
              NSFW_DISPLAYS.map((d) => (
                <MenuRow key={d} onClick={() => save.mutate({ nsfwDisplay: d })} description={t(`settings.nsfw.${d}.hint`)} trailing={c.nsfwDisplay === d ? <Icon name="read" size={18} /> : null}>
                  {t(`settings.nsfw.${d}`)}
                </MenuRow>
              ))
            ) : (
              <p className="page-section muted" style={{ margin: 0 }}>{t("settings.nsfw.underAge")}</p>
            )}
            <div className="section-head"><h2>{t("settings.hiddenKinds")}</h2></div>
            {HIDDEN_KINDS.map((k) => (
              <MenuRow
                key={k}
                description={t(`settings.hiddenKinds.${k}.hint`)}
                trailing={<Switch checked={c.hiddenKinds.includes(k)} disabled={save.isPending} label={t(`settings.hiddenKinds.${k}`)} onChange={(on) => save.mutate({ hiddenKinds: on ? [...c.hiddenKinds, k] : c.hiddenKinds.filter((x) => x !== k) })} />}
              >
                {t(`settings.hiddenKinds.${k}`)}
              </MenuRow>
            ))}
            <div className="section-head"><h2>{t("settings.mutedWords")}</h2></div>
            <p className="page-section muted" style={{ margin: 0, fontSize: 13 }}>{t("settings.mutedWords.hint")}</p>
            <form
              className="page-section row"
              onSubmit={(e) => {
                e.preventDefault();
                if (word.trim()) save.mutate({ mutedWords: [...c.mutedWords, word.trim()] }, { onSuccess: () => setWord("") });
              }}
            >
              <span className="grow"><TextField label={t("settings.mutedWords.add")} value={word} onChange={setWord} /></span>
              <Button size="sm" type="submit" disabled={!word.trim() || save.isPending || c.mutedWords.length >= MAX_MUTED_WORDS}>{t("character.topicAddButton")}</Button>
            </form>
            {c.mutedWords.length ? (
              <div className="page-section row" style={{ flexWrap: "wrap", gap: 8 }}>
                {c.mutedWords.map((w) => (
                  <Chip key={w} selected aria-label={t("settings.mutedWords.remove", { word: w })} onClick={() => save.mutate({ mutedWords: c.mutedWords.filter((x) => x !== w) })}>
                    {w} <Icon name="close" size={14} />
                  </Chip>
                ))}
              </div>
            ) : (
              <p className="page-section muted" style={{ margin: 0 }}>{t("settings.mutedWords.empty")}</p>
            )}
            <SaveError error={save.error} />
            <div className="section-head"><h2>{t("settings.interests")}</h2></div>
            <MenuRow onClick={() => navigate("/settings/interests")} description={t("settings.interestsHint")} trailing={<Icon name="back" size={18} className="flip" />}>
              {t("onboarding.interests.title")}
            </MenuRow>
          </>
        )}
      </QueryView>
    </>
  );
}
