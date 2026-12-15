import { useT } from "@app/i18n/react";
import { Link } from "react-router";

const KEYS = {
  "creator-agreement": "legal.link.creatorAgreement",
  "paid-services": "legal.link.paidServices",
  "drama-partner-terms": "legal.link.dramaPartnerTerms",
} as const;

/** Link to one of the legal documents served at /legal/:doc. Opens a new tab so a form or consent in progress is kept. */
export function LegalLink({ doc }: { doc: keyof typeof KEYS }) {
  const t = useT();
  return (
    <Link to={`/legal/${doc}`} target="_blank" rel="noreferrer" className="muted" style={{ fontSize: 13 }}>
      {t(KEYS[doc])}
    </Link>
  );
}
