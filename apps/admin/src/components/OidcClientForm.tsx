import { OIDC_SCOPES, type OidcClientSecret, type OidcScope } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, Sheet, Switch, TextField } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { adminApi } from "../lib/api.ts";
import { ErrorLine } from "./States.tsx";

/** Register a partner studio. The default scopes are what drama delivery needs. */
export function OidcClientForm({ onCreated, onClose }: { onCreated: (s: OidcClientSecret) => void; onClose: () => void }) {
  const t = useT();
  const [name, setName] = useState("");
  const [uris, setUris] = useState("");
  const [scopes, setScopes] = useState<Set<OidcScope>>(new Set(["openid", "profile", "drama:read", "drama:write"]));
  const [confidential, setConfidential] = useState(true);
  const [firstParty, setFirstParty] = useState(false);
  const redirectUris = uris.split(/\s+/).filter(Boolean);
  const create = useMutation({
    mutationFn: () => adminApi<OidcClientSecret>("/oidc-clients", { method: "POST", body: { name: name.trim(), redirectUris, scopes: [...scopes], confidential, firstParty } }),
    onSuccess: onCreated,
  });
  const toggle = (s: OidcScope) => setScopes((prev) => {
    const next = new Set(prev);
    next.has(s) ? next.delete(s) : next.add(s);
    return next;
  });
  return (
    <Sheet title={t("admin.oidc.new")} onClose={onClose}>
      <div className="adm-form">
        <TextField label={t("admin.oidc.name")} value={name} onChange={setName} />
        <TextField label={t("admin.oidc.redirectUris")} hint={t("admin.oidc.redirectHint")} value={uris} onChange={setUris} multiline />
        <div className="stack" style={{ gap: 8 }}>
          <span className="adm-strong" style={{ fontSize: 13 }}>{t("admin.oidc.scopes")}</span>
          <div className="row" style={{ gap: 6 }}>
            {OIDC_SCOPES.map((s) => (
              <Chip key={s} selected={scopes.has(s)} disabled={s === "openid"} onClick={() => toggle(s)}>{s}</Chip>
            ))}
          </div>
        </div>
        <div className="adm-check">
          <span>{t("admin.oidc.confidential")}</span>
          <Switch label={t("admin.oidc.confidential")} checked={confidential} onChange={setConfidential} />
        </div>
        <div className="adm-check">
          <span>{t("admin.oidc.firstParty")}</span>
          <Switch label={t("admin.oidc.firstParty")} checked={firstParty} onChange={setFirstParty} />
        </div>
        <ErrorLine error={create.error} />
        <Button block disabled={!name.trim() || !redirectUris.length || create.isPending} onClick={() => create.mutate()}>{t("admin.oidc.create")}</Button>
      </div>
    </Sheet>
  );
}
