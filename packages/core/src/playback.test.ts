import { describe, expect, it } from "vitest";
import { playbackRenewDue, tokenExpiry, withPlaybackToken } from "./playback-client.ts";
import { EXPORT_RETENTION_DAYS, POSTER_WINDOW_SEC, exportExpired, exportKey, exportPath, parseExportPath, parsePlaybackPath, parseQuarantinePath, playbackPath, posterExpiry, posterPath, quarantineKey, quarantinePath, signExport, signPlayback, signPoster, signQuarantine, verifyExport, verifyPlayback, verifyPoster, verifyQuarantine } from "./playback.ts";

const EP = "0000abcdef0123456789";
const OTHER = "0000abcdef0123456780";
const NOW = 1_800_000_000;

describe("playback tokens", () => {
  it("verifies for the signed episode until expiry", async () => {
    const tok = await signPlayback("secret", EP, NOW + 60);
    expect(await verifyPlayback("secret", EP, tok, NOW)).toBe(true);
    expect(await verifyPlayback("secret", EP, tok, NOW + 60)).toBe(true);
    expect(await verifyPlayback("secret", EP, tok, NOW + 61)).toBe(false);
  });

  it("rejects another episode, another secret, or a tampered expiry", async () => {
    const tok = await signPlayback("secret", EP, NOW + 60);
    expect(await verifyPlayback("secret", OTHER, tok, NOW)).toBe(false);
    expect(await verifyPlayback("other", EP, tok, NOW)).toBe(false);
    const sig = tok.slice(tok.indexOf(".") + 1);
    expect(await verifyPlayback("secret", EP, `${(NOW + 9999).toString(36)}.${sig}`, NOW)).toBe(false);
    expect(await verifyPlayback("secret", EP, `0${tok}`, NOW)).toBe(false);
    expect(await verifyPlayback("secret", EP, "garbage", NOW)).toBe(false);
    expect(await verifyPlayback("secret", EP, `${(NOW + 60).toString(36)}.!!`, NOW)).toBe(false);
  });
});

describe("playback paths", () => {
  it("maps the playlist and the relative URIs inside it under one token", () => {
    const base = new URL(playbackPath(EP, "tok.sig"), "https://app.test");
    const variant = new URL("720/index.m3u8", base);
    const segment = new URL("seg_0001.ts", variant);
    expect(parsePlaybackPath(base.pathname)).toEqual({ episodeId: EP, token: "tok.sig", key: `e/${EP}/master.m3u8`, poster: false });
    expect(parsePlaybackPath(variant.pathname)?.key).toBe(`e/${EP}/720/index.m3u8`);
    expect(parsePlaybackPath(segment.pathname)).toEqual({ episodeId: EP, token: "tok.sig", key: `e/${EP}/720/seg_0001.ts`, poster: false });
  });

  it("serves nothing without a token, the poster included", () => {
    expect(parsePlaybackPath(posterPath(EP, "tok.sig"))).toEqual({ episodeId: EP, token: "tok.sig", key: `e/${EP}/poster.jpg`, poster: true });
    expect(parsePlaybackPath(`/play/${EP}/poster.jpg`)).toBeNull();
    expect(parsePlaybackPath(`/play/${EP}/master.m3u8`)).toBeNull();
  });

  it("keeps poster and playback tokens apart", async () => {
    const poster = await signPoster("secret", EP, NOW + 60);
    const play = await signPlayback("secret", EP, NOW + 60);
    expect(await verifyPoster("secret", EP, poster, NOW)).toBe(true);
    expect(await verifyPoster("secret", OTHER, poster, NOW)).toBe(false);
    expect(await verifyPoster("secret", EP, play, NOW)).toBe(false);
    expect(await verifyPlayback("secret", EP, poster, NOW)).toBe(false);
    expect(tokenExpiry(play)).toBe(NOW + 60);
    expect(tokenExpiry("garbage")).toBeNull();
  });

  it("lets the player swap a renewed token into requests resolved from an older playlist", async () => {
    const old = `https://app.test${playbackPath(EP, await signPlayback("secret", EP, NOW + 30))}`;
    const renewed = `https://app.test${playbackPath(EP, await signPlayback("secret", EP, NOW + 300))}`;
    const segment = new URL("720/seg_0003.ts", old).href;
    const swapped = withPlaybackToken(segment, renewed);
    expect(parsePlaybackPath(new URL(swapped).pathname)).toMatchObject({ token: parsePlaybackPath(new URL(renewed).pathname)!.token, key: `e/${EP}/720/seg_0003.ts` });
    expect(withPlaybackToken("https://media.test/u/a/b.jpg", renewed)).toBe("https://media.test/u/a/b.jpg");
    expect(playbackRenewDue(old, NOW)).toBe(true);
    expect(playbackRenewDue(renewed, NOW)).toBe(false);
    expect(playbackRenewDue(renewed, NOW + 240)).toBe(true);
  });

  it("gives one poster URL per window, valid for one to two windows", () => {
    const start = 100 * POSTER_WINDOW_SEC;
    expect(posterExpiry(start)).toBe(start + 2 * POSTER_WINDOW_SEC);
    expect(posterExpiry(start + POSTER_WINDOW_SEC - 1)).toBe(start + 2 * POSTER_WINDOW_SEC);
    expect(posterExpiry(start + POSTER_WINDOW_SEC)).toBe(start + 3 * POSTER_WINDOW_SEC);
  });

  it("rejects malformed ids and paths that could escape the episode prefix", () => {
    expect(parsePlaybackPath("/play/x/tok/master.m3u8")).toBeNull();
    expect(parsePlaybackPath(`/play/${EP}/tok/../${OTHER}/master.m3u8`)).toBeNull();
    expect(parsePlaybackPath(`/play/${EP}/tok/..`)).toBeNull();
    expect(parsePlaybackPath(`/play/${EP}/tok/a/b/c.ts`)).toBeNull();
    expect(parsePlaybackPath(`/play/${EP}/tok`)).toBeNull();
    expect(parsePlaybackPath(`/media/${EP}/tok/master.m3u8`)).toBeNull();
  });
});

describe("export download URLs", () => {
  const ACCOUNT = "0000abcdefghij012345";
  const EXPORT = "1800000000000";

  it("round-trips the path and verifies only for that export until expiry", async () => {
    const tok = await signExport("secret", ACCOUNT, EXPORT, NOW + 60);
    const parsed = parseExportPath(exportPath(ACCOUNT, EXPORT, tok));
    expect(parsed).toEqual({ token: tok, key: exportKey(ACCOUNT, EXPORT) });
    expect(await verifyExport("secret", parsed!.key, tok, NOW)).toBe(true);
    expect(await verifyExport("secret", parsed!.key, tok, NOW + 61)).toBe(false);
    expect(await verifyExport("secret", exportKey(ACCOUNT, "1800000000001"), tok, NOW)).toBe(false);
  });

  it("stops issuing links once the export is past retention (the R2 lifecycle rule deletes it then)", () => {
    const written = Number(EXPORT);
    expect(exportExpired(EXPORT, written + EXPORT_RETENTION_DAYS * 86_400_000 - 1)).toBe(false);
    expect(exportExpired(EXPORT, written + EXPORT_RETENTION_DAYS * 86_400_000)).toBe(true);
  });

  it("does not accept playback tokens or other paths", async () => {
    const play = await signPlayback("secret", EP, NOW + 60);
    expect(await verifyExport("secret", `e/${EP}`, play, NOW)).toBe(false);
    expect(parseExportPath(`/dl/a.b/${ACCOUNT}/../x.json`)).toBeNull();
    expect(parseExportPath(`/dl/a.b/${ACCOUNT}/${EXPORT}.txt`)).toBeNull();
  });
});

describe("quarantine links", () => {
  it("serve one held upload to whoever holds its short-lived token, and nothing else", async () => {
    const key = "u/0123456789abcdefghij/0123456789abcdefghij.jpg";
    const tok = await signQuarantine("secret", key, NOW + 60);
    const parsed = parseQuarantinePath(quarantinePath(key, tok));
    expect(parsed).toEqual({ token: tok, key });
    expect(quarantineKey(key)).toBe(`quarantine/${key}`);
    expect(await verifyQuarantine("secret", key, tok, NOW)).toBe(true);
    expect(await verifyQuarantine("secret", key, tok, NOW + 61)).toBe(false);
    expect(await verifyQuarantine("secret", "u/x/other.jpg", tok, NOW)).toBe(false);
    expect(await verifyExport("secret", key, tok, NOW)).toBe(false);
    expect(parseQuarantinePath(quarantinePath(`e/${EP}/poster.jpg`, tok))).toEqual({ token: tok, key: `e/${EP}/poster.jpg` });
    expect(parseQuarantinePath(quarantinePath(`e/${EP}/master.m3u8`, tok))).toBeNull();
    expect(parseQuarantinePath(`/q/${tok}/u/x/../exports/a.json`)).toBeNull();
    expect(parseQuarantinePath(`/q/${tok}/exports/a/b.json`)).toBeNull();
    expect(parseQuarantinePath(`/q/${tok}/u/x/v/hls/poster.jpg`)).toEqual({ token: tok, key: "u/x/v/hls/poster.jpg" });
  });
});
