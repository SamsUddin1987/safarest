/**
 * SAFAR EDGE CAD - TRIM
 * AutoCAD-style workflow: optional preselected cutting edges, then click
 * the segment to remove. With no preselection, every other entity is a
 * candidate cutting edge.
 */
(function (global) {
    'use strict';

    const CAD = global.CAD;
    const Utils = global.CADModifyUtils;
    let cuttingEdges = [];
    let finishKeyCount = 0;

    // Small pickbox only: deliberately no crosshair projection lines.
    const PICKBOX_CURSOR = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Crect x='1' y='1' width='10' height='10' fill='none' stroke='%23ffffff' stroke-width='1.2'/%3E%3C/svg%3E") 6 6, default`;

    function setPickbox(context, enabled) {
        if (global.SafarEdgeCadCursor && typeof global.SafarEdgeCadCursor.setMode === 'function') {
            global.SafarEdgeCadCursor.setMode(enabled ? 'trim' : 'select');
            return;
        }
        const renderer = context.getRenderer();
        if (renderer && renderer.domElement) {
            renderer.domElement.style.cursor = enabled ? PICKBOX_CURSOR : '';
        }
    }

    // Return a point on the target geometry that is actually inside the
    // selection rectangle. trimAt() uses this point to identify which
    // constituent segment of a polyline should be trimmed.
    function getTrimPointInsideSelection(object, selectionRect, canvasRect, camera) {
        const points = Utils.pointFromGeometry(object);
        if (!points || points.length < 2 || !camera) {
            return null;
        }

        if (object.updateWorldMatrix) object.updateWorldMatrix(true, false);
        else if (object.updateMatrixWorld) object.updateMatrixWorld(true);

        const projected = points.map(point => {
            const worldPoint = point.clone();
            if (object.matrixWorld) worldPoint.applyMatrix4(object.matrixWorld);
            worldPoint.project(camera);
            return {
                x: ((worldPoint.x + 1) / 2) * canvasRect.width,
                y: ((1 - worldPoint.y) / 2) * canvasRect.height
            };
        });

        // Clip each segment against the selection rectangle.
        for (let i = 0; i < projected.length - 1; i++) {
            const a = projected[i];
            const b = projected[i + 1];
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            let t0 = 0;
            let t1 = 1;

            const tests = [
                [-dx, a.x - selectionRect.minX],
                [ dx, selectionRect.maxX - a.x],
                [-dy, a.y - selectionRect.minY],
                [ dy, selectionRect.maxY - a.y]
            ];

            let intersects = true;

            for (const [direction, distance] of tests) {
                if (Math.abs(direction) < 1e-12) {
                    if (distance < 0) {
                        intersects = false;
                        break;
                    }
                    continue;
                }

                const t = distance / direction;

                if (direction < 0) {
                    t0 = Math.max(t0, t);
                } else {
                    t1 = Math.min(t1, t);
                }

                if (t0 > t1) {
                    intersects = false;
                    break;
                }
            }

            if (intersects) {
                const screenT = (t0 + t1) / 2;
                return points[i].clone().lerp(points[i + 1], screenT);
            }
        }

        return null;
    }

    function trimObjectsInBox(rect, crossing, context) {
        const renderer = context.getRenderer();
        const canvasRect = renderer.domElement.getBoundingClientRect();

        const scene = context.getScene();
        if (scene && typeof scene.updateMatrixWorld === 'function') {
            scene.updateMatrixWorld(true);
        }

        const index = cadGetSelectionSpatialCandidates(rect, canvasRect);
        const initialObjects = context.getObjects();

        const liveCuttingEdges = cuttingEdges.filter(object =>
            initialObjects.includes(object)
        );

        const targets = index.candidates.filter(object =>
            object &&
            !object.userData?.layerLocked &&
            !liveCuttingEdges.includes(object) &&
            cadEntityMatchesSelectionRect(object, rect, crossing, canvasRect)
        );

        if (!targets.length) {
            context.setPrompt('TRIM — No eligible target objects found in the selection box.');
            return;
        }

        const beforeModified = [];
        const afterModified = [];
        const removedObjects = [];
        const addedObjects = [];

        let trimmed = 0;
        let skipped = 0;

        for (const target of targets) {
            const liveObjects = context.getObjects();
            if (!liveObjects.includes(target)) continue;

            const boundaries = liveCuttingEdges.length
                ? liveCuttingEdges.filter(object => liveObjects.includes(object))
                : liveObjects.filter(object => object !== target);

            const trimPoint = getTrimPointInsideSelection(
                target,
                rect,
                canvasRect,
                context.getCamera()
            );

            if (!trimPoint) {
                skipped++;
                continue;
            }

            const before = context.captureObjects([target]);
            const result = Utils.trimAt(
                context,
                target,
                trimPoint,
                boundaries
            );

            if (!result) {
                skipped++;
                continue;
            }

            if (Array.isArray(result.replacements)) {
                removedObjects.push(target);
                addedObjects.push(...result.replacements);
                trimmed++;
            } else {
                beforeModified.push(...before);
                trimmed++;
            }
        }

        if (trimmed) {
            const afterModified = beforeModified.length
                ? context.captureObjects(
                    beforeModified.map(snapshot => snapshot.object)
                )
                : [];

            context.recordTrimBatch({
                beforeModified,
                afterModified,
                removedObjects,
                addedObjects
            });
        }

        context.setPrompt(
            `TRIM — ${trimmed} object(s) trimmed. ${skipped} skipped.`
        );
    }

    CAD.registerTool('trim', {
        onBoxSelect(rect, crossing, context) {
            trimObjectsInBox(rect, crossing, context);
        },
        onStart(context) {
            cuttingEdges = context.getSelectedObjects();
            finishKeyCount = 0;
            setPickbox(context, true);
            context.setPrompt(cuttingEdges.length
                ? 'TRIM — Selected objects are cutting edges. Click the portion of another object to remove. ENTER/SPACE twice to finish.'
                : 'TRIM — Click a segment to remove it, or click a portion near a cutting boundary to trim. ENTER/SPACE twice to finish.');
        },

        onClick(point, context) {
            finishKeyCount = 0;
            const selectedEdges = cuttingEdges.filter(object => context.getObjects().includes(object));
            // Prefer geometry nearest to the actual CAD pick point.
            // Raycast picking can otherwise return a nearby cutting boundary
            // instead of the line segment the user intended to trim.
            const clicked = Utils.findObjectAtPoint(context, point, selectedEdges) ||
                context.getObjectAtPointer();

            if (!clicked || selectedEdges.includes(clicked)) {
                context.setPrompt('TRIM — Click a target segment, not a cutting edge.');
                return;
            }

            const boundaries = selectedEdges.length
                ? selectedEdges
                : context.getObjects().filter(object => object !== clicked);

            // A cutting boundary is optional: if the clicked segment has no
            // intersection, TRIM removes that segment directly.
            const before = context.captureObjects([clicked]);
            const changed = Utils.trimAt(context, clicked, point, boundaries);
            if (changed) {
                if (changed && Array.isArray(changed.replacements)) {
                    context.recordReplace([clicked], changed.replacements);
                } else {
                    context.recordModify([clicked], before);
                }
                context.notify('TRIM — Segment trimmed. Continue or press ENTER/SPACE twice to finish.');
            } else {
                context.setPrompt('TRIM — No intersection found on this segment.');
            }
        },

        onEnter(context) {
            finishKeyCount += 1;
            if (finishKeyCount < 2) {
                context.setPrompt('TRIM — Press ENTER/SPACE again to finish, or continue trimming.');
                return;
            }
            cuttingEdges = [];
            context.finishCurrentTool();
        },

        onFinish(context) {
            cuttingEdges = [];
            finishKeyCount = 0;
            setPickbox(context, false);
        }
    });

    CAD.registerCommand({
        name: 'TRIM', aliases: ['TR'],
        desc: 'Trim geometry using selected or automatically detected cutting edges',
        category: 'modify',
        execute: () => CAD.createContext().setToolName('trim')
    });
})(window);
