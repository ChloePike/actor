import type { FeaturedItem } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { useApi } from "../lib/hooks.ts";
import { AccountCardRow, SeriesRankRow } from "./Explore.tsx";
import { PostCard } from "./Post.tsx";

/** Staff picks for the explore page (admin console, featured slots); nothing renders when there are none. */
export function FeaturedExplore() {
  const t = useT();
  const q = useApi<{ items: FeaturedItem[] }>(["featured", "explore"], "/featured/explore");
  if (!q.data?.items.length) return null;
  return (
    <section aria-label={t("explore.featured")}>
      <div className="page-section"><strong>{t("explore.featured")}</strong></div>
      {q.data.items.map((f) =>
        f.kind === "post" ? <PostCard key={f.post.id} post={f.post} /> : f.kind === "account" ? <AccountCardRow key={f.account.id} account={f.account} /> : <SeriesRankRow key={f.series.id} series={f.series} />,
      )}
    </section>
  );
}
