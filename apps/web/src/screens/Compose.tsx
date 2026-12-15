import { useT } from "@app/i18n/react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import type { AiComposeState } from "../components/AiImage.tsx";
import { ComposeBox } from "../components/ComposeBox.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

/**
 * /compose, /compose?draft=<id> to resume a draft or scheduled post, or /compose?quote=<postId> to quote a post; route
 * state `ai` brings generated pictures
 */
export default function Compose() {
  const t = useT();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const draftId = params.get("draft") ?? undefined;
  const quoteOf = draftId ? undefined : (params.get("quote") ?? undefined);
  const ai = (useLocation().state as AiComposeState | null)?.ai;
  return (
    <>
      <PageHeader back title={t("nav.compose")} trailing={<Link to="/compose/drafts" className="muted">{t("compose.drafts")}</Link>} />
      <ComposeBox key={draftId ?? quoteOf ?? "new"} draftId={draftId} quoteOf={quoteOf} ai={draftId ? undefined : ai} onDone={(saved) => navigate(saved === "draft" ? "/compose/drafts" : "/")} />
    </>
  );
}
