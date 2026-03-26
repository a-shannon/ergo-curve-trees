# Curve Trees on Ergo

**Privacy-preserving set membership verification on the Ergo blockchain using Curve Tree accumulators.**

> First on-chain Curve Tree accumulator verification on any eUTXO blockchain.

## What Is This?

A **Curve Tree** is an algebraic accumulator that leverages the reciprocal-order relationship between two elliptic curves (secp256k1 and secq256k1) to build compact membership proofs. This repository implements on-chain verification of these proofs in ErgoScript, enabling privacy-preserving applications like:

- **AUTCT** (Anonymous Usage Tokens from Curve Trees)
- **Privacy pools** with membership/exclusion proofs
- **Anonymous voting** without identity disclosure
- **Credential verification** without revealing which credential

## Architecture

```
                    ┌──────────────────────────────────────┐
                    │            On-Chain (L1)             │
                    │                                      │
                    │  CurveTreeVerifier-v6.es             │
                    │  ├─ L0: E1 Pedersen (expUnsigned)    │
                    │  ├─ L1: E2 Straus-Shamir (projective)│
                    │  ├─ L2: E1 Pedersen → root compare   │
                    │  └─ Prover-Assisted Z⁻¹ verification │
                    │                                      │
                    └──────────────┬─────────────────────-─┘
                                   │ Context Extensions
                    ┌──────────────┴──────────────────────-─┐
                    │           Off-Chain (Prover)          │
                    │                                       │
                    │  TypeScript/Node.js                   │
                    │  ├─ curve-tree.ts    (tree builder)   │
                    │  ├─ pedersen.ts      (Pedersen hash)  │
                    │  ├─ secq256k1.ts     (field math)     │
                    │  ├─ generators.ts    (curve points)   │
                    │  ├─ deploy-v6.ts     (deployment)     │
                    │  └─ spend-testnet.ts (verification)   │
                    └──────────────────────────────────────-┘
```

## Key Innovations

| Innovation | Description |
|---|---|
| **16-byte chunking (`b2U`)** | Bypasses the Two's Complement Trap in Ergo's `byteArrayToBigInt` |
| **EIP-0050 atomic arithmetic** | `multiplyMod`, `plusMod`, `subtractMod` on `UnsignedBigInt` — no 512-bit overflow |
| **Projective coordinates** | Division-free Straus-Shamir double-and-add fold (255 iterations) |
| **Prover-Assisted Inversion** | Z⁻¹ via context extension — 2000× cheaper than on-chain `modInverse` |
| **`expUnsigned`** | Native ECC scalar multiplication with `UnsignedBigInt` |

## Testnet Deployment

| Item | Value |
|------|-------|
| **Deploy TX** | [`531cf277...`](https://testnet.ergoplatform.com/en/transactions/531cf27774591cf5c41a4535daa3a561023ae2321814ddf1bab808282dd0e6d0) |
| **Spend TX** | [`89b738b5...`](https://testnet.ergoplatform.com/en/transactions/89b738b5c79b77e44e4eb14b88cdad82fa5b947aa25287e104e33f0f384cf8a3) |
| **Node** | ergo-6.0.3 (testnet) |
| **Contract** | treeVersion 3, JIT cost ~60,911 |
| **Block** | Deploy: 250620, Spend: 250628 |

## Quick Start

### Prerequisites

- Node.js 18+
- Ergo testnet node running on port 9052 (`ergo-6.0.3.jar --testnet`)
- Funded testnet wallet

### Install

```bash
cd prover
npm install
```

### Run Tests (off-chain prover)

```bash
npx vitest run
```

### Deploy Verifier Box

```bash
npx tsx src/deploy-v6.ts
```

### Spend (verify membership proof on-chain)

```bash
npx tsx src/spend-testnet.ts
```

## Repository Structure

```
ergo-curve-trees/
├── contracts/
│   └── CurveTreeVerifier-v6.es   # ErgoScript contract (treeVersion 3)
├── prover/
│   ├── src/
│   │   ├── curve-tree.ts         # Tree construction & proof generation
│   │   ├── pedersen.ts           # Pedersen hash + Straus-Shamir bits
│   │   ├── secq256k1.ts          # secq256k1 field arithmetic
│   │   ├── generators.ts         # Nothing-up-my-sleeve generators
│   │   ├── deploy-v6.ts          # Testnet deployment script
│   │   └── spend-testnet.ts      # Spend TX (membership verification)
│   └── test/
│       ├── membership.test.ts    # End-to-end membership proof tests
│       ├── pedersen.test.ts      # Pedersen hash unit tests
│       └── secq256k1.test.ts     # Field arithmetic tests
├── whitepaper.md                 # Technical whitepaper
└── README.md
```

## Contract Layout

### Registers (Verifier Box)

| Register | Type | Content |
|----------|------|---------|
| R4 | `Coll[Byte]` | Root hash (32 bytes) |
| R5 | `GroupElement` | G₁ generator (secp256k1) |
| R6 | `GroupElement` | G₂ generator (secp256k1) |
| R7 | `Coll[Byte]` | E2 generators: g1x\|g1y\|g2x\|g2y (128 bytes) |
| R8 | `Coll[Byte]` | G₁₂ = G₁+G₂ precomputed (64 bytes) |

### Context Extensions (Spending TX)

| Var | Content | Size |
|-----|---------|------|
| 0 | Leaf scalar | 32 B |
| 1 | Sibling x-coordinates | 96 B |
| 2 | Path direction bits | 3 B |
| 3 | Straus-Shamir interleaved bits | 255 B |
| 4 | Z⁻¹ (prover-assisted inversion) | 32 B |

## How It Works

1. **Tree Construction** — Off-chain: leaves are hashed pairwise using alternating E1/E2 Pedersen hashes up to a root.

2. **Proof Generation** — Off-chain: for a given leaf, extract the sibling path, compute Straus-Shamir bits, and the projective Z⁻¹ inverse.

3. **On-Chain Verification** — The ErgoScript contract recomputes:
   - **L0**: E1 Pedersen hash of (leaf, sibling) via `GroupElement.expUnsigned`
   - **L1**: E2 Straus-Shamir projective fold (255 iterations of double-and-conditional-add)
   - **L2**: E1 Pedersen hash → compare result with stored root

4. **Three Predicates** — All must hold: `bitsValid ∧ inverseValid ∧ (rootX == expected)`

## Requirements

- **Ergo Node 6.0.3+** with treeVersion 3 support
- **EIP-0050** `UnsignedBigInt` opcodes (available in Ergo 6.0.3)

## References

- [Curve Trees: Practical and Transparent Zero-Knowledge Accumulators](https://eprint.iacr.org/2022/756)
- [Anonymous Usage Tokens from Curve Trees (AUTCT)](https://delvingbitcoin.org/t/anonymous-usage-tokens-from-curve-trees-or-autct/862)
- [EIP-0050: UnsignedBigInt Opcodes](https://github.com/ergoplatform/eips/pull/50)

## License

MIT
