/**
 * SAFAR EDGE CAD - EXTEND
 *
 * Required command flow:
 *   EX + ENTER          -> Boundary-pick mode: click one boundary, then click
 *                          the object/endpoint to extend to that boundary.
 *   EX + ENTER + ENTER  -> Quick mode: extend to the first boundary ahead.
 *
 * In boundary-pick mode the boundary remains highlighted until the extension
 * succeeds (or the command is cancelled). It is then restored automatically.
 */
(function (global) {
    'use strict';

    const CAD = global.CAD;
    const Utils = global.CADModifyUtils;

    const PHASE = {
        PICK_BOUNDARY: 'pick-boundary',
        PICK_SOURCE: 'pick-source',
        QUICK: 'quick'
    };

    let phase = PHASE.PICK_BOUNDARY;
    let boundaryTarget = null;
    let changedCount = 0;

    const PICKBOX_CURSOR = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Crect x='1' y='1' width='10' height='10' fill='none' stroke='%23ffffff' stroke-width='1.2'/%3E%3C/svg%3E") 6 6, default`;

    function setPickbox(context, enabled) {
        if (global.SafarEdgeCadCursor && typeof global.SafarEdgeCadCursor.setMode === 'function') {
            global.SafarEdgeCadCursor.setMode(enabled ? 'extend' : 'select');
            return;
        }
        const renderer = context.getRenderer();
        if (renderer && renderer.domElement) {
            renderer.domElement.style.cursor = enabled ? PICKBOX_CURSOR : '';
        }
    }

    function isLive(object, context) {
        return !!object && context.getObjects().includes(object);
    }

    function isExtendableSource(object) {
        return !!(
            object && object.userData &&
            ['line', 'polyline', 'rect'].includes(object.userData.type)
        );
    }

    function isExtendBoundary(object) {
        return !!(
            object && object.userData &&
            (
                ['line', 'polyline', 'rect', 'circle'].includes(object.userData.type) ||
                !!(object.userData.arcData && object.userData.curveType === 'arc')
            )
        );
    }

    function getTargetAtPointer(
        context,
        point,
        excluded = [],
        boundaryMode = false
    ) {
        if (!context || !point) return null;

        const isEligible = object => (
            object &&
            !excluded.includes(object) &&
            !(object.userData && object.userData.layerLocked) &&
            (boundaryMode
                ? isExtendBoundary(object)
                : isExtendableSource(object))
        );

        // First: use the same geometric point-picking method as TRIM.
        // This allows a hit anywhere within the CAD pick tolerance.
        const geometricHit = Utils.findObjectAtPoint
            ? Utils.findObjectAtPoint(context, point, excluded)
            : null;

        if (isEligible(geometricHit)) {
            return geometricHit;
        }

        // Second: fall back to normal pointer raycasting.
        if (typeof context.getObjectAtPointer === 'function') {
            const pointerHit = context.getObjectAtPointer();

            if (isEligible(pointerHit)) {
                return pointerHit;
            }
        }

        // Final fallback: inspect all pointer hits.
        if (typeof context.getObjectsAtPointer === 'function') {
            const hits = context.getObjectsAtPointer() || [];

            return hits.find(isEligible) || null;
        }

        return null;
    }

    function highlightBoundary(object) {
        if (
            object &&
            global.CADVisualState &&
            typeof global.CADVisualState.apply === 'function'
        ) {
            global.CADVisualState.apply(object, 'boundary');
        }
    }

    function restoreBoundary() {
        if (!boundaryTarget) return;

        if (
            global.CADVisualState &&
            typeof global.CADVisualState.clearBoundary === 'function'
        ) {
            global.CADVisualState.clearBoundary(boundaryTarget);
        } else if (
            global.CADVisualState &&
            typeof global.CADVisualState.apply === 'function'
        ) {
            global.CADVisualState.apply(boundaryTarget, 'normal');
        }

        boundaryTarget = null;
    }

    function finish(context) {
        restoreBoundary();
        setPickbox(context, false);
        context.finishCurrentTool();
    }

    function notifyFinished(context, count) {
        finish(context);
        context.notify(count
            ? `EXTEND — Finished. ${count} object(s) modified.`
            : 'EXTEND — Finished. No objects modified.');
    }

    function extendSourcesInBox(rect, crossing, context) {
        if (!boundaryTarget || !isLive(boundaryTarget, context)) {
            context.setPrompt('EXTEND — Boundary unavailable. Select a new boundary.');
            return;
        }

        const canvasRect = context.getRenderer().domElement.getBoundingClientRect();

        const scene = context.getScene();

        if (scene && typeof scene.updateMatrixWorld === 'function') {
            scene.updateMatrixWorld(true);
        }

        const index = cadGetSelectionSpatialCandidates(rect, canvasRect);
        const sources = [];

        index.candidates.forEach(object => {
            if (
                !object ||
                object === boundaryTarget ||
                (object.userData && object.userData.layerLocked) ||
                !isExtendableSource(object)
            ) return;

            if (cadEntityMatchesSelectionRect(object, rect, crossing, canvasRect)) {
                sources.push(object);
            }
        });

        if (!sources.length) {
            context.setPrompt('EXTEND — No eligible source lines found in the selection box.');
            return;
        }

        const before = context.captureObjects(sources);
        let modified = 0;

        sources.forEach(source => {
            const points = Utils.pointFromGeometry(source);

            if (!points || points.length < 2) return;

            // Try extending the start endpoint first.
            let changed = Utils.extendAt(
                context,
                source,
                points[0],
                [boundaryTarget],
                undefined,
                { preferFarthest: true }
            );

            // If the start endpoint cannot reach the boundary,
            // try the opposite endpoint.
            if (!changed) {
                const last = points[points.length - 1];

                changed = Utils.extendAt(
                    context,
                    source,
                    last,
                    [boundaryTarget],
                    undefined,
                    { preferFarthest: true }
                );
            }

            if (changed) modified++;
        });

        if (modified) {
            context.recordModify(sources, before);
            changedCount += modified;
        }

        context.setPrompt(
            `EXTEND — ${modified} line(s) extended. Drag another selection box or press ESC to exit.`
        );
    }

    function extendQuickSourcesInBox(rect, crossing, context) {
        const canvasRect = context.getRenderer().domElement.getBoundingClientRect();
        const scene = context.getScene();

        if (scene && typeof scene.updateMatrixWorld === 'function') {
            scene.updateMatrixWorld(true);
        }

        // Find all eligible source objects inside the selection box.
        const index = cadGetSelectionSpatialCandidates(rect, canvasRect);
        const sources = [];

        index.candidates.forEach(object => {
            if (
                !object ||
                (object.userData && object.userData.layerLocked) ||
                !isExtendableSource(object)
            ) {
                return;
            }

            if (cadEntityMatchesSelectionRect(object, rect, crossing, canvasRect)) {
                sources.push(object);
            }
        });

        if (!sources.length) {
            context.setPrompt(
                'EXTEND — No eligible source lines found in the selection box.'
            );
            return;
        }

        // Automatic mode uses all available unlocked boundaries.
        const boundaries = context.getObjects().filter(object =>
            object &&
            !object.userData?.layerLocked &&
            isExtendBoundary(object)
        );

        if (!boundaries.length) {
            context.setPrompt('EXTEND — No eligible boundary objects available.');
            return;
        }

        const before = context.captureObjects(sources);
        let modified = 0;

        sources.forEach(source => {
            let points = Utils.pointFromGeometry(source);

            if (!points || points.length < 2) return;

            // First try the start endpoint.
            let changed = Utils.extendAt(
                context,
                source,
                points[0],
                boundaries,
                undefined,
                { preferFarthest: false }
            );

            // If the start endpoint cannot extend, try the opposite endpoint.
            if (!changed) {
                points = Utils.pointFromGeometry(source);

                if (!points || points.length < 2) return;

                changed = Utils.extendAt(
                    context,
                    source,
                    points[points.length - 1],
                    boundaries,
                    undefined,
                    { preferFarthest: false }
                );
            }

            if (changed) modified++;
        });

        if (modified) {
            context.recordModify(sources, before);
            changedCount += modified;
        }

        context.setPrompt(
            `EXTEND — Automatic batch completed. ${modified} object(s) extended. Drag another selection box or press ENTER to finish.`
        );
    }

    CAD.registerTool('extend', {
        onStart(context) {
            restoreBoundary();

            phase = PHASE.PICK_BOUNDARY;
            boundaryTarget = null;
            changedCount = 0;

            setPickbox(context, true);

            context.setPrompt(
                'EXTEND — Select a boundary object, or press ENTER again for automatic first-boundary mode.'
            );
        },

        onBoxSelect(rect, crossing, context) {
            if (phase === PHASE.PICK_SOURCE) {
                // Existing manually selected boundary mode.
                extendSourcesInBox(rect, crossing, context);
                return;
            }

            if (phase === PHASE.QUICK) {
                // New automatic batch mode.
                extendQuickSourcesInBox(rect, crossing, context);
                return;
            }

            context.setPrompt(
                'EXTEND — Select the target boundary first, or press ENTER again for automatic mode.'
            );
        },

        onClick(point, context) {
            if (phase === PHASE.PICK_BOUNDARY) {
                const pickedBoundary = getTargetAtPointer(
                    context,
                    point,
                    [],
                    true
                );

                if (!pickedBoundary) {
                    context.setPrompt(
                        'EXTEND — Select a LINE, POLYLINE, RECTANGLE or CIRCLE as the boundary.'
                    );
                    return;
                }

                boundaryTarget = pickedBoundary;
                highlightBoundary(pickedBoundary);
                phase = PHASE.PICK_SOURCE;

                context.setPrompt(
                    'EXTEND — Boundary selected and highlighted. Drag a selection box over source lines. Single clicks do not extend.'
                );
                return;
            }

            if (phase === PHASE.PICK_SOURCE) {
                if (!boundaryTarget || !isLive(boundaryTarget, context)) {
                    restoreBoundary();
                    phase = PHASE.PICK_BOUNDARY;
                    context.setPrompt(
                        'EXTEND — Boundary unavailable. Select a new boundary.'
                    );
                    return;
                }

                // Single-click the source line near the endpoint to extend.
                const source = getTargetAtPointer(
                    context,
                    point,
                    [boundaryTarget]
                );

                if (!source) {
                    context.setPrompt(
                        'EXTEND — Click a source LINE or POLYLINE near the endpoint to extend.'
                    );
                    return;
                }

                const before = context.captureObjects([source]);

                const tolerance = context.getPickTolerance
                    ? context.getPickTolerance(20)
                    : undefined;

                const changed = Utils.extendAt(
                    context,
                    source,
                    point,
                    [boundaryTarget],
                    tolerance,
                    { preferFarthest: false }
                );

                if (changed) {
                    context.recordModify([source], before);
                    changedCount += 1;

                    context.setPrompt(
                        `EXTEND — Extended successfully. ${changedCount} object(s) modified. Click another source line or press ESC to finish.`
                    );
                } else {
                    context.setPrompt(
                        'EXTEND — No valid intersection in the clicked direction. Click nearer the endpoint or try the other end.'
                    );
                }

                return;
            }

            if (phase === PHASE.QUICK) {
                const source = getTargetAtPointer(context, point);

                if (!source) {
                    context.setPrompt(
                        'EXTEND — Select an object/endpoint to extend, or press ENTER to finish.'
                    );
                    return;
                }

                const boundaries = context.getObjects().filter(object =>
                    object !== source && isExtendBoundary(object)
                );

                if (!boundaries.length) {
                    context.setPrompt(
                        'EXTEND — No other eligible boundary objects are available.'
                    );
                    return;
                }

                const before = context.captureObjects([source]);
                const tolerance = context.getPickTolerance
                    ? context.getPickTolerance(20)
                    : undefined;

                const changed = Utils.extendAt(
                    context,
                    source,
                    point,
                    boundaries,
                    tolerance,
                    { preferFarthest: false }
                );

                if (changed) {
                    context.recordModify([source], before);
                    changedCount += 1;
                    context.setPrompt(
                        `EXTEND — Extended to first boundary. ${changedCount} object(s) modified. Select another object or press ENTER to finish.`
                    );
                } else {
                    context.setPrompt(
                        'EXTEND — No valid boundary ahead on the clicked side. Click the source object again to retry.'
                    );
                }
            }
        },

        onEnter(context) {
            if (phase === PHASE.PICK_BOUNDARY) {
                // A second ENTER with no boundary selected explicitly chooses
                // quick mode. Quick mode uses the first valid boundary only.
                phase = PHASE.QUICK;
                context.setPrompt('EXTEND — Automatic mode. Click an open line/polyline nearer the endpoint to extend to the next boundary. A circle is crossed to its far-side intersection. Press ENTER to finish.');
                return;
            }

            if (phase === PHASE.PICK_SOURCE) {
                context.setPrompt(
                    'EXTEND — Boundary retained. Select another source object or press ESC to exit.'
                );
                return;
            }

            if (phase === PHASE.QUICK) {
                notifyFinished(context, changedCount);
            }
        },

        onFinish(context) {
            restoreBoundary();
            setPickbox(context, false);
            phase = PHASE.PICK_BOUNDARY;
            changedCount = 0;
        }
    });

    CAD.registerCommand({
        name: 'EXTEND',
        aliases: ['EX'],
        desc: 'AutoCAD-style EXTEND',
        category: 'modify',
        execute: () => CAD.createContext().setToolName('extend')
    });

})(window);