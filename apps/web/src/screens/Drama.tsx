import type { Page, SeriesView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Tabs } from "@app/ui";
import { useState } from "react";
import { SeriesGrid, SeriesGridSkeleton } from "../components/Series.tsx";
import { Empty, QueryView } from "../components/States.tsx";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

export default function Drama() {
  const t = useT();
  const [tab, setTab] = useState(0);
  const shelf = useApi<Page<SeriesView>>(["drama", "shelf"], "/drama/shelf", tab !== 1);
  const following = useApi<{ items: SeriesView[] }>(["drama", "following"], "/drama/following", tab === 1);
  const q = tab === 1 ? following : shelf;
  return (
    <>
      <PageHeader title={t("nav.drama")}>
        <Tabs items={[t("drama.tabs.feed"), t("drama.tabs.following"), t("drama.tabs.shelf")]} active={tab} onChange={setTab} />
      </PageHeader>
      <QueryView query={q} skeleton={<SeriesGridSkeleton />} empty={(d) => (d.items.length ? null : <Empty icon="shorts" title={tab === 1 ? "drama.empty.following" : "drama.empty.shelf"} />)}>
        {(d) => <SeriesGrid items={d.items} />}
      </QueryView>
    </>
  );
}
