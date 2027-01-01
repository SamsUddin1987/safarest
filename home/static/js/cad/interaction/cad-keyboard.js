// 8. KEYBOARD & INTERACTION LISTENERS
// ==========================================
function isTextEntryElement(el) {
    return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

function isCadVisible() {
    const c = document.getElementById('cad-canvas-container');
    return !!c && c.offsetParent !== null;
}

function onKeyDown(event) {
    if (!isCadVisible()) return;   // the Estimation tab is showing: leave the keyboard alone

    // RECTANG owns free typing after the first corner. Do not open the generic
    // cursor HUD behind the Length/Width fields if focus is temporarily lost.
    if (window.__SAFAR_RECT_DIM_INPUT_ACTIVE &&
        event.key && event.key.length === 1 &&
        !event.ctrlKey && !event.metaKey && !event.altKey &&
        event.target !== cmdInputEl &&
        !isTextEntryElement(event.target)) {
        const lengthField = document.querySelector(
            '.safar-rect-dimensions-cursor input[aria-label="Length"]'
        );
        const hud = document.getElementById('cad-hud-container');
        if (hud) hud.style.display = 'none';
        if (lengthField) {
            lengthField.focus({ preventScroll: true });
            lengthField.value += event.key;
            lengthField.dispatchEvent(new Event('input', { bubbles: true }));
        }
        event.preventDefault();
        return;
    }

    const typingInCmd = (event.target === cmdInputEl);
    const typingElsewhere = !typingInCmd && isTextEntryElement(event.target);
    const isFKey = /^F\d+$/.test(event.key);
    const hasCtrl = event.ctrlKey || event.metaKey;

    // The command line handles its own keys (Enter, Space, Esc, arrows, Tab ...)
    if (typingInCmd && !isFKey && !hasCtrl) return;

    // Status-bar function keys (same as AutoCAD)
    if (event.key === 'F3') { event.preventDefault(); toggleOsnap(); return; }
    if (event.key === 'F7') { event.preventDefault(); toggleGrid(); return; }
    if (event.key === 'F8') { event.preventDefault(); toggleOrtho(); return; }
    if (event.key === 'F9') { event.preventDefault(); toggleGridSnap(); return; }
    if (event.key === 'F11') { event.preventDefault(); toggleOtrack(); return; }

    // Ctrl+Z = UNDO, Ctrl+Y / Ctrl+Shift+Z = REDO, Ctrl+A = select all
    if (hasCtrl) {
        if (typingElsewhere) return;
        if (typingInCmd && cmdInputEl.value) return;   // normal text editing in the command line
        const k = event.key.toLowerCase();
        if (k === 'x') {
            if (typeof cutSelectedObjects === 'function') cutSelectedObjects();
            event.preventDefault();
        }
        else if (k === 'c') {
            copySelectedObjects();
            event.preventDefault();
        }
        else if (k === 'v') {
            pasteCadObjects();
            event.preventDefault();
        }
        else if (k === 'z' && !event.shiftKey) {
            undo();
            event.preventDefault();
        }
        else if (k === 'y' || (k === 'z' && event.shiftKey)) {
            redo();
            event.preventDefault();
        }
        else if (k === 'a') {
            selectAll();
            event.preventDefault();
        }

        return;
    }

    // Other text fields (the dynamic-input box, page inputs): only ESC still cancels the command
    if (typingElsewhere) {
        if (event.key === 'Escape') {
            if (typeof suppressSelectionGripsUntilFreshSelection === 'function') {
                suppressSelectionGripsUntilFreshSelection();
            }
            cancelCommand();
        }
        return;
    }

    // ENTER / SPACE = finish the command, or repeat the last one
    if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (event.repeat) return;
        commandEnter();
        return;
    }

    // Delete / Backspace erase the selection
    if (event.key === 'Delete' || event.key === 'Backspace') {
        deleteSelectedObjects();
        event.preventDefault();
        return;
    }

    if (event.key === 'Escape') {
        // Keep grips hidden after cancellation until the user makes a fresh
        // selection gesture in SELECT mode.
        if (typeof suppressSelectionGripsUntilFreshSelection === 'function') {
            suppressSelectionGripsUntilFreshSelection();
        }
        if (typeof cancelPendingCut === 'function') cancelPendingCut();
        cancelCommand();
        return;
    }

    // ALL printable keyboard input from the drawing area
    // goes to the small input box beside the cursor.
    if (
        dynamicInputBox &&
        !event.altKey &&
        event.key.length === 1 &&
        event.key !== ' '
    ) {
        showDynamicInput();

        if (document.activeElement !== dynamicInputBox) {
            dynamicInputBox.focus();
        }

        return;
    }
}


function onMouseWheel(event) {
    event.preventDefault();

    if (!renderer || !camera) return;

    const rect = renderer.domElement.getBoundingClientRect();

    if (!rect.width || !rect.height) return;

    // Convert wheel movement into pixels.
    // Trackpads normally provide smaller, more frequent delta values.
    let deltaPixels = event.deltaY;

    if (event.deltaMode === 1) {
        deltaPixels *= 16;
    } else if (event.deltaMode === 2) {
        deltaPixels *= rect.height;
    }

    // Prevent unusually large individual zoom jumps.
    deltaPixels = Math.max(-40, Math.min(40, deltaPixels));

    if (Math.abs(deltaPixels) < 0.01) return;

    // Exponential scaling gives smooth, proportional zoom.
    // Negative delta = zoom in; positive delta = zoom out.
    const zoomFactor = Math.exp(-deltaPixels * 0.0028);

    let zoomChanged = false;

    if (window.CADView && window.CADView.zoomAt) {

        zoomChanged = window.CADView.zoomAt(
            event.clientX,
            event.clientY,
            zoomFactor,
            true
        );

    } else {

        // Compatibility fallback.
        const ndcX =
            ((event.clientX - rect.left) / rect.width) * 2 - 1;

        const ndcY =
            -((event.clientY - rect.top) / rect.height) * 2 + 1;

        const halfW = (camera.right - camera.left) / 2;
        const halfH = (camera.top - camera.bottom) / 2;

        const oldZoom = camera.zoom || 1;

        const worldX =
            camera.position.x + (ndcX * halfW) / oldZoom;

        const worldY =
            camera.position.y + (ndcY * halfH) / oldZoom;

        const minZoom = window.CADView
            ? window.CADView.MIN_ZOOM : 0.000001;

        const maxZoom = window.CADView
            ? window.CADView.MAX_ZOOM : 100;

        const newZoom = Math.max(
            minZoom,
            Math.min(oldZoom * zoomFactor, maxZoom)
        );

        if (Math.abs(newZoom - oldZoom) > 1e-10) {

            camera.zoom = newZoom;

            camera.position.x =
                worldX - (ndcX * halfW) / newZoom;

            camera.position.y =
                worldY - (ndcY * halfH) / newZoom;

            camera.updateProjectionMatrix();
            camera.updateMatrixWorld(true);

            zoomChanged = true;
        }
    }

    if (!zoomChanged) return;

    // Refresh the active drawing tool preview after zooming.
    const pt = getDrawPoint();
    const activeTool = CAD.getTool(currentTool);

    if (activeTool && typeof activeTool.onPreview === 'function') {
        activeTool.onPreview(pt, CAD.createContext());
    } else if (isDrawing && basePoint) {
        updateActiveBufferPreview(pt);
    }
}

function onWindowResize() {
    const container = document.getElementById('cad-canvas-container');
    if (!container || !renderer) return;
    const aspect = container.clientWidth / container.clientHeight;
    const frustumSize = 200;
    camera.left = (-frustumSize * aspect) / 2;
    camera.right = (frustumSize * aspect) / 2;
    camera.top = frustumSize / 2;
    camera.bottom = -frustumSize / 2;
    camera.updateProjectionMatrix();
    renderer.setSize(container.clientWidth, container.clientHeight);
}

function resetZoom() {

    if (window.cadZoomExtents) {
        window.cadZoomExtents();
    } else {
        zoomExtents();
    }

}

function toggleGrid() {
    if (gridHelper) {
        gridHelper.visible = !gridHelper.visible;
        notify(`<Grid ${gridHelper.visible ? 'on' : 'off'}>`);
        updateStatusBar();
    }
}

// Global Export Bindings
window.initCADViewer = initCADViewer;
window.setTool = setTool;
window.toggleGrid = toggleGrid;
window.resetZoom = resetZoom;
window.deleteSelectedObjects = deleteSelectedObjects;
window.runCADCommand = processCommandText;
window.undo = undo;
window.redo = redo;
window.zoomExtents = zoomExtents;
window.toggleOsnap = toggleOsnap;
window.toggleOrtho = toggleOrtho;
window.toggleGridSnap = toggleGridSnap;

