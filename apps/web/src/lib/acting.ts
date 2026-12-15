/**
 * The account the signed-in person is acting as (the global account switcher): themselves, or one of the Characters
 * they own or manage. Client-side only: every write already names the account it is for (asAccountId), and the API
 * checks the person may act for it. Kept per browser so a reload stays on the same account.
 */
import type { StudioCharacter } from "@app/contracts";
import { useSyncExternalStore } from "react";
import { useApi } from "./hooks.ts";
import { useSession } from "./session.tsx";

const KEY = "acting_as";
const listeners = new Set<() => void>();

function read(): string | null {
  return localStorage.getItem(KEY);
}

export function setActing(id: string | null): void {
  if (id) localStorage.setItem(KEY, id);
  else localStorage.removeItem(KEY);
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => void listeners.delete(l);
}

/** The Characters this person can switch to, and the current one (null = themselves). */
export function useActing(): { characters: StudioCharacter[]; acting: StudioCharacter | null } {
  const { me } = useSession();
  const id = useSyncExternalStore(subscribe, read);
  const chars = useApi<{ items: StudioCharacter[] }>(["me", "characters"], "/me/characters", !!me);
  const characters = chars.data?.items ?? [];
  // Access can end (removed from an agency): an id no longer in the list falls back to the person.
  return { characters, acting: (id && characters.find((c) => c.account.id === id)) || null };
}
