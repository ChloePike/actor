import { isPayoutAddress } from "@app/contracts";
import { keccak256 } from "@app/contracts/evm";
import { describe, expect, it } from "vitest";

describe("EVM payout addresses", () => {
  it("hashes with Keccak-256", () => {
    expect(keccak256(new Uint8Array())).toBe("c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
    expect(keccak256(new TextEncoder().encode("abc"))).toBe("4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45");
    // Longer than one 136-byte block
    expect(keccak256(new Uint8Array(200).fill(0x61))).toBe(keccak256(new TextEncoder().encode("a".repeat(200))));
  });

  it("checks EIP-55 checksums of mixed-case addresses", () => {
    // Test vectors from EIP-55
    for (const a of ["0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed", "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359", "0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB", "0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb"]) {
      expect(isPayoutAddress("evm", a)).toBe(true);
      expect(isPayoutAddress("evm", a.toLowerCase())).toBe(true);
      expect(isPayoutAddress("evm", `0x${a.slice(2).toUpperCase()}`)).toBe(true);
    }
    // One letter's case flipped
    expect(isPayoutAddress("evm", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD")).toBe(false);
    expect(isPayoutAddress("evm", "0x5aaeb6053F3E94C9b9A09f33669435E7Ef1BeAed")).toBe(false);
  });
});
