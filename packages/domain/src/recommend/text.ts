/**
 * Coarse language of a text from its script, enough to prefer the viewer's language at cold start and to tag vectors.
 * Kana means Japanese even among Han characters; Han alone means Chinese.
 */
export function languageOf(text: string): string {
  let han = 0;
  let kana = 0;
  let hangul = 0;
  let latin = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf)) han++;
    else if (c >= 0x3040 && c <= 0x30ff) kana++;
    else if (c >= 0xac00 && c <= 0xd7af) hangul++;
    else if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) latin++;
  }
  if (kana > 0 && kana + han >= latin / 4) return "ja";
  if (hangul > 0 && hangul >= latin / 4) return "ko";
  if (han > 0 && han >= latin / 4) return "zh";
  return latin ? "en" : "";
}

/** "zh-CN" -> "zh"; the account locale in the same terms as languageOf */
export function localeLanguage(locale: string | null | undefined): string {
  return (locale ?? "").toLowerCase().split(/[-_]/)[0] ?? "";
}

/** What gets embedded: the post text (hashtags included) or a series' title and synopsis, bounded. */
export function embeddingText(parts: string[]): string {
  return parts
    .map((p) => p.trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, 2000);
}
