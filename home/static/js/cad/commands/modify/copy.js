/**
 * SAFAR EDGE CAD - COPY
 * Copies selected entities, supports repeated placement and clipboard paste.
 */
(function (global) {
    'use strict';

    const CAD = global.CAD;
    const Utils = global.CADModifyUtils;

    let sourceObjects = [];
    let basePoint = null;
    let previewObjects = [];
    let previewDelta = { x: 0, y: 0, z: 0 };

    function cloneCadObject(source) {
        const copy = source.clone(true);

        // Object3D.clone(true) copies the hierarchy but does not copy render
        // callbacks. Dimension text uses onBeforeRender for zoom-aware sizing;
        // without restoring it, the text can vanish/become incorrectly scaled
        // in MOVE/COPY preview clones until the drawing is reloaded.
        const cloneTree = (src, dst) => {
            if (src.geometry) dst.geometry = src.geometry.clone();

            if (src.material) {
                const cloneMaterial = material => {
                    if (!material) return material;
                    const cloned = material.clone();
                    // Each copied Sprite gets an independent texture.
                    if (material.map && dst.isSprite) {
                        cloned.map = material.map.clone();
                        cloned.map.needsUpdate = true;
                    }
                    return cloned;
                };
                dst.material = Array.isArray(src.material)
                    ? src.material.map(cloneMaterial)
                    : cloneMaterial(src.material);
            }

            if (typeof src.onBeforeRender === 'function') {
                dst.onBeforeRender = src.onBeforeRender;
            }
            if (typeof src.onAfterRender === 'function') {
                dst.onAfterRender = src.onAfterRender;
            }

            dst.userData = JSON.parse(JSON.stringify(src.userData || {}));
            const childCount = Math.min(src.children.length, dst.children.length);
            for (let i = 0; i < childCount; i++) {
                cloneTree(src.children[i], dst.children[i]);
            }
        };

        cloneTree(source, copy);
        if (copy.material && copy.material.color) {
            copy.material.color.setHex(copy.userData.originalColor || 0xffffff);
        }
        return copy;
    }

    function clearPreview(context) {
        Utils.disposePreview(context, previewObjects);
        previewObjects = [];
        previewDelta = { x: 0, y: 0, z: 0 };
    }

    function reset(context) {
        clearPreview(context);
        sourceObjects = [];
        basePoint = null;
        window.SafarEdgeCommandGripObjects = null;
        if (typeof updateSelectionGrips === 'function') updateSelectionGrips();
    }

    function copySelectedObjects() {
        if (selectedObjects.length === 0) {
            notify('COPY: Select at least one object first.');
            return;
        }

        cadClipboard = selectedObjects.map(cloneCadObject);

        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;

        selectedObjects.forEach(object => {
            const bounds = getWorldBounds(object);
            minX = Math.min(minX, bounds.minX);
            minY = Math.min(minY, bounds.minY);
            maxX = Math.max(maxX, bounds.maxX);
            maxY = Math.max(maxY, bounds.maxY);
        });

        cadClipboardBasePoint = new THREE.Vector3(
            (minX + maxX) / 2,
            (minY + maxY) / 2,
            0
        );

        notify(`Copied ${cadClipboard.length} object(s).`);
    }

    function pasteCadObjects() {
        if (!Array.isArray(cadClipboard) || cadClipboard.length === 0) {
            notify('PASTE: Clipboard is empty. Use Ctrl+C or CUT first.');
            return false;
        }

        // Always paste from immutable clipboard snapshots. Never derive paste
        // sources from the current selection, which may have changed since COPY/CUT.
        const pasteSources = cadClipboard.map(cloneCadObject);
        const insertionBase = cadClipboardBasePoint
            ? cadClipboardBasePoint.clone()
            : new THREE.Vector3();

        setTool('copy', {
            sources: pasteSources,
            basePoint: insertionBase
        });
        return true;
    }

    function cutSelectedObjects() {
        const context = CAD.createContext();
        const liveObjects = context.getObjects();
        const liveSet = new Set(liveObjects);
        const selectedSnapshot = context.getSelectedObjects();

        // Resolve any selected child mesh/sprite back to its owning top-level
        // CAD entity. Keep only exact live entities; ignore stale references.
        const exactSelection = [];
        selectedSnapshot.forEach(item => {
            let entity = item;
            while (entity && !liveSet.has(entity)) entity = entity.parent;
            if (entity && liveSet.has(entity) && !exactSelection.includes(entity)) {
                exactSelection.push(entity);
            }
        });

        if (!exactSelection.length) {
            notify('CUT: Select one or more objects first.');
            return false;
        }

        // Build the complete clipboard snapshot before removing anything. If
        // cloning/bounds calculation fails, the drawing remains untouched.
        let snapshots;
        let bounds;
        try {
            snapshots = exactSelection.map(cloneCadObject);
            bounds = exactSelection.map(object => {
                const b = getWorldBounds(object);
                if (!b || ![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) {
                    throw new Error('Selected entity has invalid bounds.');
                }
                return b;
            });
        } catch (error) {
            console.error('SAFAR EDGE CUT: clipboard snapshot failed.', error);
            notify('CUT cancelled: Could not safely capture the selected objects.');
            return false;
        }

        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        bounds.forEach(b => {
            minX = Math.min(minX, b.minX);
            minY = Math.min(minY, b.minY);
            maxX = Math.max(maxX, b.maxX);
            maxY = Math.max(maxY, b.maxY);
        });
        const clipboardBase = new THREE.Vector3(
            (minX + maxX) / 2,
            (minY + maxY) / 2,
            0
        );

        // Restore selection colours before removal, then remove precisely the
        // captured live references in one batch. Undo restores these same refs.
        exactSelection.forEach(object => {
            if (object.material && object.material.color) {
                object.material.color.setHex(object.userData?.originalColor || 0xffffff);
            }
        });

        const removedCount = context.removeEntities(exactSelection);
        if (removedCount !== exactSelection.length) {
            notify('CUT could not remove the complete selection; clipboard was not changed.');
            return false;
        }

        cadClipboard = snapshots;
        cadClipboardBasePoint = clipboardBase;
        undoStack.push({ type: 'delete', objs: exactSelection.slice() });
        redoStack = [];
        hoverObject = null;
        window.SafarEdgeCommandGripObjects = null;
        if (typeof updateSelectionGrips === 'function') updateSelectionGrips();

        notify(`Cut ${exactSelection.length} object(s). Paste to place them; Ctrl+Z to undo CUT.`);
        return true;
    }

    global.cloneCadObject = cloneCadObject;
    global.copySelectedObjects = copySelectedObjects;
    global.cutSelectedObjects = cutSelectedObjects;
    global.pasteCadObjects = pasteCadObjects;
    global.SafarEdgeClipboard = {
        getState() {
            return {
                count: Array.isArray(cadClipboard) ? cadClipboard.length : 0,
                hasBasePoint: !!cadClipboardBasePoint,
                entityTypes: (cadClipboard || []).map(object => object?.userData?.type || object?.type || 'unknown')
            };
        }
    };

    CAD.registerTool('copy', {
        onStart(context, options) {
            sourceObjects = options && Array.isArray(options.sources)
                ? options.sources
                : context.getSelectedObjects();

            if (sourceObjects.length === 0) {
                context.notify('COPY: Select objects first.');
                context.finishCurrentTool();
                return;
            }

            // Publish the source objects before refreshing the overlay;
            // otherwise the previous selection is used for the markers.
            window.SafarEdgeCommandGripObjects = sourceObjects.slice();
            if (typeof updateSelectionGrips === 'function') {
                updateSelectionGrips();
            }

            if (options && options.basePoint) {
                basePoint = options.basePoint.clone();
                previewObjects = Utils.cloneForPreview(context, sourceObjects);
                context.updateState({ isDrawing: true, basePoint });
                context.setPrompt('PASTECLIP — Move cursor to insertion point and click:');
            } else {
                context.setPrompt(
                    `COPY — ${sourceObjects.length} object(s). Pick base point:`
                );
            }
        },

        onClick(point, context) {
            if (sourceObjects.length === 0) return;

            if (!basePoint) {
                basePoint = point.clone();
                previewObjects = Utils.cloneForPreview(context, sourceObjects);
                context.updateState({ isDrawing: true, basePoint });
                context.setPrompt('COPY — Move cursor to destination and click to place:');
                return;
            }

            const dx = point.x - basePoint.x;
            const dy = point.y - basePoint.y;
            const dz = (point.z || 0) - (basePoint.z || 0);

            if (Math.hypot(dx, dy, dz) < 1e-8) {
                context.setPrompt('COPY — Zero displacement. Pick another destination.');
                return;
            }

            clearPreview(context);

            const copies = sourceObjects.map(source => {
                const copy = cloneCadObject(source);
                context.translateObjects([copy], dx, dy, dz);
                context.addEntity(copy, false);
                return copy;
            });

            undoStack.push({ type: 'add', objs: copies });
            redoStack = [];

            context.notify(
                `COPY — ${copies.length} object(s) placed. Pick next destination or press ENTER.`
            );

            previewObjects = Utils.cloneForPreview(context, sourceObjects);
            context.translateObjects(previewObjects, dx, dy, dz);
            previewDelta = { x: dx, y: dy, z: dz };
        },

        onPreview(point, context) {
            if (!basePoint || previewObjects.length === 0) return;

            const dx = point.x - basePoint.x;
            const dy = point.y - basePoint.y;
            const dz = (point.z || 0) - (basePoint.z || 0);

            context.translateObjects(
                previewObjects,
                dx - previewDelta.x,
                dy - previewDelta.y,
                dz - previewDelta.z
            );

            previewDelta = { x: dx, y: dy, z: dz };
            context.setPrompt(
                `COPY — X: ${context.formatValue(dx)} | Y: ${context.formatValue(dy)} | Z: ${context.formatValue(dz)} | Click to place`
            );
        },

        onEnter(context) {
            context.finishCurrentTool();
        },

        onFinish(context) {
            reset(context);
        }
    });

    CAD.registerCommand({
        name: 'COPY',
        aliases: ['CO', 'CP'],
        desc: 'Copy selected objects',
        category: 'modify',
        execute: () => CAD.createContext().setToolName('copy')
    });
})(window);
