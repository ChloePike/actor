import { useT } from "@app/i18n/react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ComposeBox } from "../components/ComposeBox.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

/** /compose, or /compose?draft=<id> to resume a draft or scheduled post */
export default function Compose() {
  const t = useT();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const draftId = params.get("draft") ?? undefined;
  return (
    <>
      <PageHeader back title={t("nav.compose")} trailing={<Link to="/compose/drafts" className="muted">{t("compose.drafts")}</Link>} />
      <ComposeBox key={draftId ?? "new"} draftId={draftId} onDone={(saved) => navigate(saved === "draft" ? "/compose/drafts" : "/")} />
    </>
  );
}
