/**
 * curve-tree.ts — Curve Tree construction and membership proof generation.
 *
 * The tree alternates Pedersen hashes between two curves:
 *   Level 0 (leaf pairs → level 1):  E1 (secp256k1, native)
 *   Level 1 (→ level 2):             E2 (secq256k1, simulated)
 *   Level 2 (→ level 3):             E1 ...
 *   ...and so on.
 *
 * Each leaf is a bigint scalar. The tree root is the final x-coordinate
 * after all hash rounds. A membership proof consists of:
 *   - The leaf value
 *   - Sibling x-coordinates at each level
 *   - Direction bits (is the node a left or right child?)
 */

import { pedersenHashE1, pedersenHashE2, bigintTo32Bytes } from "./pedersen";

export interface MembershipProof {
    leaf: bigint;
    siblings: bigint[];
    directions: boolean[]; // true = sibling is on the right, false = sibling is on the left
}

export class CurveTree {
    depth: number;
    leaves: bigint[];
    levels: bigint[][]; // levels[0] = leaves, levels[depth] = [root]

    constructor(depth: number, leaves: bigint[]) {
        const expectedLeaves = 1 << depth;
        if (leaves.length !== expectedLeaves) {
            throw new Error(
                `Tree of depth ${depth} requires exactly ${expectedLeaves} leaves, got ${leaves.length}`
            );
        }
        this.depth = depth;
        this.leaves = leaves;
        this.levels = [];
    }

    /**
     * Build the tree bottom-up, alternating curves at each level.
     */
    build(): void {
        this.levels = [this.leaves];
        let currentLevel = this.leaves;

        for (let d = 0; d < this.depth; d++) {
            const nextLevel: bigint[] = [];
            const useE1 = d % 2 === 0; // Level 0→1 uses E1, Level 1→2 uses E2, etc.

            for (let i = 0; i < currentLevel.length; i += 2) {
                const left = currentLevel[i];
                const right = currentLevel[i + 1];

                const hashX = useE1
                    ? pedersenHashE1(left, right)
                    : pedersenHashE2(left, right);

                nextLevel.push(hashX);
            }

            this.levels.push(nextLevel);
            currentLevel = nextLevel;
        }
    }

    /**
     * Get the tree root (x-coordinate of the final hash).
     */
    getRoot(): bigint {
        if (this.levels.length === 0) this.build();
        return this.levels[this.depth][0];
    }

    /**
     * Generate a membership proof for a leaf at the given index.
     *
     * The proof contains the sibling x-coordinates and direction bits needed
     * to recompute the hash path from leaf to root.
     */
    getMembershipProof(leafIndex: number): MembershipProof {
        if (this.levels.length === 0) this.build();

        if (leafIndex < 0 || leafIndex >= this.leaves.length) {
            throw new Error(`Leaf index ${leafIndex} out of range [0, ${this.leaves.length})`);
        }

        const leaf = this.leaves[leafIndex];
        const siblings: bigint[] = [];
        const directions: boolean[] = [];

        let currentIndex = leafIndex;
        for (let d = 0; d < this.depth; d++) {
            const isRightChild = currentIndex % 2 === 1;
            const siblingIndex = isRightChild ? currentIndex - 1 : currentIndex + 1;

            siblings.push(this.levels[d][siblingIndex]);
            // true = our node is on the LEFT, sibling is on the RIGHT
            // false = our node is on the RIGHT, sibling is on the LEFT
            directions.push(!isRightChild);

            currentIndex = Math.floor(currentIndex / 2);
        }

        return { leaf, siblings, directions };
    }

    /**
     * Verify a membership proof against the tree root.
     * This mirrors the logic that will be implemented in ErgoScript.
     */
    static verifyProof(
        proof: MembershipProof,
        root: bigint,
        depth: number
    ): boolean {
        let current = proof.leaf;

        for (let d = 0; d < depth; d++) {
            const sibling = proof.siblings[d];
            const siblingIsRight = proof.directions[d];
            const useE1 = d % 2 === 0;

            const [left, right] = siblingIsRight
                ? [current, sibling]
                : [sibling, current];

            current = useE1
                ? pedersenHashE1(left, right)
                : pedersenHashE2(left, right);
        }

        return current === root;
    }

    /**
     * Pack a membership proof into byte arrays suitable for Ergo context extensions.
     */
    static packProofForErgo(proof: MembershipProof): {
        leafBytes: Uint8Array;
        siblingsBytes: Uint8Array; // concatenated 32-byte x-coords
        directionBits: Uint8Array; // 1 byte per level (0 or 1)
    } {
        const leafBytes = bigintTo32Bytes(proof.leaf);

        const siblingBuffers = proof.siblings.map(bigintTo32Bytes);
        const siblingsBytes = new Uint8Array(siblingBuffers.length * 32);
        siblingBuffers.forEach((buf, i) => siblingsBytes.set(buf, i * 32));

        const directionBits = new Uint8Array(proof.directions.map((d) => (d ? 1 : 0)));

        return { leafBytes, siblingsBytes, directionBits };
    }
}
