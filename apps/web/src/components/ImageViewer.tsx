import type { MediaView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Icon } from "@app/ui";
import { useEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { useEscape } from "../lib/hooks.ts";

/** Opens or closes the viewer with the picture growing out of, or back into, its thumbnail (board Motion "picture") */
export function morphPhoto(thumb: HTMLElement | undefined, update: () => void, closing = false): void {
  if (!thumb || !document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return update();
  // Only one element may carry the name at a time; in the viewer the open picture does
  const name = (on: boolean) => thumb.style.setProperty("view-transition-name", on ? "photo" : "");
  document.documentElement.dataset.nav = "photo";
  name(!closing);
  const transition = document.startViewTransition(() => {
    name(closing);
    flushSync(update);
  });
  void transition.finished.finally(() => name(false));
}

/**
 * Full-screen viewer for a post's pictures: arrows, arrow keys and a horizontal swipe move between them. The loaded
 * thumbnail stands in until the full picture is there.
 */
export function ImageViewer({ images, thumb, start, onClose }: { images: MediaView[]; thumb: (i: number) => HTMLImageElement | undefined; start: number; onClose: (i: number) => void }) {
  const t = useT();
  const [i, setI] = useState(start);
  const swipe = useRef<number | null>(null);
  const close = () => onClose(i);
  useEscape(true, close);
  const image = images[i]!;
  const small = thumb(i);
  const ratio = (image.width || small?.naturalWidth || 1) / (image.height || small?.naturalHeight || 1);
  const go = (step: number) => setI((n) => Math.min(images.length - 1, Math.max(0, n + step)));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  });
  return createPortal(
    <div
      className="image-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={t("post.imageViewer")}
      onClick={(e) => e.target === e.currentTarget && close()}
      onPointerDown={(e) => (swipe.current = e.clientX)}
      onPointerUp={(e) => {
        if (swipe.current === null) return;
        const dx = e.clientX - swipe.current;
        swipe.current = null;
        if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
      }}
    >
      <img key={i} src={image.url} alt="" draggable={false} style={{ aspectRatio: ratio, width: `min(100vw, ${100 * ratio}dvh)`, backgroundImage: small ? `url("${small.currentSrc}")` : undefined }} />
      <button type="button" className="image-viewer__close" aria-label={t("common.close")} onClick={close}><Icon name="close" size={22} /></button>
      {i > 0 ? <button type="button" className="image-viewer__nav image-viewer__nav--prev" aria-label={t("post.imagePrev")} onClick={() => go(-1)}><Icon name="back" size={22} /></button> : null}
      {i < images.length - 1 ? <button type="button" className="image-viewer__nav image-viewer__nav--next" aria-label={t("post.imageNext")} onClick={() => go(1)}><Icon name="back" size={22} /></button> : null}
      {images.length > 1 ? <span className="image-viewer__count">{`${i + 1} / ${images.length}`}</span> : null}
    </div>,
    document.body,
  );
}
