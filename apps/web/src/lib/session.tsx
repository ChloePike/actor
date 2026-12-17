import type { MeView } from "@app/contracts";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { queryClient } from "./query.ts";
import { api, initialRefresh, isSignedIn, onAuthChange, openSignIn, setAccessToken, storedAccount } from "./api.ts";
import { followInbox } from "./inbox.ts";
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
    void initialRefresh().finally(() => {
      // The route loaders start this before React mounts, so a token found at once was announced to no one
      setSignedIn(isSignedIn());
      // The session turned out to be over: what was put back from the device (persist.ts) was that account's
      if (storedAccount() === null && queryClient.getQueryData(["me"])) void queryClient.resetQueries();
      setReady(true);
    });
    return () => void off();
  }, []);
  // Signing in or out after start-up changes what every answer says about the viewer (visitor lists, liked marks):
  // everything cached refetches, still showing the old data meanwhile
  const settled = useRef<boolean | null>(null);
  useEffect(() => {
    if (!ready) return;
    if (settled.current !== null && settled.current !== signedIn) void queryClient.invalidateQueries();
    settled.current = signedIn;
  }, [ready, signedIn]);
  const me = useQuery({ queryKey: ["me"], queryFn: () => api<Me>("/accounts/me"), enabled: signedIn });
  // A suspended account has no realtime access (only its standing and appeals)
  const live = signedIn && me.data?.status !== "suspended";
  useEffect(() => {
    if (live) realtime.start();
    else realtime.stop();
  }, [live]);
  const meId = me.data?.id;
  useEffect(() => (live && meId ? followInbox(meId) : undefined), [live, meId]);
  return <SessionContext.Provider value={{ ready: ready && (!signedIn || !me.isPending), signedIn, me: ready && !signedIn ? null : me.data ?? null }}>{children}</SessionContext.Provider>;
}

/** Ends the session on the server and forgets everything cached about the account */
export async function signOut(): Promise<void> {
  await api("/auth/logout", { method: "POST" }).catch(() => {});
  setAccessToken(null);
  queryClient.clear();
}

/** Returns a check for actions that need an account: signed out, it sends the visitor to sign-in and answers false */
export function useRequireAccount(): () => boolean {
  const { signedIn } = useSession();
  return () => {
    if (!signedIn) openSignIn();
    return signedIn;
  };
}

export function useSession(): SessionState {
  return useContext(SessionContext);
}
