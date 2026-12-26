/**
 * SAFAR EDGE CAD — RECTANG / RECTANGLE
 * Supports mouse-defined rectangles and numeric Width × Height input.
 * Numeric input is deliberately scoped to this command only.
 */
(function (global) {
    'use strict';

    const CAD = global.CAD;
    const THREE = global.THREE;
    if (!CAD || !THREE) throw new Error('RECTANGLE: CAD Registry or Three.js unavailable.');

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





    let commandUI = null;
    let cursorUI = null;
    let activeContext = null;
    let pointer = { x: 24, y: 24 };
    let syncing = false;
    let lastDirectionPoint = null;

    function axes() {
        const frame = global.SafarEdge3D && typeof global.SafarEdge3D.getDrawingFrame === 'function'
            ? global.SafarEdge3D.getDrawingFrame() : null;
        return frame || { u: new THREE.Vector3(1, 0, 0), v: new THREE.Vector3(0, 1, 0) };
    }

    function readDimensions() {
        if (!commandUI) return null;
        const width = Number(commandUI.width.value);
        const height = Number(commandUI.height.value);
        if (!commandUI.width.value.trim() || !commandUI.height.value.trim() ||
            !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
        return { width, height };
    }

    function rectanglePoints(p1, p2) {
        const frame = axes();
        const delta = p2.clone().sub(p1);
        const w = delta.dot(frame.u), h = delta.dot(frame.v);
        return [p1.clone(), p1.clone().addScaledVector(frame.u, w),
            p1.clone().addScaledVector(frame.u, w).addScaledVector(frame.v, h),
            p1.clone().addScaledVector(frame.v, h), p1.clone()];
    }

    function pointFromDimensions(basePoint, dimensions, directionPoint) {
        const frame = axes();
        // Numeric dimensions keep the quadrant indicated by the live cursor.
        // If the cursor has not moved from the first point, use +X/+Y.
        const delta = directionPoint ? directionPoint.clone().sub(basePoint) : new THREE.Vector3(1, 1, 0);
        const sx = delta.dot(frame.u) < 0 ? -1 : 1;
        const sy = delta.dot(frame.v) < 0 ? -1 : 1;
        return basePoint.clone()
            .addScaledVector(frame.u, dimensions.width * sx)
            .addScaledVector(frame.v, dimensions.height * sy);
    }

    function parseDimensionPair(raw) {
        const value = String(raw || '').trim().replace(/\s+/g, '');
        const match = value.match(/^([+]?(?:\d+\.?\d*|\.\d+))[xX×*]([+]?(?:\d+\.?\d*|\.\d+))$/);
        if (!match) return null;
        const width = Number(match[1]);
        const height = Number(match[2]);
        return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
            ? { width, height } : null;
    }

    function setDimensionValues(dimensions) {
        if (!commandUI || !cursorUI) return;
        syncing = true;
        commandUI.width.value = cursorUI.width.value = String(dimensions.width);
        commandUI.height.value = cursorUI.height.value = String(dimensions.height);
        syncing = false;
    }

    function setPrompt(context, width, height) {
        const fmt = value => context.formatValue ? context.formatValue(value) : Number(value).toFixed(2);
        context.setPrompt(`RECTANG — Length: ${fmt(width)}   Width: ${fmt(height)}   | Enter values in W × H and press Enter, or click the opposite corner.`);
    }

    function disposePreview(context) {
        if (context && typeof context.clearPreview === 'function') context.clearPreview();
    }

    function drawPreview(p1, p2, context) {
        disposePreview(context);
        const pts = rectanglePoints(p1, p2);
        const geometry = new THREE.BufferGeometry().setFromPoints(pts);
        const material = new THREE.LineBasicMaterial({
            color: getContrastDrawingColor(context),
            linewidth: 2.5,
            depthTest: false,
            depthWrite: false,
            toneMapped: false
        });
        const preview = new THREE.Line(geometry, material);
        context.setPreview(preview);
        const frame = axes();
        const delta = p2.clone().sub(p1);
        setPrompt(context, Math.abs(delta.dot(frame.u)), Math.abs(delta.dot(frame.v)));
    }

    function createEntity(p1, p2, context) {
        const pts = rectanglePoints(p1, p2);
        const frame = axes();
        const delta = p2.clone().sub(p1);
        const width = delta.dot(frame.u);
        const height = delta.dot(frame.v);

        if (Math.abs(width) < 1e-9 || Math.abs(height) < 1e-9) {
            context.setPrompt('RECTANG — Width and height must be greater than zero.');
            return false;
        }

        const geometry = new THREE.BufferGeometry().setFromPoints(pts);

        const material = new THREE.LineBasicMaterial({
            color: 0xffffff,
            linewidth: 2
        });

        const entity = new THREE.Line(geometry, material);
        entity.renderOrder = 10000;

        const currentLayer =
            global.CAD.Dimension &&
            typeof global.CAD.Dimension.getCurrentLayer === 'function'
                ? global.CAD.Dimension.getCurrentLayer()
                : '0';

        entity.userData = {
            type: 'rect',
            layer: currentLayer,
            colorMode: 'ByLayer',
            points: pts,
            workPlane: frame.name || 'XY',
            rectangleWidth: Math.abs(width),
            rectangleHeight: Math.abs(height)
        };

        context.addEntity(entity);

        // Resolve the actual colour and other properties from the selected layer.
        if (
            global.CAD.Dimension &&
            typeof global.CAD.Dimension.applyLayerState === 'function'
        ) {
            global.CAD.Dimension.applyLayerState(entity);
        }

        disposePreview(context);
        return true;
    }

    function makeInput(placeholder) {
        // Compact field: the hint is inside the box; no external L/W caption.
        const wrap = document.createElement('label');
        wrap.style.cssText = 'display:inline-flex;align-items:center;margin:0;padding:0;border:0;background:transparent;box-shadow:none;';
        const input = document.createElement('input');
        input.type = 'text';
        input.inputMode = 'decimal';
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.placeholder = placeholder;
        input.setAttribute('aria-label', placeholder);
        input.style.cssText = 'display:block;width:54px;min-width:54px;max-width:54px;height:23px;box-sizing:border-box;background:rgba(32,42,50,.94);border:1px solid #52616b;border-radius:3px;padding:2px 4px;color:#f2f5f7;font:14px Calibri,Arial,sans-serif;outline:none;box-shadow:none;';
        input.addEventListener('focus', () => { input.style.borderColor = '#8b9aa5'; });
        input.addEventListener('blur', () => { input.style.borderColor = '#52616b'; });
        wrap.appendChild(input);
        return { wrap, input };
    }

    function updateFromInputs() {
        if (syncing || !activeContext) return;
        const state = activeContext.getState();
        if (!state.isDrawing || !state.basePoint) return;
        const dims = readDimensions();
        if (!dims) return;
        const p2 = pointFromDimensions(state.basePoint, dims, lastDirectionPoint);
        drawPreview(state.basePoint, p2, activeContext);
        if (cursorUI && cursorUI.root) cursorUI.root.style.display = 'block';
    }

    function syncInputs(source) {
        if (!commandUI || !cursorUI) return;
        syncing = true;
        const value = source.value;
        const target = source === commandUI.width ? cursorUI.width :
            source === commandUI.height ? cursorUI.height :
            source === cursorUI.width ? commandUI.width : commandUI.height;
        target.value = value;
        syncing = false;
        updateFromInputs();
    }

    function commitNumeric() {
        if (!activeContext) return false;
        const state = activeContext.getState();
        const dims = readDimensions();
        if (!state.isDrawing || !state.basePoint || !dims) return false;
        const result = createEntity(state.basePoint, pointFromDimensions(state.basePoint, dims, lastDirectionPoint), activeContext);
        if (result) {
            const contextToFinish = activeContext;
            removeInputs();
            contextToFinish.setTool('rect');
        }
        return result;
    }

    function onInputKey(event) {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault(); event.stopPropagation();
            commitNumeric();
        } else if (event.key === 'Escape') {
            event.preventDefault(); event.stopPropagation();
            if (activeContext) {
                disposePreview(activeContext);
                activeContext.setTool('select');
            }
        }
    }

    function removeInputs() {
        if (commandUI && commandUI.root) commandUI.root.remove();
        if (cursorUI && cursorUI.panel) cursorUI.panel.remove();
        else if (cursorUI && cursorUI.root) cursorUI.root.remove();
        commandUI = null; cursorUI = null; activeContext = null;
        global.__SAFAR_RECT_DIM_INPUT_ACTIVE = false;
        const hud = document.getElementById('cad-hud-container');
        if (hud) hud.style.display = 'none';
        const container = document.getElementById('cad-canvas-container');
        if (container) container.removeEventListener('mousemove', onCanvasMove);
    }

    function onCanvasMove(event) {
        if (!cursorUI || !cursorUI.panel) return;
        const container = document.getElementById('cad-canvas-container');
        if (!container) return;
        const rect = container.getBoundingClientRect();
        pointer = { x: event.clientX - rect.left + 16, y: event.clientY - rect.top + 16 };
        cursorUI.panel.style.left = Math.max(4, Math.min(pointer.x, rect.width - cursorUI.panel.offsetWidth - 4)) + 'px';
        cursorUI.panel.style.top = Math.max(4, Math.min(pointer.y, rect.height - cursorUI.panel.offsetHeight - 4)) + 'px';
    }

    function showInputs(context) {
        removeInputs();
        activeContext = context;
        const bar = document.querySelector('.cad-command-bar');
        const container = document.getElementById('cad-canvas-container');
        if (!bar || !container) return;

        // RECTANG owns cursor typing while active. Hide the generic dynamic
        // input HUD so it cannot sit behind the two dimension fields.
        global.__SAFAR_RECT_DIM_INPUT_ACTIVE = true;
        if (typeof global.hideDynamicInput === 'function') global.hideDynamicInput();
        const genericHud = document.getElementById('cad-hud-container');
        if (genericHud) genericHud.style.display = 'none';

        const buildPair = (parent, className) => {
            const root = document.createElement('div');
            root.className = className;
            root.style.cssText = 'display:flex;align-items:center;gap:7px;';
            const w = makeInput('Length');
            const h = makeInput('Width');
            root.style.cssText = 'display:inline-flex;align-items:center;gap:4px;margin:0;padding:0;border:0;background:transparent;box-shadow:none;white-space:nowrap;';
            root.append(w.wrap, h.wrap);
            parent.appendChild(root);
            w.input.addEventListener('input', () => syncInputs(w.input));
            h.input.addEventListener('input', () => syncInputs(h.input));
            [w.input, h.input].forEach(input => input.addEventListener('keydown', onInputKey));
            return { root, width: w.input, height: h.input };
        };

        commandUI = buildPair(bar, 'safar-rect-dimensions-command');
        commandUI.root.style.margin = '0 12px';
        commandUI.root.style.flex = '0 0 auto';
        commandUI.root.style.visibility = 'visible';
        commandUI.root.style.position = 'relative';
        commandUI.root.style.zIndex = '1001';
        const coords = document.getElementById('cad-coords');
        if (coords && coords.parentNode === bar) bar.insertBefore(commandUI.root, coords);

        const floating = document.createElement('div');
        floating.className = 'safar-rect-dimensions-cursor-panel';
        floating.style.cssText = 'position:absolute;left:24px;top:24px;display:inline-flex;align-items:center;z-index:1200;pointer-events:auto;width:max-content;max-width:120px;margin:0;padding:0;border:0;border-radius:0;background:transparent;box-shadow:none;';
        container.appendChild(floating);
        const cursorPair = buildPair(floating, 'safar-rect-dimensions-cursor');
        cursorUI = cursorPair;
        cursorUI.root.style.gap = '4px';
        cursorUI.root.style.display = 'inline-flex';
        cursorUI.root.style.flexWrap = 'nowrap';
        // Keep both compact fields on one row; never grow vertically for long values.
        cursorUI.root.querySelectorAll('input').forEach(input => {
            input.style.width = '54px';
            input.style.minWidth = '54px';
            input.style.maxWidth = '54px';
        });
        floating.style.display = 'inline-flex';
        floating.setAttribute('aria-label', 'Rectangle length and width');
        cursorUI.panel = floating;
        container.addEventListener('mousemove', onCanvasMove);

        // Start all free typing in Length automatically; no Tab is required.
        // The command-line input remains available when the user deliberately
        // clicks it to enter a pair such as 4000x3000.
        requestAnimationFrame(() => {
            if (cursorUI && cursorUI.width && cursorUI.width.isConnected) {
                cursorUI.width.focus({ preventScroll: true });
                cursorUI.width.select();
            }
        });
    }

    function onClick(point, context) {
        const state = context.getState();
        if (!state.isDrawing) {
            context.updateState({ basePoint: point, currentPoints: [point], isDrawing: true, toolStep: 1 });
            showInputs(context);
            context.setPrompt('RECTANG: Click opposite corner or enter Length × Width.');
            return;
        }
        lastDirectionPoint = point.clone();
        // A real second-corner click always takes precedence over typed dimensions.
        if (createEntity(state.basePoint, point, context)) {
            removeInputs();
            context.setTool('rect');
        }
    }

    function onPreview(point, context) {
        const state = context.getState();
        if (!state.isDrawing || !state.basePoint) return;
        lastDirectionPoint = point.clone();
        const dims = readDimensions();
        drawPreview(state.basePoint, dims ? pointFromDimensions(state.basePoint, dims, point) : point, context);
    }

    function onText(raw, context) {
        const state = context.getState();
        if (!state.isDrawing || !state.basePoint) return false;
        const dims = parseDimensionPair(raw);
        if (!dims) return false;
        setDimensionValues(dims);
        const target = pointFromDimensions(state.basePoint, dims, lastDirectionPoint);
        drawPreview(state.basePoint, target, context);
        if (createEntity(state.basePoint, target, context)) {
            removeInputs();
            context.setTool('rect');
        }
        return true;
    }

    function onEnter(context) {
        const state = context.getState();
        if (state.isDrawing) {
            if (commitNumeric()) return;
            context.setPrompt('RECTANG: Click opposite corner or enter Length x Width.');
            return;
        }
        removeInputs();
        context.finishCurrentTool();
    }

    CAD.registerTool('rect', {
        onClick,
        onPreview,
        onEnter,
        onText,
        onFinish() { removeInputs(); }
    });

    CAD.registerCommand({
        name: 'RECTANG', aliases: ['REC', 'RECTANGLE'], desc: 'Draw a rectangle with optional numeric width and height', category: 'draw',
        execute(context) { context.setTool('rect'); }
    });
})(window);
