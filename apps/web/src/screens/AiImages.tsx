import { POST_MEDIA_MAX } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { useNavigate, useParams } from "react-router";
import { type AiComposeState, type AiPick, AiImageTool } from "../components/AiImage.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

/** /ai/images, and /ai/images/:id (a finished generation, from its notification) */
export default function AiImages() {
  const t = useT();
  const navigate = useNavigate();
  const { id } = useParams();
  const use = (pick: AiPick) => navigate(pick.target === "story" ? "/compose/story" : "/compose", { state: { ai: pick } satisfies AiComposeState });
  return (
    <>
      <PageHeader back title={t("ai.title")} />
      <AiImageTool key={id ?? "new"} targets={["post", "story"]} maxPost={POST_MEDIA_MAX} openId={id} onUse={use} />
    </>
  );
}
