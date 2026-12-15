/**
 * Crop, filters, text and stickers for picked images, on a canvas in the browser before upload (nothing goes to the
 * server). Filters are per-pixel colour transforms on ImageData, so they work where `CanvasRenderingContext2D.filter`
 * is missing. Text and stickers are the Story overlay elements, burned into the pixels.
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

/** A text or sticker placed on the picture: center x/y and size as fractions of the frame, as in Story overlays */
export type Layer =
  | { type: "text"; text: string; color: string; background?: boolean; x: number; y: number; scale: number; rotation: number }
  | { type: "emoji"; emoji: string; x: number; y: number; scale: number; rotation: number };

/** CSS sizes of the Story overlay elements (components.css .story-ov__*), in preview pixels */
const TEXT_PX = 24;
const TEXT_LINE = 1.25;
const TEXT_PAD = [10, 4] as const;
const TEXT_RADIUS = 8;
const EMOJI_PX = 56;
/** An element is at most this share of the frame wide (.story-ov__item max-width) */
const MAX_SHARE = 0.8;
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"';

/** Greedy line breaks within `max` pixels, at the last space when there is one (text without spaces breaks anywhere) */
export function wrapText(measure: (s: string) => number, text: string, max: number): string[] {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const ch of Array.from(para)) {
      if (line && measure(line + ch) > max) {
        const cut = line.lastIndexOf(" ");
        if (cut > 0 && ch !== " ") {
          lines.push(line.slice(0, cut));
          line = line.slice(cut + 1) + ch;
        } else {
          lines.push(line);
          line = ch === " " ? "" : ch;
        }
      } else line += ch;
    }
    lines.push(line);
  }
  return lines;
}

/**
 * Draws the layers over the whole canvas. `unit` is canvas pixels per preview pixel, so text keeps the size it had
 * on screen relative to the picture.
 */
export function drawLayers(g: CanvasRenderingContext2D, layers: Layer[], unit: number): void {
  const { width, height } = g.canvas;
  for (const l of layers) {
    g.save();
    g.translate(l.x * width, l.y * height);
    g.rotate((l.rotation * Math.PI) / 180);
    g.scale(l.scale, l.scale);
    g.textAlign = "center";
    g.textBaseline = "middle";
    if (l.type === "emoji") {
      g.font = `${EMOJI_PX * unit}px ${FONT}`;
      g.fillText(l.emoji, 0, 0);
    } else {
      const size = TEXT_PX * unit;
      const [padX, padY] = [TEXT_PAD[0] * unit, TEXT_PAD[1] * unit];
      g.font = `700 ${size}px ${FONT}`;
      const lines = wrapText((s) => g.measureText(s).width, l.text, width * MAX_SHARE - (l.background ? 2 * padX : 0));
      const lineH = size * TEXT_LINE;
      const top = (-lineH * lines.length) / 2;
      if (l.background) {
        const w = Math.max(...lines.map((s) => g.measureText(s).width)) + 2 * padX;
        const h = lineH * lines.length + 2 * padY;
        g.fillStyle = l.color;
        g.beginPath();
        g.roundRect(-w / 2, -h / 2, w, h, TEXT_RADIUS * unit);
        g.fill();
        g.fillStyle = l.color === "#ffffff" ? "#000" : "#fff";
      } else {
        g.fillStyle = l.color;
        g.shadowColor = "rgba(0, 0, 0, 0.4)";
        g.shadowOffsetY = unit;
        g.shadowBlur = 3 * unit;
      }
      lines.forEach((s, i) => g.fillText(s, 0, top + lineH * (i + 0.5)));
    }
    g.restore();
  }
}

/**
 * The edited image as a new file (PNG and WebP keep their type, everything else becomes JPEG). `previewWidth` is the
 * on-screen width of the preview the layers were placed on.
 */
export async function exportEdit(img: HTMLImageElement, e: Edit, name: string, type: string, layers: Layer[] = [], previewWidth = 0): Promise<{ file: File; width: number; height: number }> {
  const canvas = document.createElement("canvas");
  render(canvas, img, e, MAX_SIDE);
  if (layers.length && previewWidth > 0) drawLayers(canvas.getContext("2d")!, layers, canvas.width / previewWidth);
  const out = type === "image/png" || type === "image/webp" ? type : "image/jpeg";
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), out, 0.92));
  const ext = out.split("/")[1]!.replace("jpeg", "jpg");
  return { file: new File([blob], `${name.replace(/\.[^.]+$/, "")}.${ext}`, { type: out }), width: canvas.width, height: canvas.height };
}
