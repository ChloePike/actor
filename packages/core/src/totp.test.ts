import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, hotp, matchTotp, newRecoveryCodes, normalizeRecoveryCode, otpauthUri, secretKeys, totpAt } from "./totp.ts";

// RFC 6238 appendix B, SHA-1 rows: the 20-byte ASCII secret "12345678901234567890", 8 digits
const RFC_SECRET = new TextEncoder().encode("12345678901234567890");
const RFC_VECTORS: Array<[number, string]> = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
  [20000000000, "65353130"],
];

describe("totp", () => {
  it("matches the RFC 6238 test vectors", async () => {
    for (const [t, code] of RFC_VECTORS) expect(await totpAt(RFC_SECRET, t * 1000, 8)).toBe(code);
  });

  it("matches the RFC 4226 HOTP vectors", async () => {
    const expected = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
    for (const [i, code] of expected.entries()) expect(await hotp(RFC_SECRET, i)).toBe(code);
  });

  it("accepts one step of drift either side and reports the step", async () => {
    const now = 1111111111_000;
    const step = Math.floor(1111111111 / 30);
    expect(await matchTotp(RFC_SECRET, await hotp(RFC_SECRET, step - 1), now)).toBe(step - 1);
    expect(await matchTotp(RFC_SECRET, await hotp(RFC_SECRET, step + 1), now)).toBe(step + 1);
    expect(await matchTotp(RFC_SECRET, await hotp(RFC_SECRET, step + 2), now)).toBeNull();
    expect(await matchTotp(RFC_SECRET, "12345", now)).toBeNull();
  });

  it("round-trips base32 and builds the key URI", () => {
    expect(base32Encode(RFC_SECRET)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(base32Decode("gezd gnbv-gy3t qojq gezd gnbv gy3t qojq")).toEqual(RFC_SECRET);
    expect(otpauthUri("ABC", "Ops console", "carol")).toBe("otpauth://totp/Ops%20console:carol?secret=ABC&issuer=Ops%20console&algorithm=SHA1&digits=6&period=30");
  });
});

describe("recovery codes and sealing", () => {
  it("makes ten distinct codes and normalizes typed ones", () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}$/);
    expect(normalizeRecoveryCode(" K7MQ-2xvp ")).toBe("k7mq2xvp");
  });

  it("seals and opens with the derived key, and a different key cannot open", async () => {
    const k = await secretKeys("key-one");
    const sealed = await k.seal(RFC_SECRET);
    expect(sealed).not.toContain("MTIz");
    expect(await k.open(sealed)).toEqual(RFC_SECRET);
    await expect((await secretKeys("key-two")).open(sealed)).rejects.toThrow();
    expect(await k.hash("abc")).toBe(await k.hash("abc"));
    expect(await k.hash("abc")).not.toBe(await (await secretKeys("key-two")).hash("abc"));
  });
});
