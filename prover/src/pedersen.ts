/**
 * pedersen.ts — Pedersen Hash functions for the 2-chain Curve Tree.
 *
 * The 2-chain alternates between:
 *   - E1 (secp256k1, native):  levels 1, 3, 5 — uses @noble/secp256k1
 *   - E2 (secq256k1, simulated): levels 2, 4 — uses our secq256k1.ts module
 *
 * The key insight: the base field of E1 equals the group order of E2, and vice versa.
 * So an x-coordinate from one curve is automatically a valid scalar on the other curve.
 * This is what makes the "baton passing" work without any modular reduction.
 */

import {
    Point as SecqPoint,
    P2,
    scalarMul as secqScalarMul,
    pointAdd as secqPointAdd,
} from "./secq256k1";
import { G1_SECQ, G2_SECQ, G1_SECP, G2_SECP } from "./generators";
import { Point as SecpPoint } from "@noble/secp256k1";

/**
 * Pedersen Hash on secp256k1 (E1) — native curve.
 * Used at odd levels (1, 3, 5) of the Curve Tree.
 *
 * H(s1, s2) = s1·G1 + s2·G2
 *
 * Input scalars are modulo n_secp (= p_secq).
 * Output x-coordinate is modulo p_secp (= n_secq),
 * which becomes the input scalar for the next E2 level.
 */
export function pedersenHashE1(scalar1: bigint, scalar2: bigint): bigint {
    const p1 = SecpPoint.fromAffine(G1_SECP).multiply(scalar1);
    const p2 = SecpPoint.fromAffine(G2_SECP).multiply(scalar2);

    const sum = p1.add(p2);
    if (sum.equals(SecpPoint.ZERO))
        throw new Error("Hit point at infinity in E1 Pedersen Hash");

    return sum.toAffine().x;
}

/**
 * Pedersen Hash on secq256k1 (E2) — simulated curve.
 * Used at even levels (2, 4) of the Curve Tree.
 *
 * H(s1, s2) = s1·G1 + s2·G2
 *
 * Input scalars are modulo n_secq (= p_secp).
 * Output x-coordinate is modulo p_secq (= n_secp),
 * which becomes the input scalar for the next E1 level.
 */
export function pedersenHashE2(scalar1: bigint, scalar2: bigint): bigint {
    const p1 = secqScalarMul(G1_SECQ, scalar1);
    const p2 = secqScalarMul(G2_SECQ, scalar2);

    const sum = secqPointAdd(p1, p2);
    if (!sum)
        throw new Error("Hit point at infinity in E2 Pedersen Hash");

    return sum[0]; // x-coordinate passes the baton back to E1
}

/**
 * Convert a bigint to a fixed 32-byte big-endian Uint8Array.
 * Used for packing x-coordinates into Ergo context extensions.
 */
export function bigintTo32Bytes(value: bigint): Uint8Array {
    const hex = value.toString(16).padStart(64, "0");
    return Uint8Array.from(Buffer.from(hex, "hex"));
}

/**
 * Convert a 32-byte big-endian Uint8Array to bigint.
 * Used for unpacking x-coordinates from Ergo registers/context extensions.
 */
export function bytesToBigint(bytes: Uint8Array): bigint {
    let hex = "";
    for (const b of bytes) hex += b.toString(16).padStart(2, "0");
    return BigInt("0x" + hex);
}

/**
 * Interleave two 256-bit scalars into a Straus-Shamir byte array for the ErgoScript fold.
 *
 * Each byte encodes a bit-pair: 0=00, 1=01 (s2 bit), 2=10 (s1 bit), 3=11 (both).
 * Leading zeros are stripped so the first byte is always > 0,
 * allowing the contract to initialize the accumulator with G1, G2, or G1+G2
 * and completely bypass point-at-infinity handling.
 *
 * The contract reconstructs both scalars from this array on-chain,
 * cryptographically proving the prover didn't lie about the bits.
 */
export function packStrausShamirBytes(s1: bigint, s2: bigint): Uint8Array {
    const bytes: number[] = [];
    let started = false;
    for (let i = 255n; i >= 0n; i--) {
        const b1 = Number((s1 >> i) & 1n);
        const b2 = Number((s2 >> i) & 1n);
        const val = (b1 << 1) | b2; // 0, 1, 2, or 3
        if (val > 0 || started) {
            started = true;
            bytes.push(val);
        }
    }
    if (!started) bytes.push(0); // Fallback (cryptographically impossible for hash outputs)
    return new Uint8Array(bytes);
}

/**
 * Projective point doubling for y²=x³+7 (a=0).
 * Returns [X3, Y3, Z3] in projective coordinates.
 */
function projDouble(X1: bigint, Y1: bigint, Z1: bigint): [bigint, bigint, bigint] {
    const mod = (a: bigint) => ((a % P2) + P2) % P2;
    const mul = (a: bigint, b: bigint) => mod(a * b);
    const sub = (a: bigint, b: bigint) => mod(a - b);

    const W = mul(3n, mul(X1, X1));
    const S = mul(Y1, Z1);
    const B = mul(mul(X1, Y1), S);
    const H = sub(mul(W, W), mul(8n, B));
    const S2 = mul(S, S);
    const X3 = mul(mul(2n, H), S);
    const Y3 = sub(mul(W, sub(mul(4n, B), H)), mul(mul(8n, mul(Y1, Y1)), S2));
    const Z3 = mul(8n, mul(S2, S));
    return [X3, Y3, Z3];
}

/**
 * Projective point addition (P ≠ ±Q).
 * Safe for Straus-Shamir fold where double and add are always distinct operations.
 */
function projAdd(
    X1: bigint, Y1: bigint, Z1: bigint,
    X2: bigint, Y2: bigint, Z2: bigint
): [bigint, bigint, bigint] {
    const mod = (a: bigint) => ((a % P2) + P2) % P2;
    const mul = (a: bigint, b: bigint) => mod(a * b);
    const sub = (a: bigint, b: bigint) => mod(a - b);
    const add = (a: bigint, b: bigint) => mod(a + b);

    const U1 = mul(Y2, Z1);
    const U2 = mul(Y1, Z2);
    const V1 = mul(X2, Z1);
    const V2 = mul(X1, Z2);
    const U = sub(U1, U2);
    const V = sub(V1, V2);
    const Vsq = mul(V, V);
    const Vcb = mul(Vsq, V);
    const Vsq_V2 = mul(Vsq, V2);
    const W = mul(Z1, Z2);
    const A = sub(mul(mul(U, U), W), add(Vcb, add(Vsq_V2, Vsq_V2)));
    const X3 = mul(V, A);
    const Y3 = sub(mul(U, sub(Vsq_V2, A)), mul(Vcb, U2));
    const Z3 = mul(Vcb, W);
    return [X3, Y3, Z3];
}

/**
 * Execute the Straus-Shamir fold in projective coordinates.
 * Mirrors the on-chain fold exactly.
 * 
 * @returns { x: X_final, y: Y_final, z: Z_final } in projective coordinates
 */
export function getProjectiveFold(bits: Uint8Array): { x: bigint; y: bigint; z: bigint } {
    const g1: [bigint, bigint, bigint] = [G1_SECQ![0], G1_SECQ![1], 1n];
    const g2: [bigint, bigint, bigint] = [G2_SECQ![0], G2_SECQ![1], 1n];
    const g12_af = secqPointAdd(G1_SECQ, G2_SECQ)!;
    const g12: [bigint, bigint, bigint] = [g12_af[0], g12_af[1], 1n];

    const firstB = bits[0];
    let acc: [bigint, bigint, bigint] = firstB === 3 ? [...g12] : firstB === 2 ? [...g1] : [...g2];

    for (let i = 1; i < bits.length; i++) {
        acc = projDouble(acc[0], acc[1], acc[2]);
        const b = bits[i];
        if (b === 3) acc = projAdd(acc[0], acc[1], acc[2], g12[0], g12[1], g12[2]);
        else if (b === 2) acc = projAdd(acc[0], acc[1], acc[2], g1[0], g1[1], g1[2]);
        else if (b === 1) acc = projAdd(acc[0], acc[1], acc[2], g2[0], g2[1], g2[2]);
    }

    return { x: acc[0], y: acc[1], z: acc[2] };
}

/**
 * Compute Z_final from the projective fold.
 * The prover uses fieldInv(Z_final) as the Var(4) context extension.
 */
export function getRcbZ(bits: Uint8Array): bigint {
    return getProjectiveFold(bits).z;
}



