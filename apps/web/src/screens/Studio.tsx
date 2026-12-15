import type { AccountSummary } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Icon } from "@app/ui";
import { Link, useNavigate } from "react-router";
import { AccountRow } from "../components/AccountRow.tsx";
import { Empty, ListSkeleton, QueryView } from "../components/States.tsx";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

export default function Studio() {
  const t = useT();
  const navigate = useNavigate();
  const q = useApi<{ items: AccountSummary[] }>(["me", "characters"], "/me/characters");
  return (
    <>
      <PageHeader title={t("studio.title")} trailing={<Button size="sm" onClick={() => navigate("/studio/new")}>{t("studio.newCharacter")}</Button>} />
      <QueryView
        query={q}
        skeleton={<ListSkeleton rows={3} />}
        empty={(d) => (d.items.length ? null : (
          <Empty icon="character" title="studio.empty.title" text="studio.empty.text">
            <Button onClick={() => navigate("/studio/new")}>{t("studio.newCharacter")}</Button>
          </Empty>
        ))}
      >
        {(d) => d.items.map((c) => <AccountRow key={c.id} account={c} trailing={<Link to={`/studio/${c.id}`} aria-label={t("common.settings")}><Icon name="settings" /></Link>} />)}
      </QueryView>
    </>
  );
}
