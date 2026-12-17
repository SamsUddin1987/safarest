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
        let pos = null;
        let baseShape;
        let tx, ty, tz;

        if (definition.type === "box") {
            pos = getWorldTransform(object).position;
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
            pos = getWorldTransform(object).position;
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
            // Faceted B-Rep fallback for ordinary EXTRUDE meshes and other
            // closed CAD meshes. Convert world-space triangles to OCCT faces,
            // then sew them into a solid. This preserves the actual mesh shape
            // instead of approximating it with its bounding box.
            const geometry = object.geometry;
            const position = geometry && geometry.getAttribute && geometry.getAttribute("position");
            if (!position || position.count < 4) {
                throw new Error("Selected solid has no usable triangle geometry.");
            }
            const index = geometry.index;
            const triangleCount = index ? Math.floor(index.count / 3) : Math.floor(position.count / 3);
            if (!triangleCount || triangleCount > 20000) {
                throw new Error("Mesh Boolean conversion requires 1–20,000 triangles; this solid has " + triangleCount + ".");
            }
            const faces = [];
            const point = new THREE.Vector3();
            const toOcct = (vertexIndex) => {
                point.fromBufferAttribute(position, vertexIndex).applyMatrix4(object.matrixWorld);
                // Three (x,y,z) -> OCCT (x,z,y); swap reverses handedness.
                return { x: point.x, y: point.z, z: point.y };
            };
            let faceted;
            try {
                for (let i = 0; i < triangleCount; i++) {
                    const ia = index ? index.getX(i * 3) : i * 3;
                    const ib = index ? index.getX(i * 3 + 1) : i * 3 + 1;
                    const ic = index ? index.getX(i * 3 + 2) : i * 3 + 2;
                    const a = toOcct(ia), b = toOcct(ib), c = toOcct(ic);
                    // Reverse winding for the coordinate-system reflection.
                    faces.push(kernel.buildTriFace(a, c, b));
                }
                faceted = kernel.buildSolidFromFaces(faces, 1e-5);
                if (!kernel.isSolid(faceted)) {
                    throw new Error("The selected mesh could not be sewn into a closed OCCT solid. Check for holes or non-manifold edges.");
                }
            } finally {
                faces.forEach(face => releaseIfSupported(kernel, face));
            }
            shapeHandles.set(object, faceted);
            return faceted;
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

    async function cutout(object, options) {
        options = options || {};
        const kernel = await getKernel();
        if (!object || !object.isObject3D || !object.geometry) {
            throw new TypeError("CUTOUT requires one selected 3D solid.");
        }

        const requestedProfile = String(options.profileType || "RECTANGLE").toUpperCase();
        const width = finitePositive(requestedProfile === "ARC" ? options.slotWidth : options.width, "Opening width");
        const height = finitePositive(requestedProfile === "ARC" ? options.slotWidth : options.height, "Opening height");
        const mode = String(options.mode || "DEPTH").toUpperCase();
        const through = mode === "THROUGH" || mode === "THROUGH_ALL";
        const depth = through ? null : finitePositive(options.depth, "Recess depth");

        object.updateMatrixWorld(true);
        const bounds = new THREE.Box3().setFromObject(object);
        if (bounds.isEmpty()) throw new Error("Cannot determine selected solid bounds.");
        const size = new THREE.Vector3();
        bounds.getSize(size);
        const objectCenter = new THREE.Vector3();
        bounds.getCenter(objectCenter);

        // A picked face point and normal determine both the opening position
        // and the side from which a blind recess starts.
        let facePoint = options.facePoint
            ? new THREE.Vector3(Number(options.facePoint.x), Number(options.facePoint.y), Number(options.facePoint.z))
            : objectCenter.clone();
        let faceNormal = options.faceNormal
            ? new THREE.Vector3(Number(options.faceNormal.x), Number(options.faceNormal.y), Number(options.faceNormal.z))
            : null;

        if (![facePoint.x, facePoint.y, facePoint.z].every(Number.isFinite)) {
            throw new TypeError("CUTOUT picked point is invalid.");
        }

        let axis = String(options.axis || "").toUpperCase();
        if (faceNormal) {
            if (![faceNormal.x, faceNormal.y, faceNormal.z].every(Number.isFinite) || faceNormal.lengthSq() < 1e-12) {
                throw new TypeError("CUTOUT picked face normal is invalid.");
            }
            faceNormal.normalize();
            const components = [
                { axis: "X", value: Math.abs(faceNormal.x) },
                { axis: "Y", value: Math.abs(faceNormal.y) },
                { axis: "Z", value: Math.abs(faceNormal.z) }
            ].sort((a, b) => b.value - a.value);
            if (components[0].value < 0.985) {
                throw new Error("This CUTOUT increment supports faces aligned with X, Y or Z. Select a face parallel to a standard plane.");
            }
            const pickedAxis = components[0].axis;
            if (axis && axis !== pickedAxis) {
                throw new Error("Selected face is normal to " + pickedAxis + ", but axis " + axis + " was requested.");
            }
            axis = pickedAxis;
        }
        if (!["X", "Y", "Z"].includes(axis)) {
            throw new Error("CUTOUT could not determine the face direction. Pick a face or specify X, Y or Z.");
        }

        // Determine inward direction. A picked face normal points outward.
        // For THROUGH ALL, measure the *first exit distance along this ray*
        // instead of using the full object's global bounding-box thickness.
        // This prevents a single combined room mesh from cutting other walls
        // farther along the same global axis.
        let sign = 1;
        if (faceNormal) {
            const component = axis === "X" ? faceNormal.x : axis === "Y" ? faceNormal.y : faceNormal.z;
            sign = component >= 0 ? -1 : 1;
        } else {
            sign = axis === "Z" ? -1 : 1;
            if (axis === "X") facePoint.x = bounds.min.x;
            if (axis === "Y") facePoint.y = bounds.min.y;
            if (axis === "Z") facePoint.z = bounds.max.z;
        }

        const inward = new THREE.Vector3(
            axis === "X" ? sign : 0,
            axis === "Y" ? sign : 0,
            axis === "Z" ? sign : 0
        ).normalize();

        const maxRay = Math.max(size.x, size.y, size.z) * 2 + 10;
        const epsilon = Math.max(0.05, Math.min(1, maxRay * 1e-5));
        let localThickness = null;

        if (faceNormal && through) {
            const rayOrigin = facePoint.clone().addScaledVector(inward, epsilon);
            const raycaster = new THREE.Raycaster(rayOrigin, inward, 0, maxRay);
            const hits = raycaster.intersectObject(object, true);
            const exitHit = hits.find(hit => hit.distance > epsilon * 0.25);
            if (!exitHit) {
                throw new Error("CUTOUT could not find the opposite face along the picked face normal. Check that the target is a closed solid.");
            }
            localThickness = exitHit.distance + epsilon * 2;
        } else if (faceNormal) {
            const rayOrigin = facePoint.clone().addScaledVector(inward, epsilon);
            const raycaster = new THREE.Raycaster(rayOrigin, inward, 0, maxRay);
            const hits = raycaster.intersectObject(object, true);
            const exitHit = hits.find(hit => hit.distance > epsilon * 0.25);
            if (exitHit) localThickness = exitHit.distance + epsilon * 2;
        } else {
            localThickness = axis === "X" ? size.x : axis === "Y" ? size.y : size.z;
        }

        if (!through && localThickness !== null && depth > localThickness + 1e-6) {
            throw new RangeError("Recess depth exceeds the local wall/slab thickness (" + localThickness.toFixed(2) + "). Use THROUGH ALL for a complete opening.");
        }

        const cutDepth = through
            ? (localThickness || (axis === "X" ? size.x : axis === "Y" ? size.y : size.z)) + epsilon * 2
            : depth;
        const cutterCenter = facePoint.clone().addScaledVector(inward, cutDepth / 2);

        let min, max;
        if (axis === "X") {
            min = new THREE.Vector3(cutterCenter.x - cutDepth / 2, facePoint.y - width / 2, facePoint.z - height / 2);
            max = new THREE.Vector3(cutterCenter.x + cutDepth / 2, facePoint.y + width / 2, facePoint.z + height / 2);
        } else if (axis === "Y") {
            min = new THREE.Vector3(facePoint.x - width / 2, cutterCenter.y - cutDepth / 2, facePoint.z - height / 2);
            max = new THREE.Vector3(facePoint.x + width / 2, cutterCenter.y + cutDepth / 2, facePoint.z + height / 2);
        } else {
            min = new THREE.Vector3(facePoint.x - width / 2, facePoint.y - height / 2, cutterCenter.z - cutDepth / 2);
            max = new THREE.Vector3(facePoint.x + width / 2, facePoint.y + height / 2, cutterCenter.z + cutDepth / 2);
        }

        let placed;
        const profileType = String(options.profileType || "RECTANGLE").toUpperCase();
        if (profileType === "CIRCLE" || profileType === "ARC") {
            const radius = finitePositive(profileType === "ARC" ? options.slotWidth / 2 : options.radius, profileType === "ARC" ? "Arc slot half-width" : "Cutout radius");
            const origin = { x: 0, y: 0, z: 0 };
            const orientCylinder = cylinder => {
                let rotated = cylinder;
                if (axis === "X") rotated = kernel.rotate(cylinder, { point: origin, direction: { x: 0, y: 1, z: 0 } }, Math.PI / 2);
                else if (axis === "Z") rotated = kernel.rotate(cylinder, { point: origin, direction: { x: 1, y: 0, z: 0 } }, -Math.PI / 2);
                if (rotated !== cylinder) releaseIfSupported(kernel, cylinder);
                return rotated;
            };
            const placeCylinder = (center, r) => {
                const raw = kernel.makeCylinder(r, cutDepth);
                const rotated = orientCylinder(raw);
                const startWorld = center.clone().addScaledVector(inward, -cutDepth / 2);
                const moved = kernel.translate(rotated, startWorld.x, startWorld.z, startWorld.y);
                if (moved !== rotated) releaseIfSupported(kernel, rotated);
                return moved;
            };
            if (profileType === "CIRCLE") {
                placed = placeCylinder(cutterCenter, radius);
            } else {
                // Arc cutout is a rounded-end curved slot. Adjacent cylinders
                // overlap along the arc and are fused into one continuous cutter.
                const arcRadius = finitePositive(options.radius, "Arc radius");
                const start = Number(options.arcStartAngle), end = Number(options.arcEndAngle);
                if (!Number.isFinite(start) || !Number.isFinite(end) || Math.abs(end-start) <= 0 || Math.abs(end-start) >= 360) throw new RangeError("Arc angles must define a sweep between 0 and 360 degrees.");
                const sweep = (end-start) * Math.PI / 180;
                const samples = Math.max(12, Math.ceil(Math.abs(sweep) * arcRadius / Math.max(radius * 0.6, 1)));
                const tools = [];
                for (let i=0; i<=samples; i++) {
                    const a = start*Math.PI/180 + sweep*i/samples;
                    const c = cutterCenter.clone();
                    if (axis === "X") { c.y += Math.cos(a)*arcRadius; c.z += Math.sin(a)*arcRadius; }
                    else if (axis === "Y") { c.x += Math.cos(a)*arcRadius; c.z += Math.sin(a)*arcRadius; }
                    else { c.x += Math.cos(a)*arcRadius; c.y += Math.sin(a)*arcRadius; }
                    tools.push(placeCylinder(c, radius));
                }
                placed = tools.shift();
                try {
                    for (const tool of tools) {
                        const fused = kernel.fuse(placed, tool);
                        releaseIfSupported(kernel, placed);
                        releaseIfSupported(kernel, tool);
                        placed = fused;
                    }
                } catch (error) {
                    releaseIfSupported(kernel, placed);
                    tools.forEach(tool => releaseIfSupported(kernel, tool));
                    throw new Error("Could not construct the curved-slot cutter: " + (error && error.message ? error.message : error));
                }
            }
        } else {
            const cutter = kernel.makeBox(max.x - min.x, max.z - min.z, max.y - min.y);
            placed = kernel.translate(cutter, min.x, min.z, min.y);
            if (placed !== cutter) releaseIfSupported(kernel, cutter);
        }
        const targetShape = await objectToShape(object, kernel);
        let resultShape;
        try { resultShape = kernel.cut(targetShape, placed); }
        finally { releaseIfSupported(kernel, placed); }

        const solidCount = getSolidCount(kernel, resultShape);
        const volume = Number(kernel.getVolume(resultShape));
        if (solidCount < 1 || !Number.isFinite(volume) || volume <= 0) {
            releaseIfSupported(kernel, resultShape);
            throw new Error("CUTOUT produced no valid solid. Check that the picked location is on the solid and that the opening fits inside its face.");
        }
        const resultMesh = createThreeMesh(kernel, resultShape, object, "cutout", volume, solidCount);
        return {
            ok: true, mesh: resultMesh, shape: resultShape, volume, solidCount,
            depth: through ? cutDepth : depth,
            mode: through ? "THROUGH_ALL" : "DEPTH", axis,
            profileType: String(options.profileType || "RECTANGLE").toUpperCase(),
            radius: options.radius || null,
            pickedPoint: { x: facePoint.x, y: facePoint.y, z: facePoint.z }
        };
    }

    // Profile-driven CUTOUT first milestone: exact circular profile -> OCCT cylinder.
    // The native profile is not tessellated; its analytic center/radius/plane axes
    // are used to create an exact cylindrical B-Rep cutter.
    // Build a true planar OCCT prism from the four world-space corners of a
    // native RECT profile. The circular analytic path below remains untouched.
    async function cutoutRectangleFromProfile(object, profile, options, kernel) {
        const data = profile.userData || {};
        let sourcePoints = Array.isArray(data.points) ? data.points : null;
        if (!sourcePoints || sourcePoints.length < 4) {
            const position = profile.geometry && profile.geometry.getAttribute
                ? profile.geometry.getAttribute("position") : null;
            if (position && position.count >= 4) {
                sourcePoints = [];
                for (let i = 0; i < position.count; i++) {
                    sourcePoints.push(new THREE.Vector3().fromBufferAttribute(position, i));
                }
            }
        }
        if (!sourcePoints || sourcePoints.length < 4) {
            throw new Error("RECT profile has no four-corner point definition.");
        }

        profile.updateMatrixWorld(true);
        const points = sourcePoints.map((p) => {
            const v = p && p.isVector3
                ? p.clone()
                : new THREE.Vector3(Number(p.x), Number(p.y), Number(p.z));
            if (![v.x, v.y, v.z].every(Number.isFinite)) {
                throw new Error("RECT profile contains an invalid corner.");
            }
            // Profile point metadata is authored in world coordinates by RECT.
            return v;
        });
        if (points.length > 4 && points[0].distanceTo(points[points.length - 1]) < 1e-5) {
            points.pop();
        }
        if (points.length !== 4) {
            throw new Error("CUTOUT RECT currently requires exactly four rectangle corners.");
        }

        const edgeA = points[1].clone().sub(points[0]);
        const edgeB = points[3].clone().sub(points[0]);
        if (edgeA.length() < 1e-6 || edgeB.length() < 1e-6) {
            throw new Error("RECT profile has zero width or height.");
        }
        const geometricNormal = edgeA.clone().cross(edgeB);
        if (geometricNormal.lengthSq() < 1e-12) {
            throw new Error("RECT profile corners are collinear.");
        }
        geometricNormal.normalize();
        const faceNormal = options.faceNormal
            ? new THREE.Vector3(Number(options.faceNormal.x), Number(options.faceNormal.y), Number(options.faceNormal.z))
            : geometricNormal.clone();
        if (![faceNormal.x, faceNormal.y, faceNormal.z].every(Number.isFinite) || faceNormal.lengthSq() < 1e-12) {
            throw new Error("CUTOUT cannot determine the RECT profile plane normal.");
        }
        faceNormal.normalize();
        // Keep the supplied face normal as the outward direction, consistent
        // with the existing circular cutter's convention.
        const inward = faceNormal.clone().negate();
        const facePoint = points.reduce((sum, p) => sum.add(p), new THREE.Vector3()).multiplyScalar(0.25);

        object.updateMatrixWorld(true);
        const bounds = new THREE.Box3().setFromObject(object);
        if (bounds.isEmpty()) throw new Error("Cannot determine selected solid bounds.");
        const size = bounds.getSize(new THREE.Vector3());
        const maxRay = Math.max(size.x, size.y, size.z) * 2 + 10;
        const epsilon = Math.max(0.05, Math.min(1, maxRay * 1e-5));
        const mode = String(options.mode || "DEPTH").toUpperCase();
        const through = mode === "THROUGH" || mode === "THROUGH_ALL";
        let depth = through ? null : finitePositive(options.depth, "CUTOUT depth");

        if (through) {
            const rayOrigin = facePoint.clone().addScaledVector(inward, epsilon);
            const raycaster = new THREE.Raycaster(rayOrigin, inward, 0, maxRay);
            const hits = raycaster.intersectObject(object, true);
            const exitHit = hits.find(hit => hit.distance > epsilon * 0.25);
            if (!exitHit) {
                throw new Error("CUTOUT could not find the opposite solid face through the RECT profile.");
            }
            depth = Number.isFinite(Number(options.throughAllLength))
                ? Number(options.throughAllLength)
                : exitHit.distance + epsilon * 2;

            if (!Number.isFinite(depth) || depth <= 0) {
                throw new Error("CUTOUT ALL: Invalid projected cutting length.");
            }
        }

        const edges = [];
        let wire = null;
        let face = null;
        let cutter = null;
        let resultShape = null;
        try {
            // Convert Three (x,y,z) to OCCT (x,z,y), matching objectToShape().
            const toOcct = (p) => ({ x: p.x, y: p.z, z: p.y });
            const outsideOffset = inward.clone().negate().multiplyScalar(epsilon);
            const cutterPoints = points.map(p => toOcct(p.clone().add(outsideOffset)));
            for (let i = 0; i < 4; i++) {
                edges.push(kernel.makeLineEdge(cutterPoints[i], cutterPoints[(i + 1) % 4]));
            }
            wire = kernel.makeWire(edges);
            face = kernel.makeFace(wire);
            const extrusion = toOcct(inward.clone().multiplyScalar(depth + epsilon * 2));
            cutter = kernel.extrude(face, extrusion.x, extrusion.y, extrusion.z);

            const targetShape = await objectToShape(object, kernel);
            resultShape = kernel.cut(targetShape, cutter);
            const solidCount = getSolidCount(kernel, resultShape);
            const volume = Number(kernel.getVolume(resultShape));
            if (solidCount < 1 || !Number.isFinite(volume) || volume <= 0) {
                throw new Error("OCCT returned no valid solid for the rectangular CUTOUT. Check profile position and cut depth.");
            }
            const resultMesh = createThreeMesh(kernel, resultShape, object, "cutout", volume, solidCount);
            return {
                ok: true,
                operation: "cutout",
                profileType: "RECT",
                mesh: resultMesh,
                shape: resultShape,
                volume,
                solidCount,
                depth,
                mode: through ? "THROUGH_ALL" : "DEPTH",
                profileId: profile.uuid,
                targetId: object.uuid,
                pickedPoint: { x: facePoint.x, y: facePoint.y, z: facePoint.z },
                faceNormal: { x: faceNormal.x, y: faceNormal.y, z: faceNormal.z },
                exactAnalyticProfile: false,
                sourceOperandsModified: false
            };
        } catch (error) {
            if (resultShape) releaseIfSupported(kernel, resultShape);
            throw error;
        } finally {
            if (cutter) releaseIfSupported(kernel, cutter);
            if (face) releaseIfSupported(kernel, face);
            if (wire) releaseIfSupported(kernel, wire);
            edges.forEach(edge => releaseIfSupported(kernel, edge));
        }
    }


    // Build a rounded ARC slot cutter from the native analytic arc definition.
    // The centreline is sampled to form offset sides and semicircular end caps.
    async function cutoutArcSlotFromProfile(object, profile, options, kernel) {
        const data = profile.userData || {};
        const arc = data.arcData;
        if (!arc || !arc.center || !arc.axesU || !arc.axesV) {
            throw new Error("ARC profile is missing its analytic centre, radius or work-plane axes.");
        }

        const arcCutoutMode = String(options.arcCutoutMode || profile.userData.arcCutoutMode || "SLOT").toUpperCase();
        if (arcCutoutMode !== "SLOT" && arcCutoutMode !== "CHORD") throw new Error("ARC CUTOUT mode must be SLOT or CHORD.");
        const slotWidth = arcCutoutMode === "SLOT" ? finitePositive(options.slotWidth, "ARC slot width") : null;
        const radius = finitePositive(arc.radius, "ARC radius");
        const startAngle = Number(arc.startAngle);
        const sweep = Number(arc.sweep);
        const direction = Number(arc.direction) < 0 ? -1 : 1;
        if (!Number.isFinite(startAngle) || !Number.isFinite(sweep) ||
            sweep <= 1e-6 || sweep >= Math.PI * 2 - 1e-6) {
            throw new Error("ARC slot requires a valid open arc with a sweep between 0 and 360 degrees.");
        }
        const halfWidth = slotWidth == null ? 0 : slotWidth * 0.5;
        if (arcCutoutMode === "SLOT" && halfWidth >= radius - 1e-6) {
            throw new Error("ARC slot width must be smaller than twice the arc radius.");
        }

        const center = new THREE.Vector3(Number(arc.center.x), Number(arc.center.y), Number(arc.center.z));
        const u = new THREE.Vector3(Number(arc.axesU.x), Number(arc.axesU.y), Number(arc.axesU.z));
        const v = new THREE.Vector3(Number(arc.axesV.x), Number(arc.axesV.y), Number(arc.axesV.z));
        if (![center.x, center.y, center.z, u.x, u.y, u.z, v.x, v.y, v.z].every(Number.isFinite) ||
            u.lengthSq() < 1e-12 || v.lengthSq() < 1e-12) {
            throw new Error("ARC slot has invalid world-space plane axes.");
        }
        u.normalize();
        v.addScaledVector(u, -v.dot(u)).normalize();
        const geometricNormal = new THREE.Vector3().crossVectors(u, v).normalize();
        if (geometricNormal.lengthSq() < 1e-12) {
            throw new Error("ARC slot plane axes are parallel.");
        }

        const faceNormal = options.faceNormal
            ? new THREE.Vector3(Number(options.faceNormal.x), Number(options.faceNormal.y), Number(options.faceNormal.z))
            : geometricNormal.clone();
        if (![faceNormal.x, faceNormal.y, faceNormal.z].every(Number.isFinite) || faceNormal.lengthSq() < 1e-12) {
            throw new Error("CUTOUT cannot determine the ARC profile plane normal.");
        }
        faceNormal.normalize();
        const inward = faceNormal.clone().negate();

        const sampleCount = Math.max(8, Math.min(256, Math.ceil(sweep / (Math.PI / 36))));
        const capCount = 12;
        const centerline = [];
        const sideVectors = [];
        const tangents = [];
        for (let i = 0; i <= sampleCount; i++) {
            const angle = startAngle + direction * sweep * i / sampleCount;
            const radial = u.clone().multiplyScalar(Math.cos(angle)).addScaledVector(v, Math.sin(angle));
            const tangent = u.clone().multiplyScalar(-Math.sin(angle))
                .addScaledVector(v, Math.cos(angle)).multiplyScalar(direction).normalize();
            centerline.push(center.clone().addScaledVector(radial, radius));
            tangents.push(tangent);
            sideVectors.push(new THREE.Vector3().crossVectors(geometricNormal, tangent).normalize());
        }

        let polygon;
        if (arcCutoutMode === "CHORD") {
            // The sampled analytic arc plus its closing chord forms one closed circular-segment boundary.
            polygon = centerline.slice();
        } else {
            const sideA = centerline.map((p, i) => p.clone().addScaledVector(sideVectors[i], halfWidth));
            const sideB = centerline.map((p, i) => p.clone().addScaledVector(sideVectors[i], -halfWidth));
            polygon = sideA.slice();
            const endCenter = centerline[sampleCount];
            const endSide = sideVectors[sampleCount];
            const endTangent = tangents[sampleCount];
            for (let j = 1; j <= capCount; j++) {
                const phi = Math.PI * j / capCount;
                polygon.push(endCenter.clone().addScaledVector(endSide, halfWidth * Math.cos(phi)).addScaledVector(endTangent, halfWidth * Math.sin(phi)));
            }
            for (let i = sampleCount - 1; i >= 0; i--) polygon.push(sideB[i].clone());
            const startCenter = centerline[0], startSide = sideVectors[0], startTangent = tangents[0];
            for (let j = 1; j < capCount; j++) {
                const phi = Math.PI * j / capCount;
                polygon.push(startCenter.clone().addScaledVector(startSide, -halfWidth * Math.cos(phi)).addScaledVector(startTangent, -halfWidth * Math.sin(phi)));
            }
        }

        const midAngle = startAngle + direction * sweep * 0.5;
        const facePoint = center.clone().addScaledVector(
            u.clone().multiplyScalar(Math.cos(midAngle)).addScaledVector(v, Math.sin(midAngle)),
            radius
        );

        object.updateMatrixWorld(true);
        const bounds = new THREE.Box3().setFromObject(object);
        if (bounds.isEmpty()) throw new Error("Cannot determine selected solid bounds.");
        const size = bounds.getSize(new THREE.Vector3());
        const maxRay = Math.max(size.x, size.y, size.z) * 2 + 10;
        const epsilon = Math.max(0.05, Math.min(1, maxRay * 1e-5));
        const mode = String(options.mode || "DEPTH").toUpperCase();
        const through = mode === "THROUGH" || mode === "THROUGH_ALL";
        let depth = through ? null : finitePositive(options.depth, "CUTOUT depth");

        if (through) {
            const rayOrigin = facePoint.clone().addScaledVector(inward, epsilon);
            const raycaster = new THREE.Raycaster(rayOrigin, inward, 0, maxRay);
            const hits = raycaster.intersectObject(object, true);
            const exitHit = hits.find(hit => hit.distance > epsilon * 0.25);
            if (!exitHit) throw new Error("CUTOUT could not find the opposite solid face through the ARC slot.");
            depth = Number.isFinite(Number(options.throughAllLength))
                ? Number(options.throughAllLength)
                : exitHit.distance + epsilon * 2;

            if (!Number.isFinite(depth) || depth <= 0) {
                throw new Error("CUTOUT ALL: Invalid projected cutting length.");
            }
        }

        const edges = [];
        let wire = null, face = null, cutter = null, resultShape = null;
        try {
            const toOcct = p => ({ x: p.x, y: p.z, z: p.y });
            const outsideOffset = inward.clone().negate().multiplyScalar(epsilon);
            const cutterPoints = polygon.map(p => toOcct(p.clone().add(outsideOffset)));
            for (let i = 0; i < cutterPoints.length; i++) {
                edges.push(kernel.makeLineEdge(cutterPoints[i], cutterPoints[(i + 1) % cutterPoints.length]));
            }
            wire = kernel.makeWire(edges);
            face = kernel.makeFace(wire);
            const extrusion = toOcct(inward.clone().multiplyScalar(depth + epsilon * 2));
            cutter = kernel.extrude(face, extrusion.x, extrusion.y, extrusion.z);

            const targetShape = await objectToShape(object, kernel);
            resultShape = kernel.cut(targetShape, cutter);
            const solidCount = getSolidCount(kernel, resultShape);
            const volume = Number(kernel.getVolume(resultShape));
            if (solidCount < 1 || !Number.isFinite(volume) || volume <= 0) {
                throw new Error("OCCT returned no valid solid for the ARC slot CUTOUT. Check slot position and cut depth.");
            }
            const resultMesh = createThreeMesh(kernel, resultShape, object, "cutout", volume, solidCount);
            return {
                ok: true, operation: "cutout", profileType: arcCutoutMode === "CHORD" ? "ARC_CHORD" : "ARC_SLOT",
                arcCutoutMode,
                mesh: resultMesh, shape: resultShape, volume, solidCount, depth,
                mode: through ? "THROUGH_ALL" : "DEPTH",
                profileId: profile.uuid, targetId: object.uuid, slotWidth,
                pickedPoint: { x: facePoint.x, y: facePoint.y, z: facePoint.z },
                faceNormal: { x: faceNormal.x, y: faceNormal.y, z: faceNormal.z },
                exactAnalyticProfile: false, sourceOperandsModified: false
            };
        } catch (error) {
            if (resultShape) releaseIfSupported(kernel, resultShape);
            throw error;
        } finally {
            if (cutter) releaseIfSupported(kernel, cutter);
            if (face) releaseIfSupported(kernel, face);
            if (wire) releaseIfSupported(kernel, wire);
            edges.forEach(edge => releaseIfSupported(kernel, edge));
        }
    }

    // Build a planar prism cutter from a native closed PLINE profile.
    // The polyline is kept as one ordered boundary; the closing segment is
    // added only when the user marked the native PLINE as closed.
    async function cutoutPolylineFromProfile(object, profile, options, kernel) {
        const data = profile.userData || {};
        if (data.closed !== true && data.isClosed !== true) {
            throw new Error("CUTOUT PLINE must be closed. Use C (Close) when drawing the polyline.");
        }

        let sourcePoints = Array.isArray(data.points) ? data.points : null;
        if (!sourcePoints || sourcePoints.length < 3) {
            const position = profile.geometry && profile.geometry.getAttribute
                ? profile.geometry.getAttribute("position") : null;
            if (position && position.count >= 3) {
                sourcePoints = [];
                for (let i = 0; i < position.count; i++) {
                    sourcePoints.push(new THREE.Vector3().fromBufferAttribute(position, i));
                }
            }
        }
        if (!sourcePoints || sourcePoints.length < 3) {
            throw new Error("PLINE profile requires at least three vertices.");
        }

        profile.updateMatrixWorld(true);
        const points = [];
        for (const source of sourcePoints) {
            const point = source && source.isVector3
                ? source.clone()
                : new THREE.Vector3(Number(source && source.x), Number(source && source.y), Number(source && source.z));
            if (![point.x, point.y, point.z].every(Number.isFinite)) {
                throw new Error("PLINE contains an invalid vertex.");
            }
            // Native PLINE stores drafting vertices in world coordinates.
            if (!points.length || points[points.length - 1].distanceTo(point) > 1e-6) {
                points.push(point);
            }
        }
        if (points.length > 3 && points[0].distanceTo(points[points.length - 1]) <= 1e-5) {
            points.pop();
        }
        if (points.length < 3) throw new Error("PLINE needs at least three distinct vertices.");

        // Newell normal supports arbitrary planar polygon orientation.
        const geometricNormal = new THREE.Vector3();
        for (let i = 0; i < points.length; i++) {
            const a = points[i], b = points[(i + 1) % points.length];
            geometricNormal.x += (a.y - b.y) * (a.z + b.z);
            geometricNormal.y += (a.z - b.z) * (a.x + b.x);
            geometricNormal.z += (a.x - b.x) * (a.y + b.y);
        }
        if (geometricNormal.lengthSq() < 1e-12) {
            throw new Error("PLINE profile is degenerate or has zero area.");
        }
        geometricNormal.normalize();
        const facePoint = points.reduce((sum, point) => sum.add(point), new THREE.Vector3())
            .multiplyScalar(1 / points.length);
        // Native drawing picks can carry tiny floating-point deviations from
        // the active face plane (especially on transformed/imported solids).
        // Reject genuinely non-planar profiles, but project harmless numeric
        // noise onto the fitted plane before constructing the OCCT wire.
        const profileExtent = points.reduce((max, point) =>
            Math.max(max, point.distanceTo(facePoint)), 0);
        const planeTolerance = Math.max(0.01, profileExtent * 1e-5);
        const planeOrigin = points[0].clone();
        const maxPlaneDeviation = points.reduce((max, point) =>
            Math.max(max, Math.abs(point.clone().sub(planeOrigin).dot(geometricNormal))), 0);
        if (maxPlaneDeviation > planeTolerance) {
            throw new Error(
                "CUTOUT PLINE is not planar (maximum deviation " +
                maxPlaneDeviation.toFixed(4) + " mm; allowed " +
                planeTolerance.toFixed(4) + " mm). Redraw the profile on one face."
            );
        }
        points.forEach(point => {
            const deviation = point.clone().sub(planeOrigin).dot(geometricNormal);
            point.addScaledVector(geometricNormal, -deviation);
        });


        const faceNormal = options.faceNormal
            ? new THREE.Vector3(Number(options.faceNormal.x), Number(options.faceNormal.y), Number(options.faceNormal.z))
            : geometricNormal.clone();
        if (![faceNormal.x, faceNormal.y, faceNormal.z].every(Number.isFinite) || faceNormal.lengthSq() < 1e-12) {
            throw new Error("CUTOUT cannot determine the PLINE profile plane normal.");
        }
        faceNormal.normalize();
        const planeAlignment = Math.abs(faceNormal.dot(geometricNormal));
        if (planeAlignment < 0.98) {
            throw new Error(
                "CUTOUT PLINE plane does not match the selected solid face. " +
                "Restart CUTOUT with the pointer over the intended face."
            );
        }
        const inward = faceNormal.clone().negate();

        object.updateMatrixWorld(true);
        const bounds = new THREE.Box3().setFromObject(object);
        if (bounds.isEmpty()) throw new Error("Cannot determine selected solid bounds.");
        const size = bounds.getSize(new THREE.Vector3());
        const maxRay = Math.max(size.x, size.y, size.z) * 2 + 10;
        const epsilon = Math.max(0.05, Math.min(1, maxRay * 1e-5));
        const mode = String(options.mode || "DEPTH").toUpperCase();
        const through = mode === "THROUGH" || mode === "THROUGH_ALL";
        let depth = through ? null : finitePositive(options.depth, "CUTOUT depth");
        if (through) {
            const rayOrigin = facePoint.clone().addScaledVector(inward, epsilon);
            const raycaster = new THREE.Raycaster(rayOrigin, inward, 0, maxRay);
            const exitHit = raycaster.intersectObject(object, true)
                .find(hit => hit.distance > epsilon * 0.25);
            if (!exitHit) throw new Error("CUTOUT could not find the opposite solid face through the PLINE profile.");
            depth = Number.isFinite(Number(options.throughAllLength))
                ? Number(options.throughAllLength)
                : exitHit.distance + epsilon * 2;

            if (!Number.isFinite(depth) || depth <= 0) {
                throw new Error("CUTOUT ALL: Invalid projected cutting length.");
            }
        }

        const edges = [];
        let wire = null, face = null, cutter = null, resultShape = null;
        try {
            const toOcct = point => ({ x: point.x, y: point.z, z: point.y });
            const outsideOffset = inward.clone().negate().multiplyScalar(epsilon);
            const cutterPoints = points.map(point => toOcct(point.clone().add(outsideOffset)));
            console.debug("SAFAR EDGE CUTOUT PLINE cutter:", {
                targetId: object.uuid,
                profileId: profile.uuid,
                vertexCount: cutterPoints.length,
                closed: data.closed === true || data.isClosed === true,
                planeDeviation: maxPlaneDeviation,
                planeTolerance,
                faceAlignment: planeAlignment,
                mode,
                requestedDepth: through ? "THROUGH_ALL" : depth,
                resolvedDepth: depth,
                epsilon
            });
            for (let i = 0; i < cutterPoints.length; i++) {
                edges.push(kernel.makeLineEdge(cutterPoints[i], cutterPoints[(i + 1) % cutterPoints.length]));
            }
            wire = kernel.makeWire(edges);
            face = kernel.makeFace(wire);
            const extrusion = toOcct(inward.clone().multiplyScalar(depth + epsilon * 2));
            cutter = kernel.extrude(face, extrusion.x, extrusion.y, extrusion.z);

            const targetShape = await objectToShape(object, kernel);
            resultShape = kernel.cut(targetShape, cutter);
            const solidCount = getSolidCount(kernel, resultShape);
            const volume = Number(kernel.getVolume(resultShape));
            if (solidCount < 1 || !Number.isFinite(volume) || volume <= 0) {
                throw new Error("OCCT returned no valid solid for the PLINE CUTOUT. Check closure, profile position and cut depth.");
            }
            const resultMesh = createThreeMesh(kernel, resultShape, object, "cutout", volume, solidCount);
            return {
                ok: true, operation: "cutout", profileType: "PLINE",
                mesh: resultMesh, shape: resultShape, volume, solidCount, depth,
                mode: through ? "THROUGH_ALL" : "DEPTH",
                profileId: profile.uuid, targetId: object.uuid,
                vertexCount: points.length,
                pickedPoint: { x: facePoint.x, y: facePoint.y, z: facePoint.z },
                faceNormal: { x: faceNormal.x, y: faceNormal.y, z: faceNormal.z },
                exactAnalyticProfile: false, sourceOperandsModified: false
            };
        } catch (error) {
            if (resultShape) releaseIfSupported(kernel, resultShape);
            throw error;
        } finally {
            if (cutter) releaseIfSupported(kernel, cutter);
            if (face) releaseIfSupported(kernel, face);
            if (wire) releaseIfSupported(kernel, wire);
            edges.forEach(edge => releaseIfSupported(kernel, edge));
        }
    }

    async function cutoutFromProfile(object, profile, options) {
        options = options || {};
        const kernel = await getKernel();
        if (!object || !object.isObject3D || !object.geometry) {
            throw new TypeError("CUTOUT requires one selected 3D solid.");
        }
        if (!profile || !profile.userData) {
            throw new TypeError("CUTOUT requires a registered native profile.");
        }

        const data = profile.userData;
        const profileType = String(data.type || data.profileType || "").toUpperCase();
        if (profileType === "RECT" || profileType === "RECTANGLE") {
            return cutoutRectangleFromProfile(object, profile, options, kernel);
        }
        if (profileType === "ARC" || data.arcData) {
            return cutoutArcSlotFromProfile(object, profile, options, kernel);
        }
        if (profileType === "POLYLINE" || profileType === "PLINE") {
            return cutoutPolylineFromProfile(object, profile, options, kernel);
        }
        if (profileType !== "CIRCLE") {
            throw new Error("Profile-driven OCCT CUTOUT supports CIRCLE, RECT, ARC and closed PLINE profiles.");
        }

        const radius = finitePositive(data.radius, "Circle radius");
        const centerData = data.center;
        if (!centerData || ![centerData.x, centerData.y, centerData.z].every(v => Number.isFinite(Number(v)))) {
            throw new TypeError("Circle profile has no valid world-space center.");
        }
        const facePoint = new THREE.Vector3(Number(centerData.x), Number(centerData.y), Number(centerData.z));

        let faceNormal = options.faceNormal
            ? new THREE.Vector3(Number(options.faceNormal.x), Number(options.faceNormal.y), Number(options.faceNormal.z))
            : null;
        if (!faceNormal && data.circleAxesU && data.circleAxesV) {
            const u = new THREE.Vector3(data.circleAxesU.x, data.circleAxesU.y, data.circleAxesU.z);
            const v = new THREE.Vector3(data.circleAxesV.x, data.circleAxesV.y, data.circleAxesV.z);
            faceNormal = u.cross(v);
        }
        if (!faceNormal || ![faceNormal.x, faceNormal.y, faceNormal.z].every(Number.isFinite) || faceNormal.lengthSq() < 1e-12) {
            throw new TypeError("CUTOUT cannot determine the circle profile plane normal.");
        }
        faceNormal.normalize();
        const inward = faceNormal.clone().negate();

        object.updateMatrixWorld(true);
        const bounds = new THREE.Box3().setFromObject(object);
        if (bounds.isEmpty()) throw new Error("Cannot determine selected solid bounds.");
        const size = bounds.getSize(new THREE.Vector3());
        const maxRay = Math.max(size.x, size.y, size.z) * 2 + 10;
        const epsilon = Math.max(0.05, Math.min(1, maxRay * 1e-5));
        const mode = String(options.mode || "DEPTH").toUpperCase();
        const through = mode === "THROUGH" || mode === "THROUGH_ALL";
        let depth = null;

        if (through) {
            const rayOrigin = facePoint.clone().addScaledVector(inward, epsilon);
            const raycaster = new THREE.Raycaster(rayOrigin, inward, 0, maxRay);
            const hits = raycaster.intersectObject(object, true);
            const exitHit = hits.find(hit => hit.distance > epsilon * 0.25);
            if (!exitHit) {
                throw new Error("CUTOUT could not find the opposite solid face along the circle plane normal.");
            }
            depth = Number.isFinite(Number(options.throughAllLength))
                ? Number(options.throughAllLength)
                : exitHit.distance + epsilon * 2;

            if (!Number.isFinite(depth) || depth <= 0) {
                throw new Error("CUTOUT ALL: Invalid projected cutting length.");
            }
        } else {
            depth = finitePositive(options.depth, "CUTOUT depth");
        }

        // The OCCT kernel uses (x,y,z), while the CAD scene uses (x,z,y).
        // Convert the inward axis before rotating the native OCCT Z-axis cylinder.
        const inwardOcct = new THREE.Vector3(inward.x, inward.z, inward.y).normalize();
        const zAxis = new THREE.Vector3(0, 0, 1);
        const rotationAxis = zAxis.clone().cross(inwardOcct);
        const dot = Math.max(-1, Math.min(1, zAxis.dot(inwardOcct)));
        let cutter = kernel.makeCylinder(radius, depth + epsilon);
        try {
            if (rotationAxis.lengthSq() > 1e-12) {
                rotationAxis.normalize();
                const rotated = kernel.rotate(cutter, {
                    point: { x: 0, y: 0, z: 0 },
                    direction: { x: rotationAxis.x, y: rotationAxis.y, z: rotationAxis.z }
                }, Math.acos(dot));
                if (rotated !== cutter) releaseIfSupported(kernel, cutter);
                cutter = rotated;
            } else if (dot < 0) {
                const rotated = kernel.rotate(cutter, {
                    point: { x: 0, y: 0, z: 0 },
                    direction: { x: 1, y: 0, z: 0 }
                }, Math.PI);
                if (rotated !== cutter) releaseIfSupported(kernel, cutter);
                cutter = rotated;
            }

            // Begin slightly outside the face so the Boolean has a reliable overlap.
            const start = facePoint.clone().addScaledVector(inward, -epsilon);
            const placed = kernel.translate(cutter, start.x, start.z, start.y);
            if (placed !== cutter) releaseIfSupported(kernel, cutter);
            cutter = placed;

            const targetShape = await objectToShape(object, kernel);
            const resultShape = kernel.cut(targetShape, cutter);
            const solidCount = getSolidCount(kernel, resultShape);
            const volume = Number(kernel.getVolume(resultShape));
            if (solidCount < 1 || !Number.isFinite(volume) || volume <= 0) {
                releaseIfSupported(kernel, resultShape);
                throw new Error("Profile-driven CUTOUT produced no valid solid. Check profile position, radius and cut depth.");
            }
            const resultMesh = createThreeMesh(kernel, resultShape, object, "cutout", volume, solidCount);
            return {
                ok: true,
                operation: "cutout",
                profileType: "CIRCLE",
                mesh: resultMesh,
                shape: resultShape,
                volume,
                solidCount,
                depth,
                mode: through ? "THROUGH_ALL" : "DEPTH",
                profileId: profile.uuid,
                targetId: object.uuid,
                pickedPoint: { x: facePoint.x, y: facePoint.y, z: facePoint.z },
                faceNormal: { x: faceNormal.x, y: faceNormal.y, z: faceNormal.z },
                exactAnalyticProfile: true,
                sourceOperandsModified: false
            };
        } finally {
            releaseIfSupported(kernel, cutter);
        }
    }

    // Shared parametric CUTOUT feature contract. Every profile adapter (CIRCLE,
    // RECTANGLE, ARC and future PLINE) stores the same feature shape; only the
    // profileData payload differs by profileType.
    function cloneFeatureValue(value) {
        return value == null ? value : JSON.parse(JSON.stringify(value));
    }

    function createCutoutFeatureDefinition(args) {
        args = args || {};
        const profile = args.profile;
        const target = args.target;
        const data = profile && profile.userData ? profile.userData : null;
        if (!profile || !profile.uuid || !target || !target.uuid || !data) {
            throw new TypeError("CUTOUT feature creation requires a registered profile and target solid.");
        }

        const profileType = data.arcData || String(data.curveType || "").toLowerCase() === "arc"
            ? "ARC"
            : String(data.type || data.profileType || "").toUpperCase();
        if (!["CIRCLE", "RECT", "RECTANGLE", "ARC", "POLYLINE", "PLINE"].includes(profileType)) {
            throw new TypeError("Unsupported CUTOUT profile type: " + (profileType || "unknown"));
        }

        const frame = args.workPlane || null;
        const vectorArray = value => {
            if (Array.isArray(value)) return value.slice(0, 3).map(Number);
            if (value && typeof value.toArray === "function") return value.toArray();
            return null;
        };
        const workPlane = frame ? {
            name: frame.name || "XY",
            origin: vectorArray(frame.origin),
            u: vectorArray(frame.u),
            v: vectorArray(frame.v),
            normal: vectorArray(frame.normal),
            faceIndexAtCreation: Number.isInteger(frame.faceIndex) ? frame.faceIndex : null
        } : null;
        const now = new Date().toISOString();
        return {
            schemaVersion: 1,
            id: profile.uuid,
            featureId: profile.uuid,
            featureType: "CUTOUT",
            operation: "SUBTRACT",
            status: "PROFILE_DEFINED",
            targetSolidId: target.uuid,
            profileId: profile.uuid,
            profileType: profileType === "RECT" ? "RECTANGLE" : profileType,
            profileData: cloneFeatureValue(data),
            workPlane,
            parameters: {
                depthMode: null,
                depth: null,
                slotWidth: null
            },
            // Keep these top-level fields for compatibility with existing saves.
            depthMode: null,
            depth: null,
            slotWidth: null,
            result: null,
            createdAt: now,
            updatedAt: now,
            appliedAt: null,
            lastError: null
        };
    }

    function updateCutoutFeatureDefinition(definition, changes) {
        if (!definition || definition.featureType !== "CUTOUT") {
            throw new TypeError("A valid CUTOUT feature definition is required.");
        }
        changes = changes || {};
        const next = Object.assign({}, definition, changes, {
            schemaVersion: 1,
            updatedAt: new Date().toISOString()
        });
        next.parameters = Object.assign({}, definition.parameters || {}, changes.parameters || {});
        if (Object.prototype.hasOwnProperty.call(changes, "depthMode")) next.parameters.depthMode = changes.depthMode;
        if (Object.prototype.hasOwnProperty.call(changes, "depth")) next.parameters.depth = changes.depth;
        if (Object.prototype.hasOwnProperty.call(changes, "slotWidth")) next.parameters.slotWidth = changes.slotWidth;
        if (changes.profileData) next.profileData = cloneFeatureValue(changes.profileData);
        return next;
    }

    function validateCutoutFeatureDefinition(definition) {
        const errors = [];
        if (!definition || definition.featureType !== "CUTOUT") errors.push("Invalid feature type.");
        if (!definition || !definition.id) errors.push("Missing feature ID.");
        if (!definition || !definition.targetSolidId) errors.push("Missing target solid reference.");
        if (!definition || !definition.profileId) errors.push("Missing profile reference.");
        if (!definition || !["CIRCLE", "RECTANGLE", "RECT", "ARC", "POLYLINE", "PLINE"].includes(String(definition.profileType || "").toUpperCase())) {
            errors.push("Unsupported or missing profile type.");
        }
        if (!definition || !definition.profileData) errors.push("Missing source profile data.");
        return { valid: errors.length === 0, errors };
    }

    // Rebuild an ordered CUTOUT feature stack from the preserved source mesh.
    // This never edits the displayed target in place: callers receive a fully
    // rebuilt replacement mesh only after every applied feature succeeds.
    function createCutoutSourceMesh(target, snapshot) {
        if (!snapshot || snapshot.schemaVersion !== 1 || snapshot.coordinateSpace !== "WORLD") {
            throw new Error("CUTOUT regeneration requires a schema-v1 world-space source snapshot.");
        }
        const values = snapshot.position;
        if (!Array.isArray(values) || values.length < 12 || values.length % 3 !== 0) {
            throw new Error("CUTOUT source snapshot has invalid vertex data.");
        }
        const positions = new Float32Array(values.length);
        for (let i = 0; i < values.length; i++) {
            const value = Number(values[i]);
            if (!Number.isFinite(value)) throw new Error("CUTOUT source snapshot contains a non-finite vertex.");
            positions[i] = value;
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        if (Array.isArray(snapshot.index) && snapshot.index.length) {
            if (snapshot.index.length % 3 !== 0 || snapshot.index.some(v => !Number.isInteger(Number(v)) || Number(v) < 0 || Number(v) >= positions.length / 3)) {
                geometry.dispose();
                throw new Error("CUTOUT source snapshot has an invalid triangle index.");
            }
            geometry.setIndex(snapshot.index.map(Number));
        }
        if (!geometry.index && positions.length / 3 % 3 !== 0) {
            geometry.dispose();
            throw new Error("CUTOUT source snapshot has no index and its vertices are not complete triangles.");
        }
        geometry.computeVertexNormals();
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();

        const material = target && target.material && !Array.isArray(target.material)
            ? target.material.clone()
            : new THREE.MeshStandardMaterial({ color: 0x8aa7bd, metalness: 0.18, roughness: 0.52 });
        const source = new THREE.Mesh(geometry, material);
        source.uuid = snapshot.sourceSolidId || target.uuid;
        source.name = snapshot.sourceName || target.name || "CUTOUT Source Solid";
        source.userData = cloneFeatureValue(snapshot.sourceUserData || {});
        source.position.set(0, 0, 0);
        source.rotation.set(0, 0, 0);
        source.scale.set(1, 1, 1);
        source.updateMatrix();
        source.updateMatrixWorld(true);
        if (!manager.getDefinition(source)) {
            geometry.dispose();
            material.dispose();
            throw new Error("CUTOUT source snapshot is missing its SAFAR EDGE geometry definition (safarGeometry).");
        }
        return source;
    }

    function makeCutoutReplayProfile(feature) {
        const profileData = cloneFeatureValue(feature.profileData || {});
        const profileType = String(feature.profileType || "").toUpperCase();
        if (profileType === "CIRCLE") profileData.type = "CIRCLE";
        else if (profileType === "RECTANGLE" || profileType === "RECT") profileData.type = "RECTANGLE";
        else if (profileType === "ARC") profileData.type = "ARC";
        else if (profileType === "POLYLINE" || profileType === "PLINE") profileData.type = "POLYLINE";
        else throw new Error("CUTOUT regeneration does not support profile type " + profileType + ".");
        if (profileType === "POLYLINE" || profileType === "PLINE") {
            if (profileData.closed !== true && profileData.isClosed !== true) {
                throw new Error("Stored PLINE feature " + feature.id + " is not closed.");
            }
        }
        return {
            uuid: feature.profileId || feature.id,
            userData: profileData,
            updateMatrixWorld: function () {},
            geometry: null
        };
    }

    async function rebuildCutoutFeatures(target, featureDefinitions, edit) {
        if (!target || !target.isObject3D || !target.userData) {
            throw new TypeError("CUTOUT regeneration requires the current CUTOUT solid.");
        }
        const snapshot = target.userData.cutoutSourceSnapshot;
        if (!snapshot) throw new Error("This solid has no original CUTOUT source snapshot; safe regeneration is unavailable.");
        if (!Array.isArray(featureDefinitions) || !featureDefinitions.length) {
            throw new Error("This solid has no stored CUTOUT feature definitions to regenerate.");
        }

        let features = featureDefinitions.map(cloneFeatureValue);
        if (edit && edit.featureId) {
            const index = features.findIndex(item => item && item.id === edit.featureId);
            if (index < 0) throw new Error("The requested CUTOUT feature was not found.");
            features[index] = updateCutoutFeatureDefinition(features[index], edit.changes || {});
        }
        features = features.filter(feature => feature && feature.status === "APPLIED");
        if (!features.length) throw new Error("No APPLIED CUTOUT features are available to rebuild.");
        features.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")) ||
            String(a.id || "").localeCompare(String(b.id || "")));

        let rebuilt = createCutoutSourceMesh(target, snapshot);
        const appliedFeatures = [];
        try {
            for (const feature of features) {
                const validation = validateCutoutFeatureDefinition(feature);
                if (!validation.valid) throw new Error("Invalid CUTOUT feature " + feature.id + ": " + validation.errors.join(" "));
                const profile = makeCutoutReplayProfile(feature);
                const parameters = feature.parameters || {};
                const depthMode = String(parameters.depthMode || feature.depthMode || "DEPTH").toUpperCase();
                const mode = depthMode === "THROUGH" || depthMode === "THROUGH_ALL" ? "THROUGH_ALL" : "DEPTH";
                const workPlane = feature.workPlane || {};
                const normal = Array.isArray(workPlane.normal) ? workPlane.normal : null;
                if (!normal || normal.length < 3 || !normal.slice(0, 3).every(v => Number.isFinite(Number(v)))) {
                    throw new Error("CUTOUT feature " + feature.id + " has no valid stored work-plane normal.");
                }
                const options = {
                    mode,
                    depth: mode === "DEPTH" ? Number(parameters.depth != null ? parameters.depth : feature.depth) : undefined,
                    slotWidth: Number(parameters.slotWidth != null ? parameters.slotWidth : feature.slotWidth),
                    arcCutoutMode: String(parameters.arcCutoutMode || feature.profileData.arcCutoutMode || "SLOT").toUpperCase(),
                    faceNormal: { x: Number(normal[0]), y: Number(normal[1]), z: Number(normal[2]) }
                };
                const result = await cutoutFromProfile(rebuilt, profile, options);
                if (!result || result.ok !== true || !result.mesh) {
                    throw new Error("OCCT did not return a valid result while replaying feature " + feature.id + ".");
                }
                const next = result.mesh;
                next.position.set(0, 0, 0);
                next.rotation.set(0, 0, 0);
                next.scale.set(1, 1, 1);
                next.updateMatrix();
                next.updateMatrixWorld(true);
                const changes = {
                    status: "APPLIED",
                    depthMode: result.mode,
                    depth: result.depth,
                    parameters: Object.assign({}, feature.parameters || {}, {
                        depthMode: result.mode,
                        depth: result.depth,
                        slotWidth: options.slotWidth || null,
                        arcCutoutMode: options.arcCutoutMode
                    }),
                    result: {
                        volume: result.volume,
                        solidCount: result.solidCount,
                        profileType: result.profileType,
                        exactAnalyticProfile: result.exactAnalyticProfile === true
                    },
                    resultVolume: result.volume,
                    solidCount: result.solidCount,
                    lastError: null
                };
                appliedFeatures.push(updateCutoutFeatureDefinition(feature, changes));
                rebuilt = next;
            }

            const finalMesh = rebuilt;
            finalMesh.uuid = target.uuid;
            finalMesh.name = target.name || "CUTOUT Solid";
            finalMesh.userData = Object.assign({}, finalMesh.userData || {}, target.userData || {}, {
                type: "solid",
                closed: true,
                is3D: true,
                geometryEngine: "occt-wasm",
                booleanOperation: "cutout",
                cutoutSourceSnapshot: snapshot,
                cutoutFeatures: featureDefinitions.map(original => {
                    const updated = appliedFeatures.find(item => item.id === original.id);
                    return updated || cloneFeatureValue(original);
                })
            });
            return {
                ok: true,
                mesh: finalMesh,
                features: finalMesh.userData.cutoutFeatures,
                appliedCount: appliedFeatures.length,
                volume: finalMesh.userData.occtVolume,
                solidCount: finalMesh.userData.occtSolidCount
            };
        } catch (error) {
            if (rebuilt && rebuilt !== target && rebuilt.geometry && typeof rebuilt.geometry.dispose === "function") {
                // The currently displayed target is never touched on a failed replay.
                rebuilt.geometry.dispose();
            }
            throw error;
        }
    }

    const cutoutFeatureManager = Object.freeze({
        schemaVersion: 1,
        create: createCutoutFeatureDefinition,
        update: updateCutoutFeatureDefinition,
        validate: validateCutoutFeatureDefinition,
        rebuild: rebuildCutoutFeatures,
        apply: async function (target, profile, definition, options) {
            const validation = validateCutoutFeatureDefinition(definition);
            if (!validation.valid) throw new Error("Invalid CUTOUT feature: " + validation.errors.join(" "));
            if (!target || target.uuid !== definition.targetSolidId || !profile || profile.uuid !== definition.profileId) {
                throw new Error("CUTOUT feature references do not match the supplied target and profile.");
            }
            return cutoutFromProfile(target, profile, options || {});
        }
    });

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

    // Non-destructive B-Rep face inspection. Returned coordinates are mapped
    // from OCCT (x,y,z) back to SAFAR EDGE / Three.js (x,z,y).
    async function inspectFaces(object, options) {
        options = options || {};
        const kernel = await getKernel();
        const shape = object && object.isObject3D
            ? await objectToShape(object, kernel)
            : object;

        if (!shape || (typeof kernel.isNull === "function" && kernel.isNull(shape))) {
            throw new TypeError("A valid OCCT solid or CAD object is required.");
        }

        const maxFaces = Number.isFinite(options.maxFaces)
            ? Math.max(1, Math.floor(options.maxFaces))
            : 20000;
        const faceCount = Number(kernel.subShapeCount(shape, "face"));
        if (!Number.isFinite(faceCount) || faceCount < 1) {
            throw new Error("OCCT shape contains no inspectable faces.");
        }
        if (faceCount > maxFaces) {
            throw new Error("Face inspection limit exceeded: " + faceCount + " faces; limit is " + maxFaces + ".");
        }

        const faces = kernel.getSubShapes(shape, "face");
        if (!Array.isArray(faces)) {
            throw new Error("OCCT getSubShapes('face') did not return a face array.");
        }

        const safeVec = (value) => {
            if (Array.isArray(value) || ArrayBuffer.isView(value)) {
                return { x: Number(value[0]), y: Number(value[1]), z: Number(value[2]) };
            }
            return value && typeof value === "object"
                ? { x: Number(value.x), y: Number(value.y), z: Number(value.z) }
                : null;
        };
        const toThreeVec = (value) => {
            const v = safeVec(value);
            return v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)
                ? { x: v.x, y: v.z, z: v.y }
                : null;
        };
        const toThreeBounds = (box) => box && ({
            min: { x: Number(box.xmin), y: Number(box.zmin), z: Number(box.ymin) },
            max: { x: Number(box.xmax), y: Number(box.zmax), z: Number(box.ymax) }
        });

        const results = [];
        const totalsBySurfaceType = Object.create(null);
        let totalAreaMm2 = 0;
        let failedFaces = 0;

        try {
            for (let i = 0; i < faces.length; i++) {
                const face = faces[i];
                let adjacent = [];
                try {
                    const surfaceType = String(kernel.surfaceType(face) || "unknown");
                    const orientation = String(kernel.shapeOrientation(face) || "unknown");
                    const areaMm2 = Number(kernel.getSurfaceArea(face));
                    const centerOcct = kernel.getSurfaceCenterOfMass(face);
                    const uv = kernel.uvBounds(face);
                    let normalOcct = null;
                    let normalError = null;

                    if (uv && Number.isFinite(uv.uMin) && Number.isFinite(uv.uMax) &&
                        Number.isFinite(uv.vMin) && Number.isFinite(uv.vMax)) {
                        try {
                            normalOcct = kernel.surfaceNormal(
                                face,
                                (uv.uMin + uv.uMax) / 2,
                                (uv.vMin + uv.vMax) / 2
                            );
                        } catch (error) {
                            normalError = error && error.message ? error.message : String(error);
                        }
                    }

                    let normal = safeVec(normalOcct);
                    if (normal && orientation === "reversed") {
                        normal = { x: -normal.x, y: -normal.y, z: -normal.z };
                    }

                    let surfaceData = null;
                    try { surfaceData = kernel.surfaceData(face); } catch (_) { /* optional diagnostic */ }

                    try {
                        adjacent = kernel.adjacentFaces(shape, face) || [];
                    } catch (_) {
                        adjacent = [];
                    }

                    const faceArea = Number.isFinite(areaMm2) && areaMm2 >= 0 ? areaMm2 : null;
                    if (faceArea !== null) {
                        totalAreaMm2 += faceArea;
                        totalsBySurfaceType[surfaceType] =
                            (totalsBySurfaceType[surfaceType] || 0) + faceArea;
                    }

                    let edgeCount = null;
                    try { edgeCount = Number(kernel.subShapeCount(face, "edge")); } catch (_) { /* optional */ }

                    let hash = null;
                    try { hash = Number(kernel.hashCode(face, 2147483647)); } catch (_) { /* optional */ }

                    let bbox = null;
                    try { bbox = toThreeBounds(kernel.getBoundingBox(face)); } catch (_) { /* optional */ }

                    results.push({
                        faceIndex: i,
                        faceHash: Number.isFinite(hash) ? hash : null,
                        surfaceType: surfaceType,
                        orientation: orientation,
                        areaMm2: faceArea,
                        areaM2: faceArea === null ? null : faceArea / 1000000,
                        center: toThreeVec(centerOcct),
                        normal: toThreeVec(normal),
                        uvBounds: uv || null,
                        edgeCount: Number.isFinite(edgeCount) ? edgeCount : null,
                        adjacentFaceCount: Array.isArray(adjacent) ? adjacent.length : 0,
                        boundingBox: bbox,
                        surfaceData: surfaceData || null,
                        normalError: normalError
                    });
                } catch (error) {
                    failedFaces++;
                    results.push({
                        faceIndex: i,
                        inspectionError: error && error.message ? error.message : String(error)
                    });
                } finally {
                    if (Array.isArray(adjacent)) {
                        adjacent.forEach(item => releaseIfSupported(kernel, item));
                    }
                    releaseIfSupported(kernel, face);
                }
            }
        } finally {
            // getSubShapes returns independently-owned face handles. Each is
            // released above; the cached parent shape remains owned by the engine.
        }

        const surfaceSummary = Object.keys(totalsBySurfaceType).sort().map(type => ({
            surfaceType: type,
            faceAreaMm2: totalsBySurfaceType[type],
            faceAreaM2: totalsBySurfaceType[type] / 1000000
        }));

        return {
            ok: failedFaces === 0,
            version: "20261214-face-inspection-1",
            kernel: "OCCT",
            objectName: object && object.name ? object.name : null,
            faceCount: faceCount,
            inspectedFaceCount: results.filter(row => row.surfaceType).length,
            failedFaceCount: failedFaces,
            totalAreaMm2: totalAreaMm2,
            totalAreaM2: totalAreaMm2 / 1000000,
            coordinateSystem: "SAFAR EDGE / Three.js (x,y,z); converted from OCCT (x,z,y)",
            surfaceSummary: surfaceSummary,
            faces: results,
            note: "Diagnostic only. Face regions are not yet merged or classified for shuttering; no CAD geometry or quantity is modified. Mesh-derived solids may report one planar B-Rep face per source triangle."
        };
    }


    /**
     * Phase 4C: build a diagnostic face-region model by asking OCCT to unify
     * connected faces on the same geometric domain. The source/cached shape is
     * never modified; the temporary unified result is always released.
     */
    async function groupCoplanarFaces(object, options) {
        options = options || {};
        const kernel = await getKernel();
        const sourceShape = object && object.isObject3D
            ? await objectToShape(object, kernel)
            : object;

        if (!sourceShape || (typeof kernel.isNull === "function" && kernel.isNull(sourceShape))) {
            throw new TypeError("A valid OCCT solid or CAD object is required.");
        }
        if (typeof kernel.unifySameDomain !== "function") {
            throw new Error("This OCCT-WASM build does not expose unifySameDomain().");
        }

        const maxFaces = Number.isFinite(options.maxFaces)
            ? Math.max(1, Math.floor(options.maxFaces))
            : 20000;
        const originalFaceCount = Number(kernel.subShapeCount(sourceShape, "face"));
        if (!Number.isFinite(originalFaceCount) || originalFaceCount < 1) {
            throw new Error("OCCT shape contains no faces to group.");
        }
        if (originalFaceCount > maxFaces) {
            throw new Error("Face grouping limit exceeded: " + originalFaceCount + " faces; limit is " + maxFaces + ".");
        }

        let groupedShape = null;
        try {
            groupedShape = await kernel.unifySameDomain(sourceShape);
            if (!groupedShape || (typeof kernel.isNull === "function" && kernel.isNull(groupedShape))) {
                throw new Error("OCCT unifySameDomain() returned an empty shape.");
            }

            const groupedFaceCount = Number(kernel.subShapeCount(groupedShape, "face"));
            const faces = kernel.getSubShapes(groupedShape, "face");
            if (!Array.isArray(faces)) {
                throw new Error("OCCT could not return the grouped face list.");
            }

            const safeVec = value => {
                if (Array.isArray(value) || ArrayBuffer.isView(value)) {
                    return { x: Number(value[0]), y: Number(value[1]), z: Number(value[2]) };
                }
                return value && typeof value === "object"
                    ? { x: Number(value.x), y: Number(value.y), z: Number(value.z) }
                    : null;
            };
            const toThreeVec = value => {
                const v = safeVec(value);
                return v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)
                    ? { x: v.x, y: v.z, z: v.y }
                    : null;
            };
            const toThreeBounds = box => box && ({
                min: { x: Number(box.xmin), y: Number(box.zmin), z: Number(box.ymin) },
                max: { x: Number(box.xmax), y: Number(box.zmax), z: Number(box.ymax) }
            });

            const regions = [];
            const surfaceCounts = Object.create(null);
            let totalAreaMm2 = 0;
            let failedFaces = 0;

            for (let i = 0; i < faces.length; i++) {
                const face = faces[i];
                let adjacent = [];
                try {
                    const surfaceType = String(kernel.surfaceType(face) || "unknown");
                    const orientation = String(kernel.shapeOrientation(face) || "unknown");
                    const areaMm2 = Number(kernel.getSurfaceArea(face));
                    const center = kernel.getSurfaceCenterOfMass(face);
                    const surfaceData = kernel.surfaceData(face);
                    const uv = kernel.uvBounds(face);
                    let normal = null;

                    if (uv && Number.isFinite(uv.uMin) && Number.isFinite(uv.uMax) &&
                        Number.isFinite(uv.vMin) && Number.isFinite(uv.vMax)) {
                        try {
                            normal = kernel.surfaceNormal(
                                face,
                                (uv.uMin + uv.uMax) / 2,
                                (uv.vMin + uv.vMax) / 2
                            );
                        } catch (_) {}
                    }
                    normal = safeVec(normal || (surfaceData && surfaceData.normal));
                    if (normal && orientation === "reversed") {
                        normal = { x: -normal.x, y: -normal.y, z: -normal.z };
                    }

                    adjacent = kernel.adjacentFaces(groupedShape, face) || [];
                    const edgeCount = Number(kernel.subShapeCount(face, "edge"));
                    const hash = Number(kernel.hashCode(face, 2147483647));
                    const bbox = kernel.getBoundingBox(face);

                    if (!Number.isFinite(areaMm2) || areaMm2 < 0) {
                        throw new Error("OCCT returned an invalid face area.");
                    }
                    totalAreaMm2 += areaMm2;
                    surfaceCounts[surfaceType] = (surfaceCounts[surfaceType] || 0) + 1;

                    const adjacentFaceHashes = Array.isArray(adjacent)
                        ? adjacent.map(item => {
                            try {
                                const value = Number(kernel.hashCode(item, 2147483647));
                                return Number.isFinite(value) ? value : null;
                            } catch (_) { return null; }
                        }).filter(value => value !== null)
                        : [];

                    regions.push({
                        regionIndex: i,
                        faceHash: Number.isFinite(hash) ? hash : null,
                        adjacentFaceHashes,
                        surfaceType,
                        orientation,
                        areaMm2,
                        areaM2: areaMm2 / 1000000,
                        center: toThreeVec(center),
                        normal: toThreeVec(normal),
                        edgeCount: Number.isFinite(edgeCount) ? edgeCount : null,
                        adjacentFaceCount: Array.isArray(adjacent) ? adjacent.length : 0,
                        boundingBox: toThreeBounds(bbox),
                        surfaceData: surfaceData || null
                    });
                } catch (error) {
                    failedFaces++;
                    regions.push({
                        regionIndex: i,
                        inspectionError: error && error.message ? error.message : String(error)
                    });
                } finally {
                    if (Array.isArray(adjacent)) {
                        adjacent.forEach(item => releaseIfSupported(kernel, item));
                    }
                    releaseIfSupported(kernel, face);
                }
            }

            const regionIndexByHash = new Map();
            regions.forEach(region => {
                if (Number.isFinite(region.faceHash)) regionIndexByHash.set(region.faceHash, region.regionIndex);
            });
            regions.forEach(region => {
                region.adjacentRegionIndices = Array.from(new Set(
                    (region.adjacentFaceHashes || [])
                        .map(hash => regionIndexByHash.get(hash))
                        .filter(index => Number.isInteger(index) && index !== region.regionIndex)
                )).sort((a, b) => a - b);
            });

            let originalAreaMm2 = null;
            try { originalAreaMm2 = Number(kernel.getSurfaceArea(sourceShape)); } catch (_) {}
            const areaDifferenceMm2 = Number.isFinite(originalAreaMm2)
                ? totalAreaMm2 - originalAreaMm2
                : null;

            return {
                ok: failedFaces === 0,
                version: "20261214-coplanar-face-groups-1",
                kernel: "OCCT",
                objectName: object && object.name ? object.name : null,
                originalFaceCount,
                groupedFaceCount,
                mergedFaceCount: Math.max(0, originalFaceCount - groupedFaceCount),
                reductionPercent: originalFaceCount > 0
                    ? (Math.max(0, originalFaceCount - groupedFaceCount) / originalFaceCount) * 100
                    : 0,
                inspectedRegionCount: regions.filter(region => !region.inspectionError).length,
                failedRegionCount: failedFaces,
                originalAreaM2: Number.isFinite(originalAreaMm2) ? originalAreaMm2 / 1000000 : null,
                groupedAreaM2: totalAreaMm2 / 1000000,
                areaDifferenceM2: Number.isFinite(areaDifferenceMm2) ? areaDifferenceMm2 / 1000000 : null,
                surfaceTypes: surfaceCounts,
                regions,
                note: "Diagnostic only. OCCT unifies connected same-domain faces on a temporary shape. Original CAD geometry, concrete quantities, Boolean cutouts and shuttering worksheet are not modified. Review area difference and region boundaries before using these regions for takeoff."
            };
        } finally {
            releaseIfSupported(kernel, groupedShape);
        }
    }

    /**
     * Phase 4D-1: non-destructive topology audit of the Phase 4C grouped faces.
     * Builds a face-adjacency graph from OCCT shared-edge relationships. This
     * reports topology only; it does not decide whether a face needs formwork.
     */
    async function auditFaceTopology(object, options) {
        const grouped = await groupCoplanarFaces(object, options || {});
        const regions = Array.isArray(grouped.regions) ? grouped.regions : [];
        const validRegions = regions.filter(region => !region.inspectionError);
        const adjacency = new Map();
        validRegions.forEach(region => {
            adjacency.set(region.regionIndex, new Set(region.adjacentRegionIndices || []));
        });

        let directedLinks = 0;
        let asymmetricLinks = 0;
        adjacency.forEach((neighbors, index) => {
            neighbors.forEach(neighbor => {
                directedLinks++;
                const reverse = adjacency.get(neighbor);
                if (!reverse || !reverse.has(index)) asymmetricLinks++;
            });
        });

        const visited = new Set();
        const components = [];
        adjacency.forEach((_, start) => {
            if (visited.has(start)) return;
            const stack = [start];
            const members = [];
            visited.add(start);
            while (stack.length) {
                const current = stack.pop();
                members.push(current);
                (adjacency.get(current) || new Set()).forEach(next => {
                    if (!visited.has(next) && adjacency.has(next)) {
                        visited.add(next);
                        stack.push(next);
                    }
                });
            }
            components.push(members.sort((a, b) => a - b));
        });

        const degreeCounts = Object.create(null);
        let isolatedRegionCount = 0;
        let maxAdjacentRegionCount = 0;
        regions.forEach(region => {
            const degree = (region.adjacentRegionIndices || []).length;
            degreeCounts[degree] = (degreeCounts[degree] || 0) + 1;
            if (degree === 0 && !region.inspectionError) isolatedRegionCount++;
            maxAdjacentRegionCount = Math.max(maxAdjacentRegionCount, degree);
            region.connectedComponent = components.findIndex(component => component.includes(region.regionIndex));
        });

        return {
            ok: grouped.ok && asymmetricLinks === 0,
            version: "20261214-face-topology-audit-1",
            objectName: grouped.objectName,
            sourceFaceCount: grouped.originalFaceCount,
            groupedRegionCount: grouped.groupedFaceCount,
            inspectedRegionCount: grouped.inspectedRegionCount,
            failedRegionCount: grouped.failedRegionCount,
            connectedComponentCount: components.length,
            isolatedRegionCount,
            directedAdjacencyLinkCount: directedLinks,
            asymmetricAdjacencyLinkCount: asymmetricLinks,
            maxAdjacentRegionCount,
            adjacencyDegreeSummary: degreeCounts,
            originalAreaM2: grouped.originalAreaM2,
            groupedAreaM2: grouped.groupedAreaM2,
            areaDifferenceM2: grouped.areaDifferenceM2,
            regions,
            components,
            note: "Phase 4D-1 diagnostic only. Adjacency is derived from OCCT shared-edge topology between grouped faces. Component membership and adjacency do not classify exposure, support, concrete contact, or shuttering requirements. No CAD geometry, Boolean features, concrete quantities, or worksheets are modified."
        };
    }


    /**
     * Phase 4A restoration: exact OCCT distance/common measurement.
     * Distances are in model units (mm); areas in mm²; volumes in mm³.
     * No source object or cached shape is modified.
     */
    async function measureContact(objectA, objectB, toleranceMm) {
        const kernel = await getKernel();
        const tolerance = Number.isFinite(Number(toleranceMm))
            ? Math.max(0, Number(toleranceMm)) : 0.5;
        const shapeA = await objectToShape(objectA, kernel);
        const shapeB = await objectToShape(objectB, kernel);

        const distanceMm = Number(kernel.distanceBetween(shapeA, shapeB));
        if (!Number.isFinite(distanceMm)) {
            throw new Error("OCCT returned an invalid distance between the selected solids.");
        }
        if (distanceMm > tolerance) {
            return {
                ok: true, status: "SEPARATE", distanceMm,
                commonAreaMm2: 0, commonVolumeMm3: 0,
                contactFacePairCount: 0, toleranceMm: tolerance,
                method: "solid-distance-and-face-common"
            };
        }

        // A Boolean common of two solids is volume-oriented. Two solids that
        // touch only along a face can therefore produce a null/zero-volume
        // result. Check volumetric overlap first, then intersect their
        // individual B-Rep faces to detect a shared 2D contact region.
        let solidCommon = null;
        let commonVolumeMm3 = 0;
        try {
            solidCommon = kernel.common(shapeA, shapeB);
            if (solidCommon &&
                !(typeof kernel.isNull === "function" && kernel.isNull(solidCommon))) {
                commonVolumeMm3 = Math.max(
                    0, Number(kernel.getVolume(solidCommon)) || 0
                );
            }
        } catch (_) {
            // Face-level test below remains useful when the solid common
            // operation cannot represent a zero-thickness contact.
        } finally {
            releaseIfSupported(kernel, solidCommon);
        }

        if (commonVolumeMm3 > 1e-3) {
            return {
                ok: true, status: "OVERLAP", distanceMm,
                commonAreaMm2: 0, commonVolumeMm3,
                contactFacePairCount: 0, toleranceMm: tolerance,
                method: "solid-volume-common"
            };
        }

        const facesA = kernel.getSubShapes(shapeA, "face");
        const facesB = kernel.getSubShapes(shapeB, "face");
        if (!Array.isArray(facesA) || !Array.isArray(facesB)) {
            (Array.isArray(facesA) ? facesA : []).forEach(f => releaseIfSupported(kernel, f));
            (Array.isArray(facesB) ? facesB : []).forEach(f => releaseIfSupported(kernel, f));
            return {
                ok: false, status: "UNRESOLVED", distanceMm,
                commonAreaMm2: 0, commonVolumeMm3,
                contactFacePairCount: 0, toleranceMm: tolerance,
                reason: "OCCT could not enumerate face subshapes.",
                method: "solid-distance-and-face-common"
            };
        }

        const boxesA = [];
        const boxesB = [];
        const normalsA = [];
        const normalsB = [];
        const faceAreaThresholdMm2 = 1e-4;
        const maxFacePairChecks = 50000;
        let facePairChecks = 0;
        let commonAreaMm2 = 0;
        let contactFacePairCount = 0;
        let faceCheckErrors = 0;

        const readFaceData = (face, boxes, normals, index) => {
            let box = null;
            let normal = null;
            try { box = kernel.getBoundingBox(face); } catch (_) {}
            try {
                const uv = kernel.uvBounds(face);
                if (uv && Number.isFinite(uv.uMin) && Number.isFinite(uv.uMax) &&
                    Number.isFinite(uv.vMin) && Number.isFinite(uv.vMax)) {
                    normal = kernel.surfaceNormal(
                        face,
                        (uv.uMin + uv.uMax) / 2,
                        (uv.vMin + uv.vMax) / 2
                    );
                    if (String(kernel.shapeOrientation(face)) === "reversed" && normal) {
                        const n = Array.isArray(normal) || ArrayBuffer.isView(normal)
                            ? Array.from(normal) : [normal.x, normal.y, normal.z];
                        normal = n.map(v => -Number(v));
                    }
                }
            } catch (_) {}
            boxes[index] = box;
            normals[index] = normal;
        };

        const boxesOverlap = (a, b, pad) => {
            if (!a || !b) return true; // Do not reject a pair if OCCT omitted its box.
            return Number(a.xmin) <= Number(b.xmax) + pad &&
                Number(a.xmax) + pad >= Number(b.xmin) &&
                Number(a.ymin) <= Number(b.ymax) + pad &&
                Number(a.ymax) + pad >= Number(b.ymin) &&
                Number(a.zmin) <= Number(b.zmax) + pad &&
                Number(a.zmax) + pad >= Number(b.zmin);
        };

        try {
            facesA.forEach((face, i) => readFaceData(face, boxesA, normalsA, i));
            facesB.forEach((face, i) => readFaceData(face, boxesB, normalsB, i));

            for (let i = 0; i < facesA.length; i++) {
                for (let j = 0; j < facesB.length; j++) {
                    if (!boxesOverlap(boxesA[i], boxesB[j], tolerance)) continue;
                    facePairChecks++;
                    if (facePairChecks > maxFacePairChecks) {
                        return {
                            ok: false, status: "UNRESOLVED", distanceMm,
                            commonAreaMm2, commonVolumeMm3, contactFacePairCount,
                            facePairChecks, faceCheckErrors,
                            toleranceMm: tolerance,
                            reason: "Face-pair check limit exceeded.",
                            method: "solid-distance-and-face-common"
                        };
                    }

                    let pairCommon = null;
                    try {
                        pairCommon = kernel.common(facesA[i], facesB[j]);
                        if (!pairCommon ||
                            (typeof kernel.isNull === "function" && kernel.isNull(pairCommon))) {
                            continue;
                        }
                        const area = Math.max(
                            0, Number(kernel.getSurfaceArea(pairCommon)) || 0
                        );
                        const volume = Math.max(
                            0, Number(kernel.getVolume(pairCommon)) || 0
                        );

                        // Face/face common should be a 2D region. A positive
                        // area with negligible volume is verified face contact.
                        if (area > faceAreaThresholdMm2 && volume <= 1e-3) {
                            commonAreaMm2 += area;
                            contactFacePairCount++;
                        }
                    } catch (_) {
                        faceCheckErrors++;
                    } finally {
                        releaseIfSupported(kernel, pairCommon);
                    }
                }
            }
        } finally {
            facesA.forEach(face => releaseIfSupported(kernel, face));
            facesB.forEach(face => releaseIfSupported(kernel, face));
        }

        let status = "NEAR_CONTACT";
        if (commonAreaMm2 > faceAreaThresholdMm2) status = "FACE_CONTACT";
        else if (faceCheckErrors > 0) status = "UNRESOLVED";

        return {
            ok: faceCheckErrors === 0,
            status,
            distanceMm,
            commonAreaMm2,
            commonVolumeMm3,
            contactFacePairCount,
            facePairChecks,
            faceCheckErrors,
            toleranceMm: tolerance,
            method: "solid-distance-and-face-common",
            note: "Face contact is measured by intersecting individual B-Rep face pairs because a solid/solid Boolean common may return no volumetric shape for zero-thickness shared-face contact. A positive shared face area is required for FACE_CONTACT."
        };
    }

    function occtBoxGap(a, b) {
        if (!a || !b) return null;
        const dx = Math.max(0, Number(a.xmin) - Number(b.xmax), Number(b.xmin) - Number(a.xmax));
        const dy = Math.max(0, Number(a.ymin) - Number(b.ymax), Number(b.ymin) - Number(a.ymax));
        const dz = Math.max(0, Number(a.zmin) - Number(b.zmax), Number(b.zmin) - Number(a.zmax));
        return Math.hypot(dx, dy, dz);
    }

    /**
     * Phase 4D-2: classify each grouped boundary face against other visible
     * solid CAD objects. A single fused solid's concave boundary faces remain
     * boundary faces; only verified coincident support contact is deducted.
     * Near contacts and Boolean overlaps are deliberately unresolved.
     */
    async function classifyFaceExposure(object, options) {
        options = options || {};
        if (!object || !object.isObject3D) {
            throw new TypeError("A valid Three.js CAD solid is required.");
        }
        const kernel = await getKernel();
        const toleranceMm = Number.isFinite(Number(options.toleranceMm))
            ? Math.max(0, Number(options.toleranceMm)) : 0.5;
        const contactAreaThresholdMm2 = Number.isFinite(Number(options.contactAreaThresholdMm2))
            ? Math.max(0, Number(options.contactAreaThresholdMm2)) : 1.0;
        const maxCandidates = Number.isFinite(Number(options.maxCandidates))
            ? Math.max(1, Math.floor(Number(options.maxCandidates))) : 100;
        const sourceShape = await objectToShape(object, kernel);
        let groupedShape = null;
        const faceHandles = [];
        const candidateShapes = [];
        const skippedCandidates = [];
        try {
            if (typeof kernel.unifySameDomain !== "function") {
                throw new Error("OCCT unifySameDomain() is unavailable.");
            }
            groupedShape = await kernel.unifySameDomain(sourceShape);
            if (!groupedShape || (typeof kernel.isNull === "function" && kernel.isNull(groupedShape))) {
                throw new Error("OCCT could not create grouped face regions.");
            }
            const faces = kernel.getSubShapes(groupedShape, "face");
            if (!Array.isArray(faces)) throw new Error("OCCT could not enumerate grouped faces.");
            faceHandles.push(...faces);

            const ctx = global.CAD && typeof global.CAD.createContext === "function"
                ? global.CAD.createContext() : null;
            const allObjects = ctx && typeof ctx.getObjects === "function"
                ? (ctx.getObjects() || []) : [];
            const others = allObjects.filter(candidate =>
                candidate && candidate !== object && candidate.isMesh &&
                candidate.geometry && candidate.visible !== false &&
                String(candidate.userData && candidate.userData.type || "").toLowerCase() === "solid"
            );

            for (const candidate of others) {
                if (candidateShapes.length >= maxCandidates) {
                    skippedCandidates.push({
                        name: candidate.name || candidate.uuid || "",
                        reason: "Candidate limit reached."
                    });
                    continue;
                }
                try {
                    const shape = await objectToShape(candidate, kernel);
                    candidateShapes.push({
                        object: candidate,
                        shape,
                        bbox: kernel.getBoundingBox(shape)
                    });
                } catch (error) {
                    skippedCandidates.push({
                        name: candidate.name || candidate.uuid || "",
                        reason: error && error.message ? error.message : String(error)
                    });
                }
            }

            const regions = [];
            let failedRegionCount = 0;
            for (let i = 0; i < faceHandles.length; i++) {
                const face = faceHandles[i];
                try {
                    const areaMm2 = Math.max(0, Number(kernel.getSurfaceArea(face)) || 0);
                    const hash = Number(kernel.hashCode(face, 2147483647));
                    const bbox = kernel.getBoundingBox(face);
                    const nearby = [];
                    let unresolvedReason = null;

                    for (const candidate of candidateShapes) {
                        const broadGap = occtBoxGap(bbox, candidate.bbox);
                        if (broadGap !== null && broadGap > toleranceMm) continue;
                        let distanceMm;
                        try {
                            distanceMm = Number(kernel.distanceBetween(face, candidate.shape));
                        } catch (error) {
                            unresolvedReason = error && error.message
                                ? error.message : "OCCT face-to-solid distance failed.";
                            continue;
                        }
                        if (!Number.isFinite(distanceMm)) {
                            unresolvedReason = "OCCT returned an invalid face-to-solid distance.";
                            continue;
                        }
                        if (distanceMm > toleranceMm) continue;

                        let commonShape = null;
                        try {
                            commonShape = kernel.common(face, candidate.shape);
                            const commonAreaMm2 = commonShape &&
                                !(typeof kernel.isNull === "function" && kernel.isNull(commonShape))
                                ? Math.max(0, Number(kernel.getSurfaceArea(commonShape)) || 0) : 0;
                            const commonVolumeMm3 = commonShape &&
                                !(typeof kernel.isNull === "function" && kernel.isNull(commonShape))
                                ? Math.max(0, Number(kernel.getVolume(commonShape)) || 0) : 0;
                            nearby.push({
                                objectUuid: candidate.object.uuid || "",
                                objectName: candidate.object.name || "",
                                distanceMm,
                                commonAreaMm2,
                                commonVolumeMm3
                            });
                        } catch (error) {
                            unresolvedReason = error && error.message
                                ? error.message : "OCCT face contact intersection failed.";
                        } finally {
                            releaseIfSupported(kernel, commonShape);
                        }
                    }

                    const overlap = nearby.find(item => item.commonVolumeMm3 > 1e-3);
                    const supported = nearby.filter(item =>
                        item.commonAreaMm2 >= contactAreaThresholdMm2 &&
                        item.commonVolumeMm3 <= 1e-3 &&
                        item.commonAreaMm2 >= areaMm2 - Math.max(contactAreaThresholdMm2, areaMm2 * 1e-5)
                    );
                    const partialContacts = nearby.filter(item =>
                        item.commonAreaMm2 >= contactAreaThresholdMm2 &&
                        item.commonVolumeMm3 <= 1e-3 &&
                        item.commonAreaMm2 < areaMm2 - Math.max(contactAreaThresholdMm2, areaMm2 * 1e-5)
                    );
                    let classification;
                    let reason;
                    if (overlap) {
                        classification = "UNRESOLVED";
                        reason = "A neighbouring solid overlaps this face; review the CAD solids.";
                    } else if (supported.length) {
                        classification = "SUPPORTED";
                        reason = "The full face area is coincident with a neighbouring solid, verified by OCCT common().";
                    } else if (partialContacts.length) {
                        classification = "UNRESOLVED";
                        reason = "Partial face contact detected. Split the face/contact region before deducting shuttering.";
                    } else if (unresolvedReason) {
                        classification = "UNRESOLVED";
                        reason = unresolvedReason;
                    } else if (nearby.length) {
                        classification = "UNRESOLVED";
                        reason = "A neighbouring solid is within tolerance but no reliable shared face area was found.";
                    } else {
                        classification = "EXPOSED";
                        reason = "No other visible solid was found in face contact within the configured tolerance.";
                    }

                    regions.push({
                        regionIndex: i,
                        faceHash: Number.isFinite(hash) ? hash : null,
                        areaMm2,
                        areaM2: areaMm2 / 1000000,
                        classification,
                        reason,
                        contactCandidates: nearby,
                        partialContactAreaM2: partialContacts.reduce(
                            (sum, item) => sum + item.commonAreaMm2, 0
                        ) / 1000000,
                        supportedBy: supported.map(item => ({
                            objectUuid: item.objectUuid,
                            objectName: item.objectName,
                            contactAreaM2: item.commonAreaMm2 / 1000000
                        }))
                    });
                } catch (error) {
                    failedRegionCount++;
                    regions.push({
                        regionIndex: i,
                        classification: "UNRESOLVED",
                        reason: error && error.message ? error.message : String(error)
                    });
                }
            }

            const counts = { EXPOSED: 0, SUPPORTED: 0, INTERNAL_INTERFACE: 0, UNRESOLVED: 0 };
            let exposedAreaM2 = 0, supportedAreaM2 = 0, unresolvedAreaM2 = 0;
            regions.forEach(region => {
                if (counts[region.classification] !== undefined) counts[region.classification]++;
                if (region.classification === "EXPOSED") exposedAreaM2 += region.areaM2 || 0;
                else if (region.classification === "SUPPORTED") supportedAreaM2 += region.areaM2 || 0;
                else if (region.classification === "UNRESOLVED") unresolvedAreaM2 += region.areaM2 || 0;
            });

            return {
                ok: failedRegionCount === 0 && skippedCandidates.length === 0,
                version: "20261214-face-exposure-classifier-1",
                objectName: object.name || null,
                toleranceMm,
                contactAreaThresholdMm2,
                sourceFaceCount: Number(kernel.subShapeCount(sourceShape, "face")),
                groupedRegionCount: regions.length,
                inspectedRegionCount: regions.length - failedRegionCount,
                failedRegionCount,
                candidateSolidCount: others.length,
                testedCandidateCount: candidateShapes.length,
                skippedCandidates,
                classificationCounts: counts,
                exposedAreaM2,
                supportedAreaM2,
                unresolvedAreaM2,
                regions,
                note: "Diagnostic only. EXPOSED means no verified contact was found against other visible solid objects; it does not mean every exposed face necessarily needs shuttering. SUPPORTED requires OCCT common face area. UNRESOLVED contacts and overlaps must be reviewed. A single fused solid's concave boundary faces remain boundary faces. No CAD geometry, Boolean features, concrete quantities, or worksheets are modified."
            };
        } finally {
            faceHandles.forEach(face => releaseIfSupported(kernel, face));
            releaseIfSupported(kernel, groupedShape);
        }
    }

    const engine = Object.freeze({
        name: "occt-wasm",
        version: "1.6.0-face-contact-pair-2",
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
        cutout: cutout,
        cutoutFromProfile: cutoutFromProfile,
        cutoutFeatures: cutoutFeatureManager,
        validateSolid: validateSolid,
        inspectFaces: inspectFaces,
        groupCoplanarFaces: groupCoplanarFaces,
        auditFaceTopology: auditFaceTopology,
        measureContact: measureContact,
        classifyFaceExposure: classifyFaceExposure,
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
