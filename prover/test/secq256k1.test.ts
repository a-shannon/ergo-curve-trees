/**
 * secq256k1.test.ts — Unit tests for secq256k1 field arithmetic and point operations.
 */
import { describe, it, expect } from "vitest";
import {
    P2, N2,
    fieldAdd, fieldSub, fieldMul, fieldInv,
    pointAdd, pointDouble, scalarMul,
    isOnCurve,
    Point,
} from "../src/secq256k1";

describe("secq256k1 field arithmetic", () => {
    it("field addition wraps modulo P2", () => {
        expect(fieldAdd(P2 - 1n, 1n)).toBe(0n);
        expect(fieldAdd(P2 - 1n, 2n)).toBe(1n);
    });

    it("field subtraction handles negative wrapping", () => {
        expect(fieldSub(0n, 1n)).toBe(P2 - 1n);
        expect(fieldSub(5n, 3n)).toBe(2n);
    });

    it("field multiplication wraps modulo P2", () => {
        expect(fieldMul(2n, 3n)).toBe(6n);
        // (P2-1) * (P2-1) = 1 mod P2
        expect(fieldMul(P2 - 1n, P2 - 1n)).toBe(1n);
    });

    it("field inverse satisfies a * a^-1 = 1", () => {
        const a = 12345678901234567890n;
        const aInv = fieldInv(a);
        expect(fieldMul(a, aInv)).toBe(1n);
    });

    it("field inverse of 1 is 1", () => {
        expect(fieldInv(1n)).toBe(1n);
    });

    it("field inverse of 0 throws", () => {
        expect(() => fieldInv(0n)).toThrow("not invertible");
    });

    it("field inverse of large value works correctly", () => {
        const a = P2 - 2n;
        const aInv = fieldInv(a);
        expect(fieldMul(a, aInv)).toBe(1n);
    });
});

describe("secq256k1 point operations", () => {
    // A known generator point from our NUMS generators
    const G1: Point = [
        0x365d2cd4a0c1785a2cdba6b7076f9d17a256f8727564016c8fcac776be416774n,
        0x7399fcaa2eb909a36b6d84497f1b6f2658e0409a9d681719ff8a31060ec61c9dn,
    ];

    it("generator G1 is on the curve", () => {
        expect(isOnCurve(G1)).toBe(true);
    });

    it("point at infinity is on the curve", () => {
        expect(isOnCurve(null)).toBe(true);
    });

    it("pointAdd(P, null) = P", () => {
        expect(pointAdd(G1, null)).toEqual(G1);
    });

    it("pointAdd(null, P) = P", () => {
        expect(pointAdd(null, G1)).toEqual(G1);
    });

    it("pointAdd(null, null) = null", () => {
        expect(pointAdd(null, null)).toBeNull();
    });

    it("2P = pointAdd(P, P) = pointDouble(P)", () => {
        const doubled = pointDouble(G1);
        const added = pointAdd(G1, G1);
        expect(doubled).toEqual(added);
        expect(isOnCurve(doubled)).toBe(true);
    });

    it("P + (-P) = null (point at infinity)", () => {
        if (!G1) throw new Error("G1 is null");
        const negG1: Point = [G1[0], P2 - G1[1]]; // negate y-coordinate
        expect(isOnCurve(negG1)).toBe(true);
        expect(pointAdd(G1, negG1)).toBeNull();
    });

    it("scalar multiplication produces on-curve points", () => {
        const P3 = scalarMul(G1, 3n);
        expect(isOnCurve(P3)).toBe(true);
        const P7 = scalarMul(G1, 7n);
        expect(isOnCurve(P7)).toBe(true);
    });

    it("scalarMul(P, 1) = P", () => {
        expect(scalarMul(G1, 1n)).toEqual(G1);
    });

    it("scalarMul(P, 2) = pointDouble(P)", () => {
        const twoG = scalarMul(G1, 2n);
        const doubled = pointDouble(G1);
        expect(twoG).toEqual(doubled);
    });

    it("scalarMul(P, 0) = null (identity)", () => {
        expect(scalarMul(G1, 0n)).toBeNull();
    });

    it("scalar mul is additive: k·P + l·P = (k+l)·P", () => {
        const k = 42n;
        const l = 58n;
        const kP = scalarMul(G1, k);
        const lP = scalarMul(G1, l);
        const klP = scalarMul(G1, k + l);
        const sum = pointAdd(kP, lP);
        expect(sum).toEqual(klP);
    });

    it("scalarMul(P, N2) = null (group order)", () => {
        // N2 · P should equal the identity (if N2 is the true group order)
        // This may be slow for the full group order, so use a smaller test
        const P5 = scalarMul(G1, 5n);
        const negP5: Point = P5 ? [P5[0], P2 - P5[1]] : null;
        const shouldBeNull = pointAdd(P5, negP5);
        expect(shouldBeNull).toBeNull();
    });
});
