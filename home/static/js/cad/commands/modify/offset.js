
/**
 * SAFAR EDGE CAD - OFFSET
 *
 * Supports:
 * LINE, RECTANGLE, POLYLINE and CIRCLE.
 *
 * Workflow:
 * 1. Select object(s), or select one object by clicking.
 * 2. Enter offset distance.
 * 3. Click the required side.
 * The source object is always retained; the offset is inserted immediately.
 * Each OFFSET is recorded as one Undo/Redo transaction.
 */
(function (global) {
    'use strict';

    const CAD = global.CAD;
    const Utils = global.CADModifyUtils;
    const THREE = global.THREE;

    if (!CAD || !Utils || !THREE) {
        throw new Error('OFFSET: CAD, modify utilities or Three.js unavailable.');
    }

    const PHASE = {
        SELECT: 'select',
        DISTANCE: 'distance',
        SIDE: 'side'
    };

    const EPS = 1e-8;
    const SEGMENTS = 64;

    let phase = PHASE.SELECT;
    let sourceObjects = [];
    let offsetDistance = 0;
    let pendingObjects = [];
    let changedCount = 0;
    let restoreOffsetDraftingAids = null;

    function restoreOffsetAids() {
        if (typeof restoreOffsetDraftingAids === 'function') {
            restoreOffsetDraftingAids();
            restoreOffsetDraftingAids = null;
        }
    }

    function reset() {
        phase = PHASE.SELECT;
        sourceObjects = [];
        offsetDistance = 0;
        pendingObjects = [];
        changedCount = 0;
    }

    function isSupported(object) {
        return !!(
            object &&
            object.userData &&
            ['line', 'rect', 'polyline', 'circle'].includes(
                String(object.userData.type).toLowerCase()
            )
        );
    }

    function getPoints(object) {
        if (object.userData.type === 'circle') {
            const center = object.userData.center;
            const radius = Number(object.userData.radius);

            if (!center || !Number.isFinite(radius) || radius <= EPS) {
                return [];
            }

            const points = [];

            for (let i = 0; i <= SEGMENTS; i++) {
                const angle = (i / SEGMENTS) * Math.PI * 2;
                points.push(new THREE.Vector3(
                    center.x + Math.cos(angle) * radius,
                    center.y + Math.sin(angle) * radius,
                    center.z || 0
                ));
            }

            return points;
        }

        return Utils.pointFromGeometry(object);
    }

    function lineIntersection(a, directionA, b, directionB) {
        const cross =
            directionA.x * directionB.y -
            directionA.y * directionB.x;

        if (Math.abs(cross) < EPS) return null;

        const dx = b.x - a.x;
        const dy = b.y - a.y;

        const t = (dx * directionB.y - dy * directionB.x) / cross;

        return new THREE.Vector3(
            a.x + directionA.x * t,
            a.y + directionA.y * t,
            a.z || 0
        );
    }

    function offsetPolyline(points, distance, side, closed) {
        if (!points || points.length < 2) return null;

        let vertices = points.map(p => p.clone());

        if (closed && vertices.length > 2 &&
            vertices[0].distanceTo(vertices[vertices.length - 1]) < EPS) {
            vertices.pop();
        }

        const count = vertices.length;
        const segmentCount = closed ? count : count - 1;
        const directions = [];
        const normals = [];

        for (let i = 0; i < segmentCount; i++) {
            const a = vertices[i];
            const b = vertices[(i + 1) % count];

            const direction = new THREE.Vector3(
                b.x - a.x,
                b.y - a.y,
                0
            );

            const length = direction.length();
            if (length < EPS) return null;

            direction.divideScalar(length);

            directions.push(direction);
            normals.push(new THREE.Vector3(
                -direction.y * side,
                direction.x * side,
                0
            ));
        }

        const result = [];

        for (let i = 0; i < count; i++) {
            const previous = i - 1;
            const next = i;

            if (!closed && i === 0) {
                result.push(vertices[i].clone().addScaledVector(
                    normals[0], distance
                ));
                continue;
            }

            if (!closed && i === count - 1) {
                result.push(vertices[i].clone().addScaledVector(
                    normals[segmentCount - 1], distance
                ));
                continue;
            }

            const prevIndex = (previous + segmentCount) % segmentCount;
            const nextIndex = next % segmentCount;

            const a = vertices[i].clone().addScaledVector(
                normals[prevIndex], distance
            );

            const b = vertices[i].clone().addScaledVector(
                normals[nextIndex], distance
            );

            const intersection = lineIntersection(
                a,
                directions[prevIndex],
                b,
                directions[nextIndex]
            );

            if (!intersection) {
                result.push(a.add(b).multiplyScalar(0.5));
            } else {
                // Prevent excessive miters at acute corners.
                const maximumMiter = Math.abs(distance) * 20 + EPS;

                if (intersection.distanceTo(vertices[i]) > maximumMiter) {
                    result.push(a);
                    result.push(b);
                } else {
                    result.push(intersection);
                }
            }
        }

        if (closed) result.push(result[0].clone());

        return result.length >= 2 ? result : null;
    }

    function nearestSegment(points, clickPoint, closed) {
        let best = null;
        const count = closed ? points.length : points.length - 1;

        for (let i = 0; i < count; i++) {
            const a = points[i];
            const b = points[(i + 1) % points.length];

            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const lengthSq = dx * dx + dy * dy;

            if (lengthSq < EPS) continue;

            const t = Math.max(0, Math.min(1,
                ((clickPoint.x - a.x) * dx +
                 (clickPoint.y - a.y) * dy) / lengthSq
            ));

            const projected = new THREE.Vector3(
                a.x + dx * t,
                a.y + dy * t,
                a.z || 0
            );

            const distance = projected.distanceTo(clickPoint);

            if (!best || distance < best.distance) {
                best = {
                    a,
                    b,
                    projected,
                    distance,
                    side: Math.sign(
                        dx * (clickPoint.y - projected.y) -
                        dy * (clickPoint.x - projected.x)
                    )
                };
            }
        }

        return best;
    }

    function cloneOffsetSource(source) {
        const wideLines = window.SafarEdgeWideLines;
        const visualState = window.CADVisualState;

        const selectedObjects = window.CADSelection &&
            typeof window.CADSelection.getObjects === 'function'
                ? window.CADSelection.getObjects()
                : [];

        const wasSelected = selectedObjects.includes(source);

        // Temporarily restore the original drawing appearance.
        // This prevents the selection colour from being copied.
        if (visualState && typeof visualState.apply === 'function') {
            visualState.apply(source, 'normal');
        }

        const serializationToken =
            wideLines &&
            typeof wideLines.beginSerialization === 'function'
                ? wideLines.beginSerialization(source)
                : null;

        let copy;

        try {
            copy = source.clone(true);

            // Deep-clone geometry, materials and userData.
            // This also prevents the new object sharing source materials.
            const cloneTree = (src, dst) => {
                if (src.geometry) {
                    dst.geometry = src.geometry.clone();
                }

                if (src.material) {
                    const cloneMaterial = material => {
                        if (!material) return material;
                        return material.clone();
                    };

                    dst.material = Array.isArray(src.material)
                        ? src.material.map(cloneMaterial)
                        : cloneMaterial(src.material);
                }

                // Do not copy renderer callbacks from the original object.
                // The wide-line engine must install a fresh callback for the new object.
                dst.onBeforeRender = function () {};
                dst.onAfterRender = function () {};

                dst.userData = JSON.parse(
                    JSON.stringify(src.userData || {})
                );

                // Never carry the original selection highlight into a new object.
                delete dst.userData.__cadSelectionHighlightHex;

                const childCount = Math.min(
                    src.children.length,
                    dst.children.length
                );

                for (let i = 0; i < childCount; i++) {
                    cloneTree(src.children[i], dst.children[i]);
                }
            };

            cloneTree(source, copy);

            return copy;

        } finally {
            if (
                serializationToken &&
                wideLines &&
                typeof wideLines.endSerialization === 'function'
            ) {
                wideLines.endSerialization(serializationToken);
            }

            // Restore the original source's selection appearance.
            if (wasSelected && visualState &&
                typeof visualState.apply === 'function') {
                visualState.apply(source, 'selected');
            }
        }
    }

    function removeCopiedWideLineVisuals(object) {
        const visuals = [];

        object.traverse(child => {
            if (
                child !== object &&
                child.name === 'SAFAR_EDGE_WIDE_LINE_VISUAL'
            ) {
                visuals.push(child);
            }
        });

        visuals.forEach(child => {
            if (child.parent) {
                child.parent.remove(child);
            }
        });
    }

    function getOffsetUserData(source) {
        const data = JSON.parse(
            JSON.stringify(source.userData || {})
        );

        // The offset entity must start with normal drawing appearance.
        delete data.__cadSelectionHighlightHex;

        return data;
    }

    function createOffset(source, sidePoint) {
        const type = String(source.userData.type).toLowerCase();

        // CIRCLE: preserve exact center and radius metadata.
        if (type === 'circle') {
            const center = source.userData.center;
            const radius = Number(source.userData.radius);

            const clickRadius = Math.hypot(
                sidePoint.x - center.x,
                sidePoint.y - center.y
            );

            const side = clickRadius >= radius ? 1 : -1;
            const newRadius = radius + side * offsetDistance;

            if (newRadius <= EPS) return null;

            const points = [];

            for (let i = 0; i <= SEGMENTS; i++) {
                const angle = i / SEGMENTS * Math.PI * 2;

                points.push(new THREE.Vector3(
                    center.x + Math.cos(angle) * newRadius,
                    center.y + Math.sin(angle) * newRadius,
                    center.z || 0
                ));
            }

            const copy = cloneOffsetSource(source);
            removeCopiedWideLineVisuals(copy);

            copy.geometry = new THREE.BufferGeometry().setFromPoints(points);
            copy.userData = {
                ...getOffsetUserData(source),
                center: { ...center },
                radius: newRadius,
                type: 'circle'
            };

            return copy;
        }

        const points = getPoints(source);
        if (points.length < 2) return null;

        const closed =
            type === 'rect' ||
            points[0].distanceTo(points[points.length - 1]) < EPS;

        const nearest = nearestSegment(points, sidePoint, closed);
        if (!nearest || !nearest.side) return null;

        const result = offsetPolyline(
            points,
            offsetDistance,
            nearest.side,
            closed
        );

        if (!result) return null;

        const copy = cloneOffsetSource(source);
        removeCopiedWideLineVisuals(copy);

        // Remove the original object's copied wide-line visual.
        // A fresh visual will be generated for the offset geometry.
        removeCopiedWideLineVisuals(copy);

        copy.geometry = new THREE.BufferGeometry().setFromPoints(result);
        copy.geometry.computeBoundingSphere();

        copy.userData = {
            ...getOffsetUserData(source),
            type: type === 'line' ? 'line' : 'polyline',
            points: result.map(p => ({
                x: p.x,
                y: p.y,
                z: p.z || 0
            }))
        };

        if (type === 'rect') {
            copy.userData.type = 'rect';
        }

        return copy;
    }

    function finishOffset(context) {
        if (!pendingObjects.length) {
            context.setPrompt('OFFSET — No valid offset geometry was created.');
            reset();
            context.finishCurrentTool();
            return;
        }

        pendingObjects.forEach(object => {
            context.addEntity(object, false);

            const wideLines = window.SafarEdgeWideLines;

            if (wideLines &&
                typeof wideLines.attachTree === 'function') {
                wideLines.attachTree(object);
            }
        });

        context.recordReplace([], pendingObjects);
        changedCount = pendingObjects.length;
        context.clearSelection();
        context.notify(`OFFSET — ${changedCount} offset object(s) created. Original objects retained.`);
        reset();
        context.finishCurrentTool();
    }

    function selectObject(object, context) {
        if (!isSupported(object)) {
            context.setPrompt(
                'OFFSET — Select a LINE, RECTANGLE, POLYLINE or CIRCLE.'
            );
            return false;
        }

        if (!sourceObjects.includes(object)) {
            sourceObjects.push(object);
        }

        // Synchronise OFFSET's internal source list with CAD selection.
        // This applies the normal selection highlight to the entity.
        context.setSelection(sourceObjects);

        return true;
    }

    CAD.registerTool('offset', {
        onStart(context) {
            reset();

            // Suppress OSNAP and OTRACK only during OFFSET.
            if (
                window.CADSnapping &&
                typeof window.CADSnapping.suspendInteractionAids === 'function'
            ) {
                restoreOffsetDraftingAids =
                    window.CADSnapping.suspendInteractionAids();
            }

            // Allow numeric distance input to reach this tool's onOption() handler.
            context.updateState({ isDrawing: true });

            sourceObjects = context.getSelectedObjects()
                .filter(isSupported);

            phase = sourceObjects.length
                ? PHASE.DISTANCE
                : PHASE.SELECT;

            context.setPrompt(
                sourceObjects.length
                    ? 'OFFSET — Specify offset distance:'
                    : 'OFFSET — Select object to offset:'
            );
        },

        onClick(point, context) {
            if (phase === PHASE.SELECT) {
                const object = context.getObjectAtPointer();

                if (selectObject(object, context)) {
                    phase = PHASE.DISTANCE;
                    context.setPrompt('OFFSET — Specify offset distance:');
                }

                return;
            }

            if (phase === PHASE.SIDE) {
                pendingObjects = [];

                sourceObjects.forEach(source => {
                    const copy = createOffset(source, point);
                    if (copy) pendingObjects.push(copy);
                });

                if (!pendingObjects.length) {
                    context.setPrompt(
                        'OFFSET — Cannot create offset on that side. Click another side.'
                    );
                    return;
                }

                finishOffset(context);
            }
        },

        onOption(value, context) {
            const input = String(value || '').trim().toUpperCase();

            if (phase === PHASE.DISTANCE) {
                const distance = Number(input);

                if (!Number.isFinite(distance) || distance <= 0) {
                    context.setPrompt(
                        'OFFSET — Enter a positive offset distance:'
                    );
                    return true;
                }

                offsetDistance = distance;
                phase = PHASE.SIDE;

                context.setPrompt(
                    `OFFSET — Distance ${offsetDistance}. Click the required side:`
                );

                return true;
            }


            return false;
        },

        onEnter(context) {
            if (phase === PHASE.SELECT) {
                context.finishCurrentTool();
                return;
            }

            context.setPrompt(
                phase === PHASE.DISTANCE
                    ? 'OFFSET — Specify offset distance:'
                    : 'OFFSET — Click the required offset side.'
            );
        },

        onFinish() {
            restoreOffsetAids();
            reset();
        }
    });

    CAD.registerCommand({
        name: 'OFFSET',
        aliases: ['O'],
        desc: 'Create parallel offset geometry',
        category: 'modify',
        execute: () => CAD.createContext().setToolName('offset')
    });

})(window);
