/**
 * Resized copies of media pictures through Cloudflare image transformations (`/cdn-cgi/image/` on the media host).
 * Only URLs on the media origin the app registers are rewritten; anything else (and local dev, where none is set)
 * passes through. Widths snap to a few steps so each picture has few variants (transformations are billed per
 * unique picture and size).
 */
let origin = "";
const STEPS = [96, 200, 400, 640, 1080];

export function setImageOrigin(o: string | undefined): void {
  origin = (o ?? "").replace(/\/$/, "");
}

export function sizedImage(url: string, px: number): string;
export function sizedImage(url: string | null | undefined, px: number): string | undefined;
export function sizedImage(url: string | null | undefined, px: number): string | undefined {
  if (!url) return undefined;
  if (!origin || !url.startsWith(origin + "/") || url.startsWith(origin + "/cdn-cgi/")) return url;
  const width = STEPS.find((s) => s >= px) ?? STEPS[STEPS.length - 1];
  return `${origin}/cdn-cgi/image/width=${width},quality=80,format=auto${url.slice(origin.length)}`;
}
