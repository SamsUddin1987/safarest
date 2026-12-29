
/**
 * SAFAR EDGE CAD
 * Independent CIRCLE Command
 *
 * Features:
 * - Center point
 * - Radius input through cursor or coordinates
 * - Dynamic preview
 * - Circle creation
 */

(function (global) {
    'use strict';

    const CAD = global.CAD;
    const THREE = global.THREE;

    if (!CAD || !THREE) {
        throw new Error('CIRCLE: CAD Registry or Three.js unavailable.');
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





    const SEGMENTS = 64;

    function getDrawingAxes() {
        const frame = global.SafarEdge3D &&
            typeof global.SafarEdge3D.getDrawingFrame === 'function'
            ? global.SafarEdge3D.getDrawingFrame() : null;
        return frame || {
            u: new THREE.Vector3(1, 0, 0),
            v: new THREE.Vector3(0, 1, 0)
        };
    }

    function circlePoints(center, radius) {
        const axes = getDrawingAxes();
        const points = [];
        for (let i = 0; i <= SEGMENTS; i++) {
            const theta = (i / SEGMENTS) * Math.PI * 2;
            points.push(
                center.clone()
                    .addScaledVector(axes.u, Math.cos(theta) * radius)
                    .addScaledVector(axes.v, Math.sin(theta) * radius)
            );
        }
        return points;
    }

    function commit(center, radius, context) {

        const points = circlePoints(center, radius);

        const geometry =
            new THREE.BufferGeometry().setFromPoints(points);

        const material =
            new THREE.LineBasicMaterial({
                color: getContrastDrawingColor(context),
                linewidth: 2,
                transparent: false,
                opacity: 1,
                depthWrite: false,
                toneMapped: false
            });

        const circle = new THREE.Line(geometry, material);
        circle.renderOrder = 10000;

        const frame = global.SafarEdge3D.getDrawingFrame();

        const currentLayer =
            global.CAD &&
            global.CAD.Dimension &&
            typeof global.CAD.Dimension.getCurrentLayer === 'function'
                ? global.CAD.Dimension.getCurrentLayer()
                : '0';

        circle.userData = {
            type: 'circle',
            layer: currentLayer,
            colorMode: 'ByLayer',
            center: center.clone(),
            radius: radius,
            workPlane: frame.name || 'XY',
            circleAxesU: {
                x: getDrawingAxes().u.x,
                y: getDrawingAxes().u.y,
                z: getDrawingAxes().u.z
            },
            circleAxesV: {
                x: getDrawingAxes().v.x,
                y: getDrawingAxes().v.y,
                z: getDrawingAxes().v.z
            }
        };

        context.addEntity(circle);

        if (
            global.CAD &&
            global.CAD.Dimension &&
            typeof global.CAD.Dimension.applyLayerState === 'function'
        ) {
            global.CAD.Dimension.applyLayerState(circle);
        }

        return circle;
    }

    function onClick(point, context) {

        context.clearPreview();

        const state = context.getState();

        // Center point
        if (!state.isDrawing) {

            context.updateState({
                basePoint: point,
                currentPoints: [point],
                isDrawing: true,
                toolStep: 1
            });

            context.setPrompt('CIRCLE — Specify radius by clicking, or type a radius value:');
            context.setPendingCommand({
                name: 'CIRCLE radius',
                onText(raw) {
                    const radius = Number(String(raw || '').trim());
                    if (!Number.isFinite(radius) || radius <= 0) {
                        context.setPrompt('CIRCLE — Radius must be a positive number. Enter radius or click a point:');
                        return true;
                    }
                    const current = context.getState();
                    if (!current.basePoint) return true;
                    commit(current.basePoint, radius, context);
                    context.setPendingCommand(null);
                    context.updateState({ basePoint: null, currentPoints: [], isDrawing: false, toolStep: 0 });
                    context.setTool('circle');
                    context.setPrompt('CIRCLE — Specify center point:');
                    return true;
                },
                onEnter() {
                    context.setPendingCommand(null);
                    context.setPrompt('CIRCLE — Click a radius point or enter a numeric radius.');
                }
            });
            return;
        }

        // A second click remains the fast cursor-based radius method.
        // The command-line pending prompt also accepts an exact numeric radius.
        const radius = state.basePoint.distanceTo(point);
        if (Number.isFinite(radius) && radius > 0) {
            context.setPendingCommand(null);
            commit(state.basePoint, radius, context);
            context.updateState({ basePoint: null, currentPoints: [], isDrawing: false, toolStep: 0 });
            context.setTool('circle');
            context.setPrompt('CIRCLE — Specify center point:');
        }
    }

    function onPreview(point, context) {

        const state = context.getState();

        if (!state.isDrawing || !state.basePoint) return;

        const radius =
            state.basePoint.distanceTo(point);

        const points =
            circlePoints(state.basePoint, radius);

        const geometry =
            new THREE.BufferGeometry().setFromPoints(points);

        const material =
            new THREE.LineBasicMaterial({
                color: getContrastDrawingColor(context),
                linewidth: 2.5,
                transparent: false,
                opacity: 1,
                depthTest: false,
                depthWrite: false,
                toneMapped: false
            });

        const preview = new THREE.Line(geometry, material);

        context.setPreview(preview);

        context.setPrompt(
            `CIRCLE — Radius: ${context.formatValue(radius)}`
        );
    }

    function onEnter(context) {

        const state = context.getState();

        if (state.isDrawing) {
            context.setTool('circle');
        } else {
            context.setPendingCommand(null);
            context.finishCurrentTool();
        }
    }

    CAD.registerTool('circle', {
        onClick: onClick,
        onPreview: onPreview,
        onEnter: onEnter
    });

    CAD.registerCommand({
        name: 'CIRCLE',
        aliases: ['C'],
        desc: 'Draw a circle (centre, radius)',
        category: 'draw',

        execute(context) {
            context.setTool('circle');
        }
    });

})(window);
