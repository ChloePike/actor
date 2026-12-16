import type { StoryRingView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Icon, Skeleton } from "@app/ui";
import { Link } from "react-router";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";

/** Bar order, also used by the viewer to move to the next account: own ring first, then as served. */
export function ringOrder(items: StoryRingView[], meId: string | undefined): StoryRingView[] {
  const own = items.find((r) => r.account.id === meId);
  return own ? [own, ...items.filter((r) => r !== own)] : items;
}

/** Story rings: one segment per story, unseen segments in the accent color. The first item is always "Your story". */
export function StoryBar() {
  const t = useT();
  const { me, signedIn } = useSession();
  const q = useApi<{ items: StoryRingView[] }>(["stories", "rings"], "/stories/rings", signedIn);
  if (!signedIn) return null;
  if (q.isPending)
    return (
      <div className="stories" aria-hidden>
        {Array.from({ length: 9 }, (_, i) => (
          <div key={i} className="stories__item">
            <Skeleton circle height={62} />
            <Skeleton width={40} height={10} />
          </div>
        ))}
      </div>
    );
  const items = q.data?.items ?? [];
  const mine = items.find((r) => r.account.id === me?.id);
  const rest = items.filter((r) => r !== mine);
  return (
    <div className="stories" role="list" aria-label={t("stories.title")}>
      <div className="stories__item" role="listitem">
        <span style={{ position: "relative", display: "block", height: 62 }}>
          <Link to={mine && me?.username ? `/stories/${me.username}` : "/compose/story"} aria-label={t(mine ? "stories.yours" : "stories.add")}>
            <Avatar src={mine?.account.avatar} size={62} stories={mine?.total} unseen={mine?.unseen} />
          </Link>
          <Link to="/compose/story" className="stories__add" aria-label={t("stories.add")}>
            <Icon name="add" size={12} strong />
          </Link>
        </span>
        <span>{t("stories.yours")}</span>
      </div>
      {rest.map((r) => (
        <Link key={r.account.id} to={`/stories/${r.account.username}`} className="stories__item" role="listitem">
          <Avatar src={r.account.avatar} size={62} stories={r.total} unseen={r.unseen} alt={r.account.displayName} />
          <span>{r.account.displayName}</span>
        </Link>
      ))}
    </div>
  );
}
