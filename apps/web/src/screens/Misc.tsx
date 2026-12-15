import { useT } from "@app/i18n/react";
import { Button, EmptyState } from "@app/ui";
import { useEffect, useState } from "react";
import { Navigate, useNavigate } from "react-router";
import { Empty } from "../components/States.tsx";
import { ApiError, request } from "../lib/api.ts";
import { useSession } from "../lib/session.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

export function NotFound() {
  const t = useT();
  const navigate = useNavigate();
  return (
    <EmptyState icon="help" title={t("common.notFound")}>
      <Button variant="secondary" onClick={() => navigate("/")}>{t("nav.home")}</Button>
    </EmptyState>
  );
}

export function MeRedirect() {
  const { me } = useSession();
  return me?.username ? <Navigate to={`/u/${me.username}`} replace /> : <Navigate to="/settings" replace />;
}

export function Invite() {
  const t = useT();
  return (
    <>
      <PageHeader back title={t("invite.title")} />
      <Empty icon="invite" title="invite.title" text="invite.text" />
    </>
  );
}

export function StoriesViewer() {
  const t = useT();
  return (
    <>
      <PageHeader back title={t("stories.title")} />
      <Empty icon="images" title="stories.title" />
    </>
  );
}

interface ConsentInfo { clientName: string; scopes: string[] }

/** OIDC consent page for the external drama studio and other clients. */
export function OAuthConsent() {
  const t = useT();
  const navigate = useNavigate();
  const { signedIn, ready } = useSession();
  const params = new URLSearchParams(location.search);
  const req = {
    clientId: params.get("client_id") ?? "",
    redirectUri: params.get("redirect_uri") ?? "",
    scope: params.get("scope") ?? "",
    state: params.get("state") ?? undefined,
    nonce: params.get("nonce") ?? undefined,
    codeChallenge: params.get("code_challenge") ?? "",
    codeChallengeMethod: params.get("code_challenge_method") ?? "",
  };
  const [info, setInfo] = useState<ConsentInfo | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  useEffect(() => {
    if (ready && !signedIn) navigate(`/login?next=${encodeURIComponent(location.pathname + location.search)}`, { replace: true });
  }, [ready, signedIn, navigate]);
  useEffect(() => {
    if (!signedIn) return;
    request<ConsentInfo>("/oauth/authorize/validate", { method: "POST", body: req }).then(setInfo, (e) => setError(e as ApiError));
  }, [signedIn]);
  const approve = async () => {
    const { redirect } = await request<{ redirect: string }>("/oauth/authorize/approve", { method: "POST", body: req });
    location.assign(redirect);
  };
  if (error) return <EmptyState icon="failed" title={t("oauth.invalid")} />;
  if (!info) return null;
  return (
    <div className="center-page">
      <div className="stack" style={{ maxWidth: 360, width: "100%", gap: 16 }}>
        <h1 style={{ margin: 0, fontSize: 24 }}>{t("oauth.title")}</h1>
        <p style={{ margin: 0 }}>{t("oauth.request", { client: info.clientName })}</p>
        <ul className="muted" style={{ margin: 0 }}>
          {info.scopes.map((s) => <li key={s}>{s}</li>)}
        </ul>
        <Button onClick={() => void approve()}>{t("oauth.allow")}</Button>
        <Button variant="secondary" onClick={() => history.back()}>{t("oauth.deny")}</Button>
      </div>
    </div>
  );
}
