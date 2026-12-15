import { staffCan, type AdminTokenResponse, type StaffArea, type StaffRole } from "@app/contracts";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { adminApi, onAuthChange, refresh, setSession } from "./api.ts";
import { queryClient } from "./query.ts";

type Account = AdminTokenResponse["account"];

interface SessionState {
  ready: boolean;
  account: Account | null;
}

const SessionContext = createContext<SessionState>({ ready: false, account: null });

/** Restores the session from the refresh cookie on load; the console has no other persistent state. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ ready: false, account: null });
  useEffect(() => {
    const off = onAuthChange((account) => setState((s) => ({ ...s, account })));
    void refresh().finally(() => setState((s) => ({ ...s, ready: true })));
    return () => void off();
  }, []);
  return <SessionContext.Provider value={state}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionState {
  return useContext(SessionContext);
}

export function useRole(): StaffRole | null {
  return useSession().account?.role ?? null;
}

/** Whether the signed-in staff member's role holds a console area (STAFF_AREAS) */
export function useCan(area: StaffArea): boolean {
  return staffCan(useRole(), area);
}

export async function signOut(): Promise<void> {
  await adminApi("/auth/logout", { method: "POST" }).catch(() => undefined);
  setSession(null);
  queryClient.clear();
}
