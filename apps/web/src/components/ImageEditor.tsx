import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Button, Chip, Sheet, Skeleton } from "@app/ui";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CROP_ASPECTS, type Edit, exportEdit, FILTERS, type Layer, loadImage, NO_EDIT, render } from "../lib/image-edit.ts";
import { type ComposerOverlay, OverlayEditor, OverlayFaces, OverlayForm } from "./StoryOverlays.tsx";

/** Longest side of the live preview; the saved file is rendered again at full size */
const PREVIEW = 520;
const MAX_LAYERS = 10;

const isLayer = (o: ComposerOverlay): o is Layer & ComposerOverlay => o.type === "text" || o.type === "emoji";

/**
 * Crop (aspect, zoom, drag to place) and filters for one picked image, in the browser; with `overlays`, also text and
 * stickers (the Story overlay elements, dragged into place), burned into the picture on save. `onDone` gets the
 * edited file, which replaces the picked one before upload.
 */
export function ImageEditor({ file, overlays, onDone, onClose }: { file: File; overlays?: boolean; onDone: (file: File, meta: { width: number; height: number }) => void; onClose: () => void }) {
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [edit, setEdit] = useState<Edit>(NO_EDIT);
  const [saving, setSaving] = useState(false);
  const [layers, setLayers] = useState<ComposerOverlay[]>([]);
  const [placing, setPlacing] = useState(false);
  const [tool, setTool] = useState<"text" | "emoji" | null>(null);
  const drag = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

  useEffect(() => {
    const url = URL.createObjectURL(file);
    loadImage(url).then(setImg, () => setFailed(true));
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    if (img && canvas.current) render(canvas.current, img, edit, PREVIEW);
  }, [img, edit]);

  const set = (patch: Partial<Edit>) => setEdit((e) => ({ ...e, ...patch }));
  const save = async () => {
    if (!img) return;
    setSaving(true);
    try {
      const out = await exportEdit(img, edit, file.name, file.type, layers.filter(isLayer), canvas.current?.getBoundingClientRect().width ?? 0);
      onDone(out.file, { width: out.width, height: out.height });
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  // Dragging moves the crop over the picture: a drag across the whole preview moves it from one edge to the other.
  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, panX: edit.panX, panY: edit.panY };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (!d) return;
    const box = e.currentTarget.getBoundingClientRect();
    set({ panX: Math.max(-1, Math.min(1, d.panX - ((e.clientX - d.x) / box.width) * 2)), panY: Math.max(-1, Math.min(1, d.panY - ((e.clientY - d.y) / box.height) * 2)) });
  };

  return createPortal(
    <Sheet title={t("editor.title")} onClose={onClose}>
      <div className="page-section stack">
        {failed ? <div role="alert" style={{ color: "var(--unread)" }}>{t("editor.failed")}</div> : null}
        <div style={{ display: "flex", justifyContent: "center", background: "var(--placeholder)", borderRadius: 16, overflow: "hidden", minHeight: 200 }}>
          {img ? (
            <div style={{ position: "relative", display: "flex" }}>
              <canvas
                ref={canvas}
                aria-label={t("editor.preview")}
                style={{ maxWidth: "100%", maxHeight: 420, touchAction: "none", cursor: edit.zoom > 1 || edit.aspect !== "original" ? "grab" : undefined }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={() => (drag.current = null)}
                onPointerCancel={() => (drag.current = null)}
              />
              {/* While placing, drags move the text and stickers; otherwise they move the crop. */}
              {placing ? <OverlayEditor overlays={layers} onChange={setLayers} /> : layers.length ? <OverlayFaces overlays={layers} /> : null}
            </div>
          ) : failed ? null : (
            <Skeleton height={260} />
          )}
        </div>
        {overlays ? (
          <div className="row" style={{ gap: 8 }}>
            <Chip selected={!placing} onClick={() => (setPlacing(false), setTool(null))}>{t("editor.adjust")}</Chip>
            <Chip selected={placing} onClick={() => setPlacing(true)}>{t("editor.layers")}</Chip>
          </div>
        ) : null}
        {placing ? (
          <>
            <div className="muted" style={{ fontSize: 13 }}>{t("editor.layersHint")}</div>
            <div className="row" style={{ gap: 8 }}>
              <Chip selected={tool === "text"} disabled={layers.length >= MAX_LAYERS} onClick={() => setTool(tool === "text" ? null : "text")}>{t("stories.overlay.text")}</Chip>
              <Chip selected={tool === "emoji"} disabled={layers.length >= MAX_LAYERS} onClick={() => setTool(tool === "emoji" ? null : "emoji")}>{t("editor.sticker")}</Chip>
            </div>
            {tool ? <OverlayForm key={tool} kind={tool} onAdd={(o) => (setLayers([...layers, o]), setTool(null))} /> : null}
          </>
        ) : (
          <>
            <div className="muted" style={{ fontSize: 13 }}>{t("editor.crop")}</div>
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              {CROP_ASPECTS.map((a) => (
                <Chip key={a} selected={edit.aspect === a} onClick={() => set({ aspect: a, panX: 0, panY: 0 })}>{a === "original" ? t("editor.original") : a}</Chip>
              ))}
            </div>
            <label className="row" style={{ gap: 12 }}>
              <span className="muted" style={{ fontSize: 13 }}>{t("editor.zoom")}</span>
              <input className="grow" type="range" min={1} max={3} step={0.05} value={edit.zoom} onChange={(e) => set({ zoom: Number(e.target.value) })} />
            </label>
            <div className="muted" style={{ fontSize: 13 }}>{t("editor.filter")}</div>
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              {FILTERS.map((f) => (
                <Chip key={f} selected={edit.filter === f} onClick={() => set({ filter: f })}>{t(`editor.filter.${f}` as MessageKey)}</Chip>
              ))}
            </div>
          </>
        )}
        <div className="row" style={{ gap: 8 }}>
          <Button variant="secondary" onClick={() => (setEdit(NO_EDIT), setLayers([]))} disabled={saving}>{t("editor.reset")}</Button>
          <span className="grow" />
          <Button variant="secondary" onClick={onClose} disabled={saving}>{t("common.cancel")}</Button>
          <Button onClick={() => void save()} disabled={!img || saving}>{t("editor.done")}</Button>
        </div>
      </div>
    </Sheet>,
    document.body,
  );
}
