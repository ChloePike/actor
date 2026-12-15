import { useEffect, useRef, type RefObject } from "react";

/**
 * Attaches an HLS source to a <video>. Safari and iOS play HLS natively; every other browser gets hls.js,
 * imported only then so it never weighs on the main bundle or on Safari users. The light build is enough for
 * the transcoder's output (H.264/AAC VOD, no subtitles or alternate audio).
 */
export function useHls(video: RefObject<HTMLVideoElement | null>, src: string | null, onFatal: () => void): void {
  const fatal = useRef(onFatal);
  fatal.current = onFatal;
  useEffect(() => {
    const el = video.current;
    if (!el || !src) return;
    if (el.canPlayType("application/vnd.apple.mpegurl")) {
      el.src = src;
      return () => {
        el.removeAttribute("src");
        el.load();
      };
    }
    let disposed = false;
    let hls: import("hls.js/light").default | null = null;
    import("hls.js/light").then(
      ({ default: Hls }) => {
        if (disposed) return;
        if (!Hls.isSupported()) return fatal.current();
        hls = new Hls();
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (data.fatal) fatal.current();
        });
        hls.loadSource(src);
        hls.attachMedia(el);
      },
      () => fatal.current(),
    );
    return () => {
      disposed = true;
      hls?.destroy();
    };
  }, [video, src]);
}
