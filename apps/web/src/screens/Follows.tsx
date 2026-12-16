import type { AccountCard, ProfileView } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Avatar, EmptyState, NameLine, SearchField, Tabs } from "@app/ui";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { FollowButton } from "../components/AccountRow.tsx";
import { Empty, ErrorView, ListSkeleton } from "../components/States.tsx";
import { useApi, useDebounced, usePaged } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

type Dir = "followers" | "following" | "mutual" | "known";

const TABS: Array<{ dir: Dir; label: MessageKey }> = [
  { dir: "followers", label: "profile.followers" },
  { dir: "following", label: "profile.following" },
  { dir: "known", label: "follows.known" },
];
const OWN_TABS: Array<{ dir: Dir; label: MessageKey }> = [...TABS.slice(0, 2), { dir: "mutual", label: "follows.mutual" }];

function FollowRow({ account }: { account: AccountCard }) {
  return (
    <div className="follow-row">
      <Link to={`/u/${account.username}`}>
        <Avatar src={account.avatar} size={44} alt={account.displayName} />
      </Link>
      <div className="grow">
        <div className="follow-row__head">
          <Link to={`/u/${account.username}`} className="grow">
            <NameLine name={account.displayName} verified={account.verified} ai={account.kind === "character"} />
            <div className="follow-row__handle">@{account.username}</div>
          </Link>
          {account.following === null ? null : <FollowButton accountId={account.id} initial={account.following ? "following" : "none"} />}
        </div>
        {account.bio ? <p className="follow-row__bio" dir="auto">{account.bio}</p> : null}
      </div>
    </div>
  );
}

function Follows({ dir }: { dir: Dir }) {
  const t = useT();
  const navigate = useNavigate();
  const { me } = useSession();
  const { username = "" } = useParams();
  const [query, setQuery] = useState("");
  const q = useDebounced(query.trim(), 300);
  const profile = useApi<ProfileView>(["profile", username], `/accounts/u/${username}`);
  const list = usePaged<AccountCard>(["follows", username, dir, q], `/accounts/u/${username}/${dir}${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  // "Followers you know" means nothing to signed-out viewers or on one's own profile, which shows mutual follows instead
  const tabs = !me ? TABS.slice(0, 2) : me.username === username ? OWN_TABS : TABS;
  const active = Math.max(0, tabs.findIndex((x) => x.dir === dir));
  const name = profile.data?.displayName ?? username;
  return (
    <>
      <PageHeader back title={name} subtitle={`@${username}`}>
        <Tabs items={tabs.map((x) => t(x.label))} active={active} onChange={(i) => void navigate(`/u/${username}/${tabs[i]!.dir}`, { replace: true })} />
      </PageHeader>
      {!q && !list.isPending && !list.items.length ? null : (
        <div className="follows-search">
          <SearchField placeholder={t(`follows.search.${dir}`)} value={query} onChange={setQuery} />
        </div>
      )}
      {list.isPending ? <ListSkeleton rows={7} avatar={44} button /> : list.error ? <ErrorView error={list.error} onRetry={() => void list.refetch()} /> : !list.items.length ? (
        q ? <EmptyState title={t("explore.noResultsFor", { q })} text={t("follows.noResult.text")} />
        : dir === "mutual" ? <Empty icon="people" title="follows.mutualEmpty" />
        : dir === "known" ? <EmptyState title={t("follows.knownEmpty.title")} text={t("follows.knownEmpty.text", { name })} />
        : <Empty icon="people" title="follows.empty" />
      ) : (
        <>
          {list.items.map((a) => <FollowRow key={a.id} account={a} />)}
          <div ref={list.sentinel} />
        </>
      )}
    </>
  );
}

export const Followers = () => <Follows dir="followers" />;
export const Following = () => <Follows dir="following" />;
export const Known = () => <Follows dir="known" />;
export const Mutual = () => <Follows dir="mutual" />;
