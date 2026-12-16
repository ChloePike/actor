import type { OidcClientSecret } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Modal, useToast } from "../ui/index.ts";

/** Shows a client secret once; only its hash is stored, so it cannot be shown again. */
export function SecretDialog({ secret, onClose }: { secret: OidcClientSecret; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const copy = () => void navigator.clipboard.writeText(secret.clientSecret!).then(() => toast(t("admin.copied")));
  return (
    <Modal
      alert
      title={t("admin.oidc.secretTitle")}
      text={secret.clientSecret ? t("admin.oidc.secretText") : undefined}
      onClose={onClose}
      footer={
        <>
          {secret.clientSecret ? <Button variant="secondary" icon="copy-id" onClick={copy}>{t("admin.oidc.copy")}</Button> : null}
          <Button onClick={onClose}>{t("common.close")}</Button>
        </>
      }
    >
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
    </Modal>
  );
}
