import { BUILTIN_TEMPLATES, type CharacterStyle, type CharacterTemplate } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, Switch, TextField } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { isValidUsername, UsernameField } from "../components/UsernameField.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

interface Filled {
  displayName?: string;
  persona: string;
  greeting: string;
  style: CharacterStyle[];
  topics: string[];
}

export default function NewCharacter() {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const templates = useApi<{ items: CharacterTemplate[] }>(["characters", "templates"], "/characters/templates");
  const [form, setForm] = useState({ username: "", displayName: "", bio: "", persona: "", greeting: "", nsfw: false });
  const [extra, setExtra] = useState<{ style: CharacterStyle[]; topics: string[] }>({ style: [], topics: [] });
  const [picked, setPicked] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));
  const fill = (key: string, x: Filled) => {
    setPicked(key);
    setForm((f) => ({ ...f, persona: x.persona, greeting: x.greeting, displayName: x.displayName ?? f.displayName }));
    setExtra({ style: x.style, topics: x.topics });
  };
  const create = useMutation({
    mutationFn: () => api<{ id: string }>("/characters", { method: "POST", body: { ...form, ...extra } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["me", "characters"] });
      void qc.invalidateQueries({ queryKey: ["me", "character-slots"] });
      navigate("/studio");
    },
  });
  const err = create.error instanceof ApiError ? create.error : null;
  return (
    <>
      <PageHeader back title={t("studio.newCharacter")} />
      <div className="page-section stack" style={{ gap: 8 }}>
        <span>{t("character.templates")}</span>
        <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
          {BUILTIN_TEMPLATES.map((b) => (
            <Chip
              key={b.key}
              selected={picked === b.key}
              onClick={() =>
                fill(b.key, {
                  displayName: t(`character.template.${b.key}.name`),
                  persona: t(`character.template.${b.key}.persona`),
                  greeting: t(`character.template.${b.key}.greeting`),
                  style: [...b.style],
                  topics: t(`character.template.${b.key}.topics`).split(",").map((x) => x.trim()).filter(Boolean),
                })
              }
            >
              {t(`character.template.${b.key}.name`)}
            </Chip>
          ))}
          {templates.data?.items.map((x) => (
            <Chip key={x.account.id} selected={picked === x.account.id} onClick={() => fill(x.account.id, x)}>
              {t("character.templateFrom", { name: x.account.displayName })}
            </Chip>
          ))}
        </div>
      </div>
      <form className="page-section stack" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
        <TextField label={t("signup.displayName")} value={form.displayName} onChange={set("displayName")} />
        <UsernameField value={form.username} onChange={(v) => setForm((f) => ({ ...f, username: v }))} taken={err?.code === "conflict"} />
        <TextField label={t("character.bio")} value={form.bio} onChange={set("bio")} multiline />
        <TextField label={t("character.persona")} hint={t("character.personaHint")} value={form.persona} onChange={set("persona")} multiline />
        <TextField label={t("character.greeting")} value={form.greeting} onChange={set("greeting")} multiline />
        <label className="row muted"><Switch checked={form.nsfw} onChange={set("nsfw")} label={t("compose.nsfw")} />{t("character.nsfw")}</label>
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("character.reviewNote")}</p>
        {err && err.code !== "conflict" ? <div role="alert" style={{ color: "var(--unread)" }}>{t(err.messageKey)}</div> : null}
        {err?.code === "character_slots_full" ? <Button variant="secondary" onClick={() => navigate("/studio/slots")}>{t("slots.title")}</Button> : null}
        <Button type="submit" disabled={create.isPending || !isValidUsername(form.username) || !form.displayName || !form.persona}>{t("common.save")}</Button>
      </form>
    </>
  );
}
