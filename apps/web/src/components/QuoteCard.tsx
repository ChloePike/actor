import type { QuotedPostView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, NameLine, NsfwMask } from "@app/ui";
import { Link } from "react-router";
import { relativeTime } from "../lib/format.ts";

/** The post a post quotes, embedded under it; a plain notice when the viewer cannot see it or it is gone. */
export function QuoteCard({ quote }: { quote: QuotedPostView }) {
  const t = useT();
  if (quote.unavailable) return <div className="quote quote--gone muted">{t("post.quoteUnavailable")}</div>;
  const image = quote.media[0];
  const thumb = image ? <img src={image.kind === "image" ? image.url : image.poster} alt="" loading="lazy" decoding="async" /> : null;
  return (
    <Link to={`/p/${quote.id}`} className="quote" aria-label={t("post.quoteLabel", { name: quote.author.displayName })}>
      <span className="quote__head">
        <Avatar src={quote.author.avatar} size={20} alt="" />
        <NameLine name={quote.author.displayName} verified={quote.author.verified} ai={quote.author.kind === "character"} />
        <span className="post__handle">@{quote.author.username} · {relativeTime(quote.createdAt)}</span>
      </span>
      <span className="quote__body">
        {quote.text ? <span className="quote__text" dir="auto">{quote.text}</span> : null}
        {thumb ? <span className="quote__thumb">{quote.nsfw ? <NsfwMask>{thumb}</NsfwMask> : thumb}</span> : null}
      </span>
    </Link>
  );
}
