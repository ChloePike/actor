import { useT } from "@app/i18n/react";
import { useNavigate } from "react-router";
import { ComposeBox } from "../components/ComposeBox.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

export default function Compose() {
  const t = useT();
  const navigate = useNavigate();
  return (
    <>
      <PageHeader back title={t("nav.compose")} />
      <ComposeBox onDone={() => navigate("/")} />
    </>
  );
}
