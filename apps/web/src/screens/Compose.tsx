import { useLocation, useNavigate, useSearchParams } from "react-router";
import type { AiComposeState } from "../components/AiImage.tsx";
import { ComposeBox } from "../components/ComposeBox.tsx";
import { goBack } from "../layout/AppShell.tsx";

/**
 * /compose, /compose?draft=<id> to resume a draft or scheduled post, or /compose?quote=<postId> to quote a post; route
 * state `ai` brings generated pictures. The composer draws its own header (board Compose).
 */
export default function Compose() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const draftId = params.get("draft") ?? undefined;
  const quoteOf = draftId ? undefined : (params.get("quote") ?? undefined);
  const ai = (useLocation().state as AiComposeState | null)?.ai;
  return (
    <ComposeBox
      key={draftId ?? quoteOf ?? "new"}
      draftId={draftId}
      quoteOf={quoteOf}
      ai={draftId ? undefined : ai}
      onCancel={() => goBack(navigate)}
      onDone={(saved) => void navigate(saved === "draft" ? "/compose/drafts" : "/")}
    />
  );
}
