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
    let pendingCutObjects = [];
    let pendingCutVisualState = [];
    let pendingCutPaste = false;

    function cloneCadObject(source) {
        const wideLines = global.SafarEdgeWideLines;
        const visualState = global.CADVisualState;
        const selectedObjects = global.CADSelection &&
            typeof global.CADSelection.getObjects === 'function'
                ? global.CADSelection.getObjects()
                : [];

        const wasSelected = selectedObjects.includes(source);

        // Temporarily restore the actual drawing colours before cloning.
        // This also restores child materials and grouped entities.
        if (visualState && typeof visualState.apply === 'function') {
            visualState.apply(source, 'normal');
        }

        const serializationToken =
            wideLines &&
            typeof wideLines.beginSerialization === 'function'
                ? wideLines.beginSerialization(source)
                : null;

        let copy;

        try {
            copy = source.clone(true);

            const cloneTree = (src, dst) => {
                if (src.geometry) {
                    dst.geometry = src.geometry.clone();
                }

                if (src.material) {
                    const cloneMaterial = material => {
                        if (!material) return material;

                        const cloned = material.clone();

                        // Preserve custom MSDF shader callbacks.
                        if (typeof material.onBeforeCompile === 'function') {
                            cloned.onBeforeCompile = material.onBeforeCompile;
                        }

                        if (typeof material.customProgramCacheKey === 'function') {
                            cloned.customProgramCacheKey = material.customProgramCacheKey;
                        }

                        // MSDF text uses a shared atlas through the uMap uniform.
                        // Identify MSDF using the owning TEXT object's metadata.
                        if (
                            src.userData?.msdfTextPilot === true &&
                            material.uniforms?.uMap?.value
                        ) {
                            cloned.uniforms.uMap.value = material.uniforms.uMap.value;
                        } else if (
                                src.userData?.msdfTextPilot === true &&
                                material.uniforms?.uMap?.value
                            ) {
                                cloned.uniforms.uMap.value = material.uniforms.uMap.value;

                                if (material.uniforms.uColor?.value) {
                                    cloned.uniforms.uColor.value =
                                        material.uniforms.uColor.value.clone();
                                }
                            } else if (material.userData?.safarEdgeMSDF === true) {
                                cloned.map = material.map;
                            } else if (material.map && dst.isSprite) {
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

                dst.userData = JSON.parse(
                    JSON.stringify(src.userData || {})
                );

                const childCount = Math.min(
                    src.children.length,
                    dst.children.length
                );

                for (let i = 0; i < childCount; i++) {
                    cloneTree(src.children[i], dst.children[i]);
                }
            };

            cloneTree(source, copy);

            // Do not force originalColor or white here.
            // The cloned materials already contain their actual base colours.

            return copy;

        } finally {
            if (
                serializationToken &&
                wideLines &&
                typeof wideLines.endSerialization === 'function'
            ) {
                wideLines.endSerialization(serializationToken);
            }

            // Restore the original source's selection appearance.
            if (wasSelected && visualState &&
                typeof visualState.apply === 'function') {
                visualState.apply(source, 'selected');
            }
        }
    }

    function visitObjectMaterials(object, callback) {
        if (!object) return;
        const materials = Array.isArray(object.material)
            ? object.material
            : (object.material ? [object.material] : []);
        materials.forEach(material => callback(material, object));
        (object.children || []).forEach(child => visitObjectMaterials(child, callback));
    }

    function createCopyPreview(context, sources) {
        const scene = context.getScene();

        const previews = (sources || []).map(source => {
            // Use COPY's own complete cloning implementation.
            const copy = cloneCadObject(source);

            // Apply preview appearance recursively.
            visitObjectMaterials(copy, (material, object) => {
                if (!material) return;

                const isMSDFText =
                    object.userData?.msdfTextPilot === true;

                material.transparent = true;
                material.depthWrite = false;

                if (isMSDFText) {
                    // Preserve MSDF rendering behaviour.
                    material.depthTest = false;

                    // MSDF text colour is controlled by this uniform.
                    if (material.uniforms?.uColor?.value) {
                        material.uniforms.uColor.value.setHex(0x00e5ff);
                    }

                    material.needsUpdate = true;
                    return;
                }

                material.depthTest = true;
                material.opacity = 0.68;

                if (material.color) {
                    material.color.setHex(0x00e5ff);
                }
            });

            copy.visible = true;
            copy.updateMatrixWorld(true);

            scene.add(copy);

            return copy;
        });

        return previews;
    }

    function fadePendingCutObjects(objects) {
        restorePendingCutAppearance();
        pendingCutObjects = (objects || []).slice();
        pendingCutVisualState = [];
        const seenMaterials = new Set();

        pendingCutObjects.forEach(object => {
            visitObjectMaterials(object, (material, owner) => {
                if (!material || seenMaterials.has(material)) return;
                seenMaterials.add(material);
                pendingCutVisualState.push({
                    material,
                    opacity: material.opacity,
                    transparent: material.transparent,
                    depthWrite: material.depthWrite,
                    needsUpdate: material.needsUpdate,
                    color: material.color && material.color.isColor ? material.color.clone() : null
                });
                if (material.color && material.color.isColor) {
                    material.color.lerp(new THREE.Color(0x888888), 0.68);
                }
                material.transparent = true;
                const sourceOpacity = Number.isFinite(material.opacity) ? material.opacity : 1;
                material.opacity = sourceOpacity * 0.28;
                material.depthWrite = false;
                material.needsUpdate = true;
            });
        });
        const pdfRenderer = window.SafarEdgePdfGpuRenderer;
        if (pdfRenderer && typeof pdfRenderer.markDirty === 'function') {
            pdfRenderer.markDirty(pendingCutObjects);
        }
    }

    function restorePendingCutAppearance() {
        pendingCutVisualState.forEach(state => {
            if (!state.material) return;
            state.material.opacity = state.opacity;
            state.material.transparent = state.transparent;
            state.material.depthWrite = state.depthWrite;
            if (state.color && state.material.color) state.material.color.copy(state.color);
            state.material.needsUpdate = true;
        });
        pendingCutVisualState = [];
        const pdfRenderer = window.SafarEdgePdfGpuRenderer;
        if (pdfRenderer && typeof pdfRenderer.markDirty === 'function' && pendingCutObjects.length) {
            pdfRenderer.markDirty(pendingCutObjects);
        }
    }

    function clearPendingCutState(restoreAppearance) {
        if (restoreAppearance) restorePendingCutAppearance();
        pendingCutObjects = [];
        pendingCutPaste = false;
    }

    function cancelPendingCut() {
        if (!pendingCutObjects.length) return false;
        clearPendingCutState(true);
        if (typeof updateSelectionGrips === 'function') updateSelectionGrips();
        notify('CUT cancelled. Original source objects restored.');
        return true;
    }

    function clearPreview(context) {
        Utils.disposePreview(context, previewObjects);
        previewObjects = [];
        previewDelta = { x: 0, y: 0, z: 0 };
    }

    function reset(context) {
        clearPreview(context);
        if (pendingCutPaste) clearPendingCutState(true);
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

        // A CUT remains in the drawing as a faded ghost until the user commits
        // the destination with a click. The paste preview always uses the
        // immutable, full-opacity clipboard snapshots.
        const isCutPaste = pendingCutObjects.length > 0;
        pendingCutPaste = isCutPaste;
        const pasteSources = cadClipboard.map(cloneCadObject);
        const insertionBase = cadClipboardBasePoint
            ? cadClipboardBasePoint.clone()
            : new THREE.Vector3();

        setTool('copy', {
            sources: pasteSources,
            basePoint: insertionBase,
            isCutPaste,
            cutSources: isCutPaste ? pendingCutObjects.slice() : []
        });
        return true;
    }

    function cutSelectedObjects() {
        const context = CAD.createContext();
        const liveObjects = context.getObjects();
        const liveSet = new Set(liveObjects);
        const selectedSnapshot = context.getSelectedObjects();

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

        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        bounds.forEach(b => {
            minX = Math.min(minX, b.minX);
            minY = Math.min(minY, b.minY);
            maxX = Math.max(maxX, b.maxX);
            maxY = Math.max(maxY, b.maxY);
        });

        // Replace any earlier pending CUT safely: its source objects return
        // to their original appearance before the new selection is ghosted.
        clearPendingCutState(true);
        cadClipboard = snapshots;
        cadClipboardBasePoint = new THREE.Vector3(
            (minX + maxX) / 2,
            (minY + maxY) / 2,
            0
        );

        fadePendingCutObjects(exactSelection);
        pendingCutPaste = true;

        // Keep the ghost entities in the drawing and remove them from active
        // selection so they cannot be mistaken for newly selected paste data.
        const cutSet = new Set(exactSelection);
        selectedObjects = (selectedObjects || []).filter(object => !cutSet.has(object));
        if (cutSet.has(hoverObject)) hoverObject = null;
        window.SafarEdgeCommandGripObjects = null;
        if (typeof updateSelectionGrips === 'function') updateSelectionGrips();

        notify(`Cut ${exactSelection.length} object(s). Source objects are faded; press Ctrl+V and click a destination to complete CUT. Press ESC to cancel and restore them.`);
        return true;
    }

    global.cloneCadObject = cloneCadObject;
    global.copySelectedObjects = copySelectedObjects;
    global.cutSelectedObjects = cutSelectedObjects;
    global.cancelPendingCut = cancelPendingCut;
    global.pasteCadObjects = pasteCadObjects;
    global.SafarEdgeClipboard = {
        getState() {
            return {
                count: Array.isArray(cadClipboard) ? cadClipboard.length : 0,
                pendingCutCount: pendingCutObjects.length,
                pendingCutPaste,
                hasBasePoint: !!cadClipboardBasePoint,
                entityTypes: (cadClipboard || []).map(object => object?.userData?.type || object?.type || 'unknown')
            };
        }
    };

    CAD.registerTool('copy', {
        onStart(context, options) {
            if (pendingCutObjects.length && !(options && options.isCutPaste)) {
                clearPendingCutState(true);
            }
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
                pendingCutPaste = !!options.isCutPaste;
                if (pendingCutPaste && Array.isArray(options.cutSources)) {
                    pendingCutObjects = options.cutSources.slice();
                }
                previewObjects = createCopyPreview(context, sourceObjects);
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
                previewObjects = createCopyPreview(context, sourceObjects);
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

            const copies = sourceObjects.map(source => cloneCadObject(source));

            // Translate the complete collection before registering it.
            context.translateObjects(copies, dx, dy, dz);

            // Register copies in the scene, drawing database and OSNAP index.
            context.addEntities(copies, false);

            // Force the PDF GPU renderer to refresh its complete entity index.
            // This also handles copied PDF lines that are rendered through GPU batches.
            const pdfRenderer = global.SafarEdgePdfGpuRenderer;

            if (pdfRenderer && typeof pdfRenderer.markDirty === 'function') {
                pdfRenderer.markDirty();
            }

            // Ensure copied object world matrices are current.
            copies.forEach(object => {
                object.updateMatrix();
                object.updateMatrixWorld(true);
            });

            if (global.renderer && typeof global.renderer.render === 'function') {
                global.renderer.render(global.scene, global.camera);
            }

            // Rebuild bubbles after copied entities enter the drawing.
            if (global.SafarEdgeGridSystem) {
                copies.forEach(object => {
                    global.SafarEdgeGridSystem.refreshEntity(object);
                });
            }

            if (pendingCutPaste && pendingCutObjects.length) {
                const originals = pendingCutObjects.filter(object =>
                    context.getObjects().includes(object)
                );

                // Restore original material settings before removing the
                // faded source objects. The operation is recorded as one
                // Replace transaction, so one Undo restores the source and
                // removes the pasted destination; Redo reapplies the move.
                restorePendingCutAppearance();
                if (typeof removeEntities === 'function') {
                    removeEntities(originals);
                } else if (typeof context.removeEntities === 'function') {
                    context.removeEntities(originals);
                } else {
                    originals.forEach(object => context.removeEntity(object));
                }

                undoStack.push({
                    type: 'replace',
                    beforeObjects: originals,
                    afterObjects: copies
                });
                redoStack = [];
                pendingCutObjects = [];
                pendingCutPaste = false;
                pendingCutVisualState = [];
                context.notify(`CUT — ${copies.length} object(s) placed. Source objects removed after destination click.`);
                // CUT is a single move transaction, unlike repeated COPY.
                // Finish immediately after the destination click to prevent
                // accidental additional placements from the same cut buffer.
                context.finishCurrentTool();
                return;
            } else {
                undoStack.push({ type: 'add', objs: copies });
                redoStack = [];
                if (global.SAFARESTCadFeedback) {
                    global.SAFARESTCadFeedback.record('copy', {
                        entity_count: copies.length,
                        entity_types: global.SAFARESTCadFeedback.summarizeEntities(copies),
                        metadata: { displacement: { x: dx, y: dy, z: dz } }
                    });
                }
                context.notify(
                    `COPY — ${copies.length} object(s) placed. Pick next destination or press ENTER.`
                );
            }

            previewObjects = createCopyPreview(context, sourceObjects);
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

            // Diagnostic must be here, AFTER translateObjects().
            console.log("COPY POSITION:", JSON.stringify({
                dx,
                dy,
                dz,
                local: previewObjects[0]?.position.toArray(),
                world: previewObjects[0]
                    ?.getWorldPosition(new THREE.Vector3()).toArray(),
                visible: previewObjects[0]?.visible,
                material: previewObjects[0]?.material?.type,
                isMSDF: previewObjects[0]?.userData?.msdfTextPilot
            }));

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
