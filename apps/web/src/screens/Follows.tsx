import type { AccountSummary } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Tabs } from "@app/ui";
import { useNavigate, useParams } from "react-router";
import { AccountRow } from "../components/AccountRow.tsx";
import { Empty, ErrorView, ListSkeleton } from "../components/States.tsx";
import { usePaged } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

function Follows({ dir }: { dir: "followers" | "following" }) {
  const t = useT();
  const navigate = useNavigate();
  const { username = "" } = useParams();
  const q = usePaged<AccountSummary>(["follows", username, dir], `/accounts/u/${username}/${dir}`);
  return (
    <>
      <PageHeader back title={`@${username}`}>
        <Tabs items={[t("profile.followers"), t("profile.following")]} active={dir === "followers" ? 0 : 1} onChange={(i) => navigate(`/u/${username}/${i === 0 ? "followers" : "following"}`, { replace: true })} />
      </PageHeader>
      {q.isPending ? <ListSkeleton /> : q.error ? <ErrorView error={q.error} onRetry={() => void q.refetch()} /> : !q.items.length ? <Empty icon="people" title="follows.empty" /> : (
        <>
          {q.items.map((a) => <AccountRow key={a.id} account={a} />)}
          <div ref={q.sentinel} />
        </>
      )}
    </>
  );
}

export const Followers = () => <Follows dir="followers" />;
export const Following = () => <Follows dir="following" />;
