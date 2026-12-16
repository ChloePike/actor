import type { MeView } from "@app/contracts";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, onAuthChange, refresh } from "./api.ts";
import { realtime } from "./realtime.ts";

export type Me = MeView;

interface SessionState {
  ready: boolean;
  signedIn: boolean;
  me: Me | null;
}

const SessionContext = createContext<SessionState>({ ready: false, signedIn: false, me: null });

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => {
    const off = onAuthChange(setSignedIn);
    void refresh().finally(() => setReady(true));
    return () => void off();
  }, []);
  const me = useQuery({ queryKey: ["me"], queryFn: () => api<Me>("/accounts/me"), enabled: signedIn });
  // A suspended account has no realtime access (only its standing and appeals)
  const live = signedIn && me.data?.status !== "suspended";
  useEffect(() => {
    if (live) realtime.start();
    else realtime.stop();
  }, [live]);
  return <SessionContext.Provider value={{ ready: ready && (!signedIn || !me.isPending), signedIn, me: me.data ?? null }}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionState {
  return useContext(SessionContext);
}
