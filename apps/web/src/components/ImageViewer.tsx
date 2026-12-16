import { useT } from "@app/i18n/react";
import { Icon } from "@app/ui";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEscape } from "../lib/hooks.ts";

/** Full-screen viewer for a post's pictures: arrows, arrow keys and a horizontal swipe move between them. */
export function ImageViewer({ urls, start, onClose }: { urls: string[]; start: number; onClose: () => void }) {
  const t = useT();
  const [i, setI] = useState(start);
  const swipe = useRef<number | null>(null);
  useEscape(true, onClose);
  const go = (step: number) => setI((n) => Math.min(urls.length - 1, Math.max(0, n + step)));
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
      onClick={(e) => e.target === e.currentTarget && onClose()}
      onPointerDown={(e) => (swipe.current = e.clientX)}
      onPointerUp={(e) => {
        if (swipe.current === null) return;
        const dx = e.clientX - swipe.current;
        swipe.current = null;
        if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
      }}
    >
      <img src={urls[i]} alt="" draggable={false} />
      <button type="button" className="image-viewer__close" aria-label={t("common.close")} onClick={onClose}><Icon name="close" size={22} /></button>
      {i > 0 ? <button type="button" className="image-viewer__nav image-viewer__nav--prev" aria-label={t("post.imagePrev")} onClick={() => go(-1)}><Icon name="back" size={22} /></button> : null}
      {i < urls.length - 1 ? <button type="button" className="image-viewer__nav image-viewer__nav--next" aria-label={t("post.imageNext")} onClick={() => go(1)}><Icon name="back" size={22} /></button> : null}
      {urls.length > 1 ? <span className="image-viewer__count">{`${i + 1} / ${urls.length}`}</span> : null}
    </div>,
    document.body,
  );
}
