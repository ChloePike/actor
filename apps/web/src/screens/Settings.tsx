import { LOCALES, type Locale, type MessageKey } from "@app/i18n";
import { useLocale, useT } from "@app/i18n/react";
import { Button, Chip, Dialog, Icon, MenuRow, SearchField, Switch, TextField, type IconName } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { api, setAccessToken } from "../lib/api.ts";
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
  { to: "/settings/display", icon: "settings", label: "settings.display" },
  { to: "/settings/language", icon: "language", label: "settings.language" },
  { to: "/settings/character-chats", icon: "character", label: "settings.characterChats", hint: "settings.characterChatsHint" },
  { to: "/settings/messaging", icon: "cash", label: "settings.messaging" },
  { to: "/wallet", icon: "wallet", label: "wallet.title" },
  { to: "/invite", icon: "invite", label: "invite.title" },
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

export function AccountSettings() {
  const t = useT();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <PageHeader back title={t("settings.account")} />
      <MenuRow onClick={() => navigate("/settings/sessions")} description={t("settings.sessionsHint")} trailing={<Icon name="back" size={18} className="flip" />}>
        <span className="row"><Icon name="phone" size={20} />{t("settings.sessions")}</span>
      </MenuRow>
      <MenuRow onClick={() => void api("/me/export", { method: "POST" })} description={t("settings.exportHint")}>
        <span className="row"><Icon name="export" size={20} />{t("settings.export")}</span>
      </MenuRow>
      <MenuRow onClick={() => setConfirm(true)}>
        <span className="row" style={{ color: "var(--unread)" }}><Icon name="delete" size={20} />{t("settings.delete")}</span>
      </MenuRow>
      {confirm ? (
        <Dialog title={t("settings.delete")} text={t("settings.deleteConfirm")} onClose={() => setConfirm(false)}>
          <Button onClick={() => void api("/me/account", { method: "DELETE" }).then(() => { setAccessToken(null); navigate("/login"); })}>{t("settings.delete")}</Button>
          <Button variant="secondary" onClick={() => setConfirm(false)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
    </>
  );
}

export function ProfileSettings() {
  const t = useT();
  const { me } = useSession();
  const qc = useQueryClient();
  const [displayName, setName] = useState(me?.displayName ?? "");
  const [bio, setBio] = useState("");
  const save = useMutation({
    mutationFn: () => api(`/accounts/${me?.id}/profile`, { method: "PATCH", body: { displayName, bio } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }),
  });
  return (
    <>
      <PageHeader back title={t("profile.edit")} />
      <div className="page-section stack">
        <TextField label={t("signup.displayName")} value={displayName} onChange={setName} />
        <TextField label={t("character.bio")} value={bio} onChange={setBio} multiline />
        <Button onClick={() => save.mutate()} disabled={save.isPending}>{t("common.save")}</Button>
      </div>
    </>
  );
}
