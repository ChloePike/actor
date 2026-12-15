import type { StoryQuotaView, StudioCharacter } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, Dialog, EmptyState, Icon, Skeleton } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { completeUpload, mediaKind, probe, upload } from "../lib/upload.ts";

const MAX_VIDEO_S = 60;

interface Picked {
  file: File;
  url: string;
  meta: { width: number; height: number; durationMs?: number };
}

/**
 * Story composer: pick an image or short video, preview it, publish as yourself or a managed Character.
 * Upload order: presign -> PUT to R2 -> create the story -> complete (queues transcode/scan for that story).
 * The daily cap is checked before uploading so a capped user never uploads a file that cannot be posted.
 */
export function StoryComposer({ onDone }: { onDone: (username: string) => void }) {
  const t = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { me } = useSession();
  const chars = useApi<{ items: StudioCharacter[] }>(["me", "characters"], "/me/characters");
  const [asId, setAsId] = useState<string | null>(null);
  const quota = useApi<StoryQuotaView>(["stories", "quota", asId], `/stories/quota${asId ? `?as=${encodeURIComponent(asId)}` : ""}`);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [nsfw, setNsfw] = useState(false);
  const [problem, setProblem] = useState<MessageKey | null>(null);
  const [limitOpen, setLimitOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const author = asId ? chars.data?.items.find((c) => c.account.id === asId)?.account : null;
  const name = author?.displayName ?? me?.displayName ?? "";
  const username = author?.username ?? me?.username ?? "";
  const capped = !!quota.data && quota.data.used >= quota.data.limit;

  useEffect(() => () => void (picked && URL.revokeObjectURL(picked.url)), [picked]);

  const choose = async (file: File | undefined) => {
    setProblem(null);
    if (!file) return;
    if (!mediaKind(file)) return setProblem("error.bad_request");
    try {
      const meta = await probe(file);
      if (meta.durationMs && meta.durationMs > MAX_VIDEO_S * 1000) return setProblem("stories.videoTooLong");
      setPicked({ file, url: URL.createObjectURL(file), meta });
    } catch (e) {
      setProblem(e instanceof ApiError ? e.messageKey : "error.bad_request");
    }
  };

  const publish = useMutation({
    mutationFn: async (p: Picked) => {
      const media = await upload(p.file, p.meta);
      const { id } = await api<{ id: string }>("/stories", { method: "POST", body: { media, nsfw, asAccountId: asId ?? undefined } });
      await completeUpload(media, { type: "story", id });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["stories"] });
      onDone(username);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === "story_limit") {
        void quota.refetch();
        setLimitOpen(true);
      } else setProblem(e instanceof ApiError ? e.messageKey : "common.error.title");
    },
  });

  const share = () => {
    if (!picked) return;
    if (capped) return setLimitOpen(true);
    setProblem(null);
    publish.mutate(picked);
  };

  const quotaLine = quota.data ? (
    capped ? t("stories.quotaUsed", { n: quota.data.limit }) : t("stories.quotaLeft", { n: quota.data.limit - quota.data.used, h: quota.data.ttlHours })
  ) : quota.isPending ? <Skeleton width={140} height={10} /> : null;

  const fileInput = <input ref={input} type="file" accept="image/*,video/*" hidden onChange={(e) => void choose(e.target.files?.[0])} />;
  const alert = problem ? <div role="alert" style={{ color: "var(--unread)", padding: "0 16px" }}>{t(problem, { s: MAX_VIDEO_S })}</div> : null;
  const limitDialog = limitOpen ? (
    <Dialog title={t("error.story_limit")} text={t("stories.limitText", { n: quota.data?.limit ?? 1 })} onClose={() => setLimitOpen(false)}>
      <Button onClick={() => navigate("/membership")}>{t("stories.seeMembership")}</Button>
      <Button variant="secondary" onClick={() => setLimitOpen(false)}>{t("stories.gotIt")}</Button>
    </Dialog>
  ) : null;

  if (!picked) {
    return (
      <div className="stack" style={{ paddingTop: 12 }}>
        {chars.data?.items.length ? (
          <div className="row" style={{ flexWrap: "wrap", gap: 8, padding: "0 16px" }}>
            <span className="muted">{t("compose.postAs")}</span>
            <Chip selected={!asId} onClick={() => setAsId(null)}>@{me?.username}</Chip>
            {chars.data.items.map(({ account: c }) => (
              <Chip key={c.id} selected={asId === c.id} onClick={() => setAsId(c.id)}>@{c.username}</Chip>
            ))}
          </div>
        ) : null}
        <EmptyState icon="images" title={t("stories.pick")} text={t("stories.pickText", { s: MAX_VIDEO_S })}>
          <Button onClick={() => input.current?.click()}>{t("stories.pick")}</Button>
          <span className="muted">{quotaLine}</span>
        </EmptyState>
        {alert}
        {fileInput}
        {limitDialog}
      </div>
    );
  }

  return (
    <>
      <div className="story-compose">
        {mediaKind(picked.file) === "video" ? (
          <video className="story__media" src={picked.url} autoPlay muted loop playsInline />
        ) : (
          <img className="story__media" src={picked.url} alt="" />
        )}
        <div className="story-compose__top">
          <button type="button" className="story-compose__btn" aria-label={t("common.close")} onClick={() => setPicked(null)} disabled={publish.isPending}>
            <Icon name="close" size={20} />
          </button>
          <span className="grow" />
          <button type="button" className="story-compose__btn" aria-label={t("compose.nsfw")} aria-pressed={nsfw} onClick={() => setNsfw(!nsfw)}>
            <Icon name="eye-off" size={20} />
          </button>
        </div>
        <div className="story-compose__bottom">
          <span className="story-compose__who">
            <span style={{ display: "flex", borderRadius: "50%", boxShadow: "0 0 0 2px #fff" }}>
              <Avatar src={author?.avatar} size={36} alt={name} />
            </span>
            <span style={{ minWidth: 0 }}>
              <b>{name}</b>
              <small>{quotaLine}</small>
            </span>
          </span>
          <Button onClick={share} disabled={publish.isPending}>{t(publish.isPending ? "stories.uploading" : "stories.share")}</Button>
        </div>
      </div>
      {alert}
      {limitDialog}
    </>
  );
}
