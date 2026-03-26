/**
 * spend-testnet.ts — Spend the v6 CurveTreeVerifier box on Ergo testnet.
 *
 * Architecture:
 *   - v6 contract uses 16-byte chunking (b2U) to bypass two's complement trap
 *   - EIP-0050 atomic opcodes (multiplyMod, plusMod, subtractMod)
 *   - Projective Coordinates for the E2 Straus-Shamir fold (no division-by-zero)
 *   - Prover-Assisted Inversion: Z⁻¹ passed via Var(4), verified on-chain
 *
 * Flow:
 *   1. Fetch the verifier box from the blockchain (by box ID or create TXID)
 *   2. Rebuild the curve tree off-chain, generate proof for leaf[0]
 *   3. Compute Straus-Shamir bits + prover-assisted Z⁻¹
 *   4. Build spending TX with context extensions Var(0)–Var(4)
 *   5. Sign locally via Fleet SDK Prover (bypasses node signing bugs)
 *   6. Submit to testnet via POST /transactions
 */
import { CurveTree } from "./curve-tree";
import { packStrausShamirBytes, getProjectiveFold, bigintTo32Bytes } from "./pedersen";
import { G1_SECQ, G2_SECQ, G1_SECP, G2_SECP } from "./generators";
import { P2, fieldInv } from "./secq256k1";
import { Prover, ErgoHDKey } from "@fleet-sdk/wallet";
import * as http from "http";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── Configuration ─────────────────────────────────────────────────────
const NODE_HOST = "127.0.0.1";
const NODE_PORT = 9052;
const API_KEY = process.env.ERGO_API_KEY || "hello";
const FEE = 1_100_000; // 0.0011 ERG miner fee

// Testnet miner fee ErgoTree — version 0, no size bit needed
const MINER_FEE_TREE =
    "1005040004000e36100204a00b08cd0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798ea02d192a39a8cc7a701730073011001020402d19683030193a38cc7b2a57300000193c2b2a57301007473027303830108cdeeac93b1a57304";

// ── Helpers ────────────────────────────────────────────────────────────

/** Ensure ErgoTree has the size bit set (bit 3 = 0x08). Only for version > 0 trees. */
function ensureSizeBit(treeHex: string): string {
    const firstByte = parseInt(treeHex.slice(0, 2), 16);
    const version = firstByte & 0x07;
    // Version 0 trees don't need size bit
    if (version === 0) return treeHex;
    if (firstByte & 0x08) return treeHex; // already set
    const newFirst = (firstByte | 0x08).toString(16).padStart(2, "0");
    const body = treeHex.slice(2);
    const bodyBytes = body.length / 2;
    let vlq = "";
    let n = bodyBytes;
    while (n >= 128) {
        vlq += ((n & 0x7f) | 0x80).toString(16).padStart(2, "0");
        n >>= 7;
    }
    vlq += n.toString(16).padStart(2, "0");
    return newFirst + vlq + body;
}

function httpPost(urlPath: string, body: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
        const req = http.request(
            {
                hostname: NODE_HOST,
                port: NODE_PORT,
                path: urlPath,
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    api_key: API_KEY,
                    "Content-Length": Buffer.byteLength(body),
                },
            },
            (res) => {
                let data = "";
                res.on("data", (chunk: string) => (data += chunk));
                res.on("end", () => resolve({ status: res.statusCode || 0, body: data }));
            }
        );
        req.on("error", reject);
        req.write(body);
        req.end();
    });
}

function httpGet(urlPath: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
        http.get(
            {
                hostname: NODE_HOST,
                port: NODE_PORT,
                path: urlPath,
                headers: { api_key: API_KEY },
            },
            (res) => {
                let data = "";
                res.on("data", (chunk: string) => (data += chunk));
                res.on("end", () => resolve({ status: res.statusCode || 0, body: data }));
            }
        ).on("error", reject);
    });
}

function toHex(bytes: Uint8Array): string {
    return Array.from(bytes)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
}

/** Sigma-serialize a hex string as Coll[Byte] with VLQ length prefix. */
function serializeCollByte(hex: string): string {
    const bytes = hex.length / 2;
    if (bytes < 128) return "0e" + bytes.toString(16).padStart(2, "0") + hex;
    let vlq = "";
    let n = bytes;
    while (n >= 128) {
        vlq += ((n & 0x7f) | 0x80).toString(16).padStart(2, "0");
        n >>= 7;
    }
    vlq += n.toString(16).padStart(2, "0");
    return "0e" + vlq + hex;
}

// ── MAIN ──────────────────────────────────────────────────────────────
async function main() {
    console.log("=== Ergo Curve Trees — v6 Spend TX ===\n");

    // ── 1. Locate the verifier box ────────────────────────────────────
    console.log("--- Step 1: Find verifier box ---");

    // Priority: CLI arg > deploy_v6_result.json > deploy_v5_result.json
    let verifierBoxId = process.argv[2];
    let createTxId = "";

    if (!verifierBoxId) {
        // Try loading from deployment result files
        for (const fname of ["deploy_v6_result.json", "deploy_v5_result.json"]) {
            const fpath = path.join(__dirname, "..", fname);
            if (fs.existsSync(fpath)) {
                const deploy = JSON.parse(fs.readFileSync(fpath, "utf-8"));
                createTxId = deploy.createTxId || "";
                verifierBoxId = deploy.verifierBoxId || "";
                console.log(`  Loaded from ${fname}: createTxId=${createTxId.slice(0, 16)}...`);
                break;
            }
        }
    }

    if (!verifierBoxId && !createTxId) {
        console.log("❌ No verifier box ID. Pass as CLI arg or run deploy script first.");
        process.exit(1);
    }

    // If we have createTxId but not boxId, find it from the TX
    let verifierBox: any = null;

    if (verifierBoxId) {
        const resp = await httpGet(`/utxo/byId/${verifierBoxId}`);
        if (resp.status === 200) {
            verifierBox = JSON.parse(resp.body);
            console.log(`✅ Found verifier box: ${verifierBox.boxId.slice(0, 20)}...`);
        }
    }

    if (!verifierBox && createTxId) {
        const txResp = await httpGet(`/blockchain/transaction/byId/${createTxId}`);
        if (txResp.status === 200) {
            const tx = JSON.parse(txResp.body);
            verifierBox = tx.outputs[0];
            verifierBoxId = verifierBox.boxId;
            console.log(`✅ Found verifier box from TX: ${verifierBoxId.slice(0, 20)}...`);
        } else {
            // Try mempool
            const mpResp = await httpGet(`/transactions/unconfirmed/byTransactionId/${createTxId}`);
            if (mpResp.status === 200) {
                const tx = JSON.parse(mpResp.body);
                verifierBox = tx.outputs[0];
                verifierBoxId = verifierBox.boxId;
                console.log(`✅ Found verifier box in mempool: ${verifierBoxId.slice(0, 20)}...`);
            }
        }
    }

    if (!verifierBox) {
        console.log("❌ Cannot find verifier box on-chain. Is it confirmed?");
        process.exit(1);
    }

    console.log(`   Value: ${verifierBox.value / 1e9} ERG`);

    // ── 2. Rebuild tree & generate proof ───────────────────────────────
    console.log("\n--- Step 2: Build membership proof ---");
    const leaves = [100n, 200n, 300n, 400n, 500n, 600n, 700n, 800n];
    const tree = new CurveTree(3, leaves);
    tree.build();
    const root = tree.getRoot();
    const leafIndex = 0;
    const proof = tree.getMembershipProof(leafIndex);
    console.log(`✅ Tree root: 0x${root.toString(16).slice(0, 16)}...`);
    console.log(`   Proof verified: ${CurveTree.verifyProof(proof, root, 3) ? "✅" : "❌"}`);

    // ── 3. Compute Straus-Shamir bits ─────────────────────────────────
    console.log("\n--- Step 3: Compute Straus-Shamir bits ---");
    const x1 = tree.levels[1][Math.floor(leafIndex / 2)];
    const sib1 = proof.siblings[1];
    const left1 = proof.directions[1] ? x1 : sib1;
    const right1 = proof.directions[1] ? sib1 : x1;
    const bits_E2 = packStrausShamirBytes(left1, right1);
    console.log(`✅ Straus-Shamir: ${bits_E2.length} bytes (${bits_E2.length} fold iterations)`);

    // ── 4. Compute Z⁻¹ (Prover-Assisted Inversion) ───────────────────
    console.log("\n--- Step 4: Prover-Assisted Z⁻¹ ---");
    const projResult = getProjectiveFold(bits_E2);
    const zInv = fieldInv(projResult.z);
    const e2X = (projResult.x * zInv) % P2;
    console.log(`✅ Z_final:  0x${projResult.z.toString(16).slice(0, 16)}...`);
    console.log(`✅ Z⁻¹:     0x${zInv.toString(16).slice(0, 16)}...`);
    console.log(`✅ e2X:      0x${e2X.toString(16).slice(0, 16)}...`);

    // Verify: Z * Z⁻¹ ≡ 1 (mod p2)
    const invCheck = (projResult.z * zInv) % P2;
    if (invCheck !== 1n) {
        console.log("❌ FATAL: Z * Z⁻¹ ≠ 1 mod p2. Prover logic error!");
        process.exit(1);
    }
    console.log(`   Inverse check: (Z * Z⁻¹) mod p2 = 1 ✅`);

    // ── 5. Build context extensions ───────────────────────────────────
    console.log("\n--- Step 5: Build context extensions ---");
    const leafHex = toHex(bigintTo32Bytes(proof.leaf));
    const sibsHex = proof.siblings.map((s) => toHex(bigintTo32Bytes(s))).join("");
    const dirsHex = proof.directions.map((d) => (d ? "01" : "00")).join("");
    const bitsHex = toHex(bits_E2);
    const zInvHex = toHex(bigintTo32Bytes(zInv));

    const extensions: Record<string, string> = {
        "0": serializeCollByte(leafHex),   // Var(0): leaf scalar (32B)
        "1": serializeCollByte(sibsHex),   // Var(1): sibling scalars (96B)
        "2": serializeCollByte(dirsHex),   // Var(2): path directions (3B)
        "3": serializeCollByte(bitsHex),   // Var(3): Straus-Shamir bits (255B)
        "4": serializeCollByte(zInvHex),   // Var(4): Z⁻¹ for prover-assisted inversion (32B)
    };

    console.log(`  Var(0) leaf:  ${leafHex.length / 2}B`);
    console.log(`  Var(1) sibs:  ${sibsHex.length / 2}B`);
    console.log(`  Var(2) dirs:  ${dirsHex.length / 2}B → [${proof.directions.join(",")}]`);
    console.log(`  Var(3) bits:  ${bitsHex.length / 2}B`);
    console.log(`  Var(4) zInv:  ${zInvHex.length / 2}B`);

    // ── 6. Get wallet info & select fee input ─────────────────────────
    console.log("\n--- Step 6: Wallet & fee input ---");

    // Unlock wallet
    await httpPost("/wallet/unlock", JSON.stringify({ pass: process.env.ERGO_WALLET_PASS || "test" }));

    const statusResp = await httpGet("/wallet/status");
    const walletStatus = JSON.parse(statusResp.body);
    const walletAddr = walletStatus.changeAddress;
    if (!walletAddr) {
        console.log("❌ Wallet not accessible. Check password or wallet init.");
        process.exit(1);
    }
    console.log(`  Wallet: ${walletAddr.slice(0, 30)}...`);

    // Find a wallet box with enough ERG for the fee
    const utxoResp = await httpGet("/wallet/boxes/unspent?minConfirmations=0&minInclusionHeight=0");
    const utxos = JSON.parse(utxoResp.body) as any[];
    const walletBox = utxos.find((u: any) => u.box?.value >= FEE + 1_000_000);
    if (!walletBox) {
        console.log("❌ No wallet UTXO with enough ERG for fee");
        process.exit(1);
    }
    console.log(`  Fee box: ${walletBox.box.boxId.slice(0, 16)}... (${walletBox.box.value / 1e9} ERG)`);

    const walletErgoTree = walletBox.box.ergoTree;
    const currentHeight = JSON.parse((await httpGet("/info")).body).fullHeight;
    console.log(`  Height: ${currentHeight}`);

    // ── 7. Build unsigned transaction ─────────────────────────────────
    console.log("\n--- Step 7: Build spend TX ---");
    const changeValue = verifierBox.value + walletBox.box.value - FEE;

    // Enrich inputs with full UTXO data (Fleet SDK Prover needs ergoTree, value, etc.)
    const verifierFull = JSON.parse((await httpGet(`/utxo/byId/${verifierBox.boxId}`)).body);
    const walletFull = JSON.parse((await httpGet(`/utxo/byId/${walletBox.box.boxId}`)).body);

    const enrichedTx = {
        inputs: [
            { ...verifierFull, extension: extensions },
            { ...walletFull, extension: {} },
        ],
        dataInputs: [],
        outputs: [
            {
                value: changeValue.toString(),
                ergoTree: ensureSizeBit(walletErgoTree),
                creationHeight: currentHeight,
                assets: [] as any[],
                additionalRegisters: {},
            },
            {
                value: FEE.toString(),
                ergoTree: MINER_FEE_TREE,
                creationHeight: currentHeight,
                assets: [] as any[],
                additionalRegisters: {},
            },
        ],
    };

    console.log(`  Inputs:  verifier (${verifierBox.value / 1e9} ERG) + wallet (${walletBox.box.value / 1e9} ERG)`);
    console.log(`  Outputs: change (${changeValue / 1e9} ERG) + fee (${FEE / 1e9} ERG)`);

    // ── 8. Sign via Fleet SDK Prover ──────────────────────────────────
    console.log("\n--- Step 8: Fleet SDK Sign & Submit ---");

    // Extract private key from node wallet
    const keyResp = await httpPost("/wallet/getPrivateKey", JSON.stringify({ address: walletAddr }));
    if (keyResp.status !== 200) {
        console.log("❌ Cannot get private key:", keyResp.body.slice(0, 200));
        process.exit(1);
    }
    const privKeyHex = JSON.parse(keyResp.body).replace(/"/g, "");
    const hdKey = new ErgoHDKey({ privateKey: Buffer.from(privKeyHex, "hex") });
    console.log(`  Signing key loaded ✅`);

    try {
        const prover = new Prover();
        const signedTx = prover.signTransaction(enrichedTx, [hdKey]);
        const txId = (signedTx as any).id;
        console.log(`✅ TX signed! ID: ${txId}`);

        // Submit to network
        const submitResp = await httpPost("/transactions", JSON.stringify(signedTx));
        if (submitResp.status === 200) {
            const submittedId = JSON.parse(submitResp.body);
            console.log(`\n🎉 SPEND TX SUBMITTED SUCCESSFULLY!`);
            console.log(`   TXID:     ${submittedId}`);
            console.log(`   Explorer: https://testnet.ergoplatform.com/en/transactions/${submittedId}`);
            console.log(`   Create:   https://testnet.ergoplatform.com/en/transactions/${createTxId}`);

            // Save result
            const result = {
                spendTxId: submittedId,
                createTxId,
                verifierBoxId,
                leafIndex,
                leaf: proof.leaf.toString(),
                e2X: e2X.toString(),
                zInv: zInv.toString(),
                timestamp: new Date().toISOString(),
            };
            const outPath = path.join(__dirname, "..", "spend_result.json");
            fs.writeFileSync(outPath, JSON.stringify(result, null, 2));
            console.log(`   Result saved to spend_result.json`);
        } else {
            console.log("❌ TX submission rejected:");
            console.log(submitResp.body.slice(0, 800));

            // Save debug info
            const debugPath = path.join(__dirname, "..", "spend_debug.json");
            fs.writeFileSync(
                debugPath,
                JSON.stringify({ enrichedTx, submitResponse: submitResp.body }, null, 2)
            );
            console.log("   Debug info saved to spend_debug.json");
        }
    } catch (signErr: any) {
        console.log("❌ Fleet SDK signing failed:", signErr.message || signErr);

        const debugPath = path.join(__dirname, "..", "spend_debug.json");
        fs.writeFileSync(
            debugPath,
            JSON.stringify({
                enrichedTx,
                error: signErr.message || String(signErr),
                stack: signErr.stack,
            }, null, 2)
        );
        console.log("   Debug info saved to spend_debug.json");
    }
}

main().catch((err) => {
    console.error("Fatal error:", err);
    process.exit(1);
});
