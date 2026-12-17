import { MASCOT_PATH, WORDMARK_PATH } from "../brand.ts";

/** The mascot in the text colour. The interface stays black and white; the light-blue mark is for icons and share images */
export function Mascot({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="15 12 70 76" fill="currentColor" fillRule="evenodd" aria-hidden>
      <path d={MASCOT_PATH} />
    </svg>
  );
}

export function Wordmark({ height = 36 }: { height?: number }) {
  return (
    <svg height={height} viewBox="34 -710 2487 722" fill="currentColor" aria-hidden>
      <path d={WORDMARK_PATH} />
    </svg>
  );
}
