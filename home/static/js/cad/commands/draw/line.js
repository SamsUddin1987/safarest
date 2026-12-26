
/**
 * SAFAR EDGE CAD
 * Independent LINE Command
 *
 * Responsibilities:
 * - Start LINE command through registry
 * - Handle first and subsequent points
 * - Create line entities
 * - Generate dynamic preview
 * - Handle CLOSE and UNDO options
 * - Restore line continuation after undo
 */

(function (global) {

    'use strict';

    const CAD = global.CAD;
    const THREE = global.THREE;

    if (!CAD || !THREE) {
        throw new Error('LINE: CAD Registry or Three.js unavailable.');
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
            const target = (hits || []).find(o =>
                o &&
                o.isMesh &&
                !o.userData?.isPreview &&
                o.userData?.type !== 'line'
            );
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
                material.depthTest = true;
                material.needsUpdate = true;
            }
        });
        return entity;
    }






    // =====================================
    // CREATE LINE ENTITY
    // =====================================

    function commit(p1, p2, context) {

        const geometry =
            new THREE.BufferGeometry().setFromPoints([p1, p2]);

        const material =
            new THREE.LineBasicMaterial({
                color: 0xffffff,
                linewidth: 1.5,
                transparent: false,
                opacity: 1,
                depthTest: true,
                depthWrite: false,
                toneMapped: false
            });

        const line = new THREE.Line(geometry, material);
        line.renderOrder = 10000;

        const workPlane = global.SafarEdge3D
            ? global.SafarEdge3D.getWorkPlane()
            : 'XY';
        const currentLayer = global.CAD && global.CAD.Dimension &&
            typeof global.CAD.Dimension.getCurrentLayer === 'function'
            ? global.CAD.Dimension.getCurrentLayer() : '0';
        line.userData = {
            type: 'line', layer: currentLayer, workPlane, originalColor: 0xffffff
        };

        line.userData.colorMode = 'ByLayer';
        context.addEntity(line);

        if (global.CAD?.Dimension?.applyLayerState) {
            global.CAD.Dimension.applyLayerState(line);
        }
        if (global.SafarEdgeGridSystem && typeof global.SafarEdgeGridSystem.registerLine === 'function') {
            global.SafarEdgeGridSystem.registerLine(line, p1, p2, workPlane);
        }

        return line;

    }

    // =====================================
    // DYNAMIC PREVIEW
    // =====================================

    function onPreview(point, context) {

        const state = context.getState();

        if (!state.basePoint) return;

        const geometry =
            new THREE.BufferGeometry().setFromPoints([
                state.basePoint,
                point
            ]);

        const material =
            new THREE.LineBasicMaterial({
                color: getContrastDrawingColor(context),
                linewidth: 1.5,
                depthTest: false,
                depthWrite: false,
                toneMapped: false
            });

        const preview = new THREE.Line(
            geometry,
            material
        );

        context.setPreview(preview);

        context.setPrompt(
            `LINE — Dist: ${context.formatValue(
                state.basePoint.distanceTo(point)
            )}`
        );

    }


    // =====================================
    // CLOSE / UNDO OPTIONS
    // =====================================

    function onOption(input, context) {

        const state = context.getState();

        if (!state.isDrawing) return false;

        const isClose =
            input === 'C' || input === 'CLOSE';

        const isUndo =
            input === 'U' || input === 'UNDO';


        // CLOSE LINE CHAIN
        if (isClose) {

            if (
                state.lineChainStart &&
                state.lineSegCount > 1
            ) {

                commit(
                    state.basePoint,
                    state.lineChainStart,
                    context
                );

            } else {

                context.writeHistory(
                    'LINE — need at least 2 segments to close.'
                );

            }

            context.setTool('line');

            return true;
        }


        // UNDO LAST LINE SEGMENT
        if (isUndo) {

            if (state.lineSegCount > 0) {

                // afterUndo() will restore the point
                // and decrement the segment count.
                context.undo();

            } else {

                context.setTool('line');

            }

            return true;
        }

        return false;
    }


    // =====================================
    // RESTORE STATE AFTER UNDO
    // =====================================

    function onClick(point, context) {

        // Remove the previous temporary preview.
        context.clearPreview();

        const state = context.getState();

        // First point
        if (!state.isDrawing) {

            context.updateState({

                basePoint: point,
                currentPoints: [point],
                lineChainStart: point,
                lineSegCount: 0,
                isDrawing: true,
                toolStep: 1

            });

            context.setPrompt(
                'LINE — Specify next point (C = Close, U = Undo):'
            );

            return;
        }

        // Subsequent point
        commit(state.basePoint, point, context);

        context.updateState({

            basePoint: point,
            lineSegCount: state.lineSegCount + 1

        });

        context.setPrompt(
            'LINE — Specify next point (C = Close, U = Undo):'
        );

    }

    // =====================================
    // RESTORE STATE AFTER UNDO
    // =====================================

    function afterUndo(action, context) {

        const state = context.getState();

        if (
            state.currentTool !== 'line' ||
            !state.isDrawing
        ) {
            return;
        }

        const object =
            action &&
            action.objs &&
            action.objs[0];

        if (
            !object ||
            !object.geometry ||
            !object.userData ||
            object.userData.type !== 'line'
        ) {
            return;
        }

        const position = object.geometry.attributes.position;

        if (!position || position.count < 2) return;

        const previousPoint = new THREE.Vector3(
            position.getX(0),
            position.getY(0),
            0
        );

        context.updateState({

            basePoint: previousPoint,

            lineSegCount: Math.max(
                0,
                state.lineSegCount - 1
            )

        });

        context.clearPreview();

        context.setPrompt(
            'LINE — Specify next point (C = Close, U = Undo):'
        );

    }

    // =====================================
    // REGISTER LINE TOOL
    // =====================================

    CAD.registerTool('line', {

        onClick: onClick,

        onPreview: onPreview,

        onOption: onOption,

        afterUndo: afterUndo

    });


    // =====================================
    // REGISTER LINE COMMAND
    // =====================================

    CAD.registerCommand({

        name: 'LINE',

        aliases: ['L'],

        desc: 'Draw straight line segments',

        category: 'draw',

        execute(context) {

            context.setTool('line');

        }

    });

})(window);
