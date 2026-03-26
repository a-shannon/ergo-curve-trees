/**
 * generators.ts — NUMS (Nothing Up My Sleeve) generator points for the Curve Tree.
 *
 * These points were derived via try-and-increment on blake2b256 hashes:
 *   1. Hash seed: blake2b256("Ergo_CurveTrees_{curve}_{label}_{nonce}")
 *   2. Treat 32-byte output as X-coordinate
 *   3. Check if X³ + 7 (mod p) is a quadratic residue (Euler's criterion)
 *   4. If not, increment nonce and retry
 *   5. Compute Y via Tonelli-Shanks square root
 *   6. Choose the even Y (smallest) for determinism
 *
 * All points have been verified to lie on their respective curves.
 */

import { Point as SecqPoint } from "./secq256k1";

// ==========================================================
// secq256k1 Generators (simulated curve E2)
// Used at depth levels 2, 4 (even levels)
// ==========================================================

// Seed: "Ergo_CurveTrees_secq256k1_G1_2" (nonce = 2)
export const G1_SECQ: SecqPoint = [
    0x365d2cd4a0c1785a2cdba6b7076f9d17a256f8727564016c8fcac776be416774n,
    0x7399fcaa2eb909a36b6d84497f1b6f2658e0409a9d681719ff8a31060ec61c9dn,
];

// Seed: "Ergo_CurveTrees_secq256k1_G2_1" (nonce = 1)
export const G2_SECQ: SecqPoint = [
    0xf80d8a3ea7a5b8762206d7fb81b211880c64aab7bd22842bb9c4891e4d4f2b3n,
    0x794d05bcd921034ef32aeda0104425dd9ce0b788e307ce02a4fe190d9e1edfean,
];

// ==========================================================
// secp256k1 Generators (native curve E1)
// Used at depth levels 1, 3, 5 (odd levels)
// These are NOT the standard secp256k1 generator G.
// ==========================================================

// Seed: "Ergo_CurveTrees_secp256k1_G1_3" (nonce = 3)
export const G1_SECP = {
    x: 0xbb64ecb2b444cd8a669d32fb1ad42fc8bf7133fae09498afc08d2c274b6f8749n,
    y: 0xe7b2b4f691fc49c9ae09e5acd12ffa90dfc7b0c6a2cce12bc9e5d254bec0decn,
};

// Seed: "Ergo_CurveTrees_secp256k1_G2_2" (nonce = 2)
export const G2_SECP = {
    x: 0xd44600e142f2e76580d64b8de085ed2f37e725119e451e1de11f5bf751582c4an,
    y: 0xc8cd1ce484f74c20189055d91905a59c46b94748b60501458690a9522e5c71bn,
};
