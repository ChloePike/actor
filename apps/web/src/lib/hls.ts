import { playbackRenewDue, withPlaybackToken } from "@app/core/playback-client";
import { useEffect, useRef, type RefObject } from "react";

/** A fresh playback URL for the same episode, or null once the viewer may no longer watch it */
export type RenewPlayback = () => Promise<string | null>;

/**
 * Attaches an HLS source to a <video>. Safari and iOS play HLS natively; every other browser gets hls.js,
 * imported only then so it never weighs on the main bundle or on Safari users. The light build is enough for
 * the transcoder's output (H.264/AAC VOD, no subtitles or alternate audio).
 *
 * Episode tokens are short-lived (PLAYBACK_TTL_SEC). With `renew`, hls.js renews the URL shortly before the token runs
 * out and sends every later request under the new token, so playback goes on without a reload. Native players cannot
 * rewrite requests: when the expired token makes the media fail, the player renews and resumes where it was.
 */
export function useHls(video: RefObject<HTMLVideoElement | null>, src: string | null, onFatal: () => void, renew?: RenewPlayback): void {
  const fatal = useRef(onFatal);
  fatal.current = onFatal;
  const renewRef = useRef(renew);
  renewRef.current = renew;
  const renewable = !!renew;
  useEffect(() => {
    const el = video.current;
    if (!el || !src) return;
    let current = src;
    let pending: Promise<string | null> | null = null;
    // One renewal at a time, shared by every request waiting on it
    const renewOnce = () =>
      (pending ??= (renewRef.current?.() ?? Promise.resolve(null)).catch(() => null).finally(() => {
        pending = null;
      }));

    if (el.canPlayType("application/vnd.apple.mpegurl")) {
      el.src = src;
      const onError = async () => {
        if (!renewable) return;
        // Only an expired token is renewed; any other failure (or a refused renewal) is fatal
        if (!playbackRenewDue(current, Date.now() / 1000)) return fatal.current();
        const at = el.currentTime;
        const playing = !el.paused;
        const next = await renewOnce();
        if (!next) return fatal.current();
        current = next;
        el.addEventListener("loadedmetadata", () => {
          el.currentTime = at;
          if (playing) void el.play().catch(() => {});
        }, { once: true });
        el.src = next;
      };
      el.addEventListener("error", onError);
      return () => {
        el.removeEventListener("error", onError);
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
        hls = new Hls(
          renewable
            ? {
                xhrSetup: async (xhr, url) => {
                  if (playbackRenewDue(current, Date.now() / 1000)) current = (await renewOnce()) ?? current;
                  xhr.open("GET", withPlaybackToken(url, current), true);
                },
              }
            : {},
        );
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
  }, [video, src, renewable]);
}
