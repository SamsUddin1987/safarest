// 4D. UNDO / REDO  &  ZOOM EXTENTS
// ==========================================
function markSafarProjectDirty() {
    const manager = window.SafarEdgeProjectFiles;
    if (manager && typeof manager.markDirty === 'function') manager.markDirty();
}

function scheduleCadMeasurementTakeoffSync() {
    const takeoff = window.SafarEdgeMeasurements;
    if (takeoff && typeof takeoff.scheduleSync === 'function') {
        takeoff.scheduleSync();
    }
}

// Apply the side-panel defaults only to newly-created native entities. Imported
// PDF/DXF entities and cloned/pasted entities keep their own stored properties.
function applyCurrentPropertiesToNewEntity(obj) {
    if (!obj || !obj.userData || obj.userData.importedPDF || obj.userData.importedDXF ||
        obj.userData.isPasteClone || obj.userData.isClone || obj.userData.propertyOverrides) return;
    const defaults = window.SafarEdgeCurrentObjectProperties;
    if (!defaults) return;
    const overrides = {};
    ['color', 'lineweight', 'linetype', 'linetypeFactor'].forEach(key => {
        const value = defaults[key];
        if (value != null && value !== '' && value !== 'ByLayer') {
            overrides[key] = (key === 'lineweight' || key === 'linetypeFactor') ? Number(value) : value;
        }
    });
    if (Object.keys(overrides).length) obj.userData.propertyOverrides = overrides;
}

function addEntity(obj, record = true) {
    if (obj) {
        obj.userData = obj.userData || {};
        if (!obj.userData.layer) obj.userData.layer = (window.CAD && CAD.Dimension) ? CAD.Dimension.getCurrentLayer() : '0';
        // New native drawing entities use ByLayer unless a command explicitly
        // requests an explicit colour (for example, imported DXF entities).
        if (!obj.userData.colorMode && obj.userData.type !== 'dimension') obj.userData.colorMode = 'ByLayer';
        applyCurrentPropertiesToNewEntity(obj);
        if (window.CAD && CAD.Dimension && CAD.Dimension.applyLayerState) CAD.Dimension.applyLayerState(obj);
        if (window.SafarEdgeWideLines) window.SafarEdgeWideLines.attachTree(obj);
    }
    scene.add(obj);
    drawnObjects.push(obj);
    if (window.CADSnapping && typeof window.CADSnapping.add === 'function') window.CADSnapping.add([obj]);
    if (record) {
        undoStack.push({ type: 'add', objs: [obj] });
        redoStack = [];
        markSafarProjectDirty();
        scheduleCadMeasurementTakeoffSync();
    }
}

// Add a collection of entities as one committed operation. This avoids
// repeating OSNAP index updates, project dirty notifications, measurement
// sync scheduling and PDF GPU flush scheduling for every copied entity.
function addEntities(objects, record = true) {
    const existing = new Set(drawnObjects);
    const unique = Array.from(new Set((objects || []).filter(Boolean)))
        .filter(obj => !existing.has(obj));
    if (!unique.length) return 0;

    const pdfRenderer = window.SafarEdgePdfGpuRenderer;
    if (pdfRenderer && typeof pdfRenderer.beginImport === 'function') {
        pdfRenderer.beginImport();
    }

    try {
        unique.forEach(obj => {
            obj.userData = obj.userData || {};
            if (!obj.userData.layer) {
                obj.userData.layer = (window.CAD && CAD.Dimension)
                    ? CAD.Dimension.getCurrentLayer()
                    : '0';
            }
            if (!obj.userData.colorMode && obj.userData.type !== 'dimension') {
                obj.userData.colorMode = 'ByLayer';
            }
            applyCurrentPropertiesToNewEntity(obj);
            if (window.CAD && CAD.Dimension && CAD.Dimension.applyLayerState) {
                CAD.Dimension.applyLayerState(obj);
            }
            if (window.SafarEdgeWideLines) window.SafarEdgeWideLines.attachTree(obj);
            scene.add(obj);
            drawnObjects.push(obj);
            if (pdfRenderer && typeof pdfRenderer.registerEntity === 'function') {
                pdfRenderer.registerEntity(obj);
            }
        });
    } finally {
        if (pdfRenderer && typeof pdfRenderer.endImport === 'function') {
            pdfRenderer.endImport();
        }
    }

    if (window.CADSnapping && typeof window.CADSnapping.add === 'function') {
        window.CADSnapping.add(unique);
    }

    if (record) {
        undoStack.push({ type: 'add', objs: unique.slice() });
        redoStack = [];
    }
    markSafarProjectDirty();
    scheduleCadMeasurementTakeoffSync();
    return unique.length;
}
window.addEntities = addEntities;

function removeEntity(obj) {
    if (window.SafarEdgeWideLines) window.SafarEdgeWideLines.dispose(obj);
    scene.remove(obj);
    drawnObjects = drawnObjects.filter(o => o !== obj);
    if (window.CADSnapping && typeof window.CADSnapping.remove === 'function') window.CADSnapping.remove([obj]);
    selectedObjects = selectedObjects.filter(o => o !== obj);
    if (hoverObject === obj) hoverObject = null;
    markSafarProjectDirty();
    scheduleCadMeasurementTakeoffSync();
}

// Remove a large selection in one collection pass. Calling removeEntity()
// repeatedly performs repeated drawnObjects.filter() scans (O(N x K)) and
// schedules measurement/GPU work for every entity. This batch path keeps the
// same scene, selection, dirty-state and PDF-renderer bookkeeping.
function removeEntities(objects) {
    const unique = Array.from(new Set((objects || []).filter(Boolean)));
    if (!unique.length) return 0;

    const removeSet = new Set(unique);
    const pdfRenderer = window.SafarEdgePdfGpuRenderer;
    if (pdfRenderer && typeof pdfRenderer.beginImport === 'function') {
        pdfRenderer.beginImport();
    }

    try {
        unique.forEach(obj => {
            if (window.SafarEdgeWideLines) window.SafarEdgeWideLines.dispose(obj);
            let removedByRenderer = false;
            if (pdfRenderer && typeof pdfRenderer.unregisterEntity === 'function') {
                removedByRenderer = pdfRenderer.unregisterEntity(obj) === true;
            }
            if (!removedByRenderer && scene && obj.parent === scene) {
                scene.remove(obj);
            }
            if (hoverObject === obj) hoverObject = null;
        });
    } finally {
        if (pdfRenderer && typeof pdfRenderer.endImport === 'function') {
            pdfRenderer.endImport();
        }
    }

    drawnObjects = drawnObjects.filter(obj => !removeSet.has(obj));
    if (window.CADSnapping && typeof window.CADSnapping.remove === 'function') window.CADSnapping.remove(unique);
    selectedObjects = selectedObjects.filter(obj => !removeSet.has(obj));
    markSafarProjectDirty();
    scheduleCadMeasurementTakeoffSync();
    return unique.length;
}
window.removeEntities = removeEntities;

function undo() {
    // While PLINE is still being drawn, Ctrl+Z must remove the most recent
    // vertex/segment from the in-progress chain instead of undoing an older
    // completed drawing entity. This mirrors LINE's segment-by-segment undo.
    // Once PLINE is finished, its committed entity remains one normal Undo step.
    if (currentTool === 'polyline' && isDrawing && currentPoints.length > 0) {
        const activeTool = window.CAD
            ? window.CAD.getTool('polyline')
            : null;
        const context = window.CAD ? window.CAD.createContext() : null;

        if (activeTool && typeof activeTool.onOption === 'function' && context) {
            activeTool.onOption('UNDO', context);
            return;
        }
    }

    if (undoStack.length === 0) { setCommandPrompt('Nothing to undo.'); return; }
    const a = undoStack.pop();
    clearSelection();
    clearHover();
    hoverObject = null;
    if (a.type === 'add') {
        removeEntities(a.objs);

        const activeTool = window.CAD
            ? window.CAD.getTool(currentTool)
            : null;

        if (
            activeTool &&
            typeof activeTool.afterUndo === 'function'
        ) {

            activeTool.afterUndo(
                a,
                window.CAD.createContext()
            );

        }

    } else if (a.type === 'delete') {
        // Restore erased objects.
        addEntities(a.objs || [], false);

    } else if (a.type === 'replace') {
        // Undo replacement: remove generated objects and restore originals.
        removeEntities(a.afterObjects || []);
        addEntities(a.beforeObjects || [], false);

    } else if (a.type === 'move') {
        translateCadObjects(a.objs, -a.dx, -a.dy, -(a.dz || 0));

    } else if (a.type === 'modify') {
        CAD.createContext().restoreObjects(a.before);

    } else if (a.type === 'trimBatch') {
        removeEntities(a.addedObjects || []);
        addEntities(a.removedObjects || [], false);

        if (a.beforeModified && a.beforeModified.length) {
            CAD.createContext().restoreObjects(a.beforeModified);
        }

    } else {
        addEntities(a.objs || [], false);
    }
    redoStack.push(a);
    markSafarProjectDirty();
    scheduleCadMeasurementTakeoffSync();
    notify('Undo.');
}

function redo() {
    if (redoStack.length === 0) { setCommandPrompt('Nothing to redo.'); return; }
    const a = redoStack.pop();
    clearSelection();
    clearHover();
    hoverObject = null;
    if (a.type === 'add') {
        addEntities(a.objs || [], false);

    } else if (a.type === 'delete') {
        // Redo deletion.
        removeEntities(a.objs || []);

    } else if (a.type === 'replace') {
        // Redo replacement: remove originals and restore generated objects.
        removeEntities(a.beforeObjects || []);
        addEntities(a.afterObjects || [], false);

    } else if (a.type === 'move') {
        translateCadObjects(a.objs, a.dx, a.dy, a.dz || 0);

    } else if (a.type === 'modify') {
        CAD.createContext().restoreObjects(a.after);

    } else if (a.type === 'trimBatch') {
        removeEntities(a.removedObjects || []);
        addEntities(a.addedObjects || [], false);

        if (a.afterModified && a.afterModified.length) {
            CAD.createContext().restoreObjects(a.afterModified);
        }

    } else {
        removeEntities(a.objs);
    }
    undoStack.push(a);
    markSafarProjectDirty();
    scheduleCadMeasurementTakeoffSync();
    notify('Redo.');
}

function getWorldBounds(obj) {
    const ud = obj.userData || {};
    if (obj.isSprite) {
        return { minX: obj.position.x - obj.scale.x / 2, maxX: obj.position.x + obj.scale.x / 2,
                 minY: obj.position.y - obj.scale.y / 2, maxY: obj.position.y + obj.scale.y / 2 };
    }
    if (ud.type === 'circle') {
        return { minX: ud.center.x - ud.radius, maxX: ud.center.x + ud.radius,
                 minY: ud.center.y - ud.radius, maxY: ud.center.y + ud.radius };
    }
    const pos = obj.geometry.attributes.position;
    const b = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
    for (let i = 0; i < pos.count; i++) {
        b.minX = Math.min(b.minX, pos.getX(i)); b.maxX = Math.max(b.maxX, pos.getX(i));
        b.minY = Math.min(b.minY, pos.getY(i)); b.maxY = Math.max(b.maxY, pos.getY(i));
    }
    return b;
}

function zoomExtents() {
    if (drawnObjects.length === 0) {
        camera.position.set(0, 0, 500);
        camera.zoom = 1;
    } else {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        drawnObjects.forEach(o => {
            const b = getWorldBounds(o);
            minX = Math.min(minX, b.minX); maxX = Math.max(maxX, b.maxX);
            minY = Math.min(minY, b.minY); maxY = Math.max(maxY, b.maxY);
        });
        const w = Math.max(maxX - minX, 1), h = Math.max(maxY - minY, 1);
        const fitZoom = Math.min((camera.right - camera.left) / (w * 1.1), (camera.top - camera.bottom) / (h * 1.1));
        const minZoom = window.CADView ? window.CADView.MIN_ZOOM : 0.000001;
        const maxZoom = window.CADView ? window.CADView.MAX_ZOOM : 100;
        camera.zoom = Math.max(minZoom, Math.min(fitZoom, maxZoom));
        camera.position.x = (minX + maxX) / 2;
        camera.position.y = (minY + maxY) / 2;
    }
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    if (window.SafarEdgeProjectFiles &&
        typeof window.SafarEdgeProjectFiles.persistViewportState === 'function') {
        window.SafarEdgeProjectFiles.persistViewportState();
    }
    notify('Zoom Extents.');
}

// ==========================================
