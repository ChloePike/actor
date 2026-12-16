import type { OfficialSoundView, Page } from "@app/contracts";
import { ConfirmButton } from "../components/Confirm.tsx";
import { useLocale, useT } from "@app/i18n/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi, ApiError } from "../lib/api.ts";
import { date } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { Badge, Button, IconButton, Modal, RowActions, Table, TextField } from "../ui/index.ts";

const AUDIO_TYPES = "audio/mpeg,audio/mp4,audio/webm,audio/ogg";
const IMAGE_TYPES = "image/jpeg,image/png,image/webp";

/** Presign through the API, then PUT the file straight to storage (bytes never pass through a Worker) */
async function upload(file: File, kind: "audio" | "image"): Promise<string> {
  const put = await adminApi<{ key: string; url: string; headers: Record<string, string> }>("/sounds/uploads", { method: "POST", body: { kind, contentType: file.type, bytes: file.size } });
  const res = await fetch(put.url, { method: "PUT", headers: put.headers, body: file });
  if (!res.ok) throw new ApiError(res.status, "upload_failed", res.statusText);
  return put.key;
}

/** Length read by the browser; the server never decodes audio */
function audioLength(file: File): Promise<number> {
  const url = URL.createObjectURL(file);
  return new Promise((resolve, reject) => {
    const a = document.createElement("audio");
    a.preload = "metadata";
    a.onloadedmetadata = () => (URL.revokeObjectURL(url), Number.isFinite(a.duration) ? resolve(Math.round(a.duration * 1000)) : reject(new ApiError(400, "bad_request", "unknown duration")));
    a.onerror = () => (URL.revokeObjectURL(url), reject(new ApiError(400, "bad_request", "unreadable audio")));
    a.src = url;
  });
}

const length = (ms: number) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Content, Sounds: the platform's official sounds, offered first in the Story and chat music pickers */
export default function Sounds() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const q = usePaged(["official-sounds"], (cursor) => adminApi<Page<OfficialSoundView>>("/sounds", { query: { cursor } }));
  const [editing, setEditing] = useState<OfficialSoundView | "new" | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const player = useRef<HTMLAudioElement>(null);
  const toggle = useMutation({
    mutationFn: (s: OfficialSoundView) => adminApi(`/sounds/${s.id}`, { method: "POST", body: { action: s.removed ? "restore" : "remove" } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["official-sounds"] }),
  });
  const play = (s: OfficialSoundView) => {
    const a = player.current;
    if (!a) return;
    if (playing === s.id) return a.pause();
    a.src = s.url;
    setPlaying(s.id);
    void a.play().catch(() => setPlaying(null));
  };
  return (
    <>
      <PageHeader>
        <Button size="sm" onClick={() => setEditing("new")}>{t("admin.sounds.add")}</Button>
      </PageHeader>
      <p className="adm-note">{t("admin.sounds.hint")}</p>
      <ErrorLine error={toggle.error} />
      <audio ref={player} preload="none" onPause={() => setPlaying(null)} onEnded={() => setPlaying(null)} />
      <PagedView query={q} skeleton={<TableSkeleton rows={4} />} empty={<Empty icon="sounds" title="admin.sounds.empty" text="admin.sounds.emptyText" />}>
        {(items) => (
          <div className="adm-table-pad" style={{ marginTop: 16 }}>
            <Table
              rows={items}
              rowKey={(s) => s.id}
              columns={[
                {
                  key: "title",
                  header: t("admin.sounds.title"),
                  render: (s) => (
                    <span className="row" style={{ gap: 10, flexWrap: "nowrap" }}>
                      <span className="adm-thumb" style={s.cover ? { backgroundImage: `url("${s.cover}")` } : undefined} />
                      <span className="adm-strong">{s.title}</span>
                    </span>
                  ),
                },
                { key: "artist", header: t("admin.sounds.artist"), render: (s) => s.artist ?? "—" },
                { key: "length", header: t("admin.sounds.length"), render: (s) => length(s.durationMs) },
                { key: "uses", header: t("admin.sounds.uses"), align: "end", render: (s) => s.uses },
                { key: "status", header: t("admin.col.status"), render: (s) => <Badge tone={s.removed ? "warning" : "neutral"}>{t(s.removed ? "admin.sounds.removed" : "admin.sounds.live")}</Badge> },
                { key: "created", header: t("admin.col.created"), render: (s) => date(s.createdAt, locale) },
                {
                  key: "actions",
                  header: t("admin.col.actions"),
                  render: (s) => (
                    <RowActions>
                      <IconButton icon={playing === s.id ? "pause" : "play"} size="sm" label={t(playing === s.id ? "admin.sounds.pause" : "admin.sounds.play")} onClick={() => play(s)} />
                      <IconButton icon="edit" size="sm" label={t("admin.sounds.edit")} onClick={() => setEditing(s)} />
                      {s.removed ? <IconButton icon="restore" size="sm" label={t("admin.sounds.restore")} disabled={toggle.isPending} onClick={() => toggle.mutate(s)} /> : <ConfirmButton iconOnly danger icon="remove" disabled={toggle.isPending} label={t("admin.sounds.remove")} title={t("admin.confirm.sound.title")} text={t("admin.confirm.sound.text")} onConfirm={() => toggle.mutate(s)} />}
                    </RowActions>
                  ),
                },
              ]}
            />
          </div>
        )}
      </PagedView>
      {editing ? <SoundForm sound={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void qc.invalidateQueries({ queryKey: ["official-sounds"] }); }} /> : null}
    </>
  );
}

/** Add (audio file required) or edit (title, artist line, cover) an official sound */
function SoundForm({ sound, onClose, onSaved }: { sound: OfficialSoundView | null; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const [title, setTitle] = useState(sound?.title ?? "");
  const [artist, setArtist] = useState(sound?.artist ?? "");
  const [audio, setAudio] = useState<{ file: File; durationMs: number } | null>(null);
  const [cover, setCover] = useState<{ file: File; url: string } | null>(null);
  const [problem, setProblem] = useState<unknown>(null);
  const audioInput = useRef<HTMLInputElement>(null);
  const coverInput = useRef<HTMLInputElement>(null);
  const save = useMutation({
    mutationFn: async () => {
      const coverKey = cover ? await upload(cover.file, "image") : (sound?.coverKey ?? null);
      if (sound) return adminApi(`/sounds/${sound.id}`, { method: "PUT", body: { title: title.trim(), artist: artist.trim(), coverKey } });
      const key = await upload(audio!.file, "audio");
      return adminApi("/sounds", { method: "POST", body: { key, title: title.trim(), artist: artist.trim(), coverKey, durationMs: audio!.durationMs } });
    },
    onSuccess: onSaved,
  });
  const pickAudio = async (file: File | undefined) => {
    setProblem(null);
    if (!file) return;
    try {
      const durationMs = await audioLength(file);
      setAudio({ file, durationMs });
      if (!title.trim()) setTitle(file.name.replace(/\.[^.]+$/, "").slice(0, 60));
    } catch (e) {
      setProblem(e);
    }
  };
  const coverUrl = cover?.url ?? sound?.cover ?? null;
  return (
    <Modal title={t(sound ? "admin.sounds.edit" : "admin.sounds.add")} onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button disabled={!title.trim() || (!sound && !audio)} loading={save.isPending} onClick={() => save.mutate()}>{t(sound ? "common.save" : "admin.sounds.add")}</Button></>}>
      <div className="adm-form">
        {sound ? null : (
          <div className="row">
            <Button size="sm" variant="secondary" onClick={() => audioInput.current?.click()}>{t(audio ? "admin.sounds.replaceAudio" : "admin.sounds.pickAudio")}</Button>
            <span className="muted grow">{audio ? `${audio.file.name} · ${length(audio.durationMs)}` : t("admin.sounds.audioHint")}</span>
          </div>
        )}
        <TextField label={t("admin.sounds.title")} value={title} onChange={(v) => setTitle(v.slice(0, 60))} />
        <TextField label={t("admin.sounds.artist")} hint={t("admin.sounds.artistHint")} value={artist} onChange={(v) => setArtist(v.slice(0, 80))} />
        <div className="row">
          <span className="adm-thumb adm-thumb--lg" style={coverUrl ? { backgroundImage: `url("${coverUrl}")` } : undefined} />
          <Button size="sm" variant="secondary" onClick={() => coverInput.current?.click()}>{t(coverUrl ? "admin.sounds.replaceCover" : "admin.sounds.pickCover")}</Button>
          <span className="muted grow">{t("admin.sounds.coverHint")}</span>
        </div>
        <ErrorLine error={problem ?? save.error} />
        <input ref={audioInput} type="file" accept={AUDIO_TYPES} hidden onChange={(e) => (void pickAudio(e.target.files?.[0]), (e.target.value = ""))} />
        <input
          ref={coverInput}
          type="file"
          accept={IMAGE_TYPES}
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) setCover({ file: f, url: URL.createObjectURL(f) });
          }}
        />
      </div>
    </Modal>
  );
}
