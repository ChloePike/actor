import type { OidcClientSecret, OidcClientView } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Button, DataTable, Tag } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Confirm } from "../components/Confirm.tsx";
import { OidcClientForm } from "../components/OidcClientForm.tsx";
import { SecretDialog } from "../components/SecretDialog.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, QueryView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { date } from "../lib/format.ts";

/** Partner studios that sign creators in through our OIDC provider and deliver drama episodes. */
export default function OidcClients() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["oidc-clients"], queryFn: () => adminApi<{ items: OidcClientView[] }>("/oidc-clients") });
  const [creating, setCreating] = useState(false);
  const [rotating, setRotating] = useState<OidcClientView | null>(null);
  const [secret, setSecret] = useState<OidcClientSecret | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["oidc-clients"] });
  const rotate = useMutation({
    mutationFn: (id: string) => adminApi<OidcClientSecret>(`/oidc-clients/${id}/rotate-secret`, { method: "POST" }),
    onSuccess: (s) => {
      setRotating(null);
      setSecret(s);
    },
  });
  const disable = useMutation({ mutationFn: (v: { id: string; disabled: boolean }) => adminApi(`/oidc-clients/${v.id}/disabled`, { method: "PUT", body: { disabled: v.disabled } }), onSuccess: refresh });

  return (
    <>
      <PageHeader title="admin.nav.oidc">
        <Button size="sm" onClick={() => setCreating(true)}>{t("admin.oidc.new")}</Button>
      </PageHeader>
      <ErrorLine error={disable.error} />
      <QueryView query={q} skeleton={<TableSkeleton rows={3} />} isEmpty={(d) => !d.items.length} empty={<Empty icon="lock" title="admin.oidc.empty" text="admin.oidc.emptyText" />}>
        {(d) => (
          <div className="adm-table-pad">
            <DataTable
              rows={d.items}
              rowKey={(c) => c.clientId}
              columns={[
                { key: "name", header: t("admin.oidc.name"), render: (c) => <span className="adm-strong">{c.name}</span> },
                { key: "id", header: t("admin.oidc.clientId"), render: (c) => <span className="adm-mono">{c.clientId}</span> },
                { key: "uris", header: t("admin.oidc.redirectUris"), render: (c) => <span className="adm-mono">{c.redirectUris.join(" ")}</span> },
                { key: "scopes", header: t("admin.oidc.scopes"), render: (c) => c.scopes.join(" ") },
                { key: "type", header: t("admin.col.kind"), render: (c) => t(c.confidential ? "admin.oidc.typeConfidential" : "admin.oidc.typePublic") },
                { key: "status", header: t("admin.col.status"), render: (c) => <Tag strong={!!c.disabledAt}>{t(c.disabledAt ? "admin.oidc.disabled" : "admin.oidc.active")}</Tag> },
                { key: "created", header: t("admin.col.created"), render: (c) => date(c.createdAt, locale) },
                {
                  key: "actions",
                  header: "",
                  align: "end",
                  render: (c) => (
                    <span className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                      {c.confidential ? <Button size="sm" variant="secondary" onClick={() => { rotate.reset(); setRotating(c); }}>{t("admin.oidc.rotate")}</Button> : null}
                      <Button size="sm" variant="secondary" disabled={disable.isPending} onClick={() => disable.mutate({ id: c.clientId, disabled: !c.disabledAt })}>
                        {t(c.disabledAt ? "admin.oidc.enable" : "admin.oidc.disable")}
                      </Button>
                    </span>
                  ),
                },
              ]}
            />
          </div>
        )}
      </QueryView>
      {creating ? (
        <OidcClientForm
          onClose={() => setCreating(false)}
          onCreated={(s) => {
            setCreating(false);
            setSecret(s);
            refresh();
          }}
        />
      ) : null}
      {rotating ? (
        <Confirm
          title={t("admin.oidc.rotateTitle", { name: rotating.name })}
          text={t("admin.oidc.rotateText")}
          confirmLabel={t("admin.oidc.rotate")}
          pending={rotate.isPending}
          error={rotate.error}
          onConfirm={() => rotate.mutate(rotating.clientId)}
          onClose={() => setRotating(null)}
        />
      ) : null}
      {secret ? <SecretDialog secret={secret} onClose={() => setSecret(null)} /> : null}
    </>
  );
}
