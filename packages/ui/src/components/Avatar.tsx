import { sizedImage } from "../image.ts";
export interface AvatarProps {
  src?: string | null;
  alt?: string;
  size?: number;
  /** Number of ring segments: one per story, capped at 20 */
  stories?: number;
  /** Unseen segments, drawn in the light-blue accent */
  unseen?: number;
}

export function Avatar({ src, alt = "", size = 52, stories = 0, unseen = 0 }: AvatarProps) {
  const n = Math.min(stories, 20);
  const u = Math.min(unseen, n);
  const img = { backgroundImage: src ? `url("${sizedImage(src, size * 2)}")` : undefined };
  if (!n) {
    return (
      <span className="sui-avatar" style={{ width: size, height: size }} role="img" aria-label={alt}>
        <span className="sui-avatar__img" style={{ left: 0, top: 0, width: size, height: size, ...img }} />
      </span>
    );
  }
  const C = 2 * Math.PI * 45;
  const seg = C / n;
  const gap = n > 1 ? Math.min(8, seg * 0.3) : 0;
  const dash = seg - gap;
  const seen = n - u;
  let seenDash: string | undefined;
  if (u && seen && n > 1) {
    const arr: number[] = [];
    for (let i = 0; i < seen; i++) arr.push(dash, gap);
    arr[arr.length - 1] = C - (seen * seg - gap);
    seenDash = arr.join(" ");
  }
  const pad = Math.round(size * 0.1);
  return (
    <span className="sui-avatar" style={{ width: size, height: size }} role="img" aria-label={alt}>
      <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden>
        <circle
          className={u ? "sui-avatar__unseen" : "sui-avatar__seen"}
          cx={50} cy={50} r={45} fill="none" strokeWidth={4}
          strokeLinecap={n > 1 ? "round" : "butt"}
          strokeDasharray={n > 1 ? `${dash} ${gap}` : undefined}
        />
        {seenDash ? <circle className="sui-avatar__seen" cx={50} cy={50} r={45} fill="none" strokeWidth={4.6} strokeLinecap="round" strokeDasharray={seenDash} /> : null}
      </svg>
      <span className="sui-avatar__img" style={{ left: pad, top: pad, width: size - 2 * pad, height: size - 2 * pad, ...img }} />
    </span>
  );
}
