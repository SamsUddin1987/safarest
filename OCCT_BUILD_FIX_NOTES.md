# OCCT build correction

The previous esbuild approach failed because the package wrapper contains a dynamic
`node:module` import used for Node.js environment detection. esbuild attempted to
resolve it during browser bundling.

This correction removes esbuild from the OCCT path:
- copies the complete `occt-wasm/dist` folder unchanged;
- imports the published `index.js` as a browser ES module;
- passes the explicit static URL of `occt-wasm.wasm` to `OcctKernel.init()`.

Run from the Django project root:

```powershell
npm run build:occt
```

Verify:

```powershell
Get-ChildItem .\home\static\js\cad\engines\occt-engine\dist\occt-wasm\
```

Expected key files:
- `index.js`
- `occt-wasm.js`
- `occt-wasm.wasm`

Then restart Django and hard refresh. Test:
```javascript
await SafarEdgeOCCTGeometry.ready();
SafarEdgeOCCTGeometry.getStatus();
```

This patch fixes package delivery and browser initialization wiring. It does NOT yet
prove the Boolean adapter's method signatures or geometry conversion. Those must be
tested against the installed package before calling Boolean operations complete.
