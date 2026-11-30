# SAFAR EDGE Day 8 — OCCT Boolean Foundation

## What this patch adds

- `occt-wasm` (Open CASCADE Technology 8 WebAssembly) integration.
- A dedicated `occt` geometry engine registered with `SafarEdgeGeometry`.
- Exact OCCT B-Rep `fuse`, `cut`, and `common` operations.
- OCCT tessellation into Three.js BufferGeometry.
- Solid count and volume checks after each operation.
- Source CAD operands are preserved; the result is returned as a new mesh.
- Optional `addToDrawing: true` inserts the result through the existing Three.js CAD entity path.

## Supported operand definitions in this first Boolean milestone

- SAFAR EDGE box definitions.
- Constant-radius, vertical cylinder definitions.
- Unrotated operands with unit scale.

Rotated/scaled operands, tapered cylinders, extrusions, arbitrary imported meshes, and automatic replacement/deletion of source operands are deliberately rejected or deferred. They must not be approximated silently.

The adapter uses a coordinate bridge because Three.js CylinderGeometry is vertical on Y while the OCCT cylinder primitive is vertical on Z. Box dimensions and translations are mapped consistently.

## Install the build dependency

From the Django project root (the folder containing `manage.py`):

```powershell
npm install
npm run build:occt
```

This copies the package's published browser runtime unchanged into:

```text
home/static/js/cad/engines/occt-engine/dist/occt-wasm/
    index.js
    occt-wasm.js
    occt-wasm.wasm
    ...other package ESM dependencies
```

The workspace loads `occt-entry.js` directly as a browser ES module. No esbuild bundle is produced or required.

If the copy script reports a missing package file, share the complete PowerShell output. Do not rename the WASM asset.

Then restart Django and hard-refresh the CAD workspace.

## Verify initialization

```javascript
await SafarEdgeOCCTGeometry.ready();
SafarEdgeOCCTGeometry.getStatus();
```

Expected: `initialized: true`.

## Test overlapping boxes (all dimensions in drawing units / mm)

```javascript
const three = SafarEdgeGeometry.getEngine("three");
const occt = SafarEdgeGeometry.getEngine("occt");

const a = three.createBox({
    width: 100, depth: 100, height: 100,
    position: { x: 0, y: 0, z: 0 },
    name: "OCCT Test Box A"
});

const b = three.createBox({
    width: 100, depth: 100, height: 100,
    position: { x: 50, y: 0, z: 0 },
    name: "OCCT Test Box B"
});

const fused = await occt.fuse(a, b);
console.log(fused);
// Expected volume: 1,500,000 mm³

const cut = await occt.cut(a, b);
console.log(cut);
// Expected volume: 500,000 mm³

const common = await occt.common(a, b);
console.log(common);
// Expected volume: 500,000 mm³
```

The result mesh is returned but not inserted into the drawing by default. To add it:

```javascript
const placed = await occt.fuse(a, b, { addToDrawing: true, select: true });
```

The source operands remain untouched. Remove them manually only after confirming the result and your existing undo workflow.

## Test cylinder cutting through a box

```javascript
const base = three.createBox({
    width: 200, depth: 200, height: 100,
    name: "OCCT Cylinder Test Base"
});

const cutter = three.createCylinder({
    radius: 30, height: 150,
    name: "OCCT Cylinder Test Cutter"
});

const drilled = await occt.cut(base, cutter);
console.log({
    volume: drilled.volume,
    solidCount: drilled.solidCount,
    valid: drilled.valid
});
```

This test assumes both objects have zero rotation and unit scale. Position the cutter before running the operation if desired.

## Important test status

The JavaScript source is syntax-checked separately. The actual WASM package build and browser Boolean tests must be run in the user's project after `npm install`; they cannot be truthfully marked complete before those steps pass.
