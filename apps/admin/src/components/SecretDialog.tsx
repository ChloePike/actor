import type { OidcClientSecret } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Dialog } from "@app/ui";

/** Shows a client secret once; only its hash is stored, so it cannot be shown again. */
export function SecretDialog({ secret, onClose }: { secret: OidcClientSecret; onClose: () => void }) {
  const t = useT();
  return (
    <Dialog title={t("admin.oidc.secretTitle")} text={secret.clientSecret ? t("admin.oidc.secretText") : undefined} onClose={onClose}>
      <dl className="adm-facts" style={{ gridTemplateColumns: "1fr" }}>
        <dt>{t("admin.oidc.clientId")}</dt>
        <dd className="adm-mono">{secret.clientId}</dd>
        {secret.clientSecret ? (
          <>
            <dt>{t("admin.oidc.clientSecret")}</dt>
            <dd className="adm-mono">{secret.clientSecret}</dd>
          </>
        ) : null}
      </dl>
      {secret.clientSecret ? <Button block variant="secondary" onClick={() => void navigator.clipboard.writeText(secret.clientSecret!)}>{t("admin.oidc.copy")}</Button> : null}
      <Button block onClick={onClose}>{t("common.close")}</Button>
    </Dialog>
  );
}
