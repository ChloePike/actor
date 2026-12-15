import type { CharacterAssetView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, IconButton, TextField } from "@app/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useParams } from "react-router";
import { Empty, ErrorView, ListSkeleton } from "../components/States.tsx";
import { api, ApiError } from "../lib/api.ts";
import { usePaged } from "../lib/hooks.ts";
import { probe, transcoded, upload } from "../lib/upload.ts";
import { PageHeader } from "../layout/AppShell.tsx";

/**
 * /studio/:id/assets: the Character's asset library. Photos and videos uploaded here, tagged by scene and content,
 * are what the Character sends when someone in a chat asks for one; each person gets each asset at most once.
 */
export function CharacterAssets() {
  const t = useT();
  const id = useParams().id!;
  const qc = useQueryClient();
  const q = usePaged<CharacterAssetView>(["character", id, "assets"], `/characters/${id}/assets`);
  const picker = useRef<HTMLInputElement>(null);
  const [tags, setTags] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removed, setRemoved] = useState<Set<string>>(new Set());

  const add = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      const meta = await probe(file);
      const media = await upload(file, meta, undefined, `/characters/${id}/uploads`);
      if (media.kind === "video") await transcoded(media, id);
      const list = tags.split(/[,，#]/).map((x) => x.trim()).filter(Boolean);
      await api(`/characters/${id}/assets`, { method: "POST", body: { key: media.key, kind: media.kind, width: meta.width, height: meta.height, durationMs: meta.durationMs ?? 0, tags: list } });
      setTags("");
      void qc.invalidateQueries({ queryKey: ["character", id, "assets"] });
    } catch (e) {
      setError(e instanceof ApiError ? e.messageKey : "error.upload_failed");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (assetId: string) => {
    await api(`/characters/${id}/assets/${assetId}`, { method: "DELETE" });
    setRemoved((s) => new Set(s).add(assetId));
  };

  const items = q.items.filter((a) => !removed.has(a.id));
  return (
    <>
      <PageHeader back title={t("assets.title")} />
      <p className="page-section muted">{t("assets.hint")}</p>
      <div className="page-section stack">
        <TextField label={t("assets.tags")} hint={t("assets.tagsHint")} value={tags} onChange={setTags} />
        <input
          ref={picker}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif,image/avif,video/mp4,video/quicktime,video/webm"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void add(f);
          }}
        />
        <Button disabled={busy} onClick={() => picker.current?.click()}>{busy ? t("assets.uploading") : t("assets.add")}</Button>
        {error ? <span role="alert" style={{ color: "var(--unread)" }}>{t(error as "error.upload_failed")}</span> : null}
      </div>
      {q.isPending ? (
        <ListSkeleton rows={3} />
      ) : q.error ? (
        <ErrorView error={q.error} onRetry={() => void q.refetch()} />
      ) : !items.length ? (
        <Empty icon="images" title="assets.empty.title" text="assets.empty.text" />
      ) : (
        <div className="asset-grid">
          {items.map((a) => (
            <figure key={a.id} className="asset">
              <img src={a.kind === "video" ? (a.posterUrl ?? "") : a.url} alt={a.tags.join(", ")} loading="lazy" />
              <figcaption>
                <span className="grow">{a.kind === "video" ? `${t("chat.video")} · ` : ""}{a.tags.map((x) => `#${x}`).join(" ")}</span>
                <IconButton variant="plain" icon="delete" label={t("assets.remove")} onClick={() => void remove(a.id)} />
              </figcaption>
            </figure>
          ))}
          <div ref={q.sentinel} />
        </div>
      )}
    </>
  );
}
