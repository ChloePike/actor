import { POST_MEDIA_MAX } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { useNavigate, useParams } from "react-router";
import { type AiComposeState, type AiPick, AiImageTool } from "../components/AiImage.tsx";
import "../components/studio.css";

/** /ai/images, and /ai/images/:id (a finished generation, from its notification) */
export default function AiImages() {
  const t = useT();
  const navigate = useNavigate();
  const { id } = useParams();
  const use = (pick: AiPick) => navigate(pick.target === "story" ? "/compose/story" : "/compose", { state: { ai: pick } satisfies AiComposeState });
  return (
    <div className="ai-screen">
      <header className="wizard-top">
        <button type="button" className="wizard-top__side" onClick={() => navigate(-1)}>{t("common.close")}</button>
        <h1>{t("ai.title")}</h1>
      </header>
      <AiImageTool key={id ?? "new"} targets={["post", "story"]} maxPost={POST_MEDIA_MAX} openId={id} onUse={use} />
    </div>
  );
}
