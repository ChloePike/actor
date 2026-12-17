import type { PublicConfig } from "@app/contracts";
import { TERMS_VERSION } from "@app/i18n/legal";
import { useLocale, useT } from "@app/i18n/react";
import { Avatar, Button, EmptyState, NameLine, TextField } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { api, ApiError, refresh } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { clearInvite, pendingInvite } from "../lib/invite.ts";
import { queryClient } from "../lib/query.ts";
import { signOut } from "../lib/session.tsx";
import { SignupTermsNotice } from "../components/Legal.tsx";
import { DateWheel, StepScreen } from "../components/Onboard.tsx";
import { isValidUsername } from "../components/UsernameField.tsx";

const DISPLAY_NAME_MAX = 50;

function ageOn(birthday: string, now: Date): number {
  const [y, m, d] = birthday.split("-").map(Number) as [number, number, number];
  let age = now.getFullYear() - y;
  if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) age--;
  return age;
}

/** Sign-up after the first sign-in: birthday (boards Birthday, BirthdayBlocked), then name and username (board PickUsername). */
export default function Signup() {
  const t = useT();
  const locale = useLocale();
  const navigate = useNavigate();
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const [step, setStep] = useState<"birthday" | "blocked" | "name">("birthday");
  const [form, setForm] = useState({ birthday: `${new Date().getFullYear() - 25}-01-01`, username: "", displayName: "", inviteCode: pendingInvite() });
  const submit = useMutation({
    mutationFn: () => api("/auth/signup", { method: "POST", body: { ...form, inviteCode: form.inviteCode.trim() || undefined, locale, termsVersion: TERMS_VERSION } }),
    onSuccess: async () => {
      clearInvite();
      await refresh();
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      navigate("/welcome/interests", { replace: true });
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === "age_restricted") setStep("blocked");
    },
  });
  const minAge = cfg.data?.minSignupAge ?? 13;
  const err = submit.error instanceof ApiError ? submit.error : null;

  if (step === "blocked") {
    return (
      <StepScreen onBack={() => setStep("birthday")} title="">
        <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center" }}>
          <EmptyState icon="lock" title={t("signup.blocked.title")} text={t("signup.blocked.text", { n: minAge })}>
            <Button variant="secondary" onClick={() => setStep("birthday")}>{t("common.back")}</Button>
          </EmptyState>
        </div>
      </StepScreen>
    );
  }
  if (step === "birthday") {
    const next = () => setStep(ageOn(form.birthday, new Date()) < minAge ? "blocked" : "name");
    return (
      <StepScreen step={1} onBack={() => void signOut().then(() => navigate("/login", { replace: true }))} title={t("signup.birthdayTitle")} text={t("signup.birthdayText", { n: minAge })} footer={<Button block disabled={cfg.isPending} onClick={next}>{t("onboarding.next")}</Button>}>
        <DateWheel value={form.birthday} onChange={(birthday) => setForm((f) => ({ ...f, birthday }))} />
      </StepScreen>
    );
  }
  const username = form.username;
  const usernameError = err?.code === "conflict" ? t("error.conflict") : username && !isValidUsername(username) ? t("username.invalid") : undefined;
  const ok = !submit.isPending && isValidUsername(username) && !!form.displayName.trim();
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (ok) submit.mutate();
  };
  const showInvite = !!pendingInvite() || cfg.data?.features.signupOpen === false || err?.code === "invite_required";
  return (
    <form onSubmit={onSubmit}>
      <StepScreen step={2} onBack={() => setStep("birthday")} title={t("signup.nameTitle")} text={t("signup.nameText")} footer={<Button type="submit" block disabled={!ok}>{t("onboarding.next")}</Button>}>
        <div className="signup-card">
          <div className="signup-card__banner" />
          <div className="signup-card__body">
            <span className="signup-card__avatar"><Avatar size={62} alt={t("signup.avatarPreview")} /></span>
            <NameLine name={form.displayName.trim() || t("signup.displayName")} size="lg" />
            <div className="signup-card__handle">@{username || "username"}</div>
          </div>
        </div>
        <div style={{ padding: "12px 16px 0" }}>
          <TextField label={t("signup.displayName")} hint={`${form.displayName.length} / ${DISPLAY_NAME_MAX}`} value={form.displayName} onChange={(v) => setForm((f) => ({ ...f, displayName: v.slice(0, DISPLAY_NAME_MAX) }))} />
        </div>
        <div style={{ padding: "12px 16px 0" }}>
          <TextField label={t("signup.username")} hint={usernameError ? undefined : t("username.rule")} value={username} autoComplete="username" error={usernameError} onChange={(v) => setForm((f) => ({ ...f, username: v.trim().toLowerCase().replace(/^@/, "") }))} />
        </div>
        {showInvite ? (
          <div style={{ padding: "12px 16px 0" }}>
            <TextField label={t("signup.inviteCode")} value={form.inviteCode} onChange={(v) => setForm((f) => ({ ...f, inviteCode: v }))} error={err?.code === "invite_required" ? t(err.messageKey) : undefined} />
          </div>
        ) : null}
        <div style={{ padding: "16px 16px 0" }}><SignupTermsNotice /></div>
        {err && !["conflict", "invite_required"].includes(err.code) ? <div role="alert" className="onb__error">{t(err.messageKey)}</div> : null}
      </StepScreen>
    </form>
  );
}
