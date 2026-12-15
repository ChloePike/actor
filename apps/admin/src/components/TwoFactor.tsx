import type { AdminEnrolled, AdminTokenResponse, AdminTwoFactorChallenge, PasskeyOptions, TotpSetup, TwoFactorMethod } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, TextField } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import qrcode from "qrcode-generator";
import { useState } from "react";
import { adminApi } from "../lib/api.ts";
import { createPasskey, getPasskey, passkeysSupported } from "../lib/passkey.ts";
import { ErrorLine } from "./States.tsx";

/** A cancelled or timed-out browser passkey dialog is reported as its own message, not a server error */
const PASSKEY_ERRORS = { two_factor_invalid: "admin.2fa.invalid" } as const;
const passkeyError = (e: unknown) => (e instanceof DOMException ? ("admin.2fa.passkeyCancelled" as const) : null);

/** The otpauth:// URI as a QR code, drawn as SVG from the module grid */
export function TotpQr({ uri }: { uri: string }) {
  const t = useT();
  const qr = qrcode(0, "M");
  qr.addData(uri);
  qr.make();
  const n = qr.getModuleCount();
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
  return (
    <svg className="adm-qr" role="img" aria-label={t("admin.2fa.qr")} viewBox={`0 0 ${n + 8} ${n + 8}`} shapeRendering="crispEdges">
      <rect width="100%" height="100%" fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

/** Ten recovery codes, shown once: the server keeps only their hashes */
export function RecoveryCodesView({ codes }: { codes: string[] }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <div className="stack">
      <p className="adm-hint">{t("admin.2fa.codesText")}</p>
      <ol className="adm-codes adm-mono">{codes.map((c) => <li key={c}>{c}</li>)}</ol>
      <Button variant="secondary" onClick={() => void navigator.clipboard.writeText(codes.join("\n")).then(() => setCopied(true))}>
        {t(copied ? "admin.2fa.copied" : "admin.2fa.copyCodes")}
      </Button>
    </div>
  );
}

/** Scan the QR code (or type the key), then confirm with a code from the app */
export function TotpEnrol({ setup, pending, error, onConfirm }: { setup: TotpSetup; pending: boolean; error: unknown; onConfirm: (code: string) => void }) {
  const t = useT();
  const [code, setCode] = useState("");
  return (
    <div className="stack">
      <p className="adm-hint">{t("admin.2fa.totpScan")}</p>
      <TotpQr uri={setup.uri} />
      <div className="muted">{t("admin.2fa.totpKey")}</div>
      <div className="adm-mono">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</div>
      <TextField label={t("admin.2fa.code")} inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(v) => setCode(v.replace(/\D/g, "").slice(0, 6))} />
      <ErrorLine error={error} overrides={PASSKEY_ERRORS} />
      <Button block disabled={code.length !== 6 || pending} onClick={() => onConfirm(code)}>{t("admin.2fa.confirm")}</Button>
    </div>
  );
}

/** Name the passkey, then let the browser create it */
export function PasskeyEnrol({ options, pending, error, onDone }: { options: () => Promise<PasskeyOptions>; pending: boolean; error: unknown; onDone: (input: { challengeId: string; name: string; credential: { clientDataJSON: string; attestationObject: string } }) => void }) {
  const t = useT();
  const [name, setName] = useState("");
  const [failed, setFailed] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setFailed(null);
    setBusy(true);
    try {
      const o = await options();
      onDone({ challengeId: o.challengeId, name: name.trim(), credential: await createPasskey(o) });
    } catch (e) {
      setFailed(e);
    } finally {
      setBusy(false);
    }
  };
  const local = passkeyError(failed);
  return (
    <div className="stack">
      <p className="adm-hint">{t("admin.2fa.passkeyText")}</p>
      <TextField label={t("admin.2fa.passkeyName")} placeholder={t("admin.2fa.passkeyNamePlaceholder")} value={name} onChange={(v) => setName(v.slice(0, 40))} />
      {local ? <div role="alert" className="adm-error">{t(local)}</div> : <ErrorLine error={failed ?? error} overrides={PASSKEY_ERRORS} />}
      <Button block disabled={!name.trim() || busy || pending || !passkeysSupported()} onClick={() => void start()}>{t("admin.2fa.passkeyAdd")}</Button>
    </div>
  );
}

/**
 * The step after the email code (or Google) when a second factor is due. verify: prove one of the account's factors.
 * enrol: 2FA is required and the account has none, so set one up first; nothing else in the console is reachable
 * until then. The session is handed to onDone only after the recovery codes of a new enrolment were seen.
 */
export function TwoFactorStep({ challenge, onDone }: { challenge: AdminTwoFactorChallenge["twoFactor"]; onDone: (r: AdminTokenResponse) => void }) {
  return challenge.mode === "verify" ? <Verify ticket={challenge.ticket} methods={challenge.methods} onDone={onDone} /> : <Enrol ticket={challenge.ticket} onDone={onDone} />;
}

function Verify({ ticket, methods, onDone }: { ticket: string; methods: TwoFactorMethod[]; onDone: (r: AdminTokenResponse) => void }) {
  const t = useT();
  const first = methods.includes("passkey") && passkeysSupported() ? "passkey" : methods.includes("totp") ? "totp" : "recovery";
  const [method, setMethod] = useState<TwoFactorMethod>(first);
  const [code, setCode] = useState("");
  const verify = useMutation({
    mutationFn: async (): Promise<AdminTokenResponse> => {
      if (method !== "passkey") return adminApi<AdminTokenResponse>("/auth/2fa/verify", { method: "POST", body: { ticket, method, code } });
      const o = await adminApi<PasskeyOptions>("/auth/2fa/passkey/options", { method: "POST", body: { ticket } });
      return adminApi<AdminTokenResponse>("/auth/2fa/passkey", { method: "POST", body: { ticket, challengeId: o.challengeId, credential: await getPasskey(o) } });
    },
    onSuccess: onDone,
  });
  const local = passkeyError(verify.error);
  const pick = (m: TwoFactorMethod) => {
    verify.reset();
    setCode("");
    setMethod(m);
  };
  const ready = method === "passkey" || (method === "totp" ? code.length === 6 : code.replace(/[\s-]/g, "").length === 8);
  return (
    <>
      <h1 style={{ margin: 0, fontSize: 26 }}>{t("admin.2fa.title")}</h1>
      <p className="muted" style={{ margin: 0 }}>{t(`admin.2fa.verify.${method}`)}</p>
      {methods.length > 1 ? (
        <div className="row" style={{ gap: 8 }}>
          {methods.map((m) => <Chip key={m} selected={m === method} onClick={() => pick(m)}>{t(`admin.2fa.method.${m}`)}</Chip>)}
        </div>
      ) : null}
      {method === "totp" ? (
        <TextField label={t("admin.2fa.code")} inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(v) => setCode(v.replace(/\D/g, "").slice(0, 6))} />
      ) : method === "recovery" ? (
        <TextField label={t("admin.2fa.recoveryCode")} autoComplete="off" value={code} onChange={(v) => setCode(v.slice(0, 20))} />
      ) : null}
      {local ? <div role="alert" className="adm-error">{t(local)}</div> : <ErrorLine error={verify.error} overrides={{ ...PASSKEY_ERRORS, unauthorized: "admin.2fa.expired" }} />}
      <Button block disabled={!ready || verify.isPending} onClick={() => verify.mutate()}>{t(method === "passkey" ? "admin.2fa.usePasskey" : "login.verify")}</Button>
    </>
  );
}

function Enrol({ ticket, onDone }: { ticket: string; onDone: (r: AdminTokenResponse) => void }) {
  const t = useT();
  const [kind, setKind] = useState<"totp" | "passkey">(passkeysSupported() ? "passkey" : "totp");
  const [done, setDone] = useState<AdminEnrolled | null>(null);
  const totp = useMutation({ mutationFn: () => adminApi<TotpSetup>("/auth/2fa/enrol/totp", { method: "POST", body: { ticket } }) });
  const confirm = useMutation({ mutationFn: (code: string) => adminApi<AdminEnrolled>("/auth/2fa/enrol/totp/confirm", { method: "POST", body: { ticket, code } }), onSuccess: setDone });
  const passkey = useMutation({ mutationFn: (input: object) => adminApi<AdminEnrolled>("/auth/2fa/enrol/passkey", { method: "POST", body: { ticket, ...input } }), onSuccess: setDone });
  if (done) {
    return (
      <>
        <h1 style={{ margin: 0, fontSize: 26 }}>{t("admin.2fa.codesTitle")}</h1>
        {done.recoveryCodes ? <RecoveryCodesView codes={done.recoveryCodes} /> : null}
        <Button block onClick={() => onDone(done)}>{t("admin.2fa.codesSaved")}</Button>
      </>
    );
  }
  return (
    <>
      <h1 style={{ margin: 0, fontSize: 26 }}>{t("admin.2fa.enrolTitle")}</h1>
      <p className="muted" style={{ margin: 0 }}>{t("admin.2fa.enrolText")}</p>
      <div className="row" style={{ gap: 8 }}>
        {passkeysSupported() ? <Chip selected={kind === "passkey"} onClick={() => setKind("passkey")}>{t("admin.2fa.method.passkey")}</Chip> : null}
        <Chip selected={kind === "totp"} onClick={() => setKind("totp")}>{t("admin.2fa.method.totp")}</Chip>
      </div>
      {kind === "passkey" ? (
        <PasskeyEnrol
          options={() => adminApi<PasskeyOptions>("/auth/2fa/enrol/passkey/options", { method: "POST", body: { ticket } })}
          pending={passkey.isPending}
          error={passkey.error}
          onDone={(input) => passkey.mutate(input)}
        />
      ) : totp.data ? (
        <TotpEnrol setup={totp.data} pending={confirm.isPending} error={confirm.error} onConfirm={(code) => confirm.mutate(code)} />
      ) : (
        <>
          <p className="adm-hint">{t("admin.2fa.totpText")}</p>
          <ErrorLine error={totp.error} overrides={{ unauthorized: "admin.2fa.expired" }} />
          <Button block disabled={totp.isPending} onClick={() => totp.mutate()}>{t("admin.2fa.totpStart")}</Button>
        </>
      )}
    </>
  );
}
