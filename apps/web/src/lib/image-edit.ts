/**
 * Crop and filters for picked images, on a canvas in the browser before upload (nothing goes to the server). Filters
 * are per-pixel colour transforms on ImageData, so they work where `CanvasRenderingContext2D.filter` is missing.
 */

export const CROP_ASPECTS = ["original", "1:1", "4:5", "16:9"] as const;
export type CropAspect = (typeof CROP_ASPECTS)[number];

export const FILTERS = ["none", "vivid", "warm", "cool", "fade", "mono"] as const;
export type FilterName = (typeof FILTERS)[number];

export interface Edit {
  aspect: CropAspect;
  /** 1 = the largest crop of the aspect; up to 3 */
  zoom: number;
  /** Where the crop sits in the room left around it, -1 (left/top) to 1 (right/bottom) */
  panX: number;
  panY: number;
  filter: FilterName;
}

export const NO_EDIT: Edit = { aspect: "original", zoom: 1, panX: 0, panY: 0, filter: "none" };

/** Longest side of the edited file */
const MAX_SIDE = 2048;

/** The part of the source image the edit keeps, in source pixels */
export function cropRect(width: number, height: number, e: Pick<Edit, "aspect" | "zoom" | "panX" | "panY">): { x: number; y: number; w: number; h: number } {
  const [a, b] = e.aspect === "original" ? [width, height] : (e.aspect.split(":").map(Number) as [number, number]);
  const ratio = a / b;
  let w = width;
  let h = w / ratio;
  if (h > height) {
    h = height;
    w = h * ratio;
  }
  w /= e.zoom;
  h /= e.zoom;
  const x = ((width - w) / 2) * (1 + clamp(e.panX));
  const y = ((height - h) / 2) * (1 + clamp(e.panY));
  return { x, y, w, h };
}

const clamp = (n: number) => Math.max(-1, Math.min(1, n));

/** Luminance weights (Rec. 709) */
const LR = 0.2126;
const LG = 0.7152;
const LB = 0.0722;

/** Applies the filter in place */
export function applyFilter(px: Uint8ClampedArray, filter: FilterName): void {
  if (filter === "none") return;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i]!;
    const g = px[i + 1]!;
    const b = px[i + 2]!;
    const l = LR * r + LG * g + LB * b;
    switch (filter) {
      case "mono":
        px[i] = px[i + 1] = px[i + 2] = l;
        break;
      case "vivid":
        px[i] = l + (r - l) * 1.35;
        px[i + 1] = l + (g - l) * 1.35;
        px[i + 2] = l + (b - l) * 1.35;
        break;
      case "warm":
        px[i] = r * 1.08 + 8;
        px[i + 2] = b * 0.88;
        break;
      case "cool":
        px[i] = r * 0.9;
        px[i + 2] = b * 1.08 + 8;
        break;
      case "fade":
        px[i] = 24 + r * 0.82;
        px[i + 1] = 24 + g * 0.82;
        px[i + 2] = 28 + b * 0.8;
        break;
    }
  }
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/** Draws the edit of `img` into `canvas`, scaled so its longest side is at most `maxSide` */
export function render(canvas: HTMLCanvasElement, img: HTMLImageElement, e: Edit, maxSide: number): void {
  const r = cropRect(img.naturalWidth, img.naturalHeight, e);
  const scale = Math.min(1, maxSide / Math.max(r.w, r.h));
  canvas.width = Math.max(1, Math.round(r.w * scale));
  canvas.height = Math.max(1, Math.round(r.h * scale));
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(img, r.x, r.y, r.w, r.h, 0, 0, canvas.width, canvas.height);
  if (e.filter === "none") return;
  const data = g.getImageData(0, 0, canvas.width, canvas.height);
  applyFilter(data.data, e.filter);
  g.putImageData(data, 0, 0);
}

/** The edited image as a new file (PNG and WebP keep their type, everything else becomes JPEG) */
export async function exportEdit(img: HTMLImageElement, e: Edit, name: string, type: string): Promise<{ file: File; width: number; height: number }> {
  const canvas = document.createElement("canvas");
  render(canvas, img, e, MAX_SIDE);
  const out = type === "image/png" || type === "image/webp" ? type : "image/jpeg";
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), out, 0.92));
  const ext = out.split("/")[1]!.replace("jpeg", "jpg");
  return { file: new File([blob], `${name.replace(/\.[^.]+$/, "")}.${ext}`, { type: out }), width: canvas.width, height: canvas.height };
}
