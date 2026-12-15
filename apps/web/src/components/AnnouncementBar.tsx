import type { LiveAnnouncement } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { IconButton } from "@app/ui";
import { useState } from "react";
import { useApi } from "../lib/hooks.ts";

const KEY = "dismissed-announcements";
const readDismissed = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
};

/** Staff announcements above the page; each one stays hidden on this device once dismissed. */
export function AnnouncementBar() {
  const t = useT();
  const locale = useLocale();
  const q = useApi<{ items: LiveAnnouncement[] }>(["announcements", locale], `/announcements?locale=${locale}`);
  const [dismissed, setDismissed] = useState(readDismissed);
  const shown = q.data?.items.filter((a) => !dismissed.includes(a.id)) ?? [];
  if (!shown.length) return null;
  const dismiss = (id: string) => {
    // Only ids still live are kept, so the list does not grow forever.
    const next = [...dismissed.filter((d) => q.data?.items.some((a) => a.id === d)), id];
    localStorage.setItem(KEY, JSON.stringify(next));
    setDismissed(next);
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
