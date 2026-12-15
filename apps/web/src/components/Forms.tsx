import { useT } from "@app/i18n/react";
import { Button } from "@app/ui";
import { useRef, useState } from "react";
import { ApiError } from "../lib/api.ts";
import { completeUpload, probe, upload } from "../lib/upload.ts";

/** The error code of a failed save, as copy */
export function SaveError({ error }: { error: unknown }) {
  const t = useT();
  return error instanceof ApiError ? <div role="alert" style={{ color: "var(--unread)" }}>{t(error.messageKey)}</div> : null;
}

/** Picks an image and uploads it (avatars, banners); onPicked gets the storage key and a local preview URL. */
export function ImagePicker({ label, onPicked }: { label: string; onPicked: (key: string, url: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const pick = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      const media = await upload(file, await probe(file));
      await completeUpload(media);
      onPicked(media.key, URL.createObjectURL(file));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>{label}</Button>
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && void pick(e.target.files[0])} />
      <SaveError error={error} />
    </>
  );
}
