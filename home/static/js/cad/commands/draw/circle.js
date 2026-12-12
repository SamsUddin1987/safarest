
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
                color: 0xffff00,
                linewidth: 2
            });

        const circle = new THREE.Line(geometry, material);

        const frame = global.SafarEdge3D.getDrawingFrame();

        circle.userData = {
            type: 'circle',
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
            },
            originalColor: 0xffff00
        };

        context.addEntity(circle);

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
                color: 0xff00ff,
                linewidth: 2.5,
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
