/*
 * SAFAR EDGE — browser entry point for occt-wasm.
 *
 * The npm package's published ESM files are copied unchanged by
 * scripts/build-occt.mjs. No esbuild bundling is required.
 */
import { OcctKernel } from "./dist/occt-wasm/index.js";

(function (global) {
    "use strict";

    if (global.SafarEdgeOCCTReady) return;

    const wasmUrl = global.SAFAR_EDGE_OCCT_WASM_URL;
    if (!wasmUrl) {
        const error = new Error("SAFAR_EDGE_OCCT_WASM_URL is not configured.");
        global.SafarEdgeOCCTStatus = { initialized: false, error: error.message };
        console.error("SAFAR EDGE OCCT initialization failed:", error);
        global.SafarEdgeOCCTReady = Promise.reject(error);
        return;
    }

    const ready = OcctKernel.init({ wasm: wasmUrl }).then(function (kernel) {
        global.SafarEdgeOCCTKernel = kernel;
        global.SafarEdgeOCCTStatus = {
            initialized: true,
            kernel: "Open CASCADE Technology",
            runtime: "occt-wasm",
            packageVersion: "5.18.6"
        };
        console.info("SAFAR EDGE OCCT kernel initialized.");
        return kernel;
    }).catch(function (error) {
        global.SafarEdgeOCCTStatus = {
            initialized: false,
            error: error && error.message ? error.message : String(error)
        };
        console.error("SAFAR EDGE OCCT initialization failed:", error);
        throw error;
    });

    global.SafarEdgeOCCTReady = ready;
})(window);
