import { Fragment, type ReactNode } from "react";

/**
 * A small Markdown subset for long-form text the app ships itself (legal documents): headings, paragraphs, bullet and
 * numbered lists, links and bold. Everything renders as React elements, never as HTML.
 */
export type MdBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4; text: string; id: string }
  | { type: "p"; text: string }
  | { type: "list"; ordered: boolean; items: string[] };

// Wrapped source lines join with a space, except between two CJK characters, where a space would show.
const WIDE = /[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const join = (a: string, b: string) => (WIDE.test(a.slice(-1)) && WIDE.test(b[0] ?? "") ? a + b : `${a} ${b}`);

export function parseMarkdown(src: string): MdBlock[] {
  const blocks: MdBlock[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let headings = 0;
  const flush = () => {
    if (para.length) blocks.push({ type: "p", text: para.reduce(join) });
    if (list) blocks.push({ type: "list", ...list });
    para = [];
    list = null;
  };
  for (const raw of src.split(/\r?\n/)) {
    const line = raw.trim();
    const h = /^(#{1,4})\s+(.+)$/.exec(line);
    const item = /^(?:([-*])|(\d+)[.)])\s+(.+)$/.exec(line);
    if (!line) flush();
    else if (h) {
      flush();
      blocks.push({ type: "heading", level: h[1]!.length as 1 | 2 | 3 | 4, text: h[2]!, id: `s${++headings}` });
    } else if (item) {
      const ordered = !item[1];
      if (para.length || (list && list.ordered !== ordered)) flush();
      list ??= { ordered, items: [] };
      list.items.push(item[3]!);
    } else if (list && raw.startsWith(" ")) {
      // An indented line continues the list item above it
      list.items[list.items.length - 1] = join(list.items[list.items.length - 1]!, line);
    } else {
      if (list) flush();
      para.push(line);
    }
  }
  flush();
  return blocks;
}

export type RenderLink = (href: string, children: ReactNode) => ReactNode;

const defaultLink: RenderLink = (href, children) => (
  <a href={href} {...(/^https?:/.test(href) ? { target: "_blank", rel: "noreferrer" } : {})}>{children}</a>
);

/** Inline markup: `[text](href)` and `**bold**`. */
function inline(text: string, link: RenderLink): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(<Fragment key={m.index}>{m[3] !== undefined ? <strong>{m[3]}</strong> : link(m[2]!, m[1])}</Fragment>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Renders parsed blocks. `renderLink` lets the app route its own links (the UI package has no router). */
export function Markdown({ blocks, renderLink = defaultLink }: { blocks: MdBlock[]; renderLink?: RenderLink }) {
  return (
    <div className="sui-md">
      {blocks.map((b, i) => {
        if (b.type === "heading") {
          const H = `h${b.level}` as const;
          return <H key={i} id={b.id}>{inline(b.text, renderLink)}</H>;
        }
        if (b.type === "p") return <p key={i}>{inline(b.text, renderLink)}</p>;
        const L = b.ordered ? "ol" : "ul";
        return <L key={i}>{b.items.map((it, j) => <li key={j}>{inline(it, renderLink)}</li>)}</L>;
      })}
    </div>
  );
}

/** Links to the level-2 headings of a document, by their ids. */
export function TableOfContents({ title, blocks }: { title: string; blocks: MdBlock[] }) {
  const items = blocks.filter((b): b is Extract<MdBlock, { type: "heading" }> => b.type === "heading" && b.level === 2);
  if (!items.length) return null;
  return (
    <nav className="sui-toc" aria-label={title}>
      <div className="sui-toc__title">{title}</div>
      <ul>
        {items.map((h) => (
          <li key={h.id}><a href={`#${h.id}`}>{h.text}</a></li>
        ))}
      </ul>
    </nav>
  );
}
