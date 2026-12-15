import { describe, expect, it } from "vitest";
import { base64url as b64urlEncode } from "./ids.ts";
import { b64urlDecode, ecdh, sendPush } from "./webpush.ts";

const raw = async (k: CryptoKey) => new Uint8Array((await crypto.subtle.exportKey("raw", k)) as ArrayBuffer);

async function hkdf(salt: Uint8Array<ArrayBuffer>, ikm: Uint8Array<ArrayBuffer>, info: string | Uint8Array<ArrayBuffer>, bytes: number) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const i = typeof info === "string" ? new TextEncoder().encode(info) : info;
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: i }, key, bytes * 8));
}

/** The browser side of RFC 8291: what a user agent does with the request body */
async function decrypt(body: Uint8Array<ArrayBuffer>, ua: CryptoKeyPair, auth: Uint8Array<ArrayBuffer>): Promise<string> {
  const salt = body.slice(0, 16);
  const idLen = body[20]!;
  const asPublic = body.slice(21, 21 + idLen);
  const uaPublic = await raw(ua.publicKey);
  const asKey = await crypto.subtle.importKey("raw", asPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits(ecdh(asKey), ua.privateKey, 256));
  const info = new Uint8Array([...new TextEncoder().encode("WebPush: info\0"), ...uaPublic, ...asPublic]);
  const ikm = await hkdf(auth, shared, info, 32);
  const cek = await crypto.subtle.importKey("raw", await hkdf(salt, ikm, "Content-Encoding: aes128gcm\0", 16), "AES-GCM", false, ["decrypt"]);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: await hkdf(salt, ikm, "Content-Encoding: nonce\0", 12) }, cek, body.slice(21 + idLen)));
  expect(plain[plain.length - 1]).toBe(2);
  return new TextDecoder().decode(plain.slice(0, -1));
}

describe("web push", () => {
  it("encrypts a payload the subscribing browser can read and signs a VAPID token for the push service", async () => {
    const ua = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
    const auth = crypto.getRandomValues(new Uint8Array(16));
    const server = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const jwk = (await crypto.subtle.exportKey("jwk", server.privateKey)) as JsonWebKey;
    const vapid = { publicKey: b64urlEncode(await raw(server.publicKey)), privateKey: jwk.d!, subject: "mailto:ops@example.com" };

    let req: { url: string; init: RequestInit } | null = null;
    const fetcher = (async (url: string, init: RequestInit) => {
      req = { url, init };
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;
    const sub = { endpoint: "https://push.example.net/send/abc", p256dh: b64urlEncode(await raw(ua.publicKey)), auth: b64urlEncode(auth) };
    expect(await sendPush(sub, { title: "hi" }, vapid, { ttlSec: 60, topic: "conv:1", now: 1_700_000_000_000, fetcher })).toBe("sent");

    const { init } = req!;
    const headers = init.headers as Record<string, string>;
    expect(headers.Topic).toBe("conv1");
    expect(JSON.parse(await decrypt(init.body as Uint8Array<ArrayBuffer>, ua, auth))).toEqual({ title: "hi" });

    const [, token, k] = /^vapid t=([^,]+), k=(.+)$/.exec(headers.Authorization!)!;
    expect(k).toBe(vapid.publicKey);
    const [h, c, s] = token!.split(".");
    expect(JSON.parse(new TextDecoder().decode(b64urlDecode(c!)))).toMatchObject({ aud: "https://push.example.net", sub: "mailto:ops@example.com" });
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, server.publicKey, b64urlDecode(s!), new TextEncoder().encode(`${h}.${c}`));
    expect(ok).toBe(true);
  });

  it("reports a subscription the push service no longer knows", async () => {
    const ua = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
    const server = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
    const vapid = { publicKey: b64urlEncode(await raw(server.publicKey)), privateKey: ((await crypto.subtle.exportKey("jwk", server.privateKey)) as JsonWebKey).d!, subject: "mailto:a@b.c" };
    const sub = { endpoint: "https://push.example.net/x", p256dh: b64urlEncode(await raw(ua.publicKey)), auth: b64urlEncode(new Uint8Array(16)) };
    const fetcher = (async () => new Response(null, { status: 410 })) as unknown as typeof fetch;
    expect(await sendPush(sub, {}, vapid, { ttlSec: 60, now: 0, fetcher })).toBe("gone");
  });
});
