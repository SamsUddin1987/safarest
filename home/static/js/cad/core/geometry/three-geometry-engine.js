/*
 * SAFAR EDGE — Three.js Geometry Engine Adapter
 * Day 5: Geometry Engine Foundation
 *
 * Provides geometry construction and mesh measurement operations.
 * This adapter does not add objects to the CAD scene. Existing CAD commands
 * remain responsible for entity creation, history, selection and scene edits.
 *
 * Measurement convention:
 *   - Input geometry dimensions use the drawing's native length unit.
 *   - Default drawing unit is millimetres (mm).
 *   - Mesh volume is calculated from transformed triangles. It is meaningful
 *     as a solid volume only for closed, consistently oriented meshes.
 */

(function (global) {
    'use strict';

    const THREE = global.THREE;
    const manager = global.SafarEdgeGeometry;

    if (!THREE) {
        throw new Error('SAFAR EDGE Three Engine: THREE is unavailable.');
    }

    if (!manager) {
        throw new Error('SAFAR EDGE Three Engine: geometry manager is unavailable.');
    }

    const DEFAULT_COLOR = 0x8aa7bd;

    function finitePositive(value, name) {
        const number = Number(value);
        if (!Number.isFinite(number) || number <= 0) {
            throw new TypeError(name + ' must be a positive finite number.');
        }
        return number;
    }

    function finiteNumber(value, fallback, name) {
        if (value === undefined || value === null) return fallback;
        const number = Number(value);
        if (!Number.isFinite(number)) {
            throw new TypeError(name + ' must be a finite number.');
        }
        return number;
    }

    function makeMaterial(options) {
        const materialOptions = options || {};
        if (materialOptions.material && materialOptions.material.isMaterial) {
            return materialOptions.material;
        }

        return new THREE.MeshStandardMaterial({
            color: materialOptions.color === undefined ? DEFAULT_COLOR : materialOptions.color,
            metalness: finiteNumber(materialOptions.metalness, 0.18, 'metalness'),
            roughness: finiteNumber(materialOptions.roughness, 0.52, 'roughness'),
            side: materialOptions.side === undefined ? THREE.DoubleSide : materialOptions.side
        });
    }

    function applyMeshOptions(mesh, options) {
        options = options || {};
        const position = options.position || {};
        const rotation = options.rotation || {};
        const scale = options.scale || {};

        mesh.position.set(
            finiteNumber(position.x, 0, 'position.x'),
            finiteNumber(position.y, 0, 'position.y'),
            finiteNumber(position.z, 0, 'position.z')
        );

        mesh.rotation.set(
            finiteNumber(rotation.x, 0, 'rotation.x'),
            finiteNumber(rotation.y, 0, 'rotation.y'),
            finiteNumber(rotation.z, 0, 'rotation.z')
        );

        mesh.scale.set(
            finiteNumber(scale.x, 1, 'scale.x'),
            finiteNumber(scale.y, 1, 'scale.y'),
            finiteNumber(scale.z, 1, 'scale.z')
        );

        mesh.castShadow = options.castShadow !== false;
        mesh.receiveShadow = options.receiveShadow !== false;

        if (options.name) mesh.name = String(options.name);
        if (options.userData && typeof options.userData === 'object') {
            Object.assign(mesh.userData, options.userData);
        }

        mesh.updateMatrix();
        mesh.updateMatrixWorld(true);
        return mesh;
    }

    function createBoxGeometry(payload) {
        payload = payload || {};
        const width = finitePositive(payload.width, 'width');
        const depth = finitePositive(payload.depth, 'depth');
        const height = finitePositive(payload.height, 'height');
        const geometry = new THREE.BoxGeometry(width, depth, height);

        return {
            geometry: geometry,
            parameters: { width: width, depth: depth, height: height, unit: payload.unit || 'mm' }
        };
    }

    function createCylinderGeometry(payload) {
        payload = payload || {};
        const radiusTop = finitePositive(
            payload.radiusTop === undefined ? payload.radius : payload.radiusTop,
            'radiusTop'
        );
        const radiusBottom = finitePositive(
            payload.radiusBottom === undefined ? payload.radius : payload.radiusBottom,
            'radiusBottom'
        );
        const height = finitePositive(payload.height, 'height');
        const radialSegments = Math.max(3, Math.floor(
            finiteNumber(payload.radialSegments, 32, 'radialSegments')
        ));
        const geometry = new THREE.CylinderGeometry(
            radiusTop,
            radiusBottom,
            height,
            radialSegments,
            Math.max(1, Math.floor(finiteNumber(payload.heightSegments, 1, 'heightSegments'))),
            payload.openEnded === true
        );

        return {
            geometry: geometry,
            parameters: {
                radiusTop: radiusTop,
                radiusBottom: radiusBottom,
                height: height,
                radialSegments: radialSegments,
                openEnded: payload.openEnded === true,
                unit: payload.unit || 'mm'
            }
        };
    }

    function shapeFromPayload(payload) {
        if (payload.shape && payload.shape.isShape) {
            return payload.shape;
        }

        const points = payload.points;
        if (!Array.isArray(points) || points.length < 3) {
            throw new TypeError('Extrusion requires a THREE.Shape or at least three 2D points.');
        }

        const validator = global.SafarEdgeGeometryValidator;
        if (!validator || typeof validator.validateProfile2D !== 'function') {
            throw new Error('SAFAR EDGE Geometry Validator must load before the Three.js geometry engine.');
        }

        const profileCheck = validator.validateProfile2D(points);
        if (!profileCheck.valid) {
            throw new TypeError('Invalid extrusion profile: ' + profileCheck.errors.join(' '));
        }

        const validPoints = profileCheck.points;
        const shape = new THREE.Shape();
        validPoints.forEach(function (point, index) {
            const x = finiteNumber(point[0], NaN, 'point.x');
            const y = finiteNumber(point[1], NaN, 'point.y');
            if (index === 0) shape.moveTo(x, y);
            else shape.lineTo(x, y);
        });
        shape.closePath();
        return shape;
    }

    function createExtrusionGeometry(payload) {
        payload = payload || {};
        const shape = shapeFromPayload(payload);
        const depth = finitePositive(payload.depth, 'depth');
        const bevelEnabled = payload.bevelEnabled === true;
        const geometry = new THREE.ExtrudeGeometry(shape, {
            depth: depth,
            bevelEnabled: bevelEnabled,
            bevelThickness: bevelEnabled ? finiteNumber(payload.bevelThickness, 1, 'bevelThickness') : 0,
            bevelSize: bevelEnabled ? finiteNumber(payload.bevelSize, 1, 'bevelSize') : 0,
            bevelSegments: bevelEnabled ? Math.max(1, Math.floor(finiteNumber(payload.bevelSegments, 1, 'bevelSegments'))) : 0,
            steps: Math.max(1, Math.floor(finiteNumber(payload.steps, 1, 'steps'))),
            curveSegments: Math.max(3, Math.floor(finiteNumber(payload.curveSegments, 12, 'curveSegments')))
        });

        geometry.computeVertexNormals();
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();

        return {
            geometry: geometry,
            parameters: {
                depth: depth,
                bevelEnabled: bevelEnabled,
                steps: Math.max(1, Math.floor(finiteNumber(payload.steps, 1, 'steps'))),
                // Retain original straight-sided polygon vertices so analytical
                // area, perimeter and volume can be calculated independently
                // of the tessellated display mesh.
                points: Array.isArray(payload.points)
                    ? payload.points.map(function (point) {
                        return Array.isArray(point)
                            ? [Number(point[0]), Number(point[1])]
                            : [Number(point.x), Number(point.y)];
                    })
                    : null,
                unit: payload.unit || 'mm'
            }
        };
    }

    function createMeshFromGeometry(geometry, options) {
        if (!geometry || !geometry.isBufferGeometry) {
            throw new TypeError('createMesh requires a THREE.BufferGeometry.');
        }

        const mesh = new THREE.Mesh(geometry, makeMaterial(options));
        return applyMeshOptions(mesh, options);
    }

    function createAndRegister(payload, builder, type, defaultName) {
        payload = payload || {};
        const built = builder(payload);
        const mesh = createMeshFromGeometry(built.geometry, payload);

        const definition = manager.createDefinition({
            id: payload.geometryId,
            type: type,
            representation: 'mesh',
            name: payload.name || defaultName,
            engine: 'three',
            operation: 'three-' + type,
            category: payload.category || 'unclassified-solid',
            parameters: built.parameters,
            transform: {
                position: { x: mesh.position.x, y: mesh.position.y, z: mesh.position.z },
                rotation: { x: mesh.rotation.x, y: mesh.rotation.y, z: mesh.rotation.z },
                scale: { x: mesh.scale.x, y: mesh.scale.y, z: mesh.scale.z }
            },
            engineering: {
                category: payload.category || 'unclassified-solid',
                materialId: payload.materialId || null,
                levelId: payload.levelId || null,
                properties: payload.properties || {}
            }
        });

        manager.attach(mesh, definition);
        return mesh;
    }

    function getPositionAttribute(geometry) {
        if (!geometry || !geometry.getAttribute) return null;
        return geometry.getAttribute('position') || null;
    }

    function calculateMeshMetrics(mesh, options) {
        options = options || {};
        if (!mesh || !mesh.isObject3D || !mesh.geometry || !mesh.geometry.isBufferGeometry) {
            throw new TypeError('measure requires a THREE.Mesh with BufferGeometry.');
        }

        mesh.updateMatrixWorld(true);

        const geometry = mesh.geometry;
        const position = getPositionAttribute(geometry);
        if (!position || position.count < 3) {
            throw new Error('Mesh has no usable position vertices.');
        }

        const index = geometry.index;
        const triangleCount = index ? index.count / 3 : position.count / 3;
        if (!Number.isInteger(triangleCount)) {
            throw new Error('Mesh triangle data is incomplete.');
        }

        const a = new THREE.Vector3();
        const b = new THREE.Vector3();
        const c = new THREE.Vector3();
        const ab = new THREE.Vector3();
        const ac = new THREE.Vector3();

        let signedVolume = 0;
        let surfaceArea = 0;

        function vertexAt(vertexIndex, target) {
            target.fromBufferAttribute(position, vertexIndex);
            return target.applyMatrix4(mesh.matrixWorld);
        }

        for (let i = 0; i < triangleCount; i++) {
            const ia = index ? index.getX(i * 3) : i * 3;
            const ib = index ? index.getX(i * 3 + 1) : i * 3 + 1;
            const ic = index ? index.getX(i * 3 + 2) : i * 3 + 2;

            vertexAt(ia, a);
            vertexAt(ib, b);
            vertexAt(ic, c);

            ab.subVectors(b, a);
            ac.subVectors(c, a);
            surfaceArea += ab.cross(ac).length() * 0.5;

            signedVolume += a.dot(
                b.clone().cross(c)
            ) / 6;
        }

        const bounds = new THREE.Box3().setFromObject(mesh);
        const dimensions = new THREE.Vector3();
        bounds.getSize(dimensions);

        const unit = String(options.unit || 'mm').toLowerCase();
        let volumeM3 = null;
        let areaM2 = null;

        if (unit === 'mm') {
            volumeM3 = Math.abs(signedVolume) / 1e9;
            areaM2 = surfaceArea / 1e6;
        } else if (unit === 'm') {
            volumeM3 = Math.abs(signedVolume);
            areaM2 = surfaceArea;
        }

        return {
            source: 'three-triangle-mesh',
            dimensions: {
                x: dimensions.x,
                y: dimensions.y,
                z: dimensions.z
            },
            surfaceArea: surfaceArea,
            surfaceAreaM2: areaM2,
            signedVolume: signedVolume,
            volume: Math.abs(signedVolume),
            volumeM3: volumeM3,
            unit: options.unit || 'mm',
            triangleCount: triangleCount,
            volumeNote: 'Triangle-based mesh volume. Treat as an engineering solid quantity only when the mesh is closed, manifold and consistently oriented.'
        };
    }


    function polygonMetrics(points) {
        if (!Array.isArray(points) || points.length < 3) return null;

        let twiceArea = 0;
        let perimeter = 0;

        for (let i = 0; i < points.length; i++) {
            const current = points[i];
            const next = points[(i + 1) % points.length];

            if (
                !Array.isArray(current) || current.length < 2 ||
                !Array.isArray(next) || next.length < 2 ||
                !Number.isFinite(Number(current[0])) ||
                !Number.isFinite(Number(current[1])) ||
                !Number.isFinite(Number(next[0])) ||
                !Number.isFinite(Number(next[1]))
            ) {
                return null;
            }

            const x1 = Number(current[0]);
            const y1 = Number(current[1]);
            const x2 = Number(next[0]);
            const y2 = Number(next[1]);

            twiceArea += x1 * y2 - x2 * y1;
            perimeter += Math.hypot(x2 - x1, y2 - y1);
        }

        const area = Math.abs(twiceArea) / 2;
        if (!Number.isFinite(area) || area <= 0 || perimeter <= 0) return null;

        return { area: area, perimeter: perimeter };
    }

    function getUniformScale(mesh) {
        const sx = Math.abs(mesh.scale.x);
        const sy = Math.abs(mesh.scale.y);
        const sz = Math.abs(mesh.scale.z);
        const tolerance = 1e-8;

        if (
            Math.abs(sx - sy) > tolerance ||
            Math.abs(sy - sz) > tolerance
        ) {
            return null;
        }

        return sx;
    }

    function calculateAnalyticalMetrics(mesh, definition) {
        if (!definition || !definition.parameters) {
            return {
                available: false,
                method: 'none',
                reason: 'No engineering geometry definition is attached.'
            };
        }

        const p = definition.parameters;
        const unit = String(p.unit || 'mm').toLowerCase();
        if (unit !== 'mm' && unit !== 'm') {
            return {
                available: false,
                method: 'unsupported-unit',
                reason: 'Analytical calculations currently support mm and m.'
            };
        }

        const scale = getUniformScale(mesh);
        if (scale === null) {
            return {
                available: false,
                method: 'unsupported-nonuniform-scale',
                reason: 'Analytical area and volume are not reported for non-uniformly scaled primitives.'
            };
        }

        let volume = null;
        let surfaceArea = null;
        let method = null;
        let assumptions = [];

        if (definition.type === 'box') {
            const width = Number(p.width);
            const depth = Number(p.depth);
            const height = Number(p.height);

            if (![width, depth, height].every(function (v) {
                return Number.isFinite(v) && v > 0;
            })) {
                return { available: false, method: 'box', reason: 'Box dimensions are missing or invalid.' };
            }

            const x = width * scale;
            const y = depth * scale;
            const z = height * scale;

            volume = x * y * z;
            surfaceArea = 2 * (x * y + y * z + z * x);
            method = 'analytical-rectangular-prism';
        } else if (definition.type === 'cylinder') {
            const radiusTop = Number(
                p.radiusTop === undefined ? p.radius : p.radiusTop
            );
            const radiusBottom = Number(
                p.radiusBottom === undefined ? p.radius : p.radiusBottom
            );
            const height = Number(p.height);
            const openEnded = p.openEnded === true;

            if (
                !Number.isFinite(radiusTop) || radiusTop <= 0 ||
                !Number.isFinite(radiusBottom) || radiusBottom <= 0 ||
                !Number.isFinite(height) || height <= 0
            ) {
                return { available: false, method: 'cylinder', reason: 'Cylinder dimensions are missing or invalid.' };
            }

            if (openEnded) {
                return {
                    available: false,
                    method: 'analytical-cylinder',
                    reason: 'Open-ended cylinders are not closed solids.'
                };
            }

            const r1 = radiusTop * scale;
            const r2 = radiusBottom * scale;
            const h = height * scale;
            const slant = Math.hypot(h, r1 - r2);

            volume = Math.PI * h * (r1 * r1 + r1 * r2 + r2 * r2) / 3;
            surfaceArea = Math.PI * (r1 + r2) * slant +
                Math.PI * r1 * r1 + Math.PI * r2 * r2;
            method = radiusTop === radiusBottom
                ? 'analytical-cylinder'
                : 'analytical-conical-frustum';
        } else if (definition.type === 'extrusion') {
            if (p.bevelEnabled === true) {
                return {
                    available: false,
                    method: 'analytical-polygon-extrusion',
                    reason: 'Bevelled extrusions require a separate analytical boundary calculation.'
                };
            }

            const polygon = polygonMetrics(p.points);
            const depth = Number(p.depth);

            if (!polygon || !Number.isFinite(depth) || depth <= 0) {
                return {
                    available: false,
                    method: 'analytical-polygon-extrusion',
                    reason: 'A valid straight-sided polygon and positive depth are required.'
                };
            }

            const factor = scale;
            const baseArea = polygon.area * factor * factor;
            const perimeter = polygon.perimeter * factor;
            const extrusionDepth = depth * factor;

            volume = baseArea * extrusionDepth;
            surfaceArea = 2 * baseArea + perimeter * extrusionDepth;
            method = 'analytical-polygon-extrusion';
            assumptions.push('Straight-sided, closed, non-self-intersecting polygon without holes or bevels.');
        } else {
            return {
                available: false,
                method: 'unsupported-geometry',
                reason: 'No analytical formula is registered for geometry type "' + definition.type + '".'
            };
        }

        const toM3 = unit === 'mm' ? 1e9 : 1;
        const toM2 = unit === 'mm' ? 1e6 : 1;

        return {
            available: true,
            method: method,
            unit: unit,
            volume: volume,
            volumeM3: volume / toM3,
            surfaceArea: surfaceArea,
            surfaceAreaM2: surfaceArea / toM2,
            assumptions: assumptions
        };
    }

    function validateTriangleMesh(mesh) {
        if (
            !mesh || !mesh.geometry ||
            !mesh.geometry.isBufferGeometry
        ) {
            return {
                available: false,
                isClosedManifold: false,
                isValidClosedSolid: false,
                reason: 'A BufferGeometry mesh is required.'
            };
        }

        const geometry = mesh.geometry;
        const position = geometry.getAttribute('position');
        if (!position || position.count < 3) {
            return {
                available: true,
                isClosedManifold: false,
                isValidClosedSolid: false,
                reason: 'Position attribute is missing or incomplete.'
            };
        }

        const index = geometry.index;
        const triangleCount = index ? index.count / 3 : position.count / 3;
        if (!Number.isInteger(triangleCount)) {
            return {
                available: true,
                isClosedManifold: false,
                isValidClosedSolid: false,
                reason: 'Triangle index data is incomplete.'
            };
        }

        const tolerance = 1e-7;
        const edgeMap = new Map();
        const a = new THREE.Vector3();
        const b = new THREE.Vector3();
        const c = new THREE.Vector3();
        let degenerateTriangleCount = 0;

        function vertexKey(vertexIndex) {
            const v = new THREE.Vector3().fromBufferAttribute(position, vertexIndex);
            return [
                Math.round(v.x / tolerance),
                Math.round(v.y / tolerance),
                Math.round(v.z / tolerance)
            ].join(',');
        }

        function addDirectedEdge(from, to) {
            if (from === to) return;

            const forward = from < to;
            const key = forward ? from + '|' + to : to + '|' + from;
            let record = edgeMap.get(key);

            if (!record) {
                record = { count: 0, forward: 0, reverse: 0 };
                edgeMap.set(key, record);
            }

            record.count++;
            if (forward) record.forward++;
            else record.reverse++;
        }

        for (let i = 0; i < triangleCount; i++) {
            const ia = index ? index.getX(i * 3) : i * 3;
            const ib = index ? index.getX(i * 3 + 1) : i * 3 + 1;
            const ic = index ? index.getX(i * 3 + 2) : i * 3 + 2;

            a.fromBufferAttribute(position, ia);
            b.fromBufferAttribute(position, ib);
            c.fromBufferAttribute(position, ic);

            const area2 = b.clone().sub(a).cross(c.clone().sub(a)).length();
            if (!Number.isFinite(area2) || area2 <= 1e-12) {
                degenerateTriangleCount++;
            }

            const ka = vertexKey(ia);
            const kb = vertexKey(ib);
            const kc = vertexKey(ic);

            addDirectedEdge(ka, kb);
            addDirectedEdge(kb, kc);
            addDirectedEdge(kc, ka);
        }

        let boundaryEdgeCount = 0;
        let nonManifoldEdgeCount = 0;
        let orientationMismatchEdgeCount = 0;

        edgeMap.forEach(function (edge) {
            if (edge.count === 1) boundaryEdgeCount++;
            else if (edge.count !== 2) nonManifoldEdgeCount++;

            if (edge.count === 2 && (edge.forward !== 1 || edge.reverse !== 1)) {
                orientationMismatchEdgeCount++;
            }
        });

        const isClosedManifold =
            boundaryEdgeCount === 0 && nonManifoldEdgeCount === 0;

        const metrics = calculateMeshMetrics(mesh, {
            unit: mesh.userData &&
                mesh.userData.safarGeometry &&
                mesh.userData.safarGeometry.parameters &&
                mesh.userData.safarGeometry.parameters.unit
                ? mesh.userData.safarGeometry.parameters.unit
                : 'mm'
        });

        const hasNonZeroVolume = Math.abs(metrics.signedVolume) > 1e-12;
        const isValidClosedSolid =
            isClosedManifold &&
            orientationMismatchEdgeCount === 0 &&
            degenerateTriangleCount === 0 &&
            hasNonZeroVolume;

        return {
            available: true,
            isClosedManifold: isClosedManifold,
            isValidClosedSolid: isValidClosedSolid,
            boundaryEdgeCount: boundaryEdgeCount,
            nonManifoldEdgeCount: nonManifoldEdgeCount,
            orientationMismatchEdgeCount: orientationMismatchEdgeCount,
            degenerateTriangleCount: degenerateTriangleCount,
            triangleCount: triangleCount,
            signedVolume: metrics.signedVolume,
            note: 'Topology validation is based on position-welded triangle edges; it is a mesh diagnostic, not an OCCT B-Rep validity check.'
        };
    }

    function measureGeometry(mesh, options) {
        options = options || {};
        const definition = manager.getDefinition(mesh);
        const measurementOptions = Object.assign({}, options, {
            unit: options.unit || (
                definition && definition.parameters && definition.parameters.unit
                    ? definition.parameters.unit
                    : 'mm'
            )
        });
        const meshMetrics = calculateMeshMetrics(mesh, measurementOptions);
        const analytical = calculateAnalyticalMetrics(mesh, definition);
        const validation = validateTriangleMesh(mesh);

        let comparison = {
            available: false,
            reason: 'Analytical measurement is unavailable.'
        };

        if (analytical.available && meshMetrics.volumeM3 !== null) {
            const difference = meshMetrics.volumeM3 - analytical.volumeM3;
            const absoluteDifference = Math.abs(difference);
            const percentageDifference = analytical.volumeM3 === 0
                ? null
                : absoluteDifference / analytical.volumeM3 * 100;

            comparison = {
                available: true,
                analyticalVolumeM3: analytical.volumeM3,
                meshVolumeM3: meshMetrics.volumeM3,
                differenceM3: difference,
                absoluteDifferenceM3: absoluteDifference,
                percentageDifference: percentageDifference
            };
        }

        return Object.assign({}, meshMetrics, {
            analytical: analytical,
            validation: validation,
            comparison: comparison,
            quantityStatus: validation.isValidClosedSolid && analytical.available
                ? 'analytical-and-mesh-validated'
                : analytical.available
                    ? 'analytical-available-mesh-not-validated'
                    : 'mesh-estimate-only'
        });
    }

    function resolveCurrentLayer(options) {
        if (options && options.layer) return String(options.layer);

        if (
            global.CAD &&
            global.CAD.Dimension &&
            typeof global.CAD.Dimension.getCurrentLayer === 'function'
        ) {
            const layer = global.CAD.Dimension.getCurrentLayer();
            if (layer) return String(layer);
        }

        return '0';
    }

    function addToDrawing(object, options) {
        options = options || {};

        if (!object || !object.isObject3D || !object.isMesh) {
            throw new TypeError('addToDrawing requires a Three.js Mesh.');
        }

        if (!global.CAD || typeof global.CAD.createContext !== 'function') {
            throw new Error('SAFAR EDGE CAD context is unavailable.');
        }

        const context = global.CAD.createContext();
        const existing = context.getObjects();

        if (existing.includes(object)) {
            return object;
        }

        const layer = resolveCurrentLayer(options);

        // Keep the legacy CAD entity contract so existing selection,
        // grips, layer controls, side panels and project tools recognize it.
        object.userData = object.userData || {};
        Object.assign(object.userData, {
            type: 'solid',
            closed: options.closed !== false,
            is3D: true,
            layer: layer,
            colorMode: object.userData.colorMode || 'ByLayer'
        });

        if (object.userData.height === undefined) {
            const definition = manager.getDefinition(object);
            const parameters = definition ? definition.parameters : {};
            const height = Number(
                parameters.height !== undefined
                    ? parameters.height
                    : parameters.depth
            );
            if (Number.isFinite(height) && height > 0) {
                object.userData.height = height;
                object.userData.extrusionHeight = height;
            }
        }

        // Refresh the stored engineering transform after any caller changes.
        const definition = manager.getDefinition(object);
        if (definition) {
            manager.updateDefinition(object, {
                transform: {
                    position: {
                        x: object.position.x,
                        y: object.position.y,
                        z: object.position.z
                    },
                    rotation: {
                        x: object.rotation.x,
                        y: object.rotation.y,
                        z: object.rotation.z
                    },
                    scale: {
                        x: object.scale.x,
                        y: object.scale.y,
                        z: object.scale.z
                    }
                },
                engineering: {
                    category: definition.engineering.category || 'unclassified-solid',
                    materialId: definition.engineering.materialId || null,
                    levelId: definition.engineering.levelId || null,
                    phaseId: definition.engineering.phaseId || null,
                    properties: definition.engineering.properties || {}
                }
            });
        }

        // The existing CAD entity API adds the object to the scene and
        // drawnObjects, and records one normal Undo step when record=true.
        context.addEntity(object, options.record !== false);

        if (options.select === true && typeof context.setSelection === 'function') {
            context.clearSelection();
            context.setSelection([object]);
        }

        if (typeof global.SafarEdgeRefreshSidePanel === 'function') {
            global.SafarEdgeRefreshSidePanel();
        }

        return object;
    }

    function createInDrawing(builder, payload, options) {
        const object = builder(payload || {});
        return addToDrawing(object, options || {});
    }

    const engine = Object.freeze({
        name: 'three',
        version: '1.0.0',

        createBoxGeometry: createBoxGeometry,
        createCylinderGeometry: createCylinderGeometry,
        createExtrusionGeometry: createExtrusionGeometry,

        createMesh: createMeshFromGeometry,

        createBox: function (payload) {
            return createAndRegister(payload, createBoxGeometry, 'box', 'Box');
        },

        createCylinder: function (payload) {
            return createAndRegister(payload, createCylinderGeometry, 'cylinder', 'Cylinder');
        },

        createExtrusion: function (payload) {
            return createAndRegister(payload, createExtrusionGeometry, 'extrusion', 'Extrusion');
        },

        // CAD-integrated creation helpers. These use the existing CAD context
        // so new objects participate in normal selection and Undo/Redo.
        addToDrawing: addToDrawing,

        createBoxInDrawing: function (payload, options) {
            return createInDrawing(function (data) {
                return createAndRegister(data, createBoxGeometry, 'box', 'Box');
            }, payload, options);
        },

        createCylinderInDrawing: function (payload, options) {
            return createInDrawing(function (data) {
                return createAndRegister(data, createCylinderGeometry, 'cylinder', 'Cylinder');
            }, payload, options);
        },

        createExtrusionInDrawing: function (payload, options) {
            return createInDrawing(function (data) {
                return createAndRegister(data, createExtrusionGeometry, 'extrusion', 'Extrusion');
            }, payload, options);
        },

        measure: measureGeometry,
        measureMesh: calculateMeshMetrics,
        validateMesh: validateTriangleMesh,
        validateProfile: function (points, options) {
            return global.SafarEdgeGeometryValidator.validateProfile2D(points, options);
        },
        validateExtrusion: function (payload) {
            return global.SafarEdgeGeometryValidator.validateExtrusion(payload);
        },
        calculateAnalyticalMetrics: calculateAnalyticalMetrics,

        dispose: function (object) {
            if (!object) return false;
            if (object.parent) object.parent.remove(object);

            object.traverse(function (child) {
                if (child.geometry && typeof child.geometry.dispose === 'function') {
                    child.geometry.dispose();
                }
                if (child.material) {
                    const materials = Array.isArray(child.material) ? child.material : [child.material];
                    materials.forEach(function (material) {
                        if (material && typeof material.dispose === 'function') material.dispose();
                    });
                }
            });

            return true;
        }
    });

    manager.registerEngine('three', engine);

    global.SafarEdgeThreeGeometryEngine = engine;

})(window);
