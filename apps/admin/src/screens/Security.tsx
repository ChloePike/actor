import type { PasskeyOptions, RecoveryCodes, StaffSecurityView, TotpSetup } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Button, DataTable, Dialog, Sheet, Tag } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Confirm } from "../components/Confirm.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { ErrorLine, PanelSkeleton, QueryView } from "../components/States.tsx";
import { PasskeyEnrol, RecoveryCodesView, TotpEnrol } from "../components/TwoFactor.tsx";
import { adminApi } from "../lib/api.ts";
import { date } from "../lib/format.ts";

/** /security: the signed-in staff member's own second factors (authenticator app, passkeys, recovery codes) */
export default function Security() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["security"], queryFn: () => adminApi<StaffSecurityView>("/security") });
  const [codes, setCodes] = useState<string[] | null>(null);
  const [totp, setTotp] = useState<TotpSetup | null>(null);
  const [addingPasskey, setAddingPasskey] = useState(false);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const [renewing, setRenewing] = useState(false);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["security"] });
  const added = (r: RecoveryCodes) => {
    setTotp(null);
    setAddingPasskey(false);
    if (r.recoveryCodes) setCodes(r.recoveryCodes);
    refresh();
  };
  const startTotp = useMutation({ mutationFn: () => adminApi<TotpSetup>("/security/totp", { method: "POST" }), onSuccess: setTotp });
  const confirmTotp = useMutation({ mutationFn: (code: string) => adminApi<RecoveryCodes>("/security/totp/confirm", { method: "POST", body: { code } }), onSuccess: added });
  const addPasskey = useMutation({ mutationFn: (input: object) => adminApi<RecoveryCodes>("/security/passkeys", { method: "POST", body: input }), onSuccess: added });
  const remove = useMutation({ mutationFn: (id: string) => adminApi(`/security/factors/${id}`, { method: "DELETE" }), onSuccess: () => { setRemoving(null); refresh(); } });
  const renew = useMutation({ mutationFn: () => adminApi<RecoveryCodes>("/security/recovery-codes", { method: "POST" }), onSuccess: (r) => { setRenewing(false); setCodes(r.recoveryCodes); refresh(); } });
  const used = (at: number | null) => (at ? date(at, locale) : "—");

  return (
    <>
      <PageHeader />
      <QueryView query={q} skeleton={<PanelSkeleton />}>
        {(s) => (
          <>
            {s.required ? <p className="adm-note">{t("admin.security.required")}</p> : null}
            <section className="adm-section">
              <h2>{t("admin.2fa.method.totp")}</h2>
              <p className="adm-hint">{t("admin.security.totpText")}</p>
              {s.totp ? (
                <div className="row">
                  <Tag>{t("admin.staff.2faOn")}</Tag>
                  <span className="muted grow">{t("admin.security.lastUsed", { when: used(s.totp.lastUsedAt) })}</span>
                  <Button size="sm" variant="secondary" onClick={() => { remove.reset(); setRemoving({ id: s.totp!.id, name: t("admin.2fa.method.totp") }); }}>{t("admin.security.remove")}</Button>
                </div>
              ) : (
                <>
                  <ErrorLine error={startTotp.error} />
                  <Button size="sm" disabled={startTotp.isPending} onClick={() => { confirmTotp.reset(); startTotp.mutate(); }}>{t("admin.2fa.totpStart")}</Button>
                </>
              )}
            </section>
            <section className="adm-section">
              <h2>{t("admin.security.passkeys")}</h2>
              <p className="adm-hint">{t("admin.2fa.passkeyText")}</p>
              {s.passkeys.length ? (
                <DataTable
                  rows={s.passkeys}
                  rowKey={(p) => p.id}
                  columns={[
                    { key: "name", header: t("admin.2fa.passkeyName"), render: (p) => <span className="adm-strong">{p.name}</span> },
                    { key: "created", header: t("admin.col.created"), render: (p) => date(p.createdAt, locale) },
                    { key: "used", header: t("admin.security.lastUsedCol"), align: "end", render: (p) => used(p.lastUsedAt) },
                    { key: "actions", header: t("admin.col.actions"), render: (p) => <Button size="sm" variant="secondary" onClick={() => { remove.reset(); setRemoving(p); }}>{t("admin.security.remove")}</Button> },
                  ]}
                />
              ) : null}
              <div style={{ marginTop: 12 }}>
                <Button size="sm" variant={s.passkeys.length ? "secondary" : "primary"} onClick={() => { addPasskey.reset(); setAddingPasskey(true); }}>{t("admin.2fa.passkeyAdd")}</Button>
              </div>
            </section>
            <section className="adm-section">
              <h2>{t("admin.security.codes")}</h2>
              <p className="adm-hint">{s.totp || s.passkeys.length ? t("admin.security.codesLeft", { n: s.recoveryCodesLeft }) : t("admin.security.codesNone")}</p>
              {s.totp || s.passkeys.length ? <Button size="sm" variant="secondary" onClick={() => { renew.reset(); setRenewing(true); }}>{t("admin.security.renew")}</Button> : null}
            </section>
          </>
        )}
      </QueryView>
      {totp ? (
        <Sheet title={t("admin.2fa.method.totp")} onClose={() => setTotp(null)}>
          <div className="adm-form">
            <TotpEnrol setup={totp} pending={confirmTotp.isPending} error={confirmTotp.error} onConfirm={(code) => confirmTotp.mutate(code)} />
          </div>
        </Sheet>
      ) : null}
      {addingPasskey ? (
        <Sheet title={t("admin.2fa.passkeyAdd")} onClose={() => setAddingPasskey(false)}>
          <div className="adm-form">
            <PasskeyEnrol options={() => adminApi<PasskeyOptions>("/security/passkeys/options", { method: "POST" })} pending={addPasskey.isPending} error={addPasskey.error} onDone={(input) => addPasskey.mutate(input)} />
          </div>
        </Sheet>
      ) : null}
      {removing ? (
        <Confirm
          title={t("admin.security.removeTitle", { name: removing.name })}
          text={t("admin.security.removeText")}
          confirmLabel={t("admin.security.remove")}
          pending={remove.isPending}
          error={remove.error}
          onConfirm={() => remove.mutate(removing.id)}
          onClose={() => setRemoving(null)}
        />
      ) : null}
      {renewing ? (
        <Confirm title={t("admin.security.renew")} text={t("admin.security.renewText")} confirmLabel={t("admin.security.renew")} pending={renew.isPending} error={renew.error} onConfirm={() => renew.mutate()} onClose={() => setRenewing(false)} />
      ) : null}
      {codes ? (
        <Dialog title={t("admin.2fa.codesTitle")} onClose={() => setCodes(null)}>
          <RecoveryCodesView codes={codes} />
          <Button block onClick={() => setCodes(null)}>{t("admin.2fa.codesSaved")}</Button>
        </Dialog>
      ) : null}
    </>
  );
}
