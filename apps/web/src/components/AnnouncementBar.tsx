import type { LiveAnnouncement } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { IconButton } from "@app/ui";
import { useEffect, useState } from "react";
import { api } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";

const KEY = "dismissed-announcements";
const SEEN = "seen-announcements";
const readList = (key: string): string[] => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "[]") as string[];
  } catch {
    return [];
  }
};

/** Read stats: each banner is reported shown once per device, and dismissed once (failures are not retried) */
const report = (id: string, event: "view" | "dismiss") => void api(`/announcements/${encodeURIComponent(id)}/seen`, { method: "POST", body: { event } }).catch(() => {});

/** Staff announcements above the page; each one stays hidden on this device once dismissed. */
export function AnnouncementBar() {
  const t = useT();
  const locale = useLocale();
  const q = useApi<{ items: LiveAnnouncement[] }>(["announcements", locale], `/announcements?locale=${locale}`);
  const [dismissed, setDismissed] = useState(() => readList(KEY));
  const shown = q.data?.items.filter((a) => !dismissed.includes(a.id)) ?? [];
  const shownIds = shown.map((a) => a.id).join(",");
  useEffect(() => {
    const live = q.data?.items;
    if (!shownIds || !live) return;
    const seen = readList(SEEN);
    const fresh = shownIds.split(",").filter((id) => !seen.includes(id));
    if (!fresh.length) return;
    // Only ids still live are kept, so the lists do not grow forever
    localStorage.setItem(SEEN, JSON.stringify([...seen.filter((d) => live.some((a) => a.id === d)), ...fresh]));
    for (const id of fresh) report(id, "view");
  }, [shownIds, q.data]);
  if (!shown.length) return null;
  const dismiss = (id: string) => {
    const next = [...dismissed.filter((d) => q.data?.items.some((a) => a.id === d)), id];
    localStorage.setItem(KEY, JSON.stringify(next));
    setDismissed(next);
    report(id, "dismiss");
  };
  return (
    <>
      {shown.map((a) => (
        <div key={a.id} className="announce" role="status">
          <div className="announce__text">
            <div className="announce__title">{a.title}</div>
            {a.body ? <div className="muted" style={{ fontSize: 14 }}>{a.body}</div> : null}
            {a.linkUrl ? <a href={a.linkUrl} target="_blank" rel="noreferrer" style={{ fontSize: 14 }}>{t("announcement.more")}</a> : null}
          </div>
          <IconButton icon="close" variant="plain" label={t("common.close")} onClick={() => dismiss(a.id)} />
        </div>
      ))}
    </>
  );
}
