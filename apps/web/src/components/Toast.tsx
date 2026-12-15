import { useEffect, useSyncExternalStore } from "react";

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
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => {
      if (current?.id === toast.id) (current = null), emit();
    }, 3000);
    return () => clearTimeout(timer);
  }, [toast]);
  return toast ? <div role="status" className="toast">{toast.content}</div> : null;
}
