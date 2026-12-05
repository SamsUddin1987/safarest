// 2. DYNAMIC INPUT (Hidden Until Typing)
// ==========================================

function setupDynamicInputUI(container) {
    if (document.getElementById('cad-hud-container')) return;

    dynamicInputHUD = document.createElement('div');
    dynamicInputHUD.id = 'cad-hud-container';

    dynamicInputHUD.style.cssText = `
        position:absolute;
        display:none;
        z-index:1000;
        pointer-events:none;
        font-family:Calibri,Arial,sans-serif;
        font-size:14px;
    `;

    dynamicInputBox = document.createElement('input');
    dynamicInputBox.type = 'text';
    dynamicInputBox.id = 'cad-hud-input';
    dynamicInputBox.autocomplete = 'off';
    dynamicInputBox.spellcheck = false;
    dynamicInputBox.placeholder = 'Command / Value';

    dynamicInputBox.style.cssText = `
        background:rgba(32,42,50,.94);
        border:1px solid #52616b;
        border-radius:3px;
        outline:none;
        color:#f2f5f7;
        font:14px Calibri,Arial,sans-serif;
        width:60px;
        min-width:60px;
        box-sizing:border-box;
        height:23px;
        padding:2px 4px;
        pointer-events:auto;
        caret-color:#00ffcc;
        appearance:none;
        -webkit-appearance:none;
    `;

    dynamicInputHUD.appendChild(dynamicInputBox);

    // Expand the input horizontally as the user types.
    dynamicInputBox.addEventListener('input', function () {
        const requiredWidth = Math.ceil(
            this.value.length * 7.5 + 14
        );

        this.style.width =
            Math.max(60, requiredWidth) + 'px';
    });

    // Send typed text to the shared command suggestion system.
    dynamicInputBox.addEventListener('input', function () {
        const autocomplete =
            window.SafarEdgeCommandAutocomplete;

        if (autocomplete) {
            autocomplete.update(this.value, dynamicInputHUD);
        }
    });

    container.appendChild(dynamicInputHUD);

    // Keep the suggestion panel below the cursor input.
    window.addEventListener('mousemove', function () {
        const autocomplete =
            window.SafarEdgeCommandAutocomplete;

        if (autocomplete) {
            autocomplete.refreshPosition();
        }
    }, { passive: true });

    dynamicInputBox.addEventListener('keydown', function (e) {
        const autocomplete =
            window.SafarEdgeCommandAutocomplete;

        if (
            (e.key === 'ArrowDown' || e.key === 'ArrowUp') &&
            autocomplete &&
            autocomplete.hasSuggestions()
        ) {
            e.preventDefault();
            e.stopPropagation();

            autocomplete.moveSelection(
                e.key === 'ArrowDown' ? 1 : -1
            );

            return;
        }

        if (
            e.key === 'Tab' &&
            autocomplete &&
            autocomplete.hasSuggestions()
        ) {
            e.preventDefault();
            e.stopPropagation();

            autocomplete.moveSelection(1);
            return;
        }

        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();

            let value = this.value.trim();

            if (autocomplete && autocomplete.hasSuggestions()) {
                value = autocomplete.accept() || value;
            } else if (autocomplete) {
                autocomplete.clear();
            }

            hideDynamicInput();

            if (value) {
                processCommandText(value);
            } else {
                commandEnter();
            }

            return;
        }

        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();

            if (autocomplete) autocomplete.clear();

            cancelCommand();
        }
    });
}

function showDynamicInput() {
    if (dynamicInputHUD) dynamicInputHUD.style.display = 'block';
}

function hideDynamicInput() {
    if (window.SafarEdgeCommandAutocomplete) {
        window.SafarEdgeCommandAutocomplete.clear();
    }

    if (dynamicInputHUD) {
        dynamicInputHUD.style.display = 'none';
    }

    if (dynamicInputBox) {
        dynamicInputBox.value = '';
        dynamicInputBox.style.width = '60px';
    }
}

function processDynamicInputValue(val) {
    if (!val) return;
    // First point = absolute, later points = relative (like AutoCAD dynamic input)
    const pt = parsePointInput(val, isDrawing);
    if (pt) handleToolClick(pt);
}

// ==========================================
// 3. UTILITIES & COORDINATE CONVERSION
// ==========================================
function getCursorWorldCoordinates() {

    // Use the drafting plane belonging to the active standard view.
    // This prevents Front/Back/Left/Right/ISO cursor rays from being
    // intersected against the obsolete fixed Z=0 plane.
    raycaster.setFromCamera(mouse, camera);

    const frame = window.SafarEdge3D &&
        typeof window.SafarEdge3D.getDrawingFrame === 'function'
        ? window.SafarEdge3D.getDrawingFrame()
        : null;
    const activePlane = frame && frame.plane ? frame.plane : plane;

    const intersection = raycaster.ray.intersectPlane(
        activePlane,
        new THREE.Vector3()
    );

    if (intersection) return intersection;

    // Do not silently return the world origin when a ray is parallel to
    // the active plane; use the camera target as a safe visible fallback.
    if (frame && frame.origin) return frame.origin.clone();
    return new THREE.Vector3(0, 0, 0);
}

function formatVal(val) {
    return val.toFixed(sysPrecision) + ' ' + sysUnits;
}

function setCommandPrompt(msg) {
    const el = document.getElementById('cad-command-text');
    if (el) el.innerText = msg;
}

// ==========================================
