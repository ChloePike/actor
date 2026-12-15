import { useLocale, useT } from "@app/i18n/react";
import { Button, TextField } from "@app/ui";
import { TERMS_VERSION } from "@app/i18n/legal";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { api, ApiError, refresh } from "../lib/api.ts";
import { clearInvite, pendingInvite } from "../lib/invite.ts";
import { queryClient } from "../lib/query.ts";
import { isValidUsername, UsernameField } from "../components/UsernameField.tsx";
import { SignupTermsNotice } from "../components/Legal.tsx";

/**
 * Finish sign-up: birthday (age verification), username, display name, and agreement to the terms shown above the
 * button; then the interests and follows steps.
 */
export default function Signup() {
  const t = useT();
  const locale = useLocale();
  const navigate = useNavigate();
  const [form, setForm] = useState({ birthday: "", username: "", displayName: "", inviteCode: pendingInvite() });
  const submit = useMutation({
    mutationFn: () => api("/auth/signup", { method: "POST", body: { ...form, inviteCode: form.inviteCode.trim() || undefined, locale, termsVersion: TERMS_VERSION } }),
    onSuccess: async () => {
      clearInvite();
      await refresh();
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      navigate("/welcome/interests", { replace: true });
    },
  });
  const err = submit.error instanceof ApiError ? submit.error : null;
  return (
    <div className="center-page">
      <form className="stack" style={{ width: "100%", maxWidth: 360, gap: 16 }} onSubmit={(e) => { e.preventDefault(); submit.mutate(); }}>
        <h1 style={{ margin: 0, fontSize: 28 }}>{t("signup.title")}</h1>
        <TextField label={t("signup.birthday")} hint={t("signup.birthdayHint")} type="date" value={form.birthday} onChange={(v) => setForm((f) => ({ ...f, birthday: v }))} error={err?.code === "age_restricted" ? t("error.age_restricted") : undefined} />
        <TextField label={t("signup.displayName")} value={form.displayName} onChange={(v) => setForm((f) => ({ ...f, displayName: v }))} />
        <UsernameField value={form.username} onChange={(v) => setForm((f) => ({ ...f, username: v }))} taken={err?.code === "conflict"} />
        <TextField label={t("signup.inviteCode")} value={form.inviteCode} onChange={(v) => setForm((f) => ({ ...f, inviteCode: v }))} />
        <SignupTermsNotice />
        <Button type="submit" block disabled={submit.isPending || !form.birthday || !isValidUsername(form.username) || !form.displayName}>{t("signup.submit")}</Button>
      </form>
    </div>
  );
}
