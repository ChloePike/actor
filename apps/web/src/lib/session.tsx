import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, onAuthChange, refresh } from "./api.ts";
import { realtime } from "./realtime.ts";

export interface Me {
  id: string;
  username: string | null;
  displayName: string;
  tier: number;
  verified: "blue" | "gold" | null;
  status: "pending" | "active" | "suspended" | "deleting";
  role: "admin" | "moderator" | null;
}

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
  useEffect(() => {
    if (signedIn) realtime.start();
    else realtime.stop();
  }, [signedIn]);
  const me = useQuery({ queryKey: ["me"], queryFn: () => api<Me>("/accounts/me"), enabled: signedIn });
  return <SessionContext.Provider value={{ ready: ready && (!signedIn || !me.isPending), signedIn, me: me.data ?? null }}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionState {
  return useContext(SessionContext);
}
