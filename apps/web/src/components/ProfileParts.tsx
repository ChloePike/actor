import type { AccountCard, ProfileView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, EmptyState, Icon, NameLine, Tag } from "@app/ui";
import { Link, useNavigate } from "react-router";
import { compactNumber, shortDate } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";

/** Location, link and join date under the bio */
export function ProfileFacts({ p }: { p: ProfileView }) {
  const t = useT();
  return (
    <div className="row muted" style={{ flexWrap: "wrap", gap: 12, fontSize: 14 }}>
      {p.location ? <span className="row" style={{ gap: 4 }} dir="auto">{p.location}</span> : null}
      {p.link ? (
        <a className="row" style={{ gap: 4, color: "var(--accent)" }} href={p.link} target="_blank" rel="noopener noreferrer nofollow ugc">
          <Icon name="link" size={16} />
          {p.link.replace(/^https?:\/\//, "").replace(/\/$/, "")}
        </a>
      ) : null}
      <span className="row" style={{ gap: 4 }}><Icon name="calendar" size={16} />{t("profile.joined", { date: shortDate(Date.parse(p.createdAt)) })}</span>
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
    <div className="row muted" style={{ gap: 8, fontSize: 13 }}>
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

/** Human profiles: the public Characters the account created; renders nothing while loading or when there are none. */
export function OwnedCharacters({ username }: { username: string }) {
  const t = useT();
  const q = useApi<{ items: AccountCard[] }>(["profile", username, "characters"], `/accounts/u/${username}/characters`);
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  return (
    <section>
      <div className="section-head"><h2>{t("profile.characters")}</h2></div>
      <div className="row" style={{ overflowX: "auto", gap: 16, padding: "0 16px 12px" }}>
        {items.map((c) => (
          <Link key={c.id} to={`/u/${c.username}`} className="stack" style={{ alignItems: "center", gap: 4, width: 72, flex: "none" }}>
            <Avatar src={c.avatar} size={56} alt={c.displayName} />
            <span className="ellipsis" style={{ fontSize: 13, maxWidth: 72 }}><NameLine name={c.displayName} ai /></span>
            <span className="muted" style={{ fontSize: 12 }}>{t("explore.followers", { n: compactNumber(c.followers) })}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

/** Board ProfileNsfw: an account marked NSFW asks before opening; under-age and signed-out viewers can only go back. */
export function NsfwGate({ allowed, onContinue }: { allowed: boolean; onContinue: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  return (
    <EmptyState icon="eye-off" title={t("profile.nsfwGate.title")} text={t(allowed ? "profile.nsfwGate.text" : "profile.nsfwGate.blocked")}>
      <div className="row" style={{ gap: 8, justifyContent: "center" }}>
        {allowed ? <Button onClick={onContinue}>{t("profile.nsfwGate.continue")}</Button> : null}
        <Button variant="secondary" onClick={() => navigate(-1)}>{t("common.back")}</Button>
      </div>
    </EmptyState>
  );
}
