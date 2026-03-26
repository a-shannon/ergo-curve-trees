/**
 * membership.test.ts — End-to-end Curve Tree membership proof tests.
 */
import { describe, it, expect } from "vitest";
import { CurveTree, MembershipProof } from "../src/curve-tree";

describe("CurveTree construction", () => {
    it("builds a depth-1 tree (2 leaves)", () => {
        const tree = new CurveTree(1, [100n, 200n]);
        tree.build();
        
        expect(tree.levels.length).toBe(2); // leaves + root
        expect(tree.levels[0].length).toBe(2);
        expect(tree.levels[1].length).toBe(1);
        expect(tree.getRoot()).toBeGreaterThan(0n);
    });

    it("builds a depth-2 tree (4 leaves)", () => {
        const tree = new CurveTree(2, [10n, 20n, 30n, 40n]);
        tree.build();
        
        expect(tree.levels.length).toBe(3);
        expect(tree.levels[0].length).toBe(4);
        expect(tree.levels[1].length).toBe(2);
        expect(tree.levels[2].length).toBe(1);
    });

    it("builds a depth-3 tree (8 leaves)", () => {
        const leaves = [100n, 200n, 300n, 400n, 500n, 600n, 700n, 800n];
        const tree = new CurveTree(3, leaves);
        tree.build();
        
        expect(tree.levels.length).toBe(4);
        expect(tree.levels[3].length).toBe(1);
    });

    it("root is deterministic", () => {
        const leaves = [10n, 20n, 30n, 40n];
        const tree1 = new CurveTree(2, leaves);
        const tree2 = new CurveTree(2, leaves);
        expect(tree1.getRoot()).toBe(tree2.getRoot());
    });

    it("different leaves produce different roots", () => {
        const tree1 = new CurveTree(1, [10n, 20n]);
        const tree2 = new CurveTree(1, [10n, 21n]);
        expect(tree1.getRoot()).not.toBe(tree2.getRoot());
    });

    it("rejects wrong number of leaves", () => {
        expect(() => new CurveTree(2, [1n, 2n, 3n])).toThrow("exactly 4 leaves");
    });
});

describe("Membership proofs", () => {
    it("generates valid proof for leaf 0 in depth-1 tree", () => {
        const tree = new CurveTree(1, [100n, 200n]);
        tree.build();
        
        const proof = tree.getMembershipProof(0);
        expect(proof.leaf).toBe(100n);
        expect(proof.siblings.length).toBe(1);
        expect(proof.directions.length).toBe(1);
        expect(proof.siblings[0]).toBe(200n); // sibling is right child
        expect(proof.directions[0]).toBe(true); // sibling is on the right
    });

    it("generates valid proof for leaf 1 in depth-1 tree", () => {
        const tree = new CurveTree(1, [100n, 200n]);
        tree.build();
        
        const proof = tree.getMembershipProof(1);
        expect(proof.leaf).toBe(200n);
        expect(proof.siblings[0]).toBe(100n); // sibling is left child
        expect(proof.directions[0]).toBe(false); // sibling is on the left
    });

    it("verifies valid proof in depth-1 tree", () => {
        const tree = new CurveTree(1, [100n, 200n]);
        const root = tree.getRoot();
        
        const proof = tree.getMembershipProof(0);
        expect(CurveTree.verifyProof(proof, root, 1)).toBe(true);
    });

    it("verifies all leaves in depth-2 tree", () => {
        const leaves = [10n, 20n, 30n, 40n];
        const tree = new CurveTree(2, leaves);
        const root = tree.getRoot();
        
        for (let i = 0; i < 4; i++) {
            const proof = tree.getMembershipProof(i);
            expect(CurveTree.verifyProof(proof, root, 2)).toBe(true);
        }
    });

    it("verifies all leaves in depth-3 tree", () => {
        const leaves = [100n, 200n, 300n, 400n, 500n, 600n, 700n, 800n];
        const tree = new CurveTree(3, leaves);
        const root = tree.getRoot();
        
        for (let i = 0; i < 8; i++) {
            const proof = tree.getMembershipProof(i);
            expect(CurveTree.verifyProof(proof, root, 3)).toBe(true);
        }
    });

    it("rejects proof with wrong root", () => {
        const tree = new CurveTree(1, [100n, 200n]);
        const proof = tree.getMembershipProof(0);
        const wrongRoot = 999999n;
        expect(CurveTree.verifyProof(proof, wrongRoot, 1)).toBe(false);
    });

    it("rejects proof with tampered sibling", () => {
        const tree = new CurveTree(2, [10n, 20n, 30n, 40n]);
        const root = tree.getRoot();
        
        const proof = tree.getMembershipProof(0);
        const tamperedProof: MembershipProof = {
            ...proof,
            siblings: [proof.siblings[0] + 1n, ...proof.siblings.slice(1)],
        };
        expect(CurveTree.verifyProof(tamperedProof, root, 2)).toBe(false);
    });

    it("rejects proof with tampered leaf", () => {
        const tree = new CurveTree(2, [10n, 20n, 30n, 40n]);
        const root = tree.getRoot();
        
        const proof = tree.getMembershipProof(0);
        const tamperedProof: MembershipProof = {
            ...proof,
            leaf: proof.leaf + 1n,
        };
        expect(CurveTree.verifyProof(tamperedProof, root, 2)).toBe(false);
    });

    it("rejects proof with flipped direction", () => {
        const tree = new CurveTree(2, [10n, 20n, 30n, 40n]);
        const root = tree.getRoot();
        
        const proof = tree.getMembershipProof(0);
        const tamperedProof: MembershipProof = {
            ...proof,
            directions: [!proof.directions[0], ...proof.directions.slice(1)],
        };
        expect(CurveTree.verifyProof(tamperedProof, root, 2)).toBe(false);
    });

    it("rejects out-of-range leaf index", () => {
        const tree = new CurveTree(1, [100n, 200n]);
        tree.build();
        expect(() => tree.getMembershipProof(-1)).toThrow("out of range");
        expect(() => tree.getMembershipProof(2)).toThrow("out of range");
    });
});

describe("Proof serialization for Ergo", () => {
    it("packs proof into correctly sized byte arrays", () => {
        const tree = new CurveTree(3, [100n, 200n, 300n, 400n, 500n, 600n, 700n, 800n]);
        const proof = tree.getMembershipProof(3);
        
        const packed = CurveTree.packProofForErgo(proof);
        
        expect(packed.leafBytes.length).toBe(32);
        expect(packed.siblingsBytes.length).toBe(3 * 32); // 3 siblings, 32 bytes each
        expect(packed.directionBits.length).toBe(3);
        
        // Direction bits are 0 or 1
        for (const bit of packed.directionBits) {
            expect(bit === 0 || bit === 1).toBe(true);
        }
    });
});
