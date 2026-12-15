import { useT } from "@app/i18n/react";
import { Button, Switch, TextField } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { isValidUsername, UsernameField } from "../components/UsernameField.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

export default function NewCharacter() {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [form, setForm] = useState({ username: "", displayName: "", bio: "", persona: "", greeting: "", nsfw: false });
  const set = (k: keyof typeof form) => (v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));
  const create = useMutation({
    mutationFn: () => api<{ id: string }>("/characters", { method: "POST", body: form }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["me", "characters"] });
      navigate("/studio");
    },
  });
  const err = create.error instanceof ApiError ? create.error : null;
  return (
    <>
      <PageHeader back title={t("studio.newCharacter")} />
      <form className="page-section stack" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
        <TextField label={t("signup.displayName")} value={form.displayName} onChange={set("displayName")} />
        <UsernameField value={form.username} onChange={(v) => setForm((f) => ({ ...f, username: v }))} taken={err?.code === "conflict"} />
        <TextField label={t("character.bio")} value={form.bio} onChange={set("bio")} multiline />
        <TextField label={t("character.persona")} hint={t("character.personaHint")} value={form.persona} onChange={set("persona")} multiline />
        <TextField label={t("character.greeting")} value={form.greeting} onChange={set("greeting")} multiline />
        <label className="row muted"><Switch checked={form.nsfw} onChange={set("nsfw")} label={t("compose.nsfw")} />{t("character.nsfw")}</label>
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("character.reviewNote")}</p>
        {err && err.code !== "conflict" ? <div role="alert" style={{ color: "var(--unread)" }}>{t(err.messageKey)}</div> : null}
        <Button type="submit" disabled={create.isPending || !isValidUsername(form.username) || !form.displayName || !form.persona}>{t("common.save")}</Button>
      </form>
    </>
  );
}
