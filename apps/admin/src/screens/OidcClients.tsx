import type { OidcClientSecret, OidcClientView } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Confirm } from "../components/Confirm.tsx";
import { OidcClientForm } from "../components/OidcClientForm.tsx";
import { SecretDialog } from "../components/SecretDialog.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, QueryView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { date } from "../lib/format.ts";
import { Badge, Button, Table, IconButton, RowActions } from "../ui/index.ts";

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
      <PageHeader>
        <Button size="sm" variant="secondary" icon="add" onClick={() => setCreating(true)}>{t("admin.oidc.new")}</Button>
      </PageHeader>
      <ErrorLine error={disable.error} />
      <QueryView query={q} skeleton={<TableSkeleton rows={3} />} isEmpty={(d) => !d.items.length} empty={<Empty icon="reserved" title="admin.oidc.empty" text="admin.oidc.emptyText" />}>
        {(d) => (
          <div className="adm-table-pad">
            <Table
              rows={d.items}
              rowKey={(c) => c.clientId}
              columns={[
                { key: "name", header: t("admin.oidc.name"), render: (c) => <span className="adm-strong">{c.name}</span> },
                { key: "id", header: t("admin.oidc.clientId"), render: (c) => <span className="adm-mono">{c.clientId}</span> },
                { key: "uris", header: t("admin.oidc.redirectUris"), render: (c) => <span className="adm-mono">{c.redirectUris.join(" ")}</span> },
                { key: "scopes", header: t("admin.oidc.scopes"), render: (c) => c.scopes.join(" ") },
                { key: "type", header: t("admin.col.kind"), render: (c) => t(c.confidential ? "admin.oidc.typeConfidential" : "admin.oidc.typePublic") },
                { key: "status", header: t("admin.col.status"), render: (c) => <Badge tone={!!c.disabledAt ? "warning" : "neutral"}>{t(c.disabledAt ? "admin.oidc.disabled" : "admin.oidc.active")}</Badge> },
                { key: "created", header: t("admin.col.created"), render: (c) => date(c.createdAt, locale) },
                {
                  key: "actions",
                  header: t("admin.col.actions"),
                  render: (c) => (
                    <RowActions>
                      {c.confidential ? <IconButton icon="key" label={t("admin.oidc.rotate")} size="sm" onClick={() => { rotate.reset(); setRotating(c); }} /> : null}
                      <IconButton icon="play" label={t(c.disabledAt ? "admin.oidc.enable" : "admin.oidc.disable")} size="sm" disabled={disable.isPending} onClick={() => disable.mutate({ id: c.clientId, disabled: !c.disabledAt })} />
                    </RowActions>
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
