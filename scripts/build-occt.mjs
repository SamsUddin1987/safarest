import { cp, mkdir, access } from "node:fs/promises";
import { resolve } from "node:path";

const packageDist = resolve("node_modules/occt-wasm/dist");
const targetDist = resolve(
    "home/static/js/cad/engines/occt-engine/dist/occt-wasm"
);

await access(resolve(packageDist, "index.js"));
await access(resolve(packageDist, "occt-wasm.js"));
await access(resolve(packageDist, "occt-wasm.wasm"));

await mkdir(targetDist, { recursive: true });
await cp(packageDist, targetDist, { recursive: true, force: true });

console.log("Copied occt-wasm browser runtime to:");
console.log(targetDist);
console.log("The package ESM files and matching WebAssembly binary are kept together.");
