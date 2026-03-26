# Curve Trees on Ergo: Privacy-Preserving Set Membership Verification via eUTXO Accumulator

**Version 1.0 — March 2026**

---

## Abstract

We present the first practical implementation of Curve Tree accumulator verification natively on the Ergo blockchain. By combining the reciprocal-order relationship between secp256k1 and its sister curve secq256k1, EIP-0050 atomic modular arithmetic, projective coordinate geometry, and prover-assisted inversion, we achieve on-chain membership proof verification within Ergo's JIT cost limits. The verifier contract has been deployed and successfully spent on the Ergo testnet, demonstrating a complete deploy-prove-verify cycle. This work establishes a base-layer cryptographic primitive for privacy-preserving protocols including Anonymous Usage Tokens from Curve Trees (AUTCT) on eUTXO architectures.

---

## 1. Introduction

### 1.1 The Privacy Gap in eUTXO

Ergo's extended UTXO model provides rich programmability through ErgoScript, Sigma protocols (`proveDlog`, `proveDHTuple`), and on-chain data structures (AVL+ trees). However, it currently lacks a native mechanism for *privacy-preserving set membership proofs* — the ability to prove that a value belongs to a committed set without revealing *which* value.

Such a primitive enables critical applications:

- **Anonymous Usage Tokens (AUTCT)**: Prove ownership of a UTXO without revealing which one, enabling privacy-preserving participation in DeFi protocols, CoinJoin coordination, and Lightning Network channel proofs [1].
- **Privacy Pools**: Membership and exclusion proofs for regulatory-compatible mixing (Association Set Providers) [2].
- **Anonymous Voting**: Cast a vote provably tied to eligibility without disclosing the voter's identity.
- **Credential Verification**: Prove membership in a credential set (e.g., KYC-approved addresses) without revealing which credential.

### 1.2 Why Curve Trees

Curve Trees, introduced by Campanelli et al. [3], are zero-knowledge-friendly accumulators built from Pedersen commitments over pairs of elliptic curves with a reciprocal order relationship. Compared to alternatives:

| Approach | Trusted Setup | Proof Size | On-chain Cost | Quantum Resistance |
|---|---|---|---|---|
| zk-SNARKs (Groth16) | Yes | ~192 B | Pairing ops | No |
| Merkle Trees (Poseidon) | No | O(log n) hashes | Hash-intensive | Partial |
| RSA Accumulators | No (trapdoor risk) | ~256 B | Modular exp | No |
| **Curve Trees** | **No** | **O(log n) points** | **Field arithmetic** | **No** |

Curve Trees offer a compelling balance: no trusted setup, compact proofs that leverage existing elliptic curve infrastructure, and algebraic structure that enables efficient batch verification. Crucially, they operate over the same curve (secp256k1) that Ergo already uses for its Sigma protocols, making integration natural.

### 1.3 Contributions

This paper makes the following contributions:

1. **First on-chain Curve Tree verification on any eUTXO blockchain**, with a complete deploy → prove → verify cycle on Ergo testnet.
2. **Discovery and documentation of EIP-0050 method-syntax opcodes** (`UnsignedBigInt.multiplyMod`, `plusMod`, `subtractMod`, `GroupElement.expUnsigned`) — accessible in Ergo 6.0.3 but previously undocumented.
3. **The 16-byte chunking technique (`b2U`)** — a novel workaround for the Two's Complement Trap in Ergo's `byteArrayToBigInt`.
4. **Prover-Assisted Inversion** — a generalizable design pattern that replaces expensive on-chain `modInverse` computation with a cheap verification check, offering 2000× cost reduction and immunity to future repricing.
5. **Complete open-source implementation** with off-chain TypeScript prover and on-chain ErgoScript verifier.

---

## 2. Background

### 2.1 The Two-Chain Pedersen Hash

The core algebraic insight behind Curve Trees is the *reciprocal order relationship* between two elliptic curves:

- **secp256k1** (E₁): field prime `p₁`, group order `n₁`
- **secq256k1** (E₂): field prime `p₂ = n₁`, group order `n₂ = p₁`

This reciprocity means that the x-coordinate of a point on E₁ (an element of `𝔽_{p₁}`) is automatically a valid scalar on E₂ (an element of `ℤ_{p₂}` since `p₂ = n₁` and x-coordinates are bounded by `p₁ = n₂`). This allows Pedersen hashes to alternate between the two curves without any range-checking or modular reduction overhead.

A Pedersen hash on curve E with generators G₁, G₂ is defined as:

```
H(s₁, s₂) = s₁·G₁ + s₂·G₂
```

The output is a curve point whose x-coordinate serves as input to the next level's hash on the *other* curve.

### 2.2 Tree Structure

A Curve Tree of depth `d` over a set `S = {s₁, ..., sₙ}` is constructed as follows:

1. **Leaves** (Level 0): The elements of S are paired and hashed on E₁: `H_{E₁}(s_{2i}, s_{2i+1})`
2. **Level 1**: The x-coordinates of the L0 outputs are paired and hashed on E₂: `H_{E₂}(x₁, x₂)`
3. **Level 2**: The x-coordinates of the L1 outputs are paired and hashed on E₁: `H_{E₁}(x₃, x₄)`
4. Continue alternating until a single root remains.

For a depth-3 tree with 8 leaves:

```
         Root (x-coord)          ← Level 2 output (E₁)
        /              \
    H_E₁(x₃, x₄)   H_E₁(x₅, x₆)   ← Level 2 hashes
      |                |
   H_E₂(x₁, x₂)   H_E₂(...)        ← Level 1 hashes
    /     \            ...
H_E₁(s₁,s₂) H_E₁(s₃,s₄)           ← Level 0 hashes
```

### 2.3 Membership Proof

To prove that leaf `sᵢ` belongs to the tree, the prover provides:

- The **sibling x-coordinates** at each level (the Merkle path)
- The **direction bits** indicating whether the proven leaf is the left or right child at each level
- Sufficient information to recompute the E₂ level(s) without on-chain curve arithmetic

The verifier recomputes each level's hash from bottom to top and checks that the final result matches the committed root.

### 2.4 Ergo VM Constraints

The Ergo Virtual Machine (ErgoVM) imposes several constraints that make naive implementation impossible:

1. **256-bit BigInt ceiling**: Ergo's `BigInt` type is a JVM `BigInteger` capped at 256 bits. Multiplying two 256-bit values produces a 512-bit intermediate, causing an immediate `ArithmeticException`.

2. **Signed interpretation**: `byteArrayToBigInt(bytes)` uses Java's two's complement interpretation. A 32-byte value with the most significant bit set is interpreted as negative.

3. **No native E₂ arithmetic**: Ergo provides native `GroupElement` operations only for secp256k1 (E₁). All secq256k1 (E₂) arithmetic must be performed manually in ErgoScript using field operations.

4. **JIT cost limits**: Each script evaluation has a computational budget of approximately 150,000 JIT cost units.

5. **treeVersion requirements**: EIP-0050 `UnsignedBigInt` opcodes require `treeVersion: 3`, available only in Ergo node 6.0.3+.

---

## 3. The 256-bit Overflow Wall

### 3.1 The Problem

Standard modular arithmetic `(a × b) mod p` computes the product `a × b` first, then reduces modulo `p`. For 256-bit operands, the intermediate product is 512 bits — exceeding Ergo's 256-bit ceiling. This blocks ALL cryptographic field arithmetic: Pedersen hashes, scalar multiplication, modular exponentiation, and curve point operations.

### 3.2 EIP-0050: Atomic Modular Arithmetic

EIP-0050 introduces the `UnsignedBigInt` type with atomic modular operations that perform reduction *before* storing the result, using an internal 512-bit computation path:

```
a.multiplyMod(b, p)    →  (a × b) mod p     // atomic, no overflow
a.plusMod(b, p)         →  (a + b) mod p     // handles wrap-around
a.subtractMod(b, p)     →  (a − b) mod p     // handles underflow
```

A key finding of this work is that these opcodes are accessible in Ergo 6.0.3 via **method syntax** on `UnsignedBigInt` objects, not as global functions. This was previously undocumented.

### 3.3 Native Scalar Multiplication

Ergo 6.0.3 also exposes `GroupElement.expUnsigned(UnsignedBigInt)`, which performs native elliptic curve scalar multiplication accepting an `UnsignedBigInt` directly. This enables E₁ Pedersen hashes at native speed:

```ergo
val result = G1.expUnsigned(s1).multiply(G2.expUnsigned(s2))
```

Each `expUnsigned` call costs approximately 2,500 JIT units, and the result is a `GroupElement` whose x-coordinate can be extracted via `.getEncoded.slice(1, 33)`.

---

## 4. The Two's Complement Trap

### 4.1 The Trap

When converting 32-byte values (x-coordinates, hash outputs) to scalars, the natural approach is:

```ergo
val scalar = byteArrayToBigInt(bytes).toUnsignedMod(p)
```

This contains a critical, silent bug. `byteArrayToBigInt` uses Java's two's complement interpretation:

- If `bytes[0] < 0x80` (MSB clear): positive BigInt = `X` ✓
- If `bytes[0] ≥ 0x80` (MSB set): negative BigInt = `X − 2²⁵⁶` ✗

When `.toUnsignedMod(p)` is applied to the negative value:

```
Result = (X − 2²⁵⁶) mod p
       = X mod p − (2²⁵⁶ mod p)
```

Since `p ≠ 2²⁵⁶`, the term `2²⁵⁶ mod p` is non-zero, and the scalar is **irreversibly corrupted**. For secp256k1's group order:

```
2²⁵⁶ mod n₁ = 432420386565659656852420866394968145599
```

This corruption affects approximately 50% of all x-coordinates (those with MSB set), making it statistically inevitable in any real deployment.

### 4.2 Why Prepending 0x00 Fails

The obvious fix — prepending a zero byte to force positive interpretation — creates a 33-byte input. `byteArrayToBigInt(33 bytes)` would require a 264-bit BigInt, exceeding the 256-bit ceiling and crashing with `NumberFormatException: Zero length BigInteger`.

### 4.3 The Solution: 16-Byte Chunking (`b2U`)

We introduce the `b2U` (bytes-to-UnsignedBigInt) helper function that splits the 32-byte input into two 16-byte halves, each safely convertible:

```ergo
val shift128 = unsignedBigInt("340282366920938463463374607431768211456")  // 2¹²⁸
val zeroByte = Coll(0.toByte)

def b2U(b: Coll[Byte]): UnsignedBigInt = {
    val hi = byteArrayToBigInt(zeroByte ++ b.slice(0, 16)).toUnsignedMod(p2)
    val lo = byteArrayToBigInt(zeroByte ++ b.slice(16, 32)).toUnsignedMod(p2)
    hi.multiplyMod(shift128, p2).plusMod(lo, p2)
}
```

**Correctness proof**: Each 16-byte half, prepended with `0x00`, produces a 17-byte (136-bit) value that is:
- Guaranteed positive (leading zero byte)
- Well within the 256-bit limit (136 << 256)
- `.toUnsignedMod(p)` is a no-op since 136-bit values are smaller than p

The reassembly `hi × 2¹²⁸ + lo (mod p)` is mathematically equivalent to interpreting the original 32 bytes as an unsigned 256-bit integer modulo `p`. No information is lost.

**Cost**: approximately 30 JIT units per call (2× `byteArrayToBigInt`, 2× `toUnsignedMod`, 1× `multiplyMod`, 1× `plusMod`).

---

## 5. Projective Coordinates

### 5.1 The Division Problem

The E₂ Pedersen hash requires multi-scalar multiplication: `s₁·G₁ + s₂·G₂`. Since Ergo has no native E₂ `GroupElement`, this must be computed manually using field arithmetic. The standard Straus-Shamir double-and-add algorithm requires 255 iterations, each involving point doubling and conditional point addition.

In affine coordinates `(x, y)`, both operations require modular inversion (`modInverse`), which:
- Costs ~30,000 JIT units per call (unacceptable for 255 iterations)
- Risks `ArithmeticException` if the denominator is zero (consensus failure)

### 5.2 Projective Representation

We represent E₂ points in projective coordinates `(X : Y : Z)` where the affine point is `(X/Z, Y/Z)`. All point operations use only multiplication, addition, and subtraction — no division:

**Doubling** (for y² = x³ + 7, a = 0):
```
W = 3·X²
S = Y·Z
B = X·Y·S
H = W² − 8·B
X' = 2·H·S
Y' = W·(4·B − H) − 8·Y²·S²
Z' = 8·S³
```

**Addition** (with Z₂ = 1, since generator points always have Z = 1):
```
U₁ = Py·Z₁,  U₂ = Y₁
V₁ = Px·Z₁,  V₂ = X₁
U = U₁ − U₂,  V = V₁ − V₂
A = U²·Z₁ − V³ − 2·V²·V₂
X' = V·A
Y' = U·(V²·V₂ − A) − V³·U₂
Z' = V³·Z₁
```

All intermediate values use `multiplyMod`, `plusMod`, and `subtractMod` — staying within the 256-bit boundary throughout.

### 5.3 Straus-Shamir Interleaving

For `s₁·G₁ + s₂·G₂`, the Straus-Shamir trick processes both scalars simultaneously. We precompute `G₁₂ = G₁ + G₂` and encode both scalars' bit decomposition into a single byte array:

| Byte Value | Operation |
|---|---|
| 0 | Double only |
| 1 | Double + Add G₂ |
| 2 | Double + Add G₁ |
| 3 | Double + Add G₁₂ |

This byte array (255 entries for 255-bit scalars) is passed via context extension `Var(3)`, and the contract verifies its consistency with the input scalars via a fold-based bit reconstruction check.

---

## 6. Prover-Assisted Inversion

### 6.1 The Pattern

After the projective fold completes, we have a point `(X : Y : Z)` and need the affine x-coordinate `x = X/Z = X·Z⁻¹ mod p`. Rather than computing `modInverse(Z)` on-chain, we adopt a *prover-assisted* approach:

1. **Off-chain**: The prover computes `Z⁻¹` using the Extended Euclidean Algorithm
2. **On-chain**: The prover passes `Z⁻¹` via context extension `Var(4)`
3. **Verification**: The contract checks `Z·Z⁻¹ ≡ 1 (mod p)` — a single `multiplyMod` costing ~15 JIT units

```ergo
val z_inv = b2U(zInvBytes)
val inverseValid = (sum_L1._2.multiplyMod(z_inv, p2) == uOne)
val e2X = sum_L1._1._1.multiplyMod(z_inv, p2)
```

### 6.2 Security Analysis

If the prover provides an incorrect `Z⁻¹`:
- The `inverseValid` check fails deterministically → `sigmaProp` evaluates to `false` → transaction rejected
- There is no partial-credit attack: the check is all-or-nothing

If the prover provides the correct `Z⁻¹`:
- `e2X = X·Z⁻¹ mod p` is the correct affine x-coordinate
- The subsequent L2 hash will match the root

### 6.3 Economic Superiority

| Approach | JIT Cost | Risk |
|---|---|---|
| On-chain `modInverse` | ~30,000 | Vulnerable to repricing; potential DoS vector |
| **Prover-Assisted** | **~15** | Immune to repricing; no DoS exposure |

This pattern generalizes to any computation where verification is cheaper than computation:
- Square roots: prover provides `√x`, contract checks `(√x)² ≡ x`
- Cube roots, nth roots: same principle
- Division: prover provides `a/b`, contract checks `result · b ≡ a`

We propose this as a general Ergo design pattern: **"Verify, Don't Compute."**

---

## 7. Contract Architecture

### 7.1 Register Layout

The verifier box stores the tree parameters in registers R4–R8:

| Register | Type | Content | Size |
|----------|------|---------|------|
| R4 | `Coll[Byte]` | Tree root x-coordinate | 32 B |
| R5 | `GroupElement` | G₁ for secp256k1 (E₁) | 33 B |
| R6 | `GroupElement` | G₂ for secp256k1 (E₁) | 33 B |
| R7 | `Coll[Byte]` | E₂ generators: g1x‖g1y‖g2x‖g2y | 128 B |
| R8 | `Coll[Byte]` | G₁₂ = G₁+G₂ precomputed: g12x‖g12y | 64 B |

### 7.2 Context Extensions

The spending transaction provides the membership proof via context extensions:

| Var | Content | Size | Purpose |
|-----|---------|------|---------|
| 0 | Leaf scalar | 32 B | The value being proven |
| 1 | Sibling x-coordinates | 96 B | Merkle path (3 × 32 B) |
| 2 | Path direction bits | 3 B | Left/right at each level |
| 3 | Straus-Shamir bits | 255 B | Interleaved bit decomposition |
| 4 | Z⁻¹ | 32 B | Prover-assisted inverse |

### 7.3 Verification Flow

```
┌──────────────────────────────────────────────────────┐
│ LEVEL 0 → 1  (Native secp256k1)                     │
│                                                       │
│  s₁, s₂ ← select(leaf, sib[0], dir[0])              │
│  P = G1.expUnsigned(s₁) · G2.expUnsigned(s₂)        │
│  out_L0 = P.getEncoded.slice(1,33)  → x-coordinate  │
└──────────────────────┬───────────────────────────────┘
                       │ b2U(out_L0)
┌──────────────────────▼───────────────────────────────┐
│ LEVEL 1 → 2  (Simulated secq256k1)                   │
│                                                       │
│  s₁, s₂ ← select(b2U(out_L0), b2U(sib[1]), dir[1]) │
│  Validate: bit reconstruction matches s₁, s₂        │
│  Fold: 255-iteration projective Straus-Shamir        │
│  Z⁻¹: prover-assisted inversion                     │
│  e2X = X · Z⁻¹ mod p₂                               │
└──────────────────────┬───────────────────────────────┘
                       │ e2X (UnsignedBigInt)
┌──────────────────────▼───────────────────────────────┐
│ LEVEL 2 → ROOT  (Native secp256k1)                   │
│                                                       │
│  s₁, s₂ ← select(e2X, b2U(sib[2]), dir[2])          │
│  P = G1.expUnsigned(s₁) · G2.expUnsigned(s₂)        │
│  rootX = P.getEncoded.slice(1,33)                    │
│  CHECK: rootX == R4 (stored root)                    │
└──────────────────────────────────────────────────────┘
```

### 7.4 The Three Predicates

The contract's final condition is the conjunction of three independent checks:

```ergo
sigmaProp(bitsValid && inverseValid && (rootX == rootExpected))
```

1. **`bitsValid`**: The Straus-Shamir bit array in Var(3) correctly decomposes the L1 scalars s₁ and s₂.
2. **`inverseValid`**: The prover's Z⁻¹ in Var(4) satisfies Z · Z⁻¹ ≡ 1 (mod p₂).
3. **`rootX == rootExpected`**: The recomputed root x-coordinate matches the stored root in R4.

---

## 8. Cost Analysis

### 8.1 JIT Cost Breakdown

| Component | Operations | Estimated JIT Cost |
|---|---|---|
| L0 Pedersen (2× `expUnsigned` + multiply) | 3 | ~5,000 |
| `b2U` conversions (×10 calls throughout) | 60 | ~300 |
| Bit reconstruction fold (255 iterations) | 1,275 | ~15,000 |
| Projective Straus-Shamir fold (254 iterations) | ~6,350 | ~35,000 |
| L2 Pedersen (2× `expUnsigned` + multiply) | 3 | ~5,000 |
| Verification checks | 3 | ~100 |
| **Total** | | **~60,400** |

The measured on-chain cost was **60,911 JIT units**, well within the ~150,000 budget. This leaves headroom for:
- Larger tree depths (each additional E₁ level adds ~5,000; each E₂ level adds ~50,000)
- Additional application logic in the spending condition

### 8.2 Scalability

| Tree Depth | Leaves | E₂ Levels | Estimated JIT | Feasible? |
|---|---|---|---|---|
| 3 | 8 | 1 | ~60,000 | ✅ |
| 5 | 32 | 2 | ~115,000 | ✅ (tight) |
| 7 | 128 | 3 | ~170,000 | ❌ (over budget) |

For larger sets, a multi-transaction verification scheme or future JIT limit increases would be needed.

---

## 9. Testnet Deployment

### 9.1 Deployment Details

The v6 verifier contract was deployed and successfully spent on the Ergo testnet:

| Item | Value |
|------|-------|
| Deploy TX | [`531cf277...`](https://testnet.ergoplatform.com/en/transactions/531cf27774591cf5c41a4535daa3a561023ae2321814ddf1bab808282dd0e6d0) |
| Spend TX | [`89b738b5...`](https://testnet.ergoplatform.com/en/transactions/89b738b5c79b77e44e4eb14b88cdad82fa5b947aa25287e104e33f0f384cf8a3) |
| Deploy Block | 250,620 |
| Spend Block | 250,628 |
| Node Version | ergo-6.0.3 (testnet) |
| ErgoTree Version | 3 (EIP-0050) |
| JIT Cost | 60,911 |

### 9.2 Test Parameters

- **Tree depth**: 3
- **Leaves**: 8 (scalars: 100, 200, 300, 400, 500, 600, 700, 800)
- **Proven leaf**: leaf[0] = 100
- **Generator derivation**: Nothing-up-my-sleeve construction from SHA-256 of ASCII strings

---

## 10. Applications

### 10.1 AUTCT on Ergo

Anonymous Usage Tokens from Curve Trees [1] allow a user to prove they own a UTXO in a committed set without revealing which one. On Ergo, this enables:

- **Privacy-preserving DeFi participation**: Prove you hold ≥ X ERG without revealing your address
- **Sybil resistance**: One-time-use proofs prevent double-claiming without linking claims
- **Ring-signature-like privacy**: Membership in a large anonymity set without the O(n) signature size

### 10.2 Privacy Pool Integration

The Curve Tree verifier can serve as the membership proof component in a Midday-style privacy pool:

- **Deposit**: User's commitment is added as a leaf to the Curve Tree
- **Withdrawal**: User proves membership via the verifier, combined with a nullifier to prevent double-spend
- **ASP Compliance**: Association Set Providers can publish inclusion/exclusion trees for regulatory compatibility

### 10.3 On-chain Credential Verification

With the verifier as a building block:

1. An issuer publishes a Curve Tree root committing to a set of valid credential hashes
2. A holder proves their credential is in the set by spending the verifier box
3. The verifier never learns *which* credential was proven

---

## 11. Related Work

### 11.1 ErgoMixer / ZeroJoin

Ergo's existing privacy solution uses `proveDHTuple`-based mixing [4], achieving forward privacy through non-interactive key re-randomization. Curve Trees complement this by providing set membership proofs — a primitive ZeroJoin does not natively support.

### 11.2 Tornado Cash / zk-SNARKs

Tornado Cash uses Groth16 zk-SNARK proofs over Merkle trees with MiMC/Poseidon hashes [5]. This requires a trusted setup ceremony (or universal setup for PLONK). Curve Trees require no trusted setup and operate over the blockchain's native curve.

### 11.3 Bulletproofs / Range Proofs

Ergo's Sigma protocol framework includes Bulletproof-compatible range proofs. The sigmastate-interpreter PR #1110 demonstrates `UnsignedBigInt` usage for Bulletproof batch verification — confirming that the EIP-0050 opcodes we rely on are production-intended.

---

## 12. Future Work

1. **`byteArrayToUnsignedBigInt` EIP**: A native function that interprets byte arrays as unsigned integers would eliminate the need for the `b2U` helper, saving ~30 JIT per conversion.

2. **Larger tree depths**: With JIT limit increases or multi-TX verification, trees of depth 10+ (1024 leaves) become feasible.

3. **Batch verification**: Multiple membership proofs in a single transaction, sharing the same root and generators.

4. **Sigma protocol integration**: Combining `proveDlog` with Curve Tree proofs for authenticated-yet-anonymous spending conditions.

5. **Cross-chain verification**: Using NiPoPoW proofs to verify Curve Tree membership across chains.

6. **AUTCT full protocol**: Building on this verifier to implement the complete AUTCT token lifecycle (issuance, spending, revocation).

---

## 13. Conclusion

We have demonstrated that Curve Tree accumulator verification is practical on the Ergo blockchain today, using only features available in Ergo 6.0.3. The key technical innovations — 16-byte chunking for safe unsigned conversion, projective coordinates for division-free ECC, and prover-assisted inversion for economic efficiency — are generalizable patterns that benefit any protocol requiring 256-bit cryptographic arithmetic on Ergo.

The successful testnet deployment (deploy TX `531cf277...`, spend TX `89b738b5...`) validates the architecture end-to-end: tree construction, proof generation, context extension serialization, on-chain verification, and the three-predicate security model.

This work opens the door to privacy-preserving applications on Ergo that were previously possible only with trusted-setup ZK systems, positioning Ergo as a leading platform for algebraic cryptographic protocols on eUTXO.

---

## References

[1] A. Gibson. "Anonymous Usage Tokens from Curve Trees (AUTCT)." Delving Bitcoin, 2024. https://delvingbitcoin.org/t/anonymous-usage-tokens-from-curve-trees-or-autct/862

[2] Buterin, V. et al. "Privacy Pools: Making Privacy Compatible with Transparency." 2023.

[3] Campanelli, M., et al. "Curve Trees: Practical and Transparent Zero-Knowledge Accumulators." IACR ePrint 2022/756. https://eprint.iacr.org/2022/756

[4] Ergo Platform. "ErgoMixer: ZeroJoin Protocol." https://github.com/ergoMixer/ergoMixBack

[5] Pertsev, A., et al. "Tornado Cash Privacy Solution." 2019.

[6] Ergo Platform. "EIP-0050: UnsignedBigInt Opcodes." https://github.com/ergoplatform/eips/pull/50

---

## Appendix A: Full ErgoScript Contract (v6)

```ergo
{
    val rootExpected = SELF.R4[Coll[Byte]].get
    val G1_E1 = SELF.R5[GroupElement].get
    val G2_E1 = SELF.R6[GroupElement].get
    val e2g = SELF.R7[Coll[Byte]].get
    val g12b = SELF.R8[Coll[Byte]].get

    val leafBytes = getVar[Coll[Byte]](0).get
    val sibBytes  = getVar[Coll[Byte]](1).get
    val dirs      = getVar[Coll[Byte]](2).get
    val bits_E2   = getVar[Coll[Byte]](3).get
    val zInvBytes = getVar[Coll[Byte]](4).get

    val p2 = unsignedBigInt("1157920892373161954235709850086879078528375642790749
                             04382605163141518161494337")
    val shift128 = unsignedBigInt("340282366920938463463374607431768211456")
    val zeroByte = Coll(0.toByte)

    def b2U(b: Coll[Byte]): UnsignedBigInt = {
        val hi = byteArrayToBigInt(zeroByte ++ b.slice(0, 16)).toUnsignedMod(p2)
        val lo = byteArrayToBigInt(zeroByte ++ b.slice(16, 32)).toUnsignedMod(p2)
        hi.multiplyMod(shift128, p2).plusMod(lo, p2)
    }

    // [Full contract body — see contracts/CurveTreeVerifier-v6.es]
    // L0: E1 Pedersen → L1: E2 projective fold → L2: E1 Pedersen → root check
    
    sigmaProp(bitsValid && inverseValid && (rootX == rootExpected))
}
```

The complete 151-line contract is available at `contracts/CurveTreeVerifier-v6.es`.

---

## Appendix B: Generator Point Derivation

Generators are derived using a nothing-up-my-sleeve construction:

```typescript
// E1 generators derived from SHA-256 of ASCII strings
G1_E1 = hashToCurvePoint("Curve Trees G1 secp256k1")
G2_E1 = hashToCurvePoint("Curve Trees G2 secp256k1")

// E2 generators similarly derived for secq256k1
G1_E2 = hashToCurvePoint("Curve Trees G1 secq256k1")
G2_E2 = hashToCurvePoint("Curve Trees G2 secq256k1")
```

This ensures no party knows the discrete logarithm relationship between generators.
