import type { TokenResponse } from "@app/contracts";
import { useEffect } from "react";
import { useNavigate } from "react-router";
import { ListSkeleton } from "../components/States.tsx";
import { api, ApiError } from "../lib/api.ts";
import { takeGoogleRedirect } from "../lib/google.ts";
import { deviceTimeZone } from "../lib/timezone.ts";
import { finishSignIn } from "./Login.tsx";

/** Google's redirect: signs in, or (started from Settings, Account) links Google to the signed-in account. */
export default function GoogleCallback() {
  const navigate = useNavigate();
  useEffect(() => {
    const r = takeGoogleRedirect();
    const body = r && { code: r.code, redirectUri: `${location.origin}/auth/google` };
    if (r?.mode === "link") {
      void api("/me/identities/google", { method: "POST", body })
        .then(() => navigate("/settings/account", { replace: true }))
        .catch((e: unknown) => navigate("/settings/account", { replace: true, state: { linkError: e instanceof ApiError ? e.code : "internal" } }));
      return;
    }
    if (!body) return void navigate("/login", { replace: true });
    void api<TokenResponse>("/auth/google", { method: "POST", body: { ...body, timeZone: deviceTimeZone() } })
      .then((res) => finishSignIn(res, (to) => navigate(to, { replace: true })))
      .catch(() => navigate("/login", { replace: true }));
  }, [navigate]);
  return <ListSkeleton rows={2} />;
}
