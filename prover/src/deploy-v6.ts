/**
 * deploy-v6.ts — Deploy the v6 CurveTreeVerifier (16-byte chunking fix)
 * 
 * Register layout identical to v5:
 *   R4: root hash (32 bytes)
 *   R5: G1_E1 (GroupElement)
 *   R6: G2_E1 (GroupElement)
 *   R7: E2 generators g1x|g1y|g2x|g2y (128 bytes)
 *   R8: G12 precomputed g12x|g12y (64 bytes)
 */
import { G1_SECP, G2_SECP, G1_SECQ, G2_SECQ } from "./generators";
import { CurveTree } from "./curve-tree";
import { pointAdd } from "./secq256k1";
import * as http from "http";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const API_KEY = "hello";

function httpReq(method: string, urlPath: string, body?: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
        const opts: http.RequestOptions = {
            hostname: "127.0.0.1", port: 9052, path: urlPath, method,
            headers: { "Content-Type": "application/json", "api_key": API_KEY }
        };
        if (body) (opts.headers as any)["Content-Length"] = Buffer.byteLength(body);
        const req = http.request(opts, res => {
            let d = "";
            res.on("data", c => d += c);
            res.on("end", () => resolve({ status: res.statusCode!, body: d }));
        });
        req.on("error", reject);
        if (body) req.write(body);
        req.end();
    });
}

function bigintTo32Hex(n: bigint): string {
    return n.toString(16).padStart(64, "0");
}

function pointToCompressed(x: bigint, y: bigint): string {
    const prefix = y % 2n === 0n ? "02" : "03";
    return prefix + bigintTo32Hex(x);
}

(async () => {
    console.log("=== Deploy CurveTreeVerifier v6 (16-byte chunking) ===\n");

    // Step 1: Compile
    console.log("--- Step 1: Compile ---");
    const contractPath = path.resolve(__dirname, "..", "..", "contracts", "CurveTreeVerifier-v6.es");
    const src = fs.readFileSync(contractPath, "utf-8");
    console.log(`  Source: ${src.length} chars from ${contractPath}`);
    
    const compileResp = await httpReq("POST", "/script/p2sAddress", JSON.stringify({ source: src, treeVersion: 3 }));
    if (compileResp.status !== 200) {
        console.log("❌ Compilation failed:", JSON.parse(compileResp.body).detail?.slice(0, 500));
        return;
    }
    const p2sAddress = JSON.parse(compileResp.body).address;
    console.log("✅ Compiled! P2S:", p2sAddress.slice(0, 50) + "...");

    // Step 2: Build tree + root
    console.log("\n--- Step 2: Build tree ---");
    const leaves = [100n, 200n, 300n, 400n, 500n, 600n, 700n, 800n];
    const tree = new CurveTree(3, leaves);
    tree.build();
    const root = tree.getRoot();
    const rootHex = bigintTo32Hex(root);
    console.log("  Root:", rootHex.slice(0, 20) + "...");
    console.log("  Leaves:", leaves.length);

    // Step 3: Build register hex values
    console.log("\n--- Step 3: Build registers ---");
    const r4 = "0e20" + rootHex;
    const r5 = "07" + pointToCompressed(G1_SECP.x, G1_SECP.y);
    const r6 = "07" + pointToCompressed(G2_SECP.x, G2_SECP.y);
    const e2GenHex = bigintTo32Hex(G1_SECQ![0]) + bigintTo32Hex(G1_SECQ![1]) 
                   + bigintTo32Hex(G2_SECQ![0]) + bigintTo32Hex(G2_SECQ![1]);
    const r7 = "0e8001" + e2GenHex;  // VLQ: 128 = 0x80 0x01
    const g12 = pointAdd(G1_SECQ!, G2_SECQ!);
    const g12Hex = bigintTo32Hex(g12![0]) + bigintTo32Hex(g12![1]);
    const r8 = "0e40" + g12Hex;

    console.log("  R4 root:", r4.slice(0, 30) + "...");
    console.log("  R5 G1_E1:", r5.slice(0, 20) + "...");
    console.log("  R6 G2_E1:", r6.slice(0, 20) + "...");
    console.log("  R7 e2gens:", r7.slice(0, 30) + "...", `(${e2GenHex.length/2} bytes)`);
    console.log("  R8 g12:", r8.slice(0, 30) + "...", `(${g12Hex.length/2} bytes)`);

    // Step 4: Unlock wallet & deploy
    console.log("\n--- Step 4: Deploy ---");
    await httpReq("POST", "/wallet/unlock", JSON.stringify({ pass: process.env.ERGO_WALLET_PASS || "test" }));

    const txPayload = {
        requests: [{
            address: p2sAddress,
            value: 1000000,
            assets: [],
            registers: { R4: r4, R5: r5, R6: r6, R7: r7, R8: r8 }
        }],
        fee: 1100000,
        inputsRaw: [],
        dataInputsRaw: []
    };

    const sendResp = await httpReq("POST", "/wallet/transaction/send", JSON.stringify(txPayload));
    if (sendResp.status === 200) {
        const txId = JSON.parse(sendResp.body);
        console.log("\n🎉 V6 VERIFIER BOX DEPLOYED!");
        console.log("  TXID:", txId);

        await new Promise(r => setTimeout(r, 1000));
        const txResp = await httpReq("GET", "/transactions/unconfirmed/byTransactionId/" + txId);
        let boxId = "";
        if (txResp.status === 200) {
            const tx = JSON.parse(txResp.body);
            boxId = tx.outputs?.[0]?.boxId || "";
            console.log("  BoxId:", boxId);
        }

        const result = {
            createTxId: txId,
            verifierBoxId: boxId,
            p2sAddress,
            version: "v6-16byte-chunking-mainnet-ready",
            timestamp: new Date().toISOString()
        };
        const outPath = path.join(__dirname, "..", "deploy_v6_result.json");
        fs.writeFileSync(outPath, JSON.stringify(result, null, 2));
        console.log("  Saved to deploy_v6_result.json");
    } else {
        console.log("❌ Deployment failed:", sendResp.body.slice(0, 500));
    }
})();
