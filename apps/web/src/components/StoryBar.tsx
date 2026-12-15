import type { StoryRingView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Skeleton } from "@app/ui";
import { Link } from "react-router";
import { useApi } from "../lib/hooks.ts";

/** Story rings: one segment per story, unseen segments in the accent color. */
export function StoryBar() {
  const t = useT();
  const q = useApi<{ items: StoryRingView[] }>(["stories", "rings"], "/stories/rings");
  if (q.isPending)
    return (
      <div className="stories" aria-hidden>
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="stories__item">
            <Skeleton circle height={62} />
            <Skeleton width={48} height={10} />
          </div>
        ))}
      </div>
    );
  if (!q.data?.items.length) return null;
  return (
    <div className="stories" role="list" aria-label={t("stories.title")}>
      {q.data.items.map((r) => (
        <Link key={r.account.id} to={`/stories/${r.account.username}`} className="stories__item" role="listitem">
          <Avatar src={r.account.avatar} size={62} stories={r.total} unseen={r.unseen} alt={r.account.displayName} />
          <span>{r.account.displayName}</span>
        </Link>
      ))}
    </div>
  );
}
