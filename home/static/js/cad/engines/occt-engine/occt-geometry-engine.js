/*
 * SAFAR EDGE — OCCT geometry engine adapter
 *
 * First Boolean milestone:
 * - Exact OCCT B-Rep construction for SAFAR EDGE box and vertical-cylinder
 *   engineering definitions.
 * - Fuse, Cut and Common operations using the OCCT WASM kernel.
 * - Tessellation of OCCT results into Three.js meshes.
 *
 * Deliberate guardrails:
 * - Existing source CAD objects are never changed or deleted.
 * - Only unrotated, unit-scale box/cylinder objects are accepted in this phase.
 * - Unsupported geometry is rejected instead of silently approximated.
 */
(function (global) {
    "use strict";

    const manager = global.SafarEdgeGeometry;
    const THREE = global.THREE;
    const threeEngine = global.SafarEdgeThreeGeometryEngine;
    const shapeHandles = new WeakMap();

    if (!manager || !THREE) {
        console.error("SAFAR EDGE OCCT engine: geometry manager or THREE is unavailable.");
        return;
    }

    function getKernel() {
        if (!global.SafarEdgeOCCTReady) {
            throw new Error(
                "OCCT is not configured. Run npm install and npm run build:occt, then reload the CAD workspace."
            );
        }
        return global.SafarEdgeOCCTReady;
    }

    function finitePositive(value, name) {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0) {
            throw new TypeError(name + " must be a positive finite number.");
        }
        return n;
    }

    function getWorldTransform(object) {
        if (!object || !object.isObject3D) {
            throw new TypeError("A valid Three.js CAD object is required.");
        }

        object.updateMatrixWorld(true);
        const position = new THREE.Vector3();
        const quaternion = new THREE.Quaternion();
        const scale = new THREE.Vector3();
        object.matrixWorld.decompose(position, quaternion, scale);

        const rotationMagnitude = Math.min(
            Math.hypot(quaternion.x, quaternion.y, quaternion.z),
            Math.hypot(-quaternion.x, -quaternion.y, -quaternion.z)
        );

        if (rotationMagnitude > 1e-7) {
            throw new Error(
                "This Boolean milestone supports unrotated solids only. Rotated operands will be enabled after transform mapping is implemented."
            );
        }

        if (
            Math.abs(scale.x - 1) > 1e-7 ||
            Math.abs(scale.y - 1) > 1e-7 ||
            Math.abs(scale.z - 1) > 1e-7
        ) {
            throw new Error(
                "This Boolean milestone supports unit-scale solids only. Apply dimensions to the engineering definition instead of scaling the mesh."
            );
        }

        return { position: position };
    }

    function releaseIfSupported(kernel, shape) {
        if (shape !== undefined && shape !== null &&
            typeof kernel.release === "function") {
            try { kernel.release(shape); } catch (_) { /* keep primary result */ }
        }
    }

    async function objectToShape(object, kernel) {
        const existing = shapeHandles.get(object);
        if (existing !== undefined) return existing;

        const definition = manager.getDefinition(object);
        if (!definition) {
            throw new Error(
                "Boolean operand has no SAFAR EDGE engineering geometry definition."
            );
        }

        const p = definition.parameters || {};
        const world = getWorldTransform(object);
        const pos = world.position;
        let baseShape;
        let tx, ty, tz;

        if (definition.type === "box") {
            const width = finitePositive(p.width, "Box width");
            const depth = finitePositive(p.depth, "Box depth");
            const height = finitePositive(p.height, "Box height");

            // Coordinate bridge: OCCT (x,y,z) -> Three.js (x,z,y).
            // This preserves Three.js BoxGeometry's width/depth/height axes.
            baseShape = kernel.makeBox(width, height, depth);
            tx = pos.x - width / 2;
            ty = pos.z - height / 2;
            tz = pos.y - depth / 2;
        } else if (definition.type === "cylinder") {
            const radiusTop = finitePositive(
                p.radiusTop !== undefined ? p.radiusTop : p.radius,
                "Cylinder top radius"
            );
            const radiusBottom = finitePositive(
                p.radiusBottom !== undefined ? p.radiusBottom : p.radius,
                "Cylinder bottom radius"
            );
            const height = finitePositive(p.height, "Cylinder height");

            if (Math.abs(radiusTop - radiusBottom) > 1e-8) {
                throw new Error(
                    "Tapered cylinders are not supported by this Boolean milestone."
                );
            }

            // OCCT cylinder axis is Z. The coordinate bridge maps OCCT Z to
            // Three.js Y, matching THREE.CylinderGeometry.
            baseShape = kernel.makeCylinder(radiusTop, height);
            tx = pos.x;
            ty = pos.z;
            tz = pos.y - height / 2;
        } else {
            throw new Error(
                "OCCT Boolean conversion currently supports box and cylinder definitions. Received: " +
                definition.type
            );
        }

        const placedShape = kernel.translate(baseShape, tx, ty, tz);
        if (placedShape !== baseShape) releaseIfSupported(kernel, baseShape);

        shapeHandles.set(object, placedShape);
        return placedShape;
    }

    function getSolidCount(kernel, shape) {
        if (kernel.isSolid(shape)) return 1;

        const solids = kernel.getSubShapes(shape, "solid");
        if (Array.isArray(solids)) return solids.length;
        if (solids && Number.isFinite(solids.size)) return solids.size;
        if (solids && typeof solids.length === "number") return solids.length;
        if (solids && typeof solids[Symbol.iterator] === "function") {
            return Array.from(solids).length;
        }
        return 0;
    }

    function createThreeMesh(kernel, shape, sourceA, operation, volume, solidCount) {
        const tess = kernel.tessellate(shape, 0.1, 0.5);
        if (!tess || !tess.positions || !tess.indices) {
            throw new Error("OCCT tessellation returned no triangle mesh.");
        }

        const positions = new Float32Array(tess.positions.length);
        for (let i = 0; i < tess.positions.length; i += 3) {
            // OCCT (x,y,z) -> Three.js (x,z,y).
            positions[i] = tess.positions[i];
            positions[i + 1] = tess.positions[i + 2];
            positions[i + 2] = tess.positions[i + 1];
        }

        // The coordinate bridge swaps two axes (reflection); reverse each
        // triangle's winding to preserve outward-facing surface orientation.
        const sourceIndices = Array.from(tess.indices);
        const indices = [];
        for (let i = 0; i + 2 < sourceIndices.length; i += 3) {
            indices.push(sourceIndices[i], sourceIndices[i + 2], sourceIndices[i + 1]);
        }

        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        geometry.setIndex(indices);
        geometry.computeVertexNormals();
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();

        let material = new THREE.MeshStandardMaterial({
            color: 0x8aa7bd,
            metalness: 0.18,
            roughness: 0.52
        });

        if (sourceA && sourceA.material && !Array.isArray(sourceA.material)) {
            material = sourceA.material.clone();
        }

        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = "OCCT " + operation.charAt(0).toUpperCase() + operation.slice(1) + " Result";
        mesh.userData = {
            type: "solid",
            closed: true,
            is3D: true,
            layer: sourceA && sourceA.userData ? sourceA.userData.layer : "0",
            colorMode: "ByLayer",
            geometryEngine: "occt-wasm",
            booleanOperation: operation,
            occtVolume: volume,
            occtSolidCount: solidCount
        };

        const sourceDefinition = manager.getDefinition(sourceA) || {};
        const definition = manager.createDefinition({
            type: "custom",
            representation: "brep",
            name: mesh.name,
            engine: "occt-wasm",
            operation: "boolean-" + operation,
            category: sourceDefinition.engineering
                ? sourceDefinition.engineering.category
                : "boolean-result",
            parameters: {
                booleanOperation: operation,
                volume: volume,
                solidCount: solidCount,
                unit: "mm"
            },
            engineering: sourceDefinition.engineering || {}
        });
        manager.attach(mesh, definition);
        shapeHandles.set(mesh, shape);

        return mesh;
    }

    async function runBoolean(operation, objectA, objectB, options) {
        options = options || {};
        const kernel = await getKernel();

        const shapeA = await objectToShape(objectA, kernel);
        const shapeB = await objectToShape(objectB, kernel);

        let resultShape;
        if (operation === "fuse") resultShape = kernel.fuse(shapeA, shapeB);
        else if (operation === "cut") resultShape = kernel.cut(shapeA, shapeB);
        else if (operation === "common") resultShape = kernel.common(shapeA, shapeB);
        else throw new Error("Unsupported OCCT Boolean operation: " + operation);

        const solidCount = getSolidCount(kernel, resultShape);
        if (solidCount < 1) {
            throw new Error(
                "OCCT " + operation + " produced no solid. Check whether the operands intersect and form a valid solid."
            );
        }

        const volume = Number(kernel.getVolume(resultShape));
        if (!Number.isFinite(volume) || volume <= 0) {
            throw new Error("OCCT Boolean result has an invalid or zero volume.");
        }

        const mesh = createThreeMesh(
            kernel, resultShape, objectA, operation, volume, solidCount
        );

        if (options.addToDrawing === true) {
            if (!threeEngine || typeof threeEngine.addToDrawing !== "function") {
                throw new Error("Three.js CAD drawing integration is unavailable.");
            }
            threeEngine.addToDrawing(mesh, {
                record: options.record !== false,
                select: options.select === true
            });
        }

        return {
            ok: true,
            operation: operation,
            mesh: mesh,
            shape: resultShape,
            volume: volume,
            solidCount: solidCount,
            valid: true,
            note: "Exact OCCT B-Rep Boolean result; source operands were not modified."
        };
    }

    async function validateSolid(objectOrShape) {
        const kernel = await getKernel();
        const shape = objectOrShape && objectOrShape.isObject3D
            ? await objectToShape(objectOrShape, kernel)
            : objectOrShape;

        const solidCount = getSolidCount(kernel, shape);
        let volume = null;
        try { volume = Number(kernel.getVolume(shape)); } catch (_) { volume = null; }

        return {
            valid: solidCount > 0 && Number.isFinite(volume) && volume > 0,
            solidCount: solidCount,
            volume: Number.isFinite(volume) ? volume : null,
            isSingleSolid: !!kernel.isSolid(shape),
            kernel: "OCCT"
        };
    }

    const engine = Object.freeze({
        name: "occt-wasm",
        version: "1.0.0-day8",
        ready: async function () {
            await getKernel();
            return global.SafarEdgeOCCTStatus;
        },
        getStatus: function () {
            return global.SafarEdgeOCCTStatus || {
                initialized: false,
                loading: !!global.SafarEdgeOCCTReady
            };
        },
        fuse: function (a, b, options) {
            return runBoolean("fuse", a, b, options);
        },
        cut: function (a, b, options) {
            return runBoolean("cut", a, b, options);
        },
        common: function (a, b, options) {
            return runBoolean("common", a, b, options);
        },
        validateSolid: validateSolid,
        releaseObject: async function (object) {
            const kernel = await getKernel();
            const shape = shapeHandles.get(object);
            if (shape === undefined) return false;
            releaseIfSupported(kernel, shape);
            shapeHandles.delete(object);
            return true;
        }
    });

    manager.registerEngine("occt", engine);
    global.SafarEdgeOCCTGeometry = engine;
})(window);
