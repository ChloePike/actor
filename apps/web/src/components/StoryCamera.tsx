import { useT } from "@app/i18n/react";
import { Button, EmptyState, Icon, Skeleton } from "@app/ui";
import { useEffect, useRef, useState } from "react";

type Status = "starting" | "ready" | "denied" | "unsupported" | "failed";

/** First container the browser can record; the upload API accepts the base type (no codecs parameter). */
function recorderType(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  return ["video/mp4", "video/webm;codecs=vp9,opus", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m)) ?? null;
}

/**
 * Camera tab: live preview, photo capture, and video recording that stops itself at maxSeconds. A captured file
 * goes through the same path as a picked one. Recording is offered only where MediaRecorder works.
 */
export function StoryCamera({ maxSeconds, onCapture }: { maxSeconds: number; onCapture: (file: File) => void }) {
  const t = useT();
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const [status, setStatus] = useState<Status>("starting");
  const [facing, setFacing] = useState<"user" | "environment">("user");
  const [elapsed, setElapsed] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const mime = recorderType();

  useEffect(() => {
    if (!navigator.mediaDevices?.getUserMedia) return setStatus("unsupported");
    let cancelled = false;
    setStatus("starting");
    const constraints = { video: { facingMode: facing, width: { ideal: 1080 }, height: { ideal: 1920 } } };
    // Sound is optional: a refused or missing microphone still allows photos and silent video.
    navigator.mediaDevices
      .getUserMedia({ ...constraints, audio: !!mime })
      .catch(() => navigator.mediaDevices.getUserMedia(constraints))
      .then(
        (s) => {
          if (cancelled) return s.getTracks().forEach((tr) => tr.stop());
          stream.current = s;
          if (video.current) video.current.srcObject = s;
          setStatus("ready");
        },
        (e: unknown) => {
          if (cancelled) return;
          const name = e instanceof DOMException ? e.name : "";
          setStatus(name === "NotAllowedError" || name === "SecurityError" ? "denied" : name === "NotFoundError" || name === "OverconstrainedError" ? "unsupported" : "failed");
        },
      );
    return () => {
      cancelled = true;
      recorder.current?.state === "recording" && recorder.current.stop();
      stream.current?.getTracks().forEach((tr) => tr.stop());
      stream.current = null;
    };
  }, [facing, attempt, mime]);

  useEffect(() => {
    if (elapsed === null) return;
    if (elapsed >= maxSeconds) return void recorder.current?.stop();
    const id = window.setTimeout(() => setElapsed((n) => (n === null ? null : n + 1)), 1000);
    return () => clearTimeout(id);
  }, [elapsed, maxSeconds]);

  const photo = () => {
    const v = video.current;
    if (!v?.videoWidth) return;
    const c = document.createElement("canvas");
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    const g = c.getContext("2d")!;
    if (facing === "user") {
      g.translate(c.width, 0);
      g.scale(-1, 1);
    }
    g.drawImage(v, 0, 0);
    c.toBlob((b) => b && onCapture(new File([b], `camera-${Date.now()}.jpg`, { type: "image/jpeg" })), "image/jpeg", 0.9);
  };

  const record = () => {
    if (!stream.current || !mime) return;
    if (recorder.current?.state === "recording") return recorder.current.stop();
    const chunks: Blob[] = [];
    const r = new MediaRecorder(stream.current, { mimeType: mime });
    r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    r.onstop = () => {
      setElapsed(null);
      const type = mime.split(";")[0]!;
      if (chunks.length) onCapture(new File(chunks, `camera-${Date.now()}.${type === "video/mp4" ? "mp4" : "webm"}`, { type }));
    };
    recorder.current = r;
    r.start(1000);
    setElapsed(0);
  };

  if (status === "unsupported") return <EmptyState icon="camera" title={t("stories.camera.unsupported")} text={t("stories.camera.unsupportedText")} />;
  if (status === "denied") {
    return (
      <EmptyState icon="camera" title={t("stories.camera.denied")} text={t("stories.camera.deniedText")}>
        <Button onClick={() => setAttempt((n) => n + 1)}>{t("common.retry")}</Button>
      </EmptyState>
    );
  }
  if (status === "failed") {
    return (
      <EmptyState icon="camera" title={t("common.error.title")} text={t("stories.camera.failedText")}>
        <Button onClick={() => setAttempt((n) => n + 1)}>{t("common.retry")}</Button>
      </EmptyState>
    );
  }
  const recording = elapsed !== null;
  return (
    <div className="story-compose story-camera">
      {status === "starting" ? <span className="story-camera__wait" role="status" aria-label={t("common.loading")}><Skeleton height={12} width="40%" /></span> : null}
      <video ref={video} className="story__media" style={{ transform: facing === "user" ? "scaleX(-1)" : undefined }} autoPlay muted playsInline />
      {recording ? <div className="story-camera__timer" role="timer">{t("stories.camera.elapsed", { s: elapsed, max: maxSeconds })}</div> : null}
      <div className="story-compose__bottom story-camera__controls">
        <button type="button" className="story-compose__btn" aria-label={t("stories.camera.switch")} disabled={recording} onClick={() => setFacing(facing === "user" ? "environment" : "user")}>
          <Icon name="refresh" size={20} />
        </button>
        <button type="button" className="story-camera__shutter" aria-label={t("stories.camera.photo")} disabled={status !== "ready" || recording} onClick={photo}>
          <Icon name="camera" size={24} />
        </button>
        {mime ? (
          <button type="button" className="story-compose__btn" aria-label={t(recording ? "stories.camera.stop" : "stories.camera.record")} aria-pressed={recording} disabled={status !== "ready"} onClick={record}>
            <Icon name="video" size={20} />
          </button>
        ) : (
          <span style={{ width: 40 }} />
        )}
      </div>
    </div>
  );
}
