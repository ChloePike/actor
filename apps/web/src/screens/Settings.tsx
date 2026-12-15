import { EXPORT_PARTS, HIDDEN_KINDS, MAX_MUTED_WORDS, NSFW_DISPLAYS, TEXT_FIRST_RATES, type ContentPrefs, type CreatorStatus, type DataExportView, type ExportPart, type InviteView, type PointsBalance, type StudioCharacter, type IdentityView, type MeView, type ProfileView, type PublicConfig, type TextFirstRate } from "@app/contracts";
import { LOCALES, type Locale, type MessageKey } from "@app/i18n";
import { useLocale, useT } from "@app/i18n/react";
import { Avatar, Button, Chip, Dialog, EmptyState, Icon, IconButton, MenuRow, NameLine, Points, Skeleton, Switch, TextField, type IconName } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link, useBlocker, useLocation, useNavigate } from "react-router";
import { SetCaption, SetGroup, SetLink, SetNote, SetRadio, SetSwitch } from "../components/SettingsRows.tsx";
import { SessionsSection } from "./Sessions.tsx";
import { ImagePicker, SaveError } from "../components/Studio.tsx";
import { ErrorView, ListSkeleton, QueryView } from "../components/States.tsx";
import { isValidUsername, UsernameField } from "../components/UsernameField.tsx";
import { api, ApiError, setAccessToken } from "../lib/api.ts";
import { queueDay, shortDate } from "../lib/format.ts";
import { startGoogle } from "../lib/google.ts";
import { useApi, useEscape } from "../lib/hooks.ts";
import { saveLocale } from "../lib/locale.ts";
import { TimeZonePicker } from "../components/TimeZonePicker.tsx";
import { useSession } from "../lib/session.tsx";
import { getTheme, setTheme, type Theme } from "../lib/theme.ts";
import { useLocaleSwitch } from "../app/LocaleSwitch.tsx";
import { goBack, PageHeader } from "../layout/AppShell.tsx";

/** Board Settings: profile card, then grouped rows with the current value of each setting. */
export function SettingsIndex() {
  const t = useT();
  const locale = useLocale();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { me } = useSession();
  const points = useApi<PointsBalance>(["points"], "/me/points");
  const creator = useApi<{ status: CreatorStatus }>(["creator"], "/me/creator");
  const invites = useApi<InviteView>(["invites"], "/me/invites");
  const chars = useApi<{ items: StudioCharacter[] }>(["me", "characters"], "/me/characters");
  const [confirmLogout, setConfirmLogout] = useState(false);
  useEscape(confirmLogout, () => setConfirmLogout(false));
  const logout = async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    setAccessToken(null);
    qc.clear();
    navigate("/login");
  };
  const loc = LOCALES[locale];
  const creatorStatus = creator.data?.status;
  return (
    <>
      <PageHeader back title={t("settings.title")} />
      {me ? (
        <SetGroup>
          <Link to={`/u/${me.username}`} className="set-profile">
            <Avatar src={me.avatar} size={52} alt={t("settings.myAvatar")} />
            <span className="grow">
              <NameLine name={me.displayName} verified={me.verified} />
              <span className="set-profile__handle">@{me.username} · {t(`membership.tier${me.tier}` as MessageKey)}</span>
            </span>
          </Link>
        </SetGroup>
      ) : null}
      <SetGroup>
        <SetLink to="/settings/account" icon="profile" title={t("settings.account")} sub={t("settings.accountHint")} />
        <SetLink to="/settings/profile" icon="edit" title={t("profile.edit")} />
        <SetLink to="/settings/privacy" icon="lock" title={t("settings.privacy")} sub={t("settings.privacyHint")} />
        <SetLink to="/settings/notifications" icon="bell" title={t("settings.notifications")} />
        <SetLink to="/settings/content" icon="eye-off" title={t("settings.content")} value={me ? t("settings.contentValue", { mode: t(`settings.nsfw.${me.nsfwDisplay}`) }) : null} />
        <SetLink to="/settings/language" icon="language" title={t("settings.language")} value={<><span aria-hidden="true">{loc.flag}</span> {loc.name}</>} />
        <SetLink to="/settings/display" icon="settings" title={t("settings.display")} value={t(`settings.theme.${getTheme()}`)} />
        <SetLink to="/settings/character-chats" icon="character" title={t("settings.characterChats")} sub={t("settings.characterChatsHint")} />
      </SetGroup>
      <SetGroup>
        <SetLink to="/membership" icon="member" title={t("nav.membership")} value={me ? t(`membership.tier${me.tier}` as MessageKey) : null} />
        <SetLink to="/points" icon="points" title={t("nav.points")} value={points.data ? points.data.balance.toLocaleString() : null} />
        <SetLink to="/creator" icon="sparkle" title={t("nav.creator")} sub={creatorStatus === "approved" ? undefined : t("settings.creatorHint")} value={creatorStatus ? t(creatorStatus === "none" || creatorStatus === "rejected" ? "settings.creatorNone" : `creator.status.${creatorStatus}`) : null} />
        {creatorStatus === "approved" ? <SetLink to="/wallet" icon="wallet" title={t("wallet.title")} /> : null}
        {creatorStatus === "approved" ? <SetLink to="/settings/messaging" icon="cash" title={t("settings.messaging")} /> : null}
        <SetLink to="/boosts" icon="trend" title={t("boost.list.title")} />
        <SetLink to="/invite" icon="invite" title={t("invite.title")} value={invites.data ? t("settings.invited", { n: invites.data.invited }) : null} />
      </SetGroup>
      <SetGroup>
        <SetLink to="/settings/export" icon="export" title={t("export.title")} />
        <SetLink to="/settings/standing" icon="shield" title={t("standing.title")} />
        <SetLink to="/legal" icon="help" title={t("settings.legal")} sub={t("settings.legalHint")} />
        <SetLink onClick={() => setConfirmLogout(true)} icon="logout" title={t("settings.logout")} />
      </SetGroup>
      <div style={{ height: 24 }} />
      {confirmLogout ? (
        <Dialog title={t("settings.logoutTitle")} text={chars.data?.items.length ? t("settings.logoutText") : undefined} onClose={() => setConfirmLogout(false)}>
          <Button onClick={() => void logout()}>{t("settings.logoutConfirm")}</Button>
          <Button variant="secondary" onClick={() => setConfirmLogout(false)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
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
      <SetGroup label={t("settings.language")}>
        {(Object.entries(LOCALES) as Array<[Locale, (typeof LOCALES)[Locale]]>).map(([code, l]) => (
          <SetRadio
            key={code}
            checked={current === code}
            onSelect={() => { saveLocale(code); setLocale(code); }}
            title={<span lang={code}><span className="set-flag" aria-hidden="true">{l.flag}</span>{l.name}</span>}
          />
        ))}
      </SetGroup>
    </>
  );
}

/** Chats with Characters: the time zone their day and nights go by, whether they may text first and how often. */
export function CharacterChatSettings() {
  const t = useT();
  const { me } = useSession();
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (patch: { timeZone?: string; textFirst?: boolean; textFirstRate?: TextFirstRate }) => api(`/accounts/${me?.id}/profile`, { method: "PATCH", body: patch }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }),
  });
  const zone = save.isPending && save.variables.timeZone ? save.variables.timeZone : me?.timeZone;
  const textFirst = save.isPending && save.variables.textFirst !== undefined ? save.variables.textFirst : !!me?.textFirst;
  const rate = (save.isPending && save.variables.textFirstRate) || me?.textFirstRate || "normal";
  return (
    <>
      <PageHeader back title={t("settings.characterChats")} />
      <MenuRow description={t("settings.textFirstHint")} trailing={<Switch checked={textFirst} disabled={save.isPending} onChange={(v) => save.mutate({ textFirst: v })} label={t("settings.textFirst")} />}>
        <span className="row"><Icon name="message" size={20} />{t("settings.textFirst")}</span>
      </MenuRow>
      {textFirst ? (
        <>
          <div className="section-head"><h2>{t("settings.textFirstRate")}</h2></div>
          {TEXT_FIRST_RATES.map((r) => (
            <MenuRow key={r} description={t(`settings.textFirstRate.${r}.hint`)} onClick={() => save.mutate({ textFirstRate: r })} trailing={r === rate ? <Icon name="read" size={18} /> : null}>
              {t(`settings.textFirstRate.${r}`)}
            </MenuRow>
          ))}
        </>
      ) : null}
      {save.error ? <div className="page-section" role="alert" style={{ color: "var(--unread)" }}>{t("error.bad_request")}</div> : null}
      <TimeZonePicker value={zone} hint={t("settings.timeZoneHint")} onPick={(z) => save.mutate({ timeZone: z })} />
    </>
  );
}

const LINK_ERRORS = new Set(["identity_in_use", "unauthorized"]);

/** Board SetAccount: sign-in methods (link / unlink Google, keep at least one), devices, export, deletion. */
export function AccountSettings() {
  const t = useT();
  const qc = useQueryClient();
  const { me } = useSession();
  const { state } = useLocation() as { state: { linkError?: string } | null };
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const ids = useApi<{ items: IdentityView[] }>(["identities"], "/me/identities");
  const [confirm, setConfirm] = useState(false);
  useEscape(confirm, () => setConfirm(false));
  const unlink = useMutation({
    mutationFn: () => api("/me/identities/google", { method: "DELETE" }),
    onSuccess: () => {
      setConfirm(false);
      void qc.invalidateQueries({ queryKey: ["identities"] });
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
        <div className="set-note" role="status" style={{ display: "flex", flexDirection: "column", gap: 8, color: "var(--text)" }}>
          <b>{t("settings.deleteScheduled", { date: shortDate(Date.parse(me.deleteAfter)) })}</b>
          <span className="muted">{t("settings.deleteScheduledHint")}</span>
          <Button disabled={restore.isPending} onClick={() => restore.mutate()}>{t("settings.deleteCancel")}</Button>
        </div>
      ) : null}
      <SetCaption>{t("settings.signIn")}</SetCaption>
      {ids.isPending ? <ListSkeleton rows={2} lines={2} avatar={36} /> : ids.error ? <ErrorView error={ids.error} onRetry={() => void ids.refetch()} /> : (
        <>
          <SetGroup>
            <SetLink icon="message" title={t("settings.signIn.email")} sub={t("settings.signIn.emailHint")} value={email?.email ?? t("settings.signIn.emailNone")} />
            {google ? (
              <SetLink icon="shield" title={t("settings.signIn.google")} sub={google.email ?? undefined} value={t("settings.signIn.linked")} onClick={items.length < 2 ? undefined : () => setConfirm(true)} />
            ) : (
              <SetLink icon="shield" title={t("settings.signIn.google")} sub={t("settings.signIn.googleHint")} value={t("settings.signIn.link")} disabled={!cfg.data} onClick={() => cfg.data && startGoogle(cfg.data.googleClientId, "link")} />
            )}
          </SetGroup>
          <SetNote>{t("settings.signIn.hint")}</SetNote>
          {linkError ? <div className="page-section" role="alert" style={{ color: "var(--unread)" }}>{t(linkError as MessageKey)}</div> : null}
          <SaveError error={unlink.error} />
        </>
      )}
      <SessionsSection preview />
      <SetGroup>
        <SetLink to="/settings/export" icon="export" title={t("export.title")} />
        {me?.deleteAfter ? null : <SetLink to="/settings/delete" icon="delete" title={t("settings.delete")} />}
      </SetGroup>
      <div style={{ height: 24 }} />
      {confirm ? (
        <Dialog title={t("settings.signIn.unlinkTitle")} text={t("settings.signIn.unlinkText")} onClose={() => setConfirm(false)}>
          <Button disabled={unlink.isPending} onClick={() => unlink.mutate()}>{t("settings.signIn.unlink")}</Button>
          <Button variant="secondary" onClick={() => setConfirm(false)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
    </>
  );
}

/** Board EditProfile: avatar, banner, name, username (limited changes), bio, location, link; NSFW account mark. */
/** Board EditProfile: its own header (cancel, title, save), banner and avatar pickers over the pictures, switches. */
export function ProfileSettings() {
  const t = useT();
  const { me } = useSession();
  const q = useApi<ProfileView>(["profile", me?.username], `/accounts/u/${me?.username}`, !!me?.username);
  return (
    <QueryView query={q} skeleton={<EditProfileSkeleton />}>
      {(p) => (me ? <ProfileForm p={p} me={me} /> : null)}
    </QueryView>
  );
}

/** Board SkEdit: the form's header with save disabled, banner, avatar and five field placeholders */
function EditProfileSkeleton() {
  const t = useT();
  const navigate = useNavigate();
  return (
    <div role="status" aria-label={t("common.loading")}>
      <div className="edit-head">
        <button type="button" className="edit-head__cancel" onClick={() => goBack(navigate, "/settings")}>{t("common.cancel")}</button>
        <h1 className="edit-head__title">{t("profile.edit")}</h1>
        <Button size="sm" disabled>{t("common.save")}</Button>
      </div>
      <div aria-hidden>
        <div className="edit-profile__banner" />
        <div className="edit-skel__avatar"><span><Skeleton circle height={92} /></span></div>
        {["30%", "25%", "80%", "20%", "35%"].map((w) => (
          <div key={w} className="edit-skel__field"><Skeleton width={56} height={10} /><Skeleton width={w} height={12} /></div>
        ))}
      </div>
    </div>
  );
}

function ProfileForm({ p, me }: { p: ProfileView; me: MeView }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const initial = { displayName: p.displayName, bio: p.bio, location: p.location ?? "", link: p.link ?? "", nsfwAccount: p.nsfw, isPrivate: p.isPrivate };
  const [form, setForm] = useState(initial);
  const [username, setUsername] = useState(p.username);
  const [avatar, setAvatar] = useState<{ key: string; url: string } | null>(null);
  const [banner, setBanner] = useState<{ key: string; url: string } | null>(null);
  const set = (k: keyof typeof form) => (v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));
  const linkValue = form.link.trim() && !/^https?:\/\//i.test(form.link.trim()) ? `https://${form.link.trim()}` : form.link.trim();
  const saved = useRef(false);
  const save = useMutation({
    mutationFn: async () => {
      if (username !== p.username) await api(`/accounts/${me.id}/username`, { method: "PUT", body: { username } });
      await api(`/accounts/${me.id}/profile`, {
        method: "PATCH",
        body: { displayName: form.displayName, bio: form.bio, location: form.location.trim() || null, link: linkValue || null, nsfwAccount: form.nsfwAccount, ...(form.isPrivate !== p.isPrivate ? { isPrivate: form.isPrivate } : {}), avatarKey: avatar?.key, bannerKey: banner?.key },
      });
    },
    onSuccess: async () => {
      saved.current = true;
      await qc.invalidateQueries({ queryKey: ["me"] });
      await qc.invalidateQueries({ queryKey: ["profile"] });
      void navigate(`/u/${username}`, { replace: true });
    },
  });
  const dirty = username !== p.username || !!avatar || !!banner || (Object.keys(initial) as Array<keyof typeof initial>).some((k) => form[k] !== initial[k]);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && !saved.current && currentLocation.pathname !== nextLocation.pathname);
  const locked = !!me.usernameChangeableAt;
  const bannerUrl = banner?.url ?? p.banner;
  const canSave = !save.isPending && !!form.displayName.trim() && (username === p.username || isValidUsername(username));
  return (
    <form id="profile-form" onSubmit={(e) => { e.preventDefault(); if (canSave) save.mutate(); }}>
      <div className="edit-head">
        <button type="button" className="edit-head__cancel" onClick={() => goBack(navigate, `/u/${p.username}`)}>{t("common.cancel")}</button>
        <h1 className="edit-head__title">{t("profile.edit")}</h1>
        <Button size="sm" type="submit" disabled={!canSave}>{t(save.isPending ? "common.saving" : "common.save")}</Button>
      </div>
      <fieldset className="edit-profile" disabled={save.isPending}>
        <div className="edit-profile__banner" style={{ backgroundImage: bannerUrl ? `url("${bannerUrl}")` : undefined }}>
          <ImagePicker overlay label={t("profile.changeBanner")} onPicked={(key, url) => setBanner({ key, url })} />
        </div>
        <div className="edit-profile__avatar-row">
          <div className="edit-profile__avatar">
            <Avatar src={avatar?.url ?? p.avatar} size={84} alt={p.displayName} />
            <ImagePicker overlay label={t("profile.changeAvatar")} onPicked={(key, url) => setAvatar({ key, url })} />
          </div>
        </div>
        <div className="edit-profile__field"><TextField label={t("profile.displayName")} hint={`${form.displayName.length} / 50`} value={form.displayName} onChange={set("displayName")} /></div>
        <div className="edit-profile__field">
          {locked ? (
            <MenuRow description={t("profile.usernameLocked", { date: shortDate(Date.parse(me.usernameChangeableAt!)) })}>@{p.username}</MenuRow>
          ) : (
            <>
              <UsernameField value={username} onChange={setUsername} taken={save.error instanceof ApiError && save.error.code === "conflict"} />
              <p className="muted" style={{ margin: "4px 0 0", fontSize: 13 }}>{t(username !== p.username ? "profile.usernameChangeHint" : "profile.usernameEvery", { n: me.usernameChangeDays })}</p>
            </>
          )}
        </div>
        <div className="edit-profile__field"><TextField label={t("character.bio")} hint={`${form.bio.length} / 300`} value={form.bio} onChange={set("bio")} multiline /></div>
        <div className="edit-profile__field"><TextField label={t("profile.location")} placeholder={t("profile.unset")} value={form.location} onChange={set("location")} /></div>
        <div className="edit-profile__field"><TextField label={t("profile.link")} type="url" placeholder={t("profile.unset")} value={form.link} onChange={set("link")} /></div>
        {me.birthday ? (
          <div className="edit-profile__field"><MenuRow description={t("profile.birthdayPrivate")}>{`${t("profile.birthday")} \u00b7 ${new Intl.DateTimeFormat(document.documentElement.lang || undefined, { dateStyle: "long", timeZone: "UTC" }).format(Date.parse(me.birthday))}`}</MenuRow></div>
        ) : null}
        <div className="edit-profile__field"><SaveError error={save.error instanceof ApiError && save.error.code === "conflict" ? null : save.error} /></div>
        <div className="edit-profile__sep" />
        <div className="toggle-row">
          <span className="toggle-row__icon"><Icon name="lock" size={18} /></span>
          <div className="grow">
            <div className="toggle-row__title">{t("settings.private")}</div>
            <div className="toggle-row__text">{t("settings.privateHint")}</div>
          </div>
          <Switch checked={form.isPrivate} onChange={set("isPrivate")} label={t("settings.private")} />
        </div>
        <div className="toggle-row">
          <span className="toggle-row__icon"><Icon name="eye-off" size={18} /></span>
          <div className="grow">
            <div className="toggle-row__title">{t("settings.nsfwAccount")}</div>
            <div className="toggle-row__text">{t("settings.nsfwAccountHint")}</div>
          </div>
          <Switch checked={form.nsfwAccount} onChange={set("nsfwAccount")} label={t("settings.nsfwAccount")} />
        </div>
        <div style={{ height: 24 }} />
      </fieldset>
      {blocker.state === "blocked" ? (
        <Dialog title={t("profile.leaveTitle")} text={t("profile.leaveText")} onClose={() => blocker.reset()}>
          <Button onClick={() => blocker.reset()}>{t("profile.leaveStay")}</Button>
          <Button variant="secondary" onClick={() => blocker.proceed()}>{t("profile.leaveDiscard")}</Button>
        </Dialog>
      ) : null}
    </form>
  );
}

/** Board SetContent: how NSFW shows (adults only), the NSFW account mark, hidden content kinds, muted words, interests. */
export function ContentSettings() {
  const t = useT();
  const qc = useQueryClient();
  const { me } = useSession();
  const q = useApi<ContentPrefs>(["content-prefs"], "/me/content-prefs");
  const [word, setWord] = useState("");
  const save = useMutation({
    mutationFn: (patch: Partial<Pick<ContentPrefs, "nsfwDisplay" | "mutedWords" | "hiddenKinds" | "preferHumans" | "notInterestedTopics">>) => api<ContentPrefs>("/me/content-prefs", { method: "PUT", body: patch }),
    onSuccess: (next) => {
      qc.setQueryData(["content-prefs"], next);
      void qc.invalidateQueries({ queryKey: ["me"] });
      // Lists already loaded were filtered with the old settings.
      void qc.invalidateQueries({ queryKey: ["feed"] });
    },
  });
  const mark = useMutation({
    mutationFn: (nsfwAccount: boolean) => api(`/accounts/${me?.id}/profile`, { method: "PATCH", body: { nsfwAccount } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }),
  });
  const nsfwAccount = mark.isPending ? mark.variables : !!me?.nsfwAccount;
  return (
    <>
      <PageHeader back title={t("settings.content")} />
      <QueryView query={q} skeleton={<ListSkeleton rows={5} lines={2} avatar={0} />}>
        {(c) => (
          <>
            <SetCaption>{t("settings.nsfw")}</SetCaption>
            {c.nsfwAllowed ? (
              <SetGroup label={t("settings.nsfw")}>
                {NSFW_DISPLAYS.map((d) => (
                  <SetRadio key={d} checked={c.nsfwDisplay === d} disabled={save.isPending} onSelect={() => save.mutate({ nsfwDisplay: d })} title={t(`settings.nsfw.${d}`)} sub={t(`settings.nsfw.${d}.hint`)} />
                ))}
              </SetGroup>
            ) : (
              <SetNote>{t("settings.nsfw.underAge")}</SetNote>
            )}
            <SetGroup>
              <SetSwitch icon="eye-off" title={t("settings.nsfwAccount")} sub={t("settings.nsfwAccountHint")} checked={nsfwAccount} disabled={mark.isPending || !me} onChange={(v) => mark.mutate(v)} />
              {HIDDEN_KINDS.map((k) => (
                <SetSwitch
                  key={k}
                  icon={k === "ai" ? "character" : "video"}
                  title={t(`settings.hiddenKinds.${k}`)}
                  sub={t(`settings.hiddenKinds.${k}.hint`)}
                  checked={c.hiddenKinds.includes(k)}
                  disabled={save.isPending}
                  onChange={(on) => save.mutate({ hiddenKinds: on ? [...c.hiddenKinds, k] : c.hiddenKinds.filter((x) => x !== k) })}
                />
              ))}
              <SetSwitch icon="people" title={t("settings.preferHumans")} sub={t("settings.preferHumansHint")} checked={c.preferHumans} disabled={save.isPending} onChange={(v) => save.mutate({ preferHumans: v })} />
              <SetLink to="/settings/interests" icon="sparkle" title={t("onboarding.interests.title")} sub={t("settings.interestsHint")} />
            </SetGroup>
            <SetCaption>{t("settings.notInterestedTopics")}</SetCaption>
            <SetGroup>
              {c.notInterestedTopics.map((tag) => (
                <div key={tag} className="set-row set-row--plain">
                  <Link to={`/t/${encodeURIComponent(tag)}`} className="grow" dir="auto">#{tag}</Link>
                  <IconButton variant="plain" icon="close" label={t("settings.notInterestedTopics.remove", { tag })} disabled={save.isPending} onClick={() => save.mutate({ notInterestedTopics: c.notInterestedTopics.filter((x) => x !== tag) })} />
                </div>
              ))}
            </SetGroup>
            <div className="set-caption">{t(c.notInterestedTopics.length ? "settings.notInterestedTopics.hint" : "settings.notInterestedTopics.empty")}</div>
            <SetCaption>{t("settings.mutedWords")}</SetCaption>
            <SetGroup>
              <form
                className="set-row set-row--plain"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (word.trim()) save.mutate({ mutedWords: [...c.mutedWords, word.trim()] }, { onSuccess: () => setWord("") });
                }}
              >
                <input className="set-input" aria-label={t("settings.mutedWords.add")} placeholder={t("settings.mutedWords.add")} value={word} onChange={(e) => setWord(e.target.value)} />
                <Button size="sm" type="submit" disabled={!word.trim() || save.isPending || c.mutedWords.length >= MAX_MUTED_WORDS}>{t("character.topicAddButton")}</Button>
              </form>
              {c.mutedWords.map((w) => (
                <div key={w} className="set-row set-row--plain">
                  <span className="grow" dir="auto">{w}</span>
                  <IconButton variant="plain" icon="close" label={t("settings.mutedWords.remove", { word: w })} disabled={save.isPending} onClick={() => save.mutate({ mutedWords: c.mutedWords.filter((x) => x !== w) })} />
                </div>
              ))}
            </SetGroup>
            <div className="set-caption">{c.mutedWords.length ? t("settings.mutedWords.hint") : t("settings.mutedWords.empty")}</div>
            <SaveError error={save.error ?? mark.error} />
          </>
        )}
      </QueryView>
    </>
  );
}

const EXPORT_PART_ROWS: Array<{ part: ExportPart; icon: IconName; label: MessageKey }> = [
  { part: "content", icon: "images", label: "export.part.content" },
  { part: "messages", icon: "message", label: "export.part.messages" },
  { part: "characters", icon: "character", label: "export.part.characters" },
  { part: "money", icon: "points", label: "export.part.money" },
];

/** Boards DataExport and DataExportPending: the parts to include, then "packing" (cancellable) until it is done. */
export function DataExport() {
  const t = useT();
  const qc = useQueryClient();
  const q = useApi<{ current: DataExportView | null }>(["export"], "/me/export");
  const [parts, setParts] = useState<ExportPart[]>([...EXPORT_PARTS]);
  const start = useMutation({
    mutationFn: () => api<DataExportView>("/me/export", { method: "POST", body: { parts } }),
    onSuccess: (current) => qc.setQueryData(["export"], { current }),
  });
  const cancel = useMutation({
    mutationFn: () => api("/me/export", { method: "DELETE" }),
    onSuccess: () => qc.setQueryData(["export"], { current: null }),
  });
  const toggle = (part: ExportPart, on: boolean) => setParts((p) => (on ? [...p, part] : p.filter((x) => x !== part)));
  return (
    <div className="set-page">
      <PageHeader back title={t("export.title")} />
      <QueryView query={q} skeleton={<ListSkeleton rows={4} lines={1} avatar={0} />}>
        {({ current }) => {
          if (current) {
            const time = queueDay(current.createdAt, t).join(" ");
            return (
              <div className="set-center">
                <EmptyState icon="sending" title={t("export.pending.title")} text={current.email ? t("export.pending.email", { time, email: current.email }) : t("export.pending.text", { time })}>
                  <Button variant="secondary" disabled={cancel.isPending} onClick={() => cancel.mutate()}>{t("export.cancel")}</Button>
                </EmptyState>
                <SaveError error={cancel.error} />
              </div>
            );
          }
          return (
            <>
              <SetCaption>{t("export.includes")}</SetCaption>
              <SetGroup>
                {EXPORT_PART_ROWS.map((p) => <SetSwitch key={p.part} icon={p.icon} title={t(p.label)} checked={parts.includes(p.part)} onChange={(on) => toggle(p.part, on)} />)}
              </SetGroup>
              <SetNote>{t("export.note")}</SetNote>
              <SaveError error={start.error} />
              <div className="set-page__foot">
                <Button block disabled={start.isPending || !parts.length} onClick={() => start.mutate()}>{t("export.start")}</Button>
              </div>
            </>
          );
        }}
      </QueryView>
    </div>
  );
}

/** Board DeleteAccount: what deletion takes with it, confirmed by typing the username; the undo period follows. */
export function DeleteAccount() {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { me } = useSession();
  const chars = useApi<{ items: StudioCharacter[] }>(["me", "characters"], "/me/characters");
  const points = useApi<PointsBalance>(["points"], "/me/points");
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const [typed, setTyped] = useState("");
  const remove = useMutation({
    mutationFn: () => api("/me/account", { method: "DELETE" }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["me"] });
      navigate("/settings/account", { replace: true });
    },
  });
  const nChars = chars.data?.items.length ?? 0;
  const earnings = points.data?.earnings ?? 0;
  const ok = !!me?.username && typed.trim().replace(/^@/, "").toLowerCase() === me.username;
  return (
    <div className="set-page">
      <PageHeader back title={t("settings.delete")} />
      <h2 className="set-heading">{t("delete.title")}</h2>
      <SetGroup>
        <SetLink icon="images" title={t("delete.content")} />
        {nChars ? <SetLink icon="character" title={t("delete.characters", { n: nChars })} sub={t("delete.charactersHint")} /> : null}
        {earnings > 0 ? <SetLink icon="wallet" title={<>{t("delete.earningsLead")} <Points value={earnings} size={15} /></>} sub={t("delete.earningsHint")} /> : null}
        {me && me.tier > 0 ? <SetLink icon="member" title={t("delete.membership", { tier: t(`membership.tier${me.tier}` as MessageKey) })} /> : null}
        {cfg.data?.deleteUndoDays ? <SetLink icon="calendar" title={t("delete.undo", { n: cfg.data.deleteUndoDays })} sub={t("delete.undoHint")} /> : null}
      </SetGroup>
      <div style={{ padding: "12px 16px 0" }}>
        <TextField label={t("delete.confirmLabel")} placeholder={me?.username ? `@${me.username}` : ""} value={typed} onChange={setTyped} autoComplete="off" />
      </div>
      <SaveError error={remove.error} />
      <div className="set-page__foot">
        <Button block disabled={!ok || remove.isPending} onClick={() => remove.mutate()}>{t("settings.delete")}</Button>
        {earnings > 0 ? <Button block variant="secondary" onClick={() => navigate("/wallet")}>{t("delete.withdrawFirst")}</Button> : null}
      </div>
    </div>
  );
}
