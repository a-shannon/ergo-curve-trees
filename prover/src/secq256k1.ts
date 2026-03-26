/**
 * secq256k1.ts — Field arithmetic and point operations for the simulated secq256k1 curve (E2).
 * 
 * This is the "sister curve" of secp256k1. It shares the same Weierstrass equation
 * y² = x³ + 7, but operates over 𝔽_{p₂} where p₂ = n_secp (the group order of secp256k1).
 * 
 * The group order of secq256k1 is n₂ = p_secp (the base field of secp256k1).
 * This reciprocal relationship is what makes the 2-chain Pedersen hash work:
 * an x-coordinate on one curve is automatically a valid scalar on the other.
 * 
 * All arithmetic uses affine coordinates. Deep Think confirmed this is safe for
 * the non-ZK verifier: modInverse(0) → ArithmeticException → script false → TX rejected.
 */

// Base field of secq256k1 = group order of secp256k1
export const P2 = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141n;

// Group order of secq256k1 = base field of secp256k1
export const N2 = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2Fn;

// Point type: [x, y] tuple or null (point at infinity)
export type Point = [bigint, bigint] | null;

// --- Field Arithmetic over 𝔽_{P2} ---

export function fieldAdd(a: bigint, b: bigint): bigint {
    return (a + b) % P2;
}

export function fieldSub(a: bigint, b: bigint): bigint {
    return ((a - b) % P2 + P2) % P2;
}

export function fieldMul(a: bigint, b: bigint): bigint {
    return (a * b) % P2;
}

/**
 * Modular inverse via Extended Euclidean Algorithm.
 * Throws if element is not invertible (i.e., a ≡ 0 mod P2).
 * This mirrors ErgoScript's modInverse() behavior.
 */
export function fieldInv(a: bigint): bigint {
    let t = 0n, newt = 1n;
    let r = P2, newr = a % P2;
    if (newr < 0n) newr += P2;

    while (newr !== 0n) {
        const quotient = r / newr;
        const tempT = t;
        t = newt;
        newt = tempT - quotient * newt;

        const tempR = r;
        r = newr;
        newr = tempR - quotient * newr;
    }

    if (r > 1n) throw new Error("Element is not invertible");
    return ((t % P2) + P2) % P2;
}

// --- Point Operations on y² = x³ + 7 (mod P2) ---

/**
 * Affine point addition: P + Q.
 * Handles identity (null), point doubling (P === Q), and inverse (P = -Q) cases.
 */
export function pointAdd(P: Point, Q: Point): Point {
    if (!P) return Q;
    if (!Q) return P;

    const [x1, y1] = P;
    const [x2, y2] = Q;

    if (x1 === x2) {
        if ((y1 + y2) % P2 === 0n) return null; // P + (-P) = O
        return pointDouble(P);
    }

    const lambda = fieldMul(fieldSub(y2, y1), fieldInv(fieldSub(x2, x1)));
    const x3 = fieldSub(fieldSub(fieldMul(lambda, lambda), x1), x2);
    const y3 = fieldSub(fieldMul(lambda, fieldSub(x1, x3)), y1);

    return [x3, y3];
}

/**
 * Affine point doubling: 2P.
 */
export function pointDouble(P: Point): Point {
    if (!P) return null;
    const [x1, y1] = P;

    if (y1 === 0n) return null;

    const lambda = fieldMul(fieldMul(3n, fieldMul(x1, x1)), fieldInv(fieldMul(2n, y1)));
    const x3 = fieldSub(fieldMul(lambda, lambda), fieldMul(2n, x1));
    const y3 = fieldSub(fieldMul(lambda, fieldSub(x1, x3)), y1);

    return [x3, y3];
}

/**
 * Double-and-add scalar multiplication: k·P.
 * The scalar k is reduced modulo N2 (group order of secq256k1).
 */
export function scalarMul(P: Point, k: bigint): Point {
    let R: Point = null;
    let T: Point = P;

    // Reduce scalar modulo group order
    k = k % N2;
    if (k < 0n) k += N2;

    while (k > 0n) {
        if (k & 1n) R = pointAdd(R, T);
        T = pointDouble(T);
        k >>= 1n;
    }
    return R;
}

/**
 * Verify that a point lies on the curve y² = x³ + 7 (mod P2).
 */
export function isOnCurve(P: Point): boolean {
    if (!P) return true; // Point at infinity is on any curve
    const [x, y] = P;
    const lhs = fieldMul(y, y);
    const rhs = fieldAdd(fieldMul(fieldMul(x, x), x), 7n);
    return lhs === rhs;
}
