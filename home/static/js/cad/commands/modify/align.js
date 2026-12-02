/**
 * SAFAR EDGE CAD - ALIGN
 * Two-point alignment with optional uniform scaling.
 * Source objects must be selected before starting ALIGN.
 */
(function (global) {
    'use strict';

    const CAD = global.CAD;
    const Utils = global.CADModifyUtils;

    let objects = [];
    let sourcePoint1 = null;
    let sourcePoint2 = null;
    let destinationPoint1 = null;
    let destinationPoint2 = null;
    let awaitingScaleChoice = false;

    function reset() {
        objects = [];
        sourcePoint1 = null;
        sourcePoint2 = null;
        destinationPoint1 = null;
        destinationPoint2 = null;
        awaitingScaleChoice = false;
    }

    function pointDistance2D(a, b) {
        return Math.hypot(b.x - a.x, b.y - a.y);
    }

    function makeAlignmentMatrix(THREE, scaleObjects) {
        const sx = sourcePoint2.x - sourcePoint1.x;
        const sy = sourcePoint2.y - sourcePoint1.y;
        const dx = destinationPoint2.x - destinationPoint1.x;
        const dy = destinationPoint2.y - destinationPoint1.y;
        const sourceLength = Math.hypot(sx, sy);
        const destinationLength = Math.hypot(dx, dy);

        if (sourceLength <= 1e-12 || destinationLength <= 1e-12) {
            throw new Error('ALIGN reference points must define two non-zero directions.');
        }

        const angle = Math.atan2(sx * dy - sy * dx, sx * dx + sy * dy);
        const factor = scaleObjects ? destinationLength / sourceLength : 1;
        const matrix = new THREE.Matrix4()
            .makeTranslation(destinationPoint1.x, destinationPoint1.y, destinationPoint1.z || 0)
            .multiply(new THREE.Matrix4().makeRotationZ(angle))
            .multiply(new THREE.Matrix4().makeScale(factor, factor, 1))
            .multiply(new THREE.Matrix4().makeTranslation(
                -sourcePoint1.x, -sourcePoint1.y, -(sourcePoint1.z || 0)
            ));

        return { matrix, angle, factor };
    }

    // THREE.Sprite geometry is camera-facing. Its texture orientation and
    // displayed size are controlled by material.rotation and object.scale,
    // not by the vertex geometry transformed by CAD.applyMatrix().
    function transformSprites(sourceObjects, angle, factor) {
        const visited = new Set();
        (sourceObjects || []).forEach(root => {
            const apply = object => {
                if (!object || !object.isSprite || visited.has(object)) return;
                visited.add(object);
                object.scale.x *= factor;
                object.scale.y *= factor;
                const materials = Array.isArray(object.material)
                    ? object.material
                    : [object.material];
                materials.forEach(material => {
                    if (material && Number.isFinite(material.rotation)) {
                        material.rotation += angle;
                        material.needsUpdate = true;
                    }
                });
            };
            apply(root);
            if (root && typeof root.traverse === 'function') root.traverse(apply);
        });
    }

    function complete(scaleObjects, context) {
        let transform;
        try {
            transform = makeAlignmentMatrix(context.getThree(), scaleObjects);
        } catch (error) {
            context.setPrompt(`ALIGN — ${error.message} Start ALIGN again.`);
            reset();
            context.finishCurrentTool();
            return;
        }

        const before = context.captureObjects(objects);
        context.applyMatrix(objects, transform.matrix);
        transformSprites(objects, transform.angle, transform.factor);
        context.recordModify(objects, before);
        context.notify(
            `ALIGN — ${objects.length} object(s) aligned. ` +
            `Rotation: ${(transform.angle * 180 / Math.PI).toFixed(6)}°, ` +
            `Scale: ${transform.factor.toFixed(10)}.`
        );
        reset();
        context.finishCurrentTool();
    }

    CAD.registerTool('align', {
        onStart(context) {
            objects = Utils.selected(context, 'ALIGN') || [];
            if (!objects.length) {
                context.setPrompt('ALIGN — Select source object(s) first, then run ALIGN.');
                context.finishCurrentTool();
                return;
            }
            context.setPrompt(`ALIGN — ${objects.length} source object(s). Specify first source reference point:`);
        },

        onClick(point, context) {
            if (!objects.length || awaitingScaleChoice) return;

            if (!sourcePoint1) {
                sourcePoint1 = point.clone();
                context.updateState({ isDrawing: true, basePoint: sourcePoint1 });
                context.setPrompt('ALIGN — Specify second source reference point:');
                return;
            }
            if (!sourcePoint2) {
                if (pointDistance2D(sourcePoint1, point) <= 1e-12) {
                    context.setPrompt('ALIGN — Source reference points must be different. Specify second source point again:');
                    return;
                }
                sourcePoint2 = point.clone();
                context.setPrompt('ALIGN — Specify first destination reference point:');
                return;
            }
            if (!destinationPoint1) {
                destinationPoint1 = point.clone();
                context.setPrompt('ALIGN — Specify second destination reference point:');
                return;
            }
            if (!destinationPoint2) {
                if (pointDistance2D(destinationPoint1, point) <= 1e-12) {
                    context.setPrompt('ALIGN — Destination reference points must be different. Specify second destination point again:');
                    return;
                }
                destinationPoint2 = point.clone();
                awaitingScaleChoice = true;
                context.updateState({ isDrawing: true, basePoint: destinationPoint1 });
                context.setPrompt('ALIGN — Scale objects to match destination distance? [Yes/No] <No>:');
            }
        },

        onOption(value, context) {
            if (!awaitingScaleChoice) return false;
            const answer = String(value || '').trim().toUpperCase();
            if (['Y', 'YES'].includes(answer)) {
                complete(true, context);
                return true;
            }
            if (['N', 'NO', ''].includes(answer)) {
                complete(false, context);
                return true;
            }
            context.setPrompt('ALIGN — Please answer Yes or No:');
            return true;
        },

        onEnter(context) {
            if (awaitingScaleChoice) complete(false, context);
        },

        onFinish() {
            reset();
        }
    });

    CAD.registerCommand({
        name: 'ALIGN',
        aliases: ['AL'],
        desc: 'Align selected objects using two reference points',
        category: 'modify',
        execute: () => CAD.createContext().setToolName('align')
    });
})(window);
