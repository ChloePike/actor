import { linkHref, linkSpans, type LinkMap } from "@app/contracts";
import type { ReactNode } from "react";

/**
 * Text with its links as anchors. Every outbound link goes through our redirect: the item's `links` map gives the short
 * URL, a link not shortened yet goes through `/l?u=`. Links to this site open as they are. `plain` renders the text
 * between links (mentions and hashtags in a post); links are found first, so a "#" or "@" inside a URL stays in it.
 */
export function Linkify({ text, links, plain = (s) => s }: { text: string; links?: LinkMap; plain?: (segment: string) => ReactNode }) {
  const spans = linkSpans(text);
  if (!spans.length) return <>{plain(text)}</>;
  const out: ReactNode[] = [];
  let last = 0;
  for (const s of spans) {
    if (s.start > last) out.push(<span key={`t${last}`}>{plain(text.slice(last, s.start))}</span>);
    const shown = text.slice(s.start, s.end);
    const own = new URL(s.url).host === window.location.host;
    out.push(
      <a key={`l${s.start}`} className="rich-link" href={own ? s.url : linkHref(s.url, links)} target="_blank" rel="noopener noreferrer nofollow ugc" onClick={(e) => e.stopPropagation()}>
        {shown}
      </a>,
    );
    last = s.end;
  }
  if (last < text.length) out.push(<span key={`t${last}`}>{plain(text.slice(last))}</span>);
  return <>{out}</>;
}
