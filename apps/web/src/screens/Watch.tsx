import { useT } from "@app/i18n/react";
import { Button, Points } from "@app/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useParams } from "react-router";
import { Empty } from "../components/States.tsx";
import { api } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

interface Episode { id: string; idx: number; title: string; locked: boolean; price: number; hls: string | null; poster: string | null }

/** Episode player. HLS plays natively in Safari; other browsers need hls.js, loaded on demand later. */
export default function Watch() {
  const t = useT();
  const { id = "", idx = "1" } = useParams();
  const qc = useQueryClient();
  const q = useApi<{ title: string; episodeList: Episode[] }>(["series", id], `/drama/series/${id}`);
  const ep = q.data?.episodeList.find((e) => e.idx === Number(idx));
  return (
    <>
      <PageHeader back title={ep ? `${q.data?.title} · ${t("drama.episode", { n: ep.idx })}` : ""} />
      {!ep ? (
        q.isPending ? null : <Empty icon="shorts" title="common.notFound" />
      ) : ep.locked ? (
        <div className="center-page stack" style={{ minHeight: 360 }}>
          <Button onClick={() => void api(`/drama/series/${id}/unlock`, { method: "POST", body: { episode: ep.idx } }).then(() => qc.invalidateQueries({ queryKey: ["series", id] }))}>
            {t("drama.locked")} · <Points value={ep.price} />
          </Button>
        </div>
      ) : (
        <div style={{ aspectRatio: "9 / 16", maxHeight: "80dvh", background: "#000", margin: "0 auto" }}>
          <video src={ep.hls ?? undefined} poster={ep.poster ?? undefined} controls playsInline autoPlay style={{ width: "100%", height: "100%" }} />
        </div>
      )}
    </>
  );
}
