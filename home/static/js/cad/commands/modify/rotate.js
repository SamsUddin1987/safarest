/**
 * SAFAR EDGE CAD - ROTATE
 * Rotates selected entities around a base point.
 * Supports cursor-driven manual rotation with a live ghost preview and
 * direct numeric angle entry in degrees.
 */
(function (global) {
    'use strict';

    const CAD = global.CAD;
    const Utils = global.CADModifyUtils;

    let objects = [];
    let basePoint = null;
    let previewObjects = [];
    let previewAngle = 0;

    function rotationMatrix(THREE, point, angle) {
        return new THREE.Matrix4()
            .makeTranslation(point.x, point.y, point.z || 0)
            .multiply(new THREE.Matrix4().makeRotationZ(angle))
            .multiply(new THREE.Matrix4().makeTranslation(-point.x, -point.y, -(point.z || 0)));
    }

    function clearPreview(context) {
        if (previewObjects.length && context) {
            Utils.disposePreview(context, previewObjects);
        }
        previewObjects = [];
        previewAngle = 0;
    }

    function reset(context) {
        clearPreview(context);
        objects = [];
        basePoint = null;
    }

    function applyRotation(angle, context) {
        if (!objects.length || !basePoint || !Number.isFinite(angle)) return;

        const before = context.captureObjects(objects);
        context.applyMatrix(
            objects,
            rotationMatrix(context.getThree(), basePoint, angle)
        );
        context.recordModify(objects, before);
        context.notify(
            `Rotated ${objects.length} object(s) by ${(angle * 180 / Math.PI).toFixed(2)}°. `
        );

        reset(context);
        context.finishCurrentTool();
    }

    function angleAtPoint(point) {
        return Math.atan2(point.y - basePoint.y, point.x - basePoint.x);
    }

    CAD.registerTool('rotate', {
        onStart(context) {
            objects = Utils.selected(context, 'ROTATE');
            if (!objects || !objects.length) {
                context.finishCurrentTool();
                return;
            }
            context.setPrompt(`ROTATE — ${objects.length} object(s). Specify base point:`);
        },

        onClick(point, context) {
            if (!basePoint) {
                basePoint = point.clone();
                previewObjects = Utils.cloneForPreview(context, objects);
                previewAngle = 0;
                context.updateState({ isDrawing: true, basePoint });
                context.setPrompt(
                    'ROTATE — Move cursor for live manual rotation and click to confirm, or type an angle in degrees:'
                );
                return;
            }

            const angle = angleAtPoint(point);
            applyRotation(angle, context);
        },

        onPreview(point, context) {
            if (!basePoint || !previewObjects.length) return;

            const targetAngle = angleAtPoint(point);
            const deltaAngle = targetAngle - previewAngle;

            if (Math.abs(deltaAngle) > 1e-10) {
                context.applyMatrix(
                    previewObjects,
                    rotationMatrix(context.getThree(), basePoint, deltaAngle)
                );
                previewAngle = targetAngle;
            }

            context.setPrompt(
                `ROTATE — ${objects.length} object(s) | Angle: ${(targetAngle * 180 / Math.PI).toFixed(2)}° | Click to confirm or type angle`
            );
        },

        onOption(value, context) {
            const raw = String(value == null ? '' : value).trim();
            if (!raw) return false;

            const degrees = Number(raw);
            if (!Number.isFinite(degrees)) return false;

            if (!basePoint) {
                context.setPrompt('ROTATE — Specify base point first, then enter the angle in degrees.');
                return true;
            }

            applyRotation(degrees * Math.PI / 180, context);
            return true;
        },

        onFinish(context) {
            reset(context);
        }
    });

    CAD.registerCommand({
        name: 'ROTATE',
        aliases: ['RO'],
        desc: 'Rotate selected objects with manual live preview or numeric angle',
        category: 'modify',
        execute: () => CAD.createContext().setToolName('rotate')
    });
})(window);
