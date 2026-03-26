/**
 * pedersen.test.ts — Tests for cross-curve Pedersen hash functions.
 */
import { describe, it, expect } from "vitest";
import { pedersenHashE1, pedersenHashE2, bigintTo32Bytes, bytesToBigint, packStrausShamirBytes } from "../src/pedersen";
import { P2, N2, isOnCurve, scalarMul } from "../src/secq256k1";
import { G1_SECQ, G2_SECQ } from "../src/generators";

// secp256k1 base field prime (= group order of secq256k1)
const P_SECP = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2Fn;
// secp256k1 group order (= base field of secq256k1)
const N_SECP = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141n;

describe("NUMS generator validation", () => {
    it("G1_SECQ is on secq256k1 curve", () => {
        expect(isOnCurve(G1_SECQ)).toBe(true);
    });

    it("G2_SECQ is on secq256k1 curve", () => {
        expect(isOnCurve(G2_SECQ)).toBe(true);
    });

    it("G1_SECP is on secp256k1 curve (verify algebraically)", () => {
        // Check y² = x³ + 7 (mod p_secp)
        const { x, y } = { x: 0xbb64ecb2b444cd8a669d32fb1ad42fc8bf7133fae09498afc08d2c274b6f8749n,
                            y: 0xe7b2b4f691fc49c9ae09e5acd12ffa90dfc7b0c6a2cce12bc9e5d254bec0decn };
        const lhs = (y * y) % P_SECP;
        const rhs = (x * x * x + 7n) % P_SECP;
        expect(lhs).toBe(rhs);
    });

    it("G2_SECP is on secp256k1 curve (verify algebraically)", () => {
        const { x, y } = { x: 0xd44600e142f2e76580d64b8de085ed2f37e725119e451e1de11f5bf751582c4an,
                            y: 0xc8cd1ce484f74c20189055d91905a59c46b94748b60501458690a9522e5c71bn };
        const lhs = (y * y) % P_SECP;
        const rhs = (x * x * x + 7n) % P_SECP;
        expect(lhs).toBe(rhs);
    });
});

describe("Pedersen hash on secp256k1 (E1)", () => {
    it("produces deterministic output", () => {
        const s1 = 123456789n;
        const s2 = 987654321n;
        const h1 = pedersenHashE1(s1, s2);
        const h2 = pedersenHashE1(s1, s2);
        expect(h1).toBe(h2);
    });

    it("output is a valid x-coordinate (< P_SECP)", () => {
        const h = pedersenHashE1(42n, 84n);
        expect(h).toBeGreaterThan(0n);
        expect(h).toBeLessThan(P_SECP);
    });

    it("different inputs produce different outputs", () => {
        const h1 = pedersenHashE1(1n, 2n);
        const h2 = pedersenHashE1(1n, 3n);
        const h3 = pedersenHashE1(2n, 2n);
        expect(h1).not.toBe(h2);
        expect(h1).not.toBe(h3);
    });

    it("is NOT commutative (H(a,b) ≠ H(b,a))", () => {
        const h1 = pedersenHashE1(100n, 200n);
        const h2 = pedersenHashE1(200n, 100n);
        expect(h1).not.toBe(h2);
    });
});

describe("Pedersen hash on secq256k1 (E2)", () => {
    it("produces deterministic output", () => {
        const s1 = 123456789n;
        const s2 = 987654321n;
        const h1 = pedersenHashE2(s1, s2);
        const h2 = pedersenHashE2(s1, s2);
        expect(h1).toBe(h2);
    });

    it("output is a valid x-coordinate (< P2)", () => {
        const h = pedersenHashE2(42n, 84n);
        expect(h).toBeGreaterThan(0n);
        expect(h).toBeLessThan(P2);
    });

    it("different inputs produce different outputs", () => {
        const h1 = pedersenHashE2(1n, 2n);
        const h2 = pedersenHashE2(1n, 3n);
        expect(h1).not.toBe(h2);
    });

    it("is NOT commutative (H(a,b) ≠ H(b,a))", () => {
        const h1 = pedersenHashE2(100n, 200n);
        const h2 = pedersenHashE2(200n, 100n);
        expect(h1).not.toBe(h2);
    });
});

describe("2-chain cross-curve transition", () => {
    it("E1 output is a valid E2 scalar (< n_secp = p_secq)", () => {
        // E1 produces x mod p_secp, which serves as scalar mod n_secp (= p_secq)
        const e1Out = pedersenHashE1(42n, 84n);
        expect(e1Out).toBeLessThan(P_SECP); // x-coord is mod p_secp
        // This value is automatically valid as a scalar mod p_secq (= n_secp)
        // because p_secp = n_secq, and we just need it to be < n_secq
        expect(e1Out).toBeLessThan(N2); // N2 = p_secp
    });

    it("E2 output can be fed into E1 as scalar", () => {
        const e2Out = pedersenHashE2(42n, 84n);
        expect(e2Out).toBeLessThan(P2); // x-coord is mod p_secq
        // This value is valid as a scalar mod n_secp (= p_secq = P2)
        // E1 scalars are mod n_secp
        expect(e2Out).toBeLessThan(N_SECP);
    });

    it("full 2-chain round trip: E1 → E2 → E1", () => {
        const leaf1 = 111n;
        const leaf2 = 222n;
        
        // Level 0→1: Hash on E1
        const level1 = pedersenHashE1(leaf1, leaf2);
        expect(level1).toBeGreaterThan(0n);
        
        // Level 1→2: Hash on E2 (using E1 output as one scalar)
        const level2 = pedersenHashE2(level1, 333n);
        expect(level2).toBeGreaterThan(0n);
        
        // Level 2→3: Hash on E1 (using E2 output as one scalar)
        const level3 = pedersenHashE1(level2, 444n);
        expect(level3).toBeGreaterThan(0n);
    });
});

describe("byte serialization", () => {
    it("bigintTo32Bytes round-trips correctly", () => {
        const val = 0xdeadbeefcafe1234567890abcdef00112233445566778899aabbccddeeff0011n;
        const bytes = bigintTo32Bytes(val);
        expect(bytes.length).toBe(32);
        const recovered = bytesToBigint(bytes);
        expect(recovered).toBe(val);
    });

    it("small values are zero-padded to 32 bytes", () => {
        const bytes = bigintTo32Bytes(42n);
        expect(bytes.length).toBe(32);
        expect(bytes[0]).toBe(0);
        expect(bytes[31]).toBe(42);
    });
});

describe("Straus-Shamir bit interleaving", () => {
    it("reconstructs both scalars from interleaved bytes", () => {
        const s1 = 0xdeadbeefn;
        const s2 = 0xcafebaben;
        const packed = packStrausShamirBytes(s1, s2);

        let r1 = 0n, r2 = 0n;
        for (const b of packed) {
            r1 = r1 * 2n + ((b === 2 || b === 3) ? 1n : 0n);
            r2 = r2 * 2n + ((b === 1 || b === 3) ? 1n : 0n);
        }
        expect(r1).toBe(s1);
        expect(r2).toBe(s2);
    });

    it("strips leading zeros (first byte is always > 0)", () => {
        const s1 = 42n;  // small scalar — many leading zero-pairs
        const s2 = 100n;
        const packed = packStrausShamirBytes(s1, s2);
        expect(packed[0]).toBeGreaterThan(0);
        expect(packed.length).toBeLessThan(256);
    });

    it("all bytes are in range [0, 3]", () => {
        const s1 = 0xabcdef1234567890abcdef1234567890n;
        const s2 = 0x1234567890abcdef1234567890abcdefn;
        const packed = packStrausShamirBytes(s1, s2);
        for (const b of packed) {
            expect(b).toBeGreaterThanOrEqual(0);
            expect(b).toBeLessThanOrEqual(3);
        }
    });

    it("works with large 256-bit hash-output scalars", () => {
        // Simulate real scalars from Pedersen hash outputs
        const s1 = pedersenHashE1(100n, 200n);
        const s2 = pedersenHashE2(300n, 400n);
        const packed = packStrausShamirBytes(s1, s2);

        // Should be close to 256 bytes (hash outputs have high entropy)
        expect(packed.length).toBeGreaterThan(250);
        expect(packed.length).toBeLessThanOrEqual(256);

        // Reconstruct and verify
        let r1 = 0n, r2 = 0n;
        for (const b of packed) {
            r1 = r1 * 2n + ((b === 2 || b === 3) ? 1n : 0n);
            r2 = r2 * 2n + ((b === 1 || b === 3) ? 1n : 0n);
        }
        expect(r1).toBe(s1);
        expect(r2).toBe(s2);
    });

    it("handles s1=0 s2=nonzero correctly", () => {
        const packed = packStrausShamirBytes(0n, 42n);
        let r1 = 0n, r2 = 0n;
        for (const b of packed) {
            r1 = r1 * 2n + ((b === 2 || b === 3) ? 1n : 0n);
            r2 = r2 * 2n + ((b === 1 || b === 3) ? 1n : 0n);
        }
        expect(r1).toBe(0n);
        expect(r2).toBe(42n);
    });
});

