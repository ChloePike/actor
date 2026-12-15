import type { TokenResponse } from "@app/contracts";
import { useEffect } from "react";
import { useNavigate } from "react-router";
import { ListSkeleton } from "../components/States.tsx";
import { deviceTimeZone } from "../lib/timezone.ts";
import { api } from "../lib/api.ts";
import { finishSignIn } from "./Login.tsx";

export default function GoogleCallback() {
  const navigate = useNavigate();
  useEffect(() => {
    const p = new URLSearchParams(location.search);
    const expected = sessionStorage.getItem("oauth_state");
    sessionStorage.removeItem("oauth_state");
    const code = p.get("code");
    if (!code || !expected || p.get("state") !== expected) return void navigate("/login", { replace: true });
    void api<TokenResponse>("/auth/google", { method: "POST", body: { code, redirectUri: `${location.origin}/auth/google`, timeZone: deviceTimeZone() } })
      .then((r) => finishSignIn(r, (to) => navigate(to, { replace: true })))
      .catch(() => navigate("/login", { replace: true }));
  }, [navigate]);
  return <ListSkeleton rows={2} />;
}
