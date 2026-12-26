
/**
 * SAFAR EDGE CAD
 * Independent POLYLINE Command
 *
 * Features:
 * - Continuous connected vertices
 * - Dynamic preview
 * - Close (C)
 * - Undo last vertex (U)
 * - Enter to finish
 * - Preserve completed vertices when leaving command
 */

(function (global) {
    'use strict';

    const CAD = global.CAD;
    const THREE = global.THREE;

    if (!CAD || !THREE) {
        throw new Error('POLYLINE: CAD Registry or Three.js unavailable.');
    }

    // Choose a high-contrast drafting colour from the surface currently under
    // the cursor (selection highlight/material colour), falling back to selected
    // solids and then a bright default when no surface is available.
    function getContrastDrawingColor(context) {
        // Guarantee strong contrast against the surface under the cursor.
        // Black/white selection is based on relative luminance; unlike the
        // previous multi-colour ranking this guarantees a contrast ratio
        // of at least about 4.58:1 for any opaque surface colour.
        const linear = c => {
            c /= 255;
            return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
        };
        const luminance = hex =>
            0.2126 * linear((hex >> 16) & 255) +
            0.7152 * linear((hex >> 8) & 255) +
            0.0722 * linear(hex & 255);
        const surfaceColors = [];
        const addObjectColor = object => {
            if (!object) return;
            const mats = Array.isArray(object.material) ? object.material : [object.material];
            for (const material of mats) {
                if (material && material.color && material.color.isColor) {
                    surfaceColors.push(material.color.getHex());
                    break;
                }
            }
            if (!mats.some(m => m && m.color && m.color.isColor) &&
                Number.isFinite(object.userData && object.userData.originalColor)) {
                surfaceColors.push(Number(object.userData.originalColor));
            }
        };
        try {
            const hits = context && typeof context.getObjectsAtPointer === 'function'
                ? context.getObjectsAtPointer() : [];
            const target = (hits || []).find(o => o && (o.isMesh || o.isLine || o.isLineSegments));
            if (target) addObjectColor(target);
        } catch (_) {}
        if (!surfaceColors.length) {
            try {
                const selected = context && typeof context.getSelectedObjects === 'function'
                    ? context.getSelectedObjects() : [];
                (selected || []).forEach(addObjectColor);
            } catch (_) {}
        }
        if (!surfaceColors.length) return 0x00ffff;

        // Choose the darker/lighter extreme with the best worst-case contrast
        // against all sampled surface materials (e.g. multi-material faces).
        const black = 0x080808;
        const white = 0xffffff;
        const contrast = (a, b) => {
            const la = luminance(a), lb = luminance(b);
            return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
        };
        const blackScore = Math.min(...surfaceColors.map(c => contrast(black, c)));
        const whiteScore = Math.min(...surfaceColors.map(c => contrast(white, c)));
        return blackScore >= whiteScore ? black : white;
    }

    function preserveContrastOnCommittedEntity(entity, hex) {
        if (!entity) return entity;
        hex = Number.isFinite(Number(hex)) ? Number(hex) : 0x00ffff;
        const css = '#' + Number(hex).toString(16).padStart(6, '0');
        entity.userData = entity.userData || {};
        entity.userData.originalColor = hex;
        entity.userData.colorMode = 'Explicit';
        entity.userData.propertyOverrides = {
            ...(entity.userData.propertyOverrides || {}),
            color: css
        };
        const materials = Array.isArray(entity.material) ? entity.material : [entity.material];
        materials.forEach(material => {
            if (material && material.color && material.color.set) {
                material.color.set(hex);
                material.transparent = false;
                material.opacity = 1;
                material.toneMapped = false;
                material.depthWrite = false;
                material.depthTest = false;
                material.needsUpdate = true;
            }
        });
        return entity;
    }





    const PROMPT =
        'PLINE — Next point (C = Close, U = Undo, ENTER = finish):';

    function commit(points, context) {

        if (!Array.isArray(points) || points.length < 2) {
            return null;
        }

        // Work on a clean copy. A closed polyline is represented by one
        // THREE.Line entity; its segments are vertices of this entity, not
        // separate CAD measurement entities.
        const committedPoints = points.map(p => p.clone());
        const firstPoint = committedPoints[0];
        const lastPoint = committedPoints[committedPoints.length - 1];
        const closed = committedPoints.length > 2 &&
            firstPoint.distanceTo(lastPoint) <= 1e-7;

        // Remove consecutive duplicate vertices. This prevents a repeated
        // click at the closing point from creating a zero-length final edge.
        const cleanPoints = [];
        committedPoints.forEach(point => {
            if (!cleanPoints.length ||
                cleanPoints[cleanPoints.length - 1].distanceTo(point) > 1e-7) {
                cleanPoints.push(point);
            }
        });
        if (closed && cleanPoints.length > 2 &&
            cleanPoints[0].distanceTo(cleanPoints[cleanPoints.length - 1]) > 1e-7) {
            cleanPoints.push(cleanPoints[0].clone());
        }
        if (cleanPoints.length < 2) return null;

        const geometry =
            new THREE.BufferGeometry().setFromPoints(cleanPoints);

        const material =
            new THREE.LineBasicMaterial({
                color: 0xffffff,
                linewidth: 2,
                transparent: false,
                opacity: 1,
                depthWrite: false,
                toneMapped: false
            });

        const polyline = new THREE.Line(geometry, material);
        polyline.renderOrder = 10000;


        const currentLayer =
            global.CAD &&
            global.CAD.Dimension &&
            typeof global.CAD.Dimension.getCurrentLayer === 'function'
                ? global.CAD.Dimension.getCurrentLayer()
                : '0';

        polyline.userData = {
            type: 'polyline',
            entityKind: 'polyline',
            layer: currentLayer,
            points: cleanPoints,
            closed: closed,
            isClosed: closed,
            workPlane: global.SafarEdge3D
                ? global.SafarEdge3D.getWorkPlane()
                : 'XY',
            originalColor: 0xffffff,
            colorMode: 'ByLayer'
        };

        // Register the entity with its layer information already assigned.
        context.addEntity(polyline);

        // Apply the selected layer's actual properties.
        if (
            global.CAD &&
            global.CAD.Dimension &&
            typeof global.CAD.Dimension.applyLayerState === 'function'
        ) {
            global.CAD.Dimension.applyLayerState(polyline);
        }

        return polyline;

    }

    function onClick(point, context) {

        // Keep the existing preview visible until setPreview()
        // replaces it with the updated connected polyline.
        const state = context.getState();

        // First vertex
        if (!state.isDrawing) {

            context.updateState({
                basePoint: point,
                currentPoints: [point],
                isDrawing: true,
                toolStep: 1
            });

            context.setPrompt(PROMPT);

            return;
        }

        // Add subsequent vertex
        const points = [
            ...state.currentPoints,
            point.clone()
        ];

        context.updateState({
            currentPoints: points,
            basePoint: point
        });

        context.setPrompt(PROMPT);
    }

    function onPreview(point, context) {

        const state = context.getState();

        if (!state.isDrawing || state.currentPoints.length === 0) {
            return;
        }

        const points = [
            ...state.currentPoints,
            point.clone()
        ];

        const geometry =
            new THREE.BufferGeometry().setFromPoints(points);

        const material =
            new THREE.LineBasicMaterial({
                color: 0xff00ff,
                linewidth: 2.5,
                transparent: false,
                opacity: 1,
                depthTest: false,
                depthWrite: false,
                toneMapped: false
            });

        const preview = new THREE.Line(geometry, material);

        context.setPreview(preview);
    }

    function onOption(input, context) {

        const state = context.getState();

        if (!state.isDrawing) return false;

        const isClose =
            input === 'C' || input === 'CLOSE';

        const isUndo =
            input === 'U' || input === 'UNDO';

        // Close polyline
        if (isClose) {

            if (state.currentPoints.length > 2) {

                const points = [
                    ...state.currentPoints,
                    state.currentPoints[0].clone()
                ];
                // CUTOUT intercepts addEntity() and installs its next prompt
                // while commit() registers this profile. Finish the native
                // PLINE tool first so its active-tool option handler cannot
                // consume the subsequent CUTOUT depth value as a command.
                const isCutoutProfile = Boolean(global.__SAFAR_CUTOUT_PROFILE_CAPTURE);

                // Reset before registering the closed entity so a later
                // finish callback cannot register this chain again.
                context.updateState({
                    currentPoints: [],
                    basePoint: null,
                    isDrawing: false,
                    toolStep: 0
                });

                if (isCutoutProfile) {
                    context.finishCurrentTool();
                }

                commit(points, context);
                context.clearPreview();

                // Ordinary PLINE remains active for another chain. During
                // CUTOUT, do not overwrite the pending CUTOUT_DEPTH prompt.
                if (!isCutoutProfile) {
                    context.setPrompt('PLINE — Pick start point:');
                }

            } else {

                context.writeHistory(
                    'PLINE — need at least 3 points to close.'
                );

            }

            return true;
        }

        // Undo last vertex
        if (isUndo) {

            const points = [...state.currentPoints];

            points.pop();

            if (points.length === 0) {

                context.updateState({
                    currentPoints: [],
                    basePoint: null,
                    isDrawing: false,
                    toolStep: 0
                });
                context.clearPreview();
                context.setPrompt('PLINE — Pick start point:');

            } else {

                context.updateState({
                    currentPoints: points,
                    basePoint: points[points.length - 1]
                });

                context.clearPreview();

                context.setPrompt(
                    'PLINE — Last vertex removed. Next point:'
                );
            }

            return true;
        }

        return false;
    }

    // ENTER behavior
    function onEnter(context) {

        const state = context.getState();

        if (state.currentPoints.length > 1) {

            // Clear the active chain BEFORE registering the entity. If the
            // command framework subsequently calls onFinish, it cannot commit
            // the same polyline a second time.
            const pointsToCommit = state.currentPoints.slice();
            context.updateState({
                currentPoints: [],
                basePoint: null,
                isDrawing: false,
                toolStep: 0
            });
            commit(pointsToCommit, context);
            context.clearPreview();
            context.setPrompt('PLINE — Pick start point:');

        } else if (state.isDrawing) {

            // Discard incomplete first point but keep command active.
            context.updateState({
                currentPoints: [],
                basePoint: null,
                isDrawing: false,
                toolStep: 0
            });
            context.clearPreview();
            context.setPrompt('PLINE — Pick start point:');

        } else {

            context.finishCurrentTool();

        }
    }

    // Called when another command starts or ESC is pressed.
    function onFinish(context) {

        const state = context.getState();
        const pointsToCommit = state.isDrawing && state.currentPoints.length > 1
            ? state.currentPoints.slice()
            : [];

        // Always reset first. Tool finish may be triggered through multiple
        // command-exit paths; a second invocation must never register the
        // same vertex chain again.
        context.updateState({
            currentPoints: [],
            basePoint: null,
            isDrawing: false,
            toolStep: 0
        });
        context.clearPreview();

        if (pointsToCommit.length > 1) {
            commit(pointsToCommit, context);
        }
    }

    CAD.registerTool('polyline', {
        onClick: onClick,
        onPreview: onPreview,
        onOption: onOption,
        onEnter: onEnter,
        onFinish: onFinish
    });

    CAD.registerCommand({
        name: 'PLINE',
        aliases: ['PL'],
        desc: 'Draw a 2D polyline',
        category: 'draw',

        execute(context) {
            context.setTool('polyline');
        }
    });

})(window);
