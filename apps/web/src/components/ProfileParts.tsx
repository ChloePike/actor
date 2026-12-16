import { linkHref, normalizeUrl, type AccountCard, type ActingInView, type LinkMap, type PostView, type ProfileView } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Avatar, Button, CreatorLine, EmptyState, Icon, IconButton, NsfwMask, Tag } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { api } from "../lib/api.ts";
import { monthYear } from "../lib/format.ts";
import { useApi, usePaged } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { ErrorView } from "./States.tsx";

/** "Created by", location, link and join date under the bio */
/** A link the user typed, through our redirect (links to this site open as they are) */
function outboundHref(link: string, links?: LinkMap): string {
  const url = normalizeUrl(link);
  if (!url) return "#";
  return new URL(url).host === window.location.host ? url : linkHref(url, links);
}

export function ProfileFacts({ p }: { p: ProfileView }) {
  const t = useT();
  return (
    <div className="profile__facts">
      {p.creator ? (
        <span>
          <Icon name="character" size={16} />
          <CreatorLine handle={p.creator.username} href={`/u/${p.creator.username}`} />
        </span>
      ) : null}
      {p.location ? <span dir="auto"><Icon name="location" size={16} />{p.location}</span> : null}
      {p.link ? (
        <a style={{ color: "var(--accent-link)" }} href={outboundHref(p.link, p.links)} target="_blank" rel="noopener noreferrer nofollow ugc">
          <Icon name="link" size={16} />
          {p.link.replace(/^https?:\/\//, "").replace(/\/$/, "")}
        </a>
      ) : null}
      <span><Icon name="calendar" size={16} />{t("profile.joined", { date: monthYear(Date.parse(p.createdAt)) })}</span>
    </div>
  );
}

/** "Followed by a, b and N others you follow" */
export function KnownFollowers({ known }: { known: NonNullable<ProfileView["knownFollowers"]> }) {
  const t = useT();
  if (!known.total) return null;
  const names = known.sample.map((a) => a.displayName).join(t("profile.knownSeparator"));
  const others = known.total - known.sample.length;
  return (
    <div className="profile__known">
      <span className="row" style={{ gap: 0 }} aria-hidden>
        {known.sample.map((a, i) => (
          <span key={a.id} style={{ marginInlineStart: i ? -8 : 0, borderRadius: "50%", boxShadow: "0 0 0 2px var(--bg)", display: "flex" }}>
            <Avatar src={a.avatar} size={20} alt="" />
          </span>
        ))}
      </span>
      <span>{others > 0 ? t("profile.knownFollowersMore", { names, n: others }) : t("profile.knownFollowers", { names })}</span>
    </div>
  );
}

/** Character card: the public persona summary (speaking style, topics, how it says hello) */
export function CharacterCardView({ card }: { card: NonNullable<ProfileView["character"]> }) {
  const t = useT();
  if (!card.style.length && !card.topics.length && !card.greeting) return null;
  return (
    <section className="rail-card stack" style={{ gap: 8, margin: 0 }} aria-label={t("profile.characterCard")}>
      <div className="rail-card__title">{t("profile.characterCard")}</div>
      {card.style.length ? (
        <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
          {card.style.map((s) => <Tag key={s}>{t(`character.style.${s}`)}</Tag>)}
        </div>
      ) : null}
      {card.topics.length ? <span className="muted" style={{ fontSize: 14 }} dir="auto">{t("profile.characterTopics", { topics: card.topics.join(t("profile.knownSeparator")) })}</span> : null}
      {card.greeting ? <q style={{ fontSize: 14 }} dir="auto">{card.greeting}</q> : null}
    </section>
  );
}

/**
 * Human profiles: the public Characters the account created (board ProfileSelf); on one's own profile with a
 * "Manage" link and a "New" tile. Renders nothing while loading or, for others, when there are none.
 */
export function OwnedCharacters({ username, self }: { username: string; self: boolean }) {
  const t = useT();
  const q = useApi<{ items: AccountCard[] }>(["profile", username, "characters"], `/accounts/u/${username}/characters`);
  const items = q.data?.items ?? [];
  if (q.isPending || (!items.length && !self)) return null;
  return (
    <section className="profile__chars">
      <div className="profile__chars-head">
        <h2>{t("profile.characters")}</h2>
        {self ? <Link to="/studio">{t("profile.manageCharacters")}</Link> : null}
      </div>
      <div className="profile__chars-row">
        {items.map((c) => (
          <Link key={c.id} to={`/u/${c.username}`} className="profile__char">
            <Avatar src={c.avatar} size={62} alt="" />
            <span dir="auto">{c.displayName}</span>
          </Link>
        ))}
        {self ? (
          <Link to="/studio/new" className="profile__char profile__char--new">
            <span className="profile__char-new"><Icon name="add" size={22} /></span>
            <span>{t("profile.newCharacter")}</span>
          </Link>
        ) : null}
      </div>
    </section>
  );
}

/** Profile bell: a notification for each new post of the account (board Profile) */
export function SubscribeBell({ accountId, initial }: { accountId: string; initial: boolean }) {
  const t = useT();
  const [on, setOn] = useState(initial);
  const m = useMutation({
    mutationFn: (next: boolean) => api(`/accounts/${accountId}/subscribe`, { method: next ? "PUT" : "DELETE" }),
    onMutate: setOn,
    onError: (_e, next) => setOn(!next),
  });
  return <IconButton icon="bell" className="profile__bell" aria-pressed={on} label={t(on ? "profile.notifyOff" : "profile.notifyOn")} disabled={m.isPending} onClick={() => m.mutate(!on)} />;
}

/** "Acting in" row of a Character's profile (board Profile): its live series as covers with role and progress. */
export function ActingIn({ username, onAll }: { username: string; onAll: () => void }) {
  const t = useT();
  const q = useApi<ActingInView>(["profile", username, "acting"], `/accounts/u/${username}/acting`);
  if (!q.data?.items.length) return null;
  return (
    <section className="acting">
      <div className="acting__head">
        <h2>{t("profile.actingIn")}</h2>
        <button type="button" className="link-button" onClick={onAll}>{t("profile.actingAll", { n: q.data.total })}</button>
      </div>
      <div className="acting__row">
        {q.data.items.map(({ series: s, role, completed, updated }) => (
          <Link key={s.id} to={`/s/${s.id}`} className="acting__item">
            <span className="acting__cover" role="img" aria-label={s.title} style={{ backgroundImage: s.cover ? `url("${s.cover}")` : undefined }}>
              {updated ? <span className="acting__badge">{t("profile.actingUpdated")}</span> : null}
            </span>
            <span className="acting__title" dir="auto">{s.title}</span>
            <span className="acting__sub">
              {t(role === "lead" ? "profile.role.lead" : "profile.role.cast")} · {t(completed ? "profile.actingCompleted" : "profile.actingOngoing", { n: s.episodes })}
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

/** Posts as a three-column grid (boards Profile and Explore); text-only posts show their opening lines. */
export function PostGrid({ queryKey, path, pinned = null, empty }: { queryKey: unknown[]; path: string; pinned?: PostView | null; empty?: { title: MessageKey; text?: MessageKey } }) {
  const t = useT();
  const { me } = useSession();
  const q = usePaged<PostView>(queryKey, path);
  if (q.isPending) {
    return <div className="post-grid" aria-hidden>{Array.from({ length: 6 }, (_, i) => <span key={i} className="post-tile" />)}</div>;
  }
  if (q.error) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;
  const items = pinned ? [pinned, ...q.items.filter((x) => x.id !== pinned.id)] : q.items;
  if (!items.length) return <EmptyState title={t(empty?.title ?? "profile.empty.posts")} text={empty ? (empty.text ? t(empty.text) : undefined) : t("profile.empty.postsText")} />;
  const tile = (post: PostView) => {
    const m = post.media[0];
    const src = m ? (m.kind === "video" ? m.poster : m.url) : undefined;
    const mark = post.id === pinned?.id ? ["pin", "post.pinned"] as const : post.media.length > 1 ? ["images", "profile.multiImage"] as const : m?.kind === "video" ? ["play", "profile.video"] as const : null;
    const body = (
      <Link to={`/p/${post.id}`} className="post-tile" style={{ backgroundImage: src ? `url("${src}")` : undefined }} aria-label={post.text.slice(0, 80) || t("post.title")}>
        {!m && post.text ? <span className="post-tile__text" dir="auto">{post.text}</span> : null}
        {mark ? <span className="post-tile__mark"><Icon name={mark[0]} size={16} label={t(mark[1])} /></span> : null}
      </Link>
    );
    if (post.nsfw && me?.nsfwDisplay !== "show") {
      return <div key={post.id} style={{ aspectRatio: "1 / 1" }}><NsfwMask>{body}</NsfwMask></div>;
    }
    return <span key={post.id} style={{ display: "contents" }}>{body}</span>;
  };
  return (
    <>
      <div className="post-grid">{items.map(tile)}</div>
      <div ref={q.sentinel} />
    </>
  );
}

/** Board ProfileNsfw: an account marked NSFW asks before opening; under-age and signed-out viewers can only go back. */
export function NsfwGate({ allowed, onContinue }: { allowed: boolean; onContinue: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  return (
    <EmptyState icon="eye-off" title={t("profile.nsfwGate.title")} text={t(allowed ? "profile.nsfwGate.text" : "profile.nsfwGate.blocked")}>
      {allowed ? <Button onClick={onContinue}>{t("profile.nsfwGate.continue")}</Button> : null}
      <Button variant="secondary" onClick={() => navigate(-1)}>{t("common.back")}</Button>
    </EmptyState>
  );
}
