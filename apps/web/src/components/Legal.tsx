import type { MessageKey } from "@app/i18n";
import type { LegalDoc } from "@app/i18n/legal";
import { useT } from "@app/i18n/react";
import { Markdown, parseMarkdown, Skeleton, TableOfContents, type RenderLink } from "@app/ui";
import { Fragment, useMemo } from "react";
import { Link } from "react-router";
import { AVAILABLE_DOCS, useLegalDoc } from "../lib/legal.ts";
import { Empty, ErrorView } from "./States.tsx";

export const legalLabel = (doc: LegalDoc) => `legal.doc.${doc}` as MessageKey;

// In-app paths go through the router; anything else (mailto:, other sites) is a plain link.
const routedLink: RenderLink = (href, children) =>
  href.startsWith("/") ? <Link to={href}>{children}</Link> : <a href={href} target="_blank" rel="noreferrer">{children}</a>;

function DocSkeleton() {
  const t = useT();
  return (
    <div className="page-section stack" role="status" aria-label={t("common.loading")} style={{ gap: 12 }}>
      <Skeleton width="30%" />
      {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} width={i % 3 === 0 ? "50%" : "95%"} />)}
    </div>
  );
}

/** A legal document: title, version, table of contents and text. */
export function LegalDocument({ doc }: { doc: LegalDoc }) {
  const t = useT();
  const q = useLegalDoc(doc);
  const blocks = useMemo(() => (q.data ? parseMarkdown(q.data.body) : []), [q.data]);
  if (!q.exists) return <Empty icon="help" title="legal.notFound" />;
  if (q.isPending) return <DocSkeleton />;
  if (q.error || !q.data) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <article className="page-section legal">
      <h1 className="legal__title">{q.data.title}</h1>
      <div className="muted legal__version">{t("legal.version", { version: q.data.version })}</div>
      <TableOfContents title={t("legal.toc")} blocks={blocks} />
      <Markdown blocks={blocks} renderLink={routedLink} />
    </article>
  );
}

/** A row of links to the legal documents (rail, login and admin footers). */
export function LegalLinks({ docs = ["terms", "privacy", "guidelines", "cookies"] }: { docs?: LegalDoc[] }) {
  const t = useT();
  return (
    <nav className="legal-links" aria-label={t("legal.title")}>
      {docs.filter((d) => AVAILABLE_DOCS.includes(d)).map((d) => <Link key={d} to={`/legal/${d}`}>{t(legalLabel(d))}</Link>)}
    </nav>
  );
}

/** Copy with `{terms}` and `{privacy}` slots, filled with links to those documents. */
function WithDocLinks({ text }: { text: string }) {
  const t = useT();
  const parts = text.split(/(\{terms\}|\{privacy\})/);
  return (
    <>
      {parts.map((p, i) => {
        const doc = p === "{terms}" ? "terms" : p === "{privacy}" ? "privacy" : null;
        return doc ? <Link key={i} to={`/legal/${doc}`} target="_blank">{t(legalLabel(doc))}</Link> : <Fragment key={i}>{p}</Fragment>;
      })}
    </>
  );
}

/** "By continuing you agree to the Terms and the Privacy Policy", on the sign-up screen. */
export function SignupTermsNotice() {
  const t = useT();
  return <p className="muted" style={{ margin: 0, fontSize: 14 }}><WithDocLinks text={t("legal.signupNotice")} /></p>;
}
