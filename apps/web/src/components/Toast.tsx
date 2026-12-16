import { useEffect, useState, useSyncExternalStore } from "react";

/** One short confirmation at a time (board TipDone), shown above the bottom nav for a few seconds. */
let current: { id: number; content: React.ReactNode } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function showToast(content: React.ReactNode) {
  current = { id: (current?.id ?? 0) + 1, content };
  emit();
}

export function Toaster() {
  const toast = useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => current);
  const [leaving, setLeaving] = useState<number | null>(null);
  useEffect(() => {
    if (!toast) return;
    // Board Motion "toast": stays 3s, then drops away in 200ms before it is removed
    const leave = setTimeout(() => setLeaving(toast.id), 3000);
    const remove = setTimeout(() => {
      if (current?.id === toast.id) (current = null), emit();
    }, 3200);
    return () => (clearTimeout(leave), clearTimeout(remove));
  }, [toast]);
  return toast ? <div role="status" className={leaving === toast.id ? "toast toast--out" : "toast"}>{toast.content}</div> : null;
}
