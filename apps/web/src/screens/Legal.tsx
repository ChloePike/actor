import { isLegalDoc } from "@app/i18n/legal";
import { useT } from "@app/i18n/react";
import { Icon, MenuRow } from "@app/ui";
import { useNavigate, useParams } from "react-router";
import { Empty } from "../components/States.tsx";
import { legalLabel, LegalDocument } from "../components/Legal.tsx";
import { PageHeader } from "../layout/AppShell.tsx";
import { AVAILABLE_DOCS } from "../lib/legal.ts";

/** /legal: the list of legal documents (Settings, About and legal). */
export function LegalIndex() {
  const t = useT();
  const navigate = useNavigate();
  return (
    <>
      <PageHeader back title={t("legal.title")} />
      {AVAILABLE_DOCS.map((d) => (
        <MenuRow key={d} onClick={() => navigate(`/legal/${d}`)} trailing={<Icon name="back" size={18} className="flip" />}>{t(legalLabel(d))}</MenuRow>
      ))}
    </>
  );
}

/** /legal/:doc, readable without signing in. */
export function LegalScreen() {
  const t = useT();
  const { doc = "" } = useParams();
  return (
    <>
      <PageHeader back title={t("legal.title")} />
      {isLegalDoc(doc) ? <LegalDocument key={doc} doc={doc} /> : <Empty icon="help" title="legal.notFound" />}
    </>
  );
}
