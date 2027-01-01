/**
 * SAFAR EDGE CAD - MOVE
 * Live movement of selected entities.
 * Uses original entities for preview instead of cloning.
 */
(function (global) {
    'use strict';

    const CAD = global.CAD;
    const Utils = global.CADModifyUtils;

    let objects = [];
    let basePoint = null;
    let previewDelta = { x: 0, y: 0, z: 0 };
    let moveCommitted = false;

    function applyDelta(context, dx, dy, dz) {
        if (
            Math.abs(dx) < 1e-12 &&
            Math.abs(dy) < 1e-12 &&
            Math.abs(dz) < 1e-12
        ) {
            return;
        }

        context.translateObjects(objects, dx, dy, dz);
    }

    function reset(context) {
        // If MOVE was cancelled, restore all original positions.
        if (!moveCommitted && objects.length) {
            applyDelta(
                context,
                -previewDelta.x,
                -previewDelta.y,
                -previewDelta.z
            );
        }

        objects = [];
        basePoint = null;
        previewDelta = { x: 0, y: 0, z: 0 };
        moveCommitted = false;

        window.SafarEdgeCommandGripObjects = null;

        if (typeof updateSelectionGrips === 'function') {
            updateSelectionGrips();
        }
    }

    CAD.registerTool('move', {

        onStart(context) {
            objects = Utils.selected(context, 'MOVE');

            if (!objects || objects.length === 0) {
                context.setPrompt(
                    'MOVE — Select objects first.'
                );
                context.finishCurrentTool();
                return;
            }

            previewDelta = { x: 0, y: 0, z: 0 };
            moveCommitted = false;

            window.SafarEdgeCommandGripObjects = objects.slice();

            if (typeof updateSelectionGrips === 'function') {
                updateSelectionGrips();
            }

            context.setPrompt(
                `MOVE — ${objects.length} object(s). Pick base point:`
            );
        },

        onClick(point, context) {
            if (objects.length === 0) return;

            // First click: establish base point.
            if (!basePoint) {
                basePoint = point.clone();

                context.updateState({
                    isDrawing: true,
                    basePoint
                });

                context.setPrompt(
                    'MOVE — Move cursor to preview, then click destination:'
                );

                return;
            }

            const dx = point.x - basePoint.x;
            const dy = point.y - basePoint.y;
            const dz = (point.z || 0) - (basePoint.z || 0);

            // Return to original position if zero displacement is selected.
            if (Math.hypot(dx, dy, dz) < 1e-8) {
                applyDelta(
                    context,
                    -previewDelta.x,
                    -previewDelta.y,
                    -previewDelta.z
                );

                previewDelta = { x: 0, y: 0, z: 0 };

                context.setPrompt(
                    'MOVE — Zero displacement. Pick another destination.'
                );

                return;
            }

            // Apply only the movement not already displayed.
            applyDelta(
                context,
                dx - previewDelta.x,
                dy - previewDelta.y,
                dz - previewDelta.z
            );

            previewDelta = { x: dx, y: dy, z: dz };

            // Mark committed before finishing the command.
            moveCommitted = true;

            if (global.SafarEdgeGridSystem) {
                objects.forEach(object => {
                    global.SafarEdgeGridSystem.refreshEntity(object);
                });
            }

            context.recordMove(objects, dx, dy, dz);

            if (global.SAFARESTCadFeedback) {
                global.SAFARESTCadFeedback.record('move', {
                    entity_count: objects.length,
                    entity_types:
                        global.SAFARESTCadFeedback.summarizeEntities(objects),
                    metadata: { dx, dy, dz }
                });
            }

            context.notify(
                `Moved ${objects.length} object(s).`
            );

            context.finishCurrentTool();
        },

        onPreview(point, context) {
            if (!basePoint || objects.length === 0) return;

            const dx = point.x - basePoint.x;
            const dy = point.y - basePoint.y;
            const dz = (point.z || 0) - (basePoint.z || 0);

            // Move actual selected entities incrementally.
            applyDelta(
                context,
                dx - previewDelta.x,
                dy - previewDelta.y,
                dz - previewDelta.z
            );

            previewDelta = { x: dx, y: dy, z: dz };

            context.setPrompt(
                `MOVE — X: ${context.formatValue(dx)} | ` +
                `Y: ${context.formatValue(dy)} | ` +
                `Z: ${context.formatValue(dz)} | Click to place`
            );
        },

        onFinish(context) {
            reset(context);
        }
    });

    CAD.registerCommand({
        name: 'MOVE',
        aliases: ['M'],
        desc: 'Move selected objects',
        category: 'modify',
        execute: () => CAD.createContext().setToolName('move')
    });

})(window);