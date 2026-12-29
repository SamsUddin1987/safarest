/**
 * Professional AutoCAD Web Engine - Selection & Multi-Delete Engine
 */

// Core Three.js Engine Variables
let scene, camera, renderer, raycaster, mouse;
let gridHelper, plane;

// CAD World Coordinate System
// All drawing coordinates are stored in millimetres.

const CAD_CONFIG = {
    unit: 'mm',
    precision: 2,
    origin: { x: 0, y: 0, z: 0 }
};

let sysUnits = CAD_CONFIG.unit;
let sysPrecision = CAD_CONFIG.precision;

// Drawing limits — AutoCAD-style drawing boundary.
// Default boundary is inactive until the user enables it.
let sysLimits = {
    active: false,
    minX: 0,
    minY: 0,
    maxX: 420,
    maxY: 297
};

// State Engine & Tool Variables
let currentTool = 'select'; 
let toolStep = 0;              
let isDrawing = false;
let basePoint = null;
let currentPoints = [];
let activeBufferObj = null;

// Drawing & Selection Memory
let drawnObjects = [];         // Holds all active scene entities

// Keep derived snap indexes coherent with the authoritative CAD entity set.
function invalidateCadSnapGeometry(reason = 'cad-geometry-changed') {
    if (window.CADSnapping && typeof window.CADSnapping.invalidate === 'function') {
        window.CADSnapping.invalidate(reason);
    }
}

let selectedObjects = [];      // Currently selected items
let selectionGripGroup = null; // AutoCAD-style grips for selected entities
// After a command/ESC, keep grips hidden until the user makes a fresh
// selection action. This avoids grips reappearing merely because the command
// returned to SELECT while an old selection is still present.
let selectionGripFreshSelectionRequired = false;
let selectionGripsSuppressed = false; // compatibility diagnostic

function suppressSelectionGripsUntilFreshSelection() {
    selectionGripFreshSelectionRequired = true;
    selectionGripsSuppressed = true;
    if (selectionGripGroup) selectionGripGroup.visible = false;
    if (Array.isArray(selectionGripMeshes)) {
        selectionGripMeshes.forEach(grip => { grip.visible = false; });
    }
}

function allowSelectionGripsForFreshSelection() {
    selectionGripFreshSelectionRequired = false;
    selectionGripsSuppressed = false;
}
let selectionGripMeshes = [];
let selectionGripDrag = null;
let cadClipboard = [];
let hoverObject = null;        // Currently hovered item

// UI Dynamic Input Elements
let dynamicInputHUD, dynamicInputBox;

// AutoCAD-style Box Selection (Window / Crossing)
let boxSel = { down: false, active: false, startX: 0, startY: 0, curX: 0, curY: 0, shift: false };
let boxEl = null;
let suppressNextClick = false;
const BOX_DRAG_THRESHOLD = 5;  // px of movement before a click becomes a box drag

// Direct object dragging (AutoCAD-style)
let objectDrag = null;
const OBJECT_DRAG_THRESHOLD = 3;

// Clipboard insertion reference point
let cadClipboardBasePoint = null;

// Pan (hold middle mouse button / scroll wheel and drag)
let isPanning = false;
let panLastX = 0, panLastY = 0;
let lastMiddleDown = 0;        // for middle double-click = Zoom Extents

// Drafting aids (AutoCAD status bar: OSNAP F3, GRID F7, ORTHO F8, SNAP F9)
const CAD_WORKSPACE_PREFS_KEY = 'safarEdge.cad.workspacePreferences.v1';

function loadCadWorkspacePreferences() {
    const defaults = {
        osnapOn: true,
        orthoOn: false,
        gridSnapOn: false,
        otrackOn: false
    };

    try {
        const saved = JSON.parse(
            localStorage.getItem(CAD_WORKSPACE_PREFS_KEY) || '{}'
        );

        return {
            osnapOn: typeof saved.osnapOn === 'boolean' ? saved.osnapOn : defaults.osnapOn,
            orthoOn: typeof saved.orthoOn === 'boolean' ? saved.orthoOn : defaults.orthoOn,
            gridSnapOn: typeof saved.gridSnapOn === 'boolean' ? saved.gridSnapOn : defaults.gridSnapOn,
            otrackOn: typeof saved.otrackOn === 'boolean' ? saved.otrackOn : defaults.otrackOn
        };
    } catch (error) {
        console.warn('CAD workspace preferences could not be loaded:', error);
        return defaults;
    }
}

const cadWorkspacePreferences = loadCadWorkspacePreferences();

let osnapOn = cadWorkspacePreferences.osnapOn;
let orthoOn = cadWorkspacePreferences.orthoOn;
let gridSnapOn = cadWorkspacePreferences.gridSnapOn;
let otrackOn = cadWorkspacePreferences.otrackOn;

let otrackPoints = [], otrackTool = null, otrackGuideEl = null;
const GRID_SPACING = 10;       // matches GridHelper(1000, 100)
const OSNAP_APERTURE_PX = 14;  // pick radius around the cursor, in screen pixels
const osnapModes = { endpoint: true, midpoint: true, center: true, node: true, quadrant: true,
                     intersection: true, perpendicular: true, nearest: false };
const SNAP_LABELS = { endpoint: 'Endpoint', midpoint: 'Midpoint', center: 'Center', node: 'Node',
                      quadrant: 'Quadrant', intersection: 'Intersection', perpendicular: 'Perpendicular', nearest: 'Nearest' };
// Lower penalty wins when two snaps are about equally close to the cursor
const SNAP_PENALTY = { endpoint: 0, intersection: 0, center: 0, node: 0, quadrant: 0.05, midpoint: 0.05, perpendicular: 0.3, nearest: 0.6 };
const SNAP_ICONS = {
    endpoint: '<rect x="3" y="3" width="14" height="14"/>',
    midpoint: '<polygon points="10,3 17,16 3,16"/>',
    center: '<circle cx="10" cy="10" r="7"/>',
    node: '<circle cx="10" cy="10" r="6"/><path d="M5 5L15 15M15 5L5 15"/>',
    quadrant: '<polygon points="10,2 18,10 10,18 2,10"/>',
    intersection: '<path d="M3 3L17 17M17 3L3 17"/>',
    perpendicular: '<path d="M3 3V17H17M3 11H9V17"/>',
    nearest: '<path d="M4 3H16L4 17H16Z"/>'
};
let snapMarkerEl = null, snapIconEl = null, snapLabelEl = null, lastMarkerType = null;
let osnapMenuEl = null;
let currentSnap = null;

// Undo / Redo history
let undoStack = [], redoStack = [];

// Command line
let cmdInputEl = null, cmdOverlayEl = null;
let pendingCommand = null;     // option prompt in progress: {name, prompt, onText(up, raw) -> bool, onEnter()}
let lastCommandName = null;    // Enter / Space on an idle drawing repeats this
let lastPoint = null;          // AutoCAD LASTPOINT: reference for @x,y
let lineChainStart = null, lineSegCount = 0;
const cmdLog = [];
let cmdTyped = [], cmdTypedIdx = 0;
let suggestions = [], suggestIdx = -1;
let cmdOverlayMax = 3, cmdOverlayTimer = null;
const osnapCheckboxes = {};
const TOOL_TO_CMD = {
    line: 'LINE',
    polyline: 'PLINE',
    rect: 'RECTANG',
    circle: 'CIRCLE',
    arc: 'ARC',
    text: 'TEXT',
    erase: 'ERASE',
    move: 'MOVE',
    copy: 'COPY',
    rotate: 'ROTATE',
    scale: 'SCALE',
    mirror: 'MIRROR',
    trim: 'TRIM',
    extend: 'EXTEND',
    join: 'JOIN',
    extrude: 'EXTRUDE',
    pan: 'PAN',
    dist: 'DIST',
    id: 'ID'
};

// ==========================================
// 1. INITIALIZATION & ENGINE SETUP
// ==========================================
function initCADViewer() {
    const container = document.getElementById('cad-canvas-container');
    if (!container) return;
    container.innerHTML = '';

    // 1.1 Scene
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x151a20);

    // 1.2 Camera (Orthographic 2D Drafting Setup)
    const aspect = container.clientWidth / container.clientHeight;
    const frustumSize = 200;
    camera = new THREE.OrthographicCamera(
        (frustumSize * aspect) / -2, (frustumSize * aspect) / 2,
        frustumSize / 2, frustumSize / -2,
        1, 2000
    );
    camera.position.set(0, 0, 500);
    camera.lookAt(0, 0, 0);

    // 1.3 WebGL Renderer
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setSize(container.clientWidth, container.clientHeight);
    if (window.SafarEdgeRenderStyle) {
        window.SafarEdgeRenderStyle.applyRenderer(renderer, THREE);
        window.SafarEdgeRenderStyle.applyScene(scene, THREE);
    } else {
        // Safe fallback if the optional render-style script was not loaded.
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        if ('toneMapping' in renderer && THREE.NoToneMapping !== undefined) renderer.toneMapping = THREE.NoToneMapping;
        if ('outputEncoding' in renderer && THREE.sRGBEncoding !== undefined) renderer.outputEncoding = THREE.sRGBEncoding;
    }
    // This is a 2D CAD viewport: shadow maps add GPU work but provide no useful drafting information.
    if (renderer.shadowMap) renderer.shadowMap.enabled = false;
    container.appendChild(renderer.domElement);

    // 1.4 Raycaster & Interaction Plane
    raycaster = new THREE.Raycaster();
    mouse = new THREE.Vector2();
    
    // Infinite mathematical drawing plane at Z = 0.
    // No fixed drawing boundary.
    plane = new THREE.Plane(
        new THREE.Vector3(0, 0, 1),
        0
    );

    // 1.5 Grid
    gridHelper = new THREE.GridHelper(1000, 100, 0x444444, 0x2a2a2a);
    gridHelper.rotation.x = Math.PI / 2;
    scene.add(gridHelper);

    // Setup Dynamic Overlay (Hidden by default)
    setupDynamicInputUI(container);
    setupSelectionBox(container);
    setupSnapUI(container);
    setupStatusBar(container);
    setupCommandLine(container);

    // Event Listeners
    window.addEventListener('resize', onWindowResize);
    const domEl = renderer.domElement;
    domEl.addEventListener('mousedown', onMouseDown);
    domEl.addEventListener('mousemove', queueCadMouseMove, { passive: true });
    domEl.addEventListener('mouseleave', () => {
        clearHover();
        hideSnapMarker();
    });
    window.addEventListener('mouseup', onMouseUp);
    domEl.addEventListener('click', onCanvasClick);
    domEl.addEventListener('dblclick', function (event) {
        if (!camera || !raycaster || !mouse) return;
        const rect = domEl.getBoundingClientRect();
        mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(mouse, camera);
        const hits = raycaster.intersectObjects(drawnObjects, true);
        if (!hits.length) return;

        // Resolve every raycast hit to its registered CAD entity. A moved PDF
        // text Sprite can overlap another object, so hits[0] may be an unrelated
        // line/child and must not prevent the text editor from being reached.
        const hitEntities = [];
        const seenHitEntities = new Set();
        for (const hit of hits) {
            let candidate = hit.object;
            while (candidate && !drawnObjects.includes(candidate)) candidate = candidate.parent;
            if (candidate && !seenHitEntities.has(candidate)) {
                seenHitEntities.add(candidate);
                hitEntities.push(candidate);
            }
        }

        // Keep nearest-hit ordering, but skip non-editable geometry. Structural
        // grid labels retain priority when their own entity is hit; otherwise
        // select the first registered PDF text entity among all intersections.
        // Prefer an actual hit, but retain a selected editable text fallback.
        // After MOVE, overlapping geometry can occlude a Sprite in the raycaster
        // even though that Sprite remains the user's active selection. In that
        // case a double-click should still open the selected text editor.
        const hitTextEntity = hitEntities.find(candidate =>
            candidate.userData && candidate.userData.type === 'text'
        );
        const selectedTextEntities = selectedObjects.filter(candidate =>
            candidate && drawnObjects.includes(candidate) && candidate.userData &&
            candidate.userData.type === 'text'
        );
        const entity = hitEntities.find(candidate =>
            candidate.userData && candidate.userData.isStructuralGrid
        ) || hitTextEntity || (selectedTextEntities.length === 1 ? selectedTextEntities[0] : null);

        // Structural grid bubble: edit the label on the exact picked grid axis.
        // Pass the entity reference (not gridId) because COPY may duplicate IDs.
        if (entity && entity.userData && entity.userData.isStructuralGrid &&
            window.SafarEdgeGridSystem &&
            typeof window.SafarEdgeGridSystem.editGridLabel === 'function') {
            event.preventDefault();
            event.stopPropagation();
            const currentLabel = String(entity.userData.gridLabel || '');
            const nextLabel = window.prompt('Edit structural grid label:', currentLabel);
            if (nextLabel !== null) {
                const applied = window.SafarEdgeGridSystem.editGridLabel(entity, nextLabel);
                if (!applied && window.notify) window.notify('Grid label could not be updated.');
            }
            return;
        }

        if (entity && entity.userData && entity.userData.type === 'text' &&
            window.SafarEdgePdfImport &&
            typeof window.SafarEdgePdfImport.editText === 'function') {
            event.preventDefault();
            event.stopPropagation();
            window.SafarEdgePdfImport.editText(entity);
        }
    });
    domEl.addEventListener('wheel', onMouseWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown);

    animate();
    setCommandPrompt('Command: Ready. Select objects or pick a tool.');
}


// Coalesce browser mousemove bursts into one CAD interaction update per
// animation frame. Browsers can emit several pointer events between frames;
// processing every event repeats expensive snap/preview work without making
// the displayed cursor any more responsive. The latest pointer position wins.
let cadPendingMouseMove = null;
let cadMouseMoveFramePending = false;
let cadMouseMoveEventCount = 0;
let cadMouseMoveProcessedCount = 0;
function queueCadMouseMove(event) {
    cadMouseMoveEventCount += 1;
    cadPendingMouseMove = {
        clientX: event.clientX,
        clientY: event.clientY,
        button: event.button,
        buttons: event.buttons,
        shiftKey: event.shiftKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        metaKey: event.metaKey
    };
    if (cadMouseMoveFramePending) return;
    cadMouseMoveFramePending = true;
    requestAnimationFrame(() => {
        cadMouseMoveFramePending = false;
        const latest = cadPendingMouseMove;
        cadPendingMouseMove = null;
        if (!latest || typeof onMouseMove !== 'function') return;
        cadMouseMoveProcessedCount += 1;
        onMouseMove(latest);
    });
}
window.SafarEdgeInteractionPerf = window.SafarEdgeInteractionPerf || {};
window.SafarEdgeInteractionPerf.getStats = function () {
    return {
        mouseMoveEvents: cadMouseMoveEventCount,
        mouseMoveUpdates: cadMouseMoveProcessedCount,
        coalescedEvents: Math.max(0, cadMouseMoveEventCount - cadMouseMoveProcessedCount),
        drawnEntityCount: Array.isArray(drawnObjects) ? drawnObjects.length : 0
    };
};

let cadLastRenderTime = 0;
let cadLastRenderEntityCount = -1;
let cadAdaptiveRenderInterval = 1000 / 60;
function animate(timestamp) {
    requestAnimationFrame(animate);
    if (!renderer || !scene || !camera) return;

    // Large vector-PDF imports can contain 10k+ separate editable entities.
    // Retain every entity, but cap redundant full-scene redraws on dense sheets.
    const entityCount = Array.isArray(drawnObjects) ? drawnObjects.length : 0;
    const pdfGpuStats = window.SafarEdgePdfGpuRenderer &&
        typeof window.SafarEdgePdfGpuRenderer.getStats === 'function'
        ? window.SafarEdgePdfGpuRenderer.getStats() : null;
    // PDF source entities remain independent CAD objects, but are drawn by a
    // small number of GPU batches. Throttle against actual render complexity,
    // not the number of retained editable source entities.
    const effectiveRenderCount = pdfGpuStats && pdfGpuStats.active
        ? Math.max(0, entityCount - pdfGpuStats.entityCount) + pdfGpuStats.batchCount
        : entityCount;
    if (effectiveRenderCount !== cadLastRenderEntityCount) {
        cadLastRenderEntityCount = effectiveRenderCount;
        cadAdaptiveRenderInterval = effectiveRenderCount > 8000 ? 1000 / 20 :
            effectiveRenderCount > 3000 ? 1000 / 30 :
            effectiveRenderCount > 800 ? 1000 / 45 : 1000 / 60;
    }
    const now = Number.isFinite(timestamp) ? timestamp : performance.now();
    if (now - cadLastRenderTime < cadAdaptiveRenderInterval) return;
    cadLastRenderTime = now;

    // Grip screen-size maintenance is needed only when a frame is actually rendered.
    updateSelectionGrips();
    renderer.render(scene, camera);
}

// ==========================================
// AUTOCAD-STYLE SELECTION GRIPS
// ==========================================
// Grips are rendered in a separate overlay group. They are deliberately NOT
// added to drawnObjects, so they never participate in entity picking,
// selection windows, snapping, saving, or CAD history.
function ensureSelectionGripGroup() {
    if (!scene || !THREE) return null;
    if (!selectionGripGroup) {
        selectionGripGroup = new THREE.Group();
        selectionGripGroup.name = 'CAD_SELECTION_GRIPS';
        selectionGripGroup.renderOrder = 10000;
        scene.add(selectionGripGroup);
    }
    return selectionGripGroup;
}

function cadArcAxis(record, fallback) {
    const axis = record
        ? new THREE.Vector3(Number(record.x), Number(record.y), Number(record.z || 0))
        : fallback.clone();
    return axis.lengthSq() > 1e-12 ? axis.normalize() : fallback.clone();
}
function cadArcPoint(center, radius, angle, arc) {
    const u = cadArcAxis(arc.axesU, new THREE.Vector3(1, 0, 0));
    const v = cadArcAxis(arc.axesV, new THREE.Vector3(0, 1, 0));
    return center.clone()
        .addScaledVector(u, Math.cos(angle) * radius)
        .addScaledVector(v, Math.sin(angle) * radius);
}

function getSelectionGripDescriptors(object) {
    if (!object) return [];
    object.updateMatrixWorld(true);
    const data = object.userData || {};
    const descriptors = [];
    // Dimension grips are driven by the authoritative associative metadata.
    // The dimension engine rebuilds the rendered geometry after a defining
    // point changes, so text, arrows, extension lines and measured values stay
    // synchronized instead of editing the display geometry directly.
    if (data.type === 'dimension') {
        const meta = data.dimensionData || {};
        const textSprite = object.children.find(child =>
            child.userData && child.userData.isDimensionText
        );

        if (textSprite) {
            // Grip overlay uses world coordinates. Follow the actual text sprite
            // through parent movement, rotation, scaling and copy operations.
            const textPoint = textSprite.getWorldPosition(
                new THREE.Vector3()
            );

            descriptors.push({
                object,
                kind: 'dimension-text',
                label: 'Dimension text position',
                point: textPoint
            });
        }

        const addDimensionGrip = (key, label) => {
            const value = meta[key];

            if (!Array.isArray(value) || value.length < 2) return;

            const point = new THREE.Vector3(
                Number(value[0]),
                Number(value[1]),
                Number(value[2] || 0)
            );

            if (![point.x, point.y, point.z].every(Number.isFinite)) return;

            descriptors.push({
                object,
                kind: 'dimension-anchor',
                key,
                label,
                point
            });
        };

        const dimensionType = String(
            meta.type || data.dimensionType || ''
        ).toLowerCase();

        switch (dimensionType) {
            case 'linear':
            case 'aligned':
                // Two independent extension-line free-end grips.
                // Extension geometry vertices: [e1, e2, e3, e4].
                // Free tips are e2 (index 1) and e4 (index 3).
                const extensionEntity = object.children.find(child =>
                    child.userData && child.userData.isDimensionExtension
                );

                const extensionAttribute = extensionEntity &&
                    extensionEntity.geometry &&
                    extensionEntity.geometry.getAttribute('position');

                if (extensionAttribute && extensionAttribute.count >= 4) {
                    [
                        { vertexIndex: 0, label: 'First extension-line free end' },
                        { vertexIndex: 2, label: 'Second extension-line free end' }
                    ].forEach(item => {
                        const localPoint = new THREE.Vector3()
                            .fromBufferAttribute(extensionAttribute, item.vertexIndex);

                        descriptors.push({
                            object,
                            kind: 'dimension-extension-stretch',
                            vertexIndex: item.vertexIndex,
                            label: item.label,
                            point: extensionEntity.localToWorld(localPoint)
                        });
                    });
                }

                // Actual arrow-tip grips and dimension-line midpoint grip.
                const arrowTipPoints = [];

                object.children.forEach(child => {
                    if (!child.userData || !child.userData.isDimensionArrowFill) return;

                    const attribute = child.geometry &&
                        child.geometry.getAttribute('position');

                    if (!attribute) return;

                    for (let i = 0; i < attribute.count; i += 3) {
                        const point = new THREE.Vector3().fromBufferAttribute(
                            attribute, i
                        );

                        const worldTip = child.localToWorld(point);

                        arrowTipPoints.push(worldTip.clone());

                        descriptors.push({
                            object,
                            kind: 'dimension-arrow',
                            key: i === 0 ? 'p1' : 'p2',
                            label: 'Dimension arrow tip',
                            point: worldTip.clone()
                        });
                    }
                });

                // Put the dimension-line location grip at the midpoint,
                // rather than at the original cursor location.
                if (arrowTipPoints.length >= 2) {
                    const midpoint = arrowTipPoints[0].clone()
                        .add(arrowTipPoints[1])
                        .multiplyScalar(0.5);

                    descriptors.push({
                        object,
                        kind: 'dimension-anchor',
                        key: 'location',
                        label: 'Dimension line location',
                        point: midpoint
                    });
                } else {
                    addDimensionGrip('location', 'Dimension line location');
                }
                break;

            case 'angular':
                addDimensionGrip('vertex', 'Angle vertex');
                addDimensionGrip('ray1', 'First angle ray');
                addDimensionGrip('ray2', 'Second angle ray');
                addDimensionGrip('arcPoint', 'Angular arc location');
                break;

            case 'radius':
            case 'diameter':
                addDimensionGrip('center', 'Circle centre');
                addDimensionGrip('location', 'Radius / diameter location');
                break;

            case 'ordinate':
                addDimensionGrip('point', 'Ordinate defining point');
                addDimensionGrip('location', 'Ordinate leader location');
                break;
        }
        return descriptors;
    }

    if (data.type === 'solid') {
        // Solid grips are true mesh-node grips, not bounding-box stretch
        // handles. Each visible grip represents one unique local vertex.
        // Dragging it moves only coincident copies of that vertex so adjoining
        // triangles remain connected while the rest of the object stays put.
        const attribute = object.geometry && object.geometry.getAttribute
            ? object.geometry.getAttribute('position') : null;
        if (!attribute || !attribute.count) return descriptors;
        const box = new THREE.Box3().setFromObject(object);
        const diagonal = box.isEmpty() ? 1 : box.getSize(new THREE.Vector3()).length();
        const tolerance = Math.max(diagonal * 1e-7, 1e-8);
        const toleranceSq = tolerance * tolerance;
        const unique = [];
        for (let i = 0; i < attribute.count; i++) {
            const local = new THREE.Vector3().fromBufferAttribute(attribute, i);
            if (unique.some(item => item.local.distanceToSquared(local) <= toleranceSq)) continue;
            unique.push({ local, sourceIndex: i });
        }
        // Avoid flooding the viewport with thousands of grips on dense imported
        // meshes. Keep a deterministic sample while retaining every node on
        // ordinary extrusion solids and low-poly editable objects.
        const maxVisible = 240;
        const stride = Math.max(1, Math.ceil(unique.length / maxVisible));
        unique.forEach((item, index) => {
            if (index % stride !== 0 && index !== unique.length - 1) return;
            descriptors.push({
                object,
                kind: 'solid-vertex',
                index: item.sourceIndex,
                localPoint: item.local.clone(),
                point: object.localToWorld(item.local.clone())
            });
        });
        return descriptors;
    }

    // Circle grips follow conventional CAD behaviour:
    // - centre grip moves the complete circle;
    // - four quadrant grips change the radius while keeping the entity circular.
    if (data.type === 'circle' && data.center) {
        const center = data.center.isVector3
            ? data.center.clone()
            : new THREE.Vector3(data.center.x, data.center.y, data.center.z || 0);
        const radius = Math.max(Number(data.radius) || 0, 0);
        const z = center.z || 0;

        const grips = [
            { object, kind: 'circle-center', index: 0, point: center.clone() }
        ];

        if (radius > 1e-10) {
            grips.push(
                { object, kind: 'circle-radius', index: 1, direction: 'east', point: new THREE.Vector3(center.x + radius, center.y, z) },
                { object, kind: 'circle-radius', index: 2, direction: 'north', point: new THREE.Vector3(center.x, center.y + radius, z) },
                { object, kind: 'circle-radius', index: 3, direction: 'west', point: new THREE.Vector3(center.x - radius, center.y, z) },
                { object, kind: 'circle-radius', index: 4, direction: 'south', point: new THREE.Vector3(center.x, center.y - radius, z) }
            );
        }

        return grips;
    }

    // ARC-backed entities are stored as sampled points for rendering
    // compatibility, but those samples are not independent CAD vertices.
    // Show only the two real arc endpoints instead of 64 misleading grips.
    if (data.arcData && data.arcData.center &&
        Number.isFinite(Number(data.arcData.radius))) {
        const arc = data.arcData;
        const center = new THREE.Vector3(
            Number(arc.center.x),
            Number(arc.center.y),
            Number(arc.center.z || 0)
        );
        const radius = Number(arc.radius);
        const direction = arc.direction === -1 ? -1 : 1;
        const startAngle = Number(arc.startAngle);
        const endAngle = startAngle + direction * Number(arc.sweep || 0);
        if (radius > 0 && Number.isFinite(startAngle) && Number.isFinite(endAngle)) {
            const start = cadArcPoint(center, radius, startAngle, arc);
            const end = cadArcPoint(center, radius, endAngle, arc);
            const middleAngle = startAngle + direction * Number(arc.sweep || 0) / 2;
            const middle = cadArcPoint(center, radius, middleAngle, arc);
            return [
                { object, kind: 'arc-center', point: object.localToWorld(center.clone()) },
                { object, kind: 'arc-endpoint', arcEnd: 'start', point: object.localToWorld(start) },
                { object, kind: 'arc-radius', point: object.localToWorld(middle), middleAngle },
                { object, kind: 'arc-endpoint', arcEnd: 'end', point: object.localToWorld(end) }
            ];
        }
    }

    // Every stored polyline/rectangle vertex gets an editable grip.
    if (Array.isArray(data.points) && data.points.length) {
        const source = data.points;
        let count = source.length;
        // Closed paths store the first vertex twice. Show only one grip there.
        if (count > 2) {
            const first = source[0], last = source[count - 1];
            if (first && last && Math.hypot(first.x-last.x, first.y-last.y, (first.z||0)-(last.z||0)) < 1e-7) count -= 1;
        }
        for (let index = 0; index < count; index++) {
            const value = source[index];
            if (!value) continue;
            const point = value.isVector3
                ? value.clone()
                : new THREE.Vector3(value.x, value.y, value.z || 0);
            descriptors.push({ object, kind: 'vertex', index, point });
        }
        return descriptors;
    }

    // LINE and other simple vertex entities: first and last geometry vertices.
    const attribute = object.geometry && object.geometry.getAttribute
        ? object.geometry.getAttribute('position') : null;
    if (attribute && attribute.count) {
        const indices = attribute.count === 1 ? [0] : [0, attribute.count - 1];
        indices.forEach(index => {
            const local = new THREE.Vector3().fromBufferAttribute(attribute, index);
            descriptors.push({ object, kind: 'vertex', index, point: object.localToWorld(local) });
        });
    }
    return descriptors;
}

function createSelectionGripMesh() {
    const group = new THREE.Group();
    const fill = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({
            color: 0x36a9e8,
            depthTest: false,
            depthWrite: false,
            side: THREE.DoubleSide
        })
    );
    const outline = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1)),
        new THREE.LineBasicMaterial({ color: 0x102b3b, depthTest: false, depthWrite: false })
    );
    fill.renderOrder = 10000;
    outline.renderOrder = 10001;
    group.add(fill, outline);
    group.userData.isCadSelectionGrip = true;
    return group;
}

// MOVE/COPY use dedicated base-point markers, not the editable stretch grips.
// These markers are pick-only: dragging them never edits mesh vertices.
function getMoveCopyPointDescriptors(object) {
    if (!object) return [];
    object.updateMatrixWorld(true);
    const data = object.userData || {};
    if (data.type === 'dimension') return [];

    const points = [];
    const pushUnique = point => {
        if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) return;
        if (points.some(existing => existing.distanceToSquared(point) < 1e-12)) return;
        points.push(point.clone());
    };

    // Original circles are also stored as sampled line geometry, but those
    // samples are only a rendering approximation. During MOVE/COPY expose the
    // normal CAD circle points (centre + four quadrant points), never every
    // tessellation vertex. This prevents the circle appearing as dozens of
    // separate segment grips when the command starts.
    if (String(data.type || '').toLowerCase() === 'circle' && data.center) {
        const centerData = data.center;
        const center = centerData.isVector3
            ? centerData.clone()
            : new THREE.Vector3(
                Number(centerData.x),
                Number(centerData.y),
                Number(centerData.z || 0)
            );
        const radius = Number(data.radius);
        if ([center.x, center.y, center.z, radius].every(Number.isFinite) && radius > 0) {
            pushUnique(object.localToWorld(center.clone()));
            [
                [1, 0], [0, 1], [-1, 0], [0, -1]
            ].forEach(([dx, dy]) => {
                const quadrant = new THREE.Vector3(
                    center.x + dx * radius,
                    center.y + dy * radius,
                    center.z
                );
                pushUnique(object.localToWorld(quadrant));
            });
            return points.map((point, index) => ({
                object,
                kind: 'move-copy-base-point',
                index,
                point
            }));
        }
    }

    // A trimmed circle is stored as a sampled polyline plus analytic arcData.
    // Its samples are rendering tessellation, not individual CAD base nodes.
    // Offer the true centre and the two analytic endpoints instead.
    if (data.arcData && data.arcData.center) {
        const arc = data.arcData;
        const centerData = arc.center;
        const center = centerData.isVector3
            ? centerData.clone()
            : new THREE.Vector3(
                Number(centerData.x),
                Number(centerData.y),
                Number(centerData.z || 0)
            );
        const radius = Number(arc.radius);
        const startAngle = Number(arc.startAngle);
        const sweep = Number(arc.sweep);
        const direction = arc.direction === -1 ? -1 : 1;
        if ([center.x, center.y, center.z, radius, startAngle, sweep].every(Number.isFinite) && radius > 0) {
            pushUnique(object.localToWorld(center.clone()));
            const axisU = cadArcAxis(arc.axesU, new THREE.Vector3(1, 0, 0));
            const axisV = cadArcAxis(arc.axesV, new THREE.Vector3(0, 1, 0));
            const endAngles = [startAngle, startAngle + direction * sweep];
            endAngles.forEach(angle => {
                const endpoint = center.clone()
                    .addScaledVector(axisU, Math.cos(angle) * radius)
                    .addScaledVector(axisV, Math.sin(angle) * radius);
                pushUnique(object.localToWorld(endpoint));
            });
            return points.map((point, index) => ({
                object,
                kind: 'move-copy-base-point',
                index,
                point
            }));
        }
    }

    // Prefer actual mesh vertices for 3D solids. Geometry vertices are local;
    // convert them to world coordinates so the base point is exact in ISO too.
    const attribute = object.geometry && object.geometry.getAttribute
        ? object.geometry.getAttribute('position') : null;
    if (attribute && attribute.count) {
        const localUnique = [];
        const box = new THREE.Box3().setFromObject(object);
        const diagonal = box.isEmpty() ? 1 : box.getSize(new THREE.Vector3()).length();
        const toleranceSq = Math.pow(Math.max(diagonal * 1e-7, 1e-8), 2);
        for (let i = 0; i < attribute.count; i++) {
            const local = new THREE.Vector3().fromBufferAttribute(attribute, i);
            if (localUnique.some(existing => existing.distanceToSquared(local) <= toleranceSq)) continue;
            localUnique.push(local);
        }
        // Preserve every point for ordinary CAD solids; limit only dense meshes.
        const maxVisible = 300;
        const stride = Math.max(1, Math.ceil(localUnique.length / maxVisible));
        localUnique.forEach((local, index) => {
            if (index % stride === 0 || index === localUnique.length - 1) {
                pushUnique(object.localToWorld(local.clone()));
            }
        });
    }

    // CAD entities that store their defining nodes in userData.points.
    if (!points.length && Array.isArray(data.points)) {
        data.points.forEach(value => {
            if (value && value.isVector3) pushUnique(value);
            else if (value) pushUnique(new THREE.Vector3(value.x, value.y, value.z || 0));
        });
    }
    if (!points.length && data.center) {
        const center = data.center.isVector3
            ? data.center.clone()
            : new THREE.Vector3(data.center.x, data.center.y, data.center.z || 0);
        pushUnique(center);
    }

    return points.map((point, index) => ({
        object,
        kind: 'move-copy-base-point',
        index,
        point
    }));
}

function updateSelectionGrips() {
    if (!scene || !camera || !renderer || !THREE) return;

    const group = ensureSelectionGripGroup();
    if (!group) return;

    // Grips are strictly a single-entity SELECT-mode aid. Starting a command
    // or pressing ESC latches them off until the next fresh selection action.
    // Returning to SELECT alone must not restore grips for the old selection.
    // Selection highlighting remains independent and visible throughout.
    const canShowSelectionGrips = currentTool === 'select' &&
        selectedObjects.length === 1 && !selectionGripFreshSelectionRequired;
    selectionGripsSuppressed = !canShowSelectionGrips;

    const isMoveCopy = currentTool === 'move' || currentTool === 'copy';
    group.visible = canShowSelectionGrips;

    if (!group.visible) {
        selectionGripMeshes.forEach(grip => { grip.visible = false; });
        return;
    }

    const desired = [];
    // Grip editing is a single-entity operation. A group selection retains its
    // normal highlight for group commands but deliberately has no grip handles.
    const gripObjects = isMoveCopy && Array.isArray(window.SafarEdgeCommandGripObjects)
        ? window.SafarEdgeCommandGripObjects
        : selectedObjects;

    // A grip for every vertex of thousands of imported PDF entities can create
    // tens of thousands of THREE.Mesh objects. Keep entity editing enabled, but
    // suppress the grip overlay for large groups; ordinary/small selections
    // retain the complete grip behaviour.
    const MAX_GRIP_OBJECTS_FOR_OVERLAY = 200;
    if (gripObjects.length > MAX_GRIP_OBJECTS_FOR_OVERLAY) {
        selectionGripMeshes.forEach(grip => { grip.visible = false; });
        return;
    }

    gripObjects.forEach(object => {
        const descriptors = isMoveCopy
            ? getMoveCopyPointDescriptors(object)
            : getSelectionGripDescriptors(object);
        descriptors.forEach(descriptor => desired.push(descriptor));
    });

    while (selectionGripMeshes.length < desired.length) {
        const grip = createSelectionGripMesh();
        selectionGripMeshes.push(grip);
        group.add(grip);
    }
    while (selectionGripMeshes.length > desired.length) {
        const grip = selectionGripMeshes.pop();
        group.remove(grip);
        grip.traverse(child => {
            if (child.geometry) child.geometry.dispose();
            if (child.material) {
                (Array.isArray(child.material) ? child.material : [child.material])
                    .forEach(material => material.dispose());
            }
        });
    }

    const canvasWidth = renderer.domElement.clientWidth || 1;
    const worldPerPixel = (camera.right - camera.left) /
        ((camera.zoom || 1) * canvasWidth);
    const gripSize = Math.max(worldPerPixel * 7, 1e-5);

    desired.forEach((descriptor, index) => {
        const grip = selectionGripMeshes[index];
        const point = descriptor.point;

        grip.userData.cadGrip = descriptor;
        grip.position.copy(point);
        grip.quaternion.copy(camera.quaternion);
        grip.scale.set(gripSize, gripSize, 1);
        grip.visible = true;
    });
}

function clearSelectionGrips() {
    selectedObjects = [];
    updateSelectionGrips();
}

// Apply a live grip edit from the original mouse-down snapshot. Rebuilding from
// the snapshot prevents accumulated floating-point drift while dragging.
function applySelectionGripPoint(drag, worldPoint) {
    if (!drag || !drag.object || !drag.originalGeometry) return;
    const object = drag.object;
    if (object.geometry) object.geometry.dispose();
    object.geometry = drag.originalGeometry.clone();
    object.userData = JSON.parse(JSON.stringify(drag.originalUserData || {}));

    if (drag.descriptor.kind === 'solid-move') {
        const delta = worldPoint.clone().sub(drag.startPoint);
        object.position.copy(drag.originalPosition || object.position.clone()).add(delta);
        object.updateMatrixWorld(true);
        updateSelectionGrips();
        return;
    }

    if (drag.descriptor.kind === 'solid-stretch') {
        const source = drag.originalGeometry;
        const sourceAttr = source && source.getAttribute('position');
        const targetAttr = object.geometry && object.geometry.getAttribute('position');
        if (!sourceAttr || !targetAttr) return;
        const originalMatrix = drag.originalMatrixWorld || object.matrixWorld.clone();
        const inverse = originalMatrix.clone().invert();
        const box = drag.originalWorldBox;
        if (!box || box.isEmpty()) return;
        const viewNormal = camera.getWorldDirection(new THREE.Vector3()).normalize();
        const worldDelta = worldPoint.clone().sub(drag.startPoint);
        const limits = {
            x: [box.min.x, box.max.x], y: [box.min.y, box.max.y], z: [box.min.z, box.max.z]
        };
        const scale = {x:1,y:1,z:1};
        const translate = {x:0,y:0,z:0};
        for (const key of drag.descriptor.axisKeys || []) {
            const axis = key === 'x' ? new THREE.Vector3(1,0,0) : key === 'y' ? new THREE.Vector3(0,1,0) : new THREE.Vector3(0,0,1);
            const projected = axis.clone().addScaledVector(viewNormal, -axis.dot(viewNormal));
            const denom = projected.lengthSq();
            if (denom < 1e-8) continue; // axis is edge-on; avoid unstable scaling
            const amount = worldDelta.dot(projected) / denom;
            const side = drag.descriptor.sides[key];
            const lo = limits[key][0], hi = limits[key][1];
            const extent = hi - lo;
            if (extent < 1e-8) continue;
            const moving = (side > 0 ? hi : lo) + amount;
            const fixed = side > 0 ? lo : hi;
            const newExtent = Math.max(extent * 0.01, Math.abs(moving - fixed));
            scale[key] = newExtent / extent;
            translate[key] = fixed - fixed * scale[key];
        }
        for (let i=0; i<sourceAttr.count; i++) {
            const local = new THREE.Vector3().fromBufferAttribute(sourceAttr, i);
            const world = local.applyMatrix4(originalMatrix);
            world.set(world.x*scale.x+translate.x, world.y*scale.y+translate.y, world.z*scale.z+translate.z);
            world.applyMatrix4(inverse);
            targetAttr.setXYZ(i, world.x, world.y, world.z);
        }
        targetAttr.needsUpdate = true;
        object.geometry.computeVertexNormals();
        object.geometry.computeBoundingBox();
        object.geometry.computeBoundingSphere();
        object.updateMatrixWorld(true);
        // Refresh a conventional solid edge child if present.
        object.children.forEach(child => {
            if (child.userData && child.userData.isCadSolidEdges && child.geometry) {
                const old = child.geometry;
                child.geometry = new THREE.EdgesGeometry(object.geometry);
                old.dispose();
            }
        });
        updateSelectionGrips();
        return;
    }

    object.updateMatrixWorld(true);
    const inverse = object.matrixWorld.clone().invert();
    const localPoint = worldPoint.clone().applyMatrix4(inverse);

    if (drag.descriptor.kind === 'solid-vertex') {
        const sourceAttribute = drag.originalGeometry.getAttribute('position');
        const targetAttribute = object.geometry && object.geometry.getAttribute('position');
        if (!sourceAttribute || !targetAttribute || !drag.descriptor.localPoint) return;
        const node = drag.descriptor.localPoint;
        const bounds = drag.originalGeometry.boundingBox || new THREE.Box3().setFromBufferAttribute(sourceAttribute);
        const diagonal = bounds.getSize(new THREE.Vector3()).length();
        const tolerance = Math.max(diagonal * 1e-7, 1e-8);
        const toleranceSq = tolerance * tolerance;
        const delta = localPoint.clone().sub(node);
        let changed = 0;
        for (let i = 0; i < sourceAttribute.count; i++) {
            const original = new THREE.Vector3().fromBufferAttribute(sourceAttribute, i);
            if (original.distanceToSquared(node) <= toleranceSq) {
                targetAttribute.setXYZ(i, original.x + delta.x, original.y + delta.y, original.z + delta.z);
                changed++;
            }
        }
        if (!changed) return;
        targetAttribute.needsUpdate = true;
        object.geometry.computeVertexNormals();
        object.geometry.computeBoundingBox();
        object.geometry.computeBoundingSphere();
        object.updateMatrixWorld(true);
        object.children.forEach(child => {
            if (child.userData && child.userData.isCadSolidEdges && child.geometry) {
                const previous = child.geometry;
                child.geometry = new THREE.EdgesGeometry(object.geometry);
                previous.dispose();
            }
        });
        updateSelectionGrips();
        return;
    }

    // Dimension text grip: move the text independently.
    // Store the position in the dimension entity's LOCAL coordinates.
    // The grip descriptor and mouse pointer are in WORLD coordinates.
    if (drag.descriptor.kind === 'dimension-text') {
        const meta = object.userData && object.userData.dimensionData;

        const textSprite = object.children.find(child =>
            child.userData && child.userData.isDimensionText
        );

        if (!meta || !textSprite) return;

        // Convert the requested world position into the dimension's local space.
        // This is essential after MOVE, COPY, or other entity transformations.
        object.updateMatrixWorld(true);

        const localTextPoint = object.worldToLocal(worldPoint.clone());

        meta.textPosition = [
            localTextPoint.x,
            localTextPoint.y,
            localTextPoint.z
        ];

        textSprite.position.copy(localTextPoint);
        textSprite.updateMatrix();
        textSprite.updateMatrixWorld(true);

        object.updateMatrixWorld(true);
        updateSelectionGrips();
        return;
    }

    // Stretch only the selected extension-line free tip.
    // Keep the inner endpoint, opposite extension line and dimension data fixed.
    if (drag.descriptor.kind === 'dimension-extension-stretch') {
        const extensionEntity = object.children.find(child =>
            child.userData && child.userData.isDimensionExtension
        );

        if (!extensionEntity || !drag.originalExtensionGeometry) return;

        const vertexIndex = drag.descriptor.vertexIndex;
        if (vertexIndex !== 0 && vertexIndex !== 2) return;

        // Restore the original extension geometry for each drag update.
        if (extensionEntity.geometry) {
            extensionEntity.geometry.dispose();
        }
        extensionEntity.geometry = drag.originalExtensionGeometry.clone();

        const attribute = extensionEntity.geometry.getAttribute('position');
        if (!attribute || attribute.count < 4) return;

        // Each extension line is stored as an inner point followed by its free tip.
        const innerIndex = vertexIndex === 0 ? 1 : 3;

        extensionEntity.updateMatrixWorld(true);

        const innerLocal = new THREE.Vector3()
            .fromBufferAttribute(attribute, innerIndex);
        const freeLocal = new THREE.Vector3()
            .fromBufferAttribute(attribute, vertexIndex);

        const innerWorld = extensionEntity.localToWorld(innerLocal.clone());
        const freeWorld = extensionEntity.localToWorld(freeLocal.clone());

        // Restrict movement to the existing extension-line direction.
        // This supports both horizontal and vertical dimensions, as well as
        // aligned dimensions, without changing the line's direction.
        const axis = freeWorld.clone().sub(innerWorld);
        const axisLengthSq = axis.lengthSq();
        if (axisLengthSq < 1e-12) return;
        axis.normalize();

        const requestedDelta = worldPoint.clone().sub(drag.gripWorldPoint);
        const stretchDistance = requestedDelta.dot(axis);

        const newFreeWorld = freeWorld.clone().addScaledVector(
            axis,
            stretchDistance
        );

        const newFreeLocal = extensionEntity.worldToLocal(
            newFreeWorld.clone()
        );

        // Only the selected free endpoint is changed.
        attribute.setXYZ(
            vertexIndex,
            newFreeLocal.x,
            newFreeLocal.y,
            newFreeLocal.z
        );

        attribute.needsUpdate = true;
        extensionEntity.geometry.computeBoundingBox();
        extensionEntity.geometry.computeBoundingSphere();

        if (extensionEntity.material?.isLineDashedMaterial) {
            extensionEntity.computeLineDistances();
        }

        extensionEntity.updateMatrixWorld(true);

        // Extension stretching must never modify associative dimension data.
        // Restore the original metadata snapshot before refreshing the grips.
        if (drag.originalUserData?.dimensionData) {
            object.userData.dimensionData = JSON.parse(
                JSON.stringify(drag.originalUserData.dimensionData)
            );
        }

        object.updateMatrixWorld(true);
        updateSelectionGrips();
        return;
    }

        // ======================================================
    // DIMENSION ARROW TIP GRIP
    // Move the actual dimension defining point.
    // Rebuild the arrowhead at its new position without
    // stretching or scaling the arrowhead geometry.
    // ======================================================
    if (drag.descriptor.kind === 'dimension-arrow') {
        const meta = object.userData && object.userData.dimensionData;
        const key = drag.descriptor.key;

        if (
            !meta ||
            (key !== 'p1' && key !== 'p2') ||
            !Array.isArray(meta[key])
        ) return;

        object.updateMatrixWorld(true);

        // Convert the dragged world point into the dimension
        // entity's original local coordinate system.
        //
        // This also handles dimensions that have been moved,
        // copied or transformed.
        const newPoint = object.worldToLocal(worldPoint.clone());

        if (
            !Number.isFinite(newPoint.x) ||
            !Number.isFinite(newPoint.y) ||
            !Number.isFinite(newPoint.z)
        ) return;

        // Do not allow both defining points to become identical.
        const oppositeKey = key === 'p1' ? 'p2' : 'p1';

        const oppositePoint = new THREE.Vector3(
            Number(meta[oppositeKey][0]),
            Number(meta[oppositeKey][1]),
            Number(meta[oppositeKey][2] || 0)
        );

        if (newPoint.distanceTo(oppositePoint) < 1e-6) return;

                // Calculate arrow movement along the dimension line only.
        // Keep the extension line perpendicular to the dimension line.

        const oldPoint = new THREE.Vector3(
            Number(meta[key][0]),
            Number(meta[key][1]),
            Number(meta[key][2] || 0)
        );

        // Use the oppositePoint already declared above.
        const dimensionAxis = oppositePoint.clone()
            .sub(oldPoint)
            .normalize();

        const requestedDelta = newPoint.clone().sub(oldPoint);

        const movementDistance = requestedDelta.dot(dimensionAxis);

        const delta = dimensionAxis.clone()
            .multiplyScalar(movementDistance);

        const constrainedPoint = oldPoint.clone().add(delta);

        // Regenerate extension lines from the updated dimension.
        // Remove old endpoint overrides to prevent tilted lines.
        delete meta.extensionFreeTips;

        // Update the selected dimension endpoint.
        meta[key] = constrainedPoint.toArray();

        // Rebuild the dimension using the updated defining point.
        // This recalculates the measurement and regenerates both
        // arrowheads using the configured arrow size and style.
        const dimensionApi = window.CAD && window.CAD.Dimension;

        if (
            !dimensionApi ||
            typeof dimensionApi.refreshEntity !== 'function'
        ) return;

        dimensionApi.refreshEntity(object, false);

        object.updateMatrixWorld(true);
        updateSelectionGrips();

        return;
    }

    // Dimension defining-point grips: update associative data
    // and rebuild the complete dimension.
    // Dimension defining-point grips: update associative data
    // and rebuild the complete dimension.
    // All associative dimension coordinates are stored in the entity's
    // LOCAL coordinate system. The pointer position is in WORLD coordinates.
    if (drag.descriptor.kind === 'dimension-anchor') {
        const meta = object.userData && object.userData.dimensionData;
        const key = drag.descriptor.key;

        if (!meta || !key || !Array.isArray(meta[key])) return;

        object.updateMatrixWorld(true);

        // Convert pointer coordinates from world space to entity-local space.
        const localPoint = object.worldToLocal(worldPoint.clone());

        const dimensionType = String(meta.type || '').toLowerCase();

        if (
            (dimensionType === 'radius' || dimensionType === 'diameter') &&
            key === 'center'
        ) {
            const oldCenter = new THREE.Vector3(
                Number(meta.center[0]),
                Number(meta.center[1]),
                Number(meta.center[2] || 0)
            );

            // Both points are now in the same local coordinate system.
            const delta = localPoint.clone().sub(oldCenter);

            const oldLocation = new THREE.Vector3(
                Number(meta.location[0]),
                Number(meta.location[1]),
                Number(meta.location[2] || 0)
            );

            meta.center = localPoint.toArray();
            meta.location = oldLocation.add(delta).toArray();

        } else if (
            (dimensionType === 'radius' || dimensionType === 'diameter') &&
            key === 'location'
        ) {
            const center = new THREE.Vector3(
                Number(meta.center[0]),
                Number(meta.center[1]),
                Number(meta.center[2] || 0)
            );

            const nextRadius = center.distanceTo(localPoint);

            if (!Number.isFinite(nextRadius) || nextRadius <= 1e-8) return;

            meta.radius = nextRadius;
            meta.location = localPoint.toArray();

        } else {
            // Linear, aligned, angular and ordinate defining points.
            meta[key] = localPoint.toArray();
        }

        // Preserve manually stretched extension-line free endpoints
        // while rebuilding the dimension line at its new location.
        const savedExtensionTips = [];

        if (dimensionType === 'linear' || dimensionType === 'aligned') {
            const oldExtension = object.children.find(child =>
                child.userData && child.userData.isDimensionExtension
            );

            const oldAttribute = oldExtension &&
                oldExtension.geometry &&
                oldExtension.geometry.getAttribute('position');

            if (oldAttribute && oldAttribute.count >= 4) {
                object.updateMatrixWorld(true);
                oldExtension.updateMatrixWorld(true);

                // Vertex 0 and vertex 2 are the two free endpoints.
                [0, 2].forEach(index => {
                    const point = new THREE.Vector3()
                        .fromBufferAttribute(oldAttribute, index);

                    const worldPoint = oldExtension.localToWorld(point);
                    const objectLocalPoint = object.worldToLocal(
                        worldPoint.clone()
                    );

                    savedExtensionTips.push({
                        index,
                        point: objectLocalPoint.clone()
                    });
                });
            }
        }
        
        // Save stretched extension endpoints in dimension metadata
        // so they survive subsequent dimension rebuilds.
        if (savedExtensionTips.length) {
            meta.extensionFreeTips = savedExtensionTips.map(
                ({ index, point }) => ({
                    index,
                    point: point.toArray()
                })
            );
        }

        const dimensionApi = globalThis.CAD && globalThis.CAD.Dimension;

        if (
            dimensionApi &&
            typeof dimensionApi.refreshEntity === 'function'
        ) {
            dimensionApi.refreshEntity(object, false);

            // Restore the stretched free endpoints.
            // The other two vertices remain at the newly generated
            // dimension-line connection points.
            if (savedExtensionTips.length) {
                const newExtension = object.children.find(child =>
                    child.userData && child.userData.isDimensionExtension
                );

                const newAttribute = newExtension &&
                    newExtension.geometry &&
                    newExtension.geometry.getAttribute('position');

                if (newAttribute && newAttribute.count >= 4) {
                    object.updateMatrixWorld(true);
                    newExtension.updateMatrixWorld(true);

                    savedExtensionTips.forEach(saved => {
                        const worldPoint = object.localToWorld(
                            saved.point.clone()
                        );

                        const extensionLocalPoint =
                            newExtension.worldToLocal(worldPoint.clone());

                        newAttribute.setXYZ(
                            saved.index,
                            extensionLocalPoint.x,
                            extensionLocalPoint.y,
                            extensionLocalPoint.z
                        );
                    });

                    newAttribute.needsUpdate = true;
                    newExtension.geometry.computeBoundingBox();
                    newExtension.geometry.computeBoundingSphere();

                    if (newExtension.material?.isLineDashedMaterial) {
                        newExtension.computeLineDistances();
                    }
                }
            }

            object.updateMatrixWorld(true);

            if (object.parent) {
                object.parent.updateMatrixWorld(true);
            }

            updateSelectionGrips();
        }

        return;

    }

    if (drag.descriptor.kind === 'arc-center') {
        const originalArc = drag.originalUserData && drag.originalUserData.arcData;
        if (!originalArc || !originalArc.center) return;

        const originalCenter = new THREE.Vector3(
            Number(originalArc.center.x),
            Number(originalArc.center.y),
            Number(originalArc.center.z || 0)
        );
        const delta = worldPoint.clone().sub(drag.startPoint);
        const nextCenter = originalCenter.add(delta);
        const radius = Number(originalArc.radius);
        const startAngle = Number(originalArc.startAngle);
        const sweep = Number(originalArc.sweep);
        const direction = originalArc.direction === -1 ? -1 : 1;
        if (!(radius > 0) || !Number.isFinite(startAngle) ||
            !Number.isFinite(sweep) || sweep <= 1e-8) return;

        const count = Math.max(2, Math.ceil(sweep / (Math.PI * 2 / 64)));
        const arcPoints = [];
        for (let i = 0; i <= count; i++) {
            const angle = startAngle + direction * sweep * (i / count);
            arcPoints.push(new THREE.Vector3(
                nextCenter.x + Math.cos(angle) * radius,
                nextCenter.y + Math.sin(angle) * radius,
                nextCenter.z
            ));
        }

        object.geometry.dispose();
        object.geometry = new THREE.BufferGeometry().setFromPoints(arcPoints);
        object.geometry.computeBoundingBox();
        object.geometry.computeBoundingSphere();
        object.userData.arcData = {
            ...originalArc,
            center: {
                x: nextCenter.x,
                y: nextCenter.y,
                z: nextCenter.z
            }
        };
        object.userData.points = arcPoints.map(point => ({
            x: point.x, y: point.y, z: point.z
        }));
        object.userData.curveType = 'arc';
        object.updateMatrixWorld(true);
        updateSelectionGrips();
        return;
    }

    if (drag.descriptor.kind === 'arc-radius') {
        const originalArc = drag.originalUserData && drag.originalUserData.arcData;
        if (!originalArc || !originalArc.center) return;

        const center = new THREE.Vector3(
            Number(originalArc.center.x),
            Number(originalArc.center.y),
            Number(originalArc.center.z || 0)
        );
        const oldRadius = Number(originalArc.radius);
        const startAngle = Number(originalArc.startAngle);
        const sweep = Number(originalArc.sweep);
        const direction = originalArc.direction === -1 ? -1 : 1;
        if (!(oldRadius > 0) || !Number.isFinite(startAngle) ||
            !Number.isFinite(sweep) || sweep <= 1e-8) return;

        // The middle perimeter grip behaves like a circle radius grip:
        // it changes the radius while preserving the arc centre and angles.
        const axisU = cadArcAxis(originalArc.axesU, new THREE.Vector3(1, 0, 0));
        const axisV = cadArcAxis(originalArc.axesV, new THREE.Vector3(0, 1, 0));
        const radial = localPoint.clone().sub(center);
        const nextRadius = Math.max(1e-6, Math.hypot(radial.dot(axisU), radial.dot(axisV)));
        const count = Math.max(2, Math.ceil(sweep / (Math.PI * 2 / 64)));
        const arcPoints = [];
        for (let i = 0; i <= count; i++) {
            const angle = startAngle + direction * sweep * (i / count);
            arcPoints.push(center.clone()
                .addScaledVector(axisU, Math.cos(angle) * nextRadius)
                .addScaledVector(axisV, Math.sin(angle) * nextRadius));
        }

        object.geometry.dispose();
        object.geometry = new THREE.BufferGeometry().setFromPoints(arcPoints);
        object.geometry.computeBoundingBox();
        object.geometry.computeBoundingSphere();
        object.userData.arcData = {
            ...originalArc,
            radius: nextRadius
        };
        object.userData.points = arcPoints.map(point => ({
            x: point.x, y: point.y, z: point.z
        }));
        object.userData.curveType = 'arc';
        object.updateMatrixWorld(true);
        updateSelectionGrips();
        return;
    }

    if (drag.descriptor.kind === 'arc-endpoint') {
        const originalArc = drag.originalUserData && drag.originalUserData.arcData;
        if (!originalArc || !originalArc.center) return;

        const center = new THREE.Vector3(
            Number(originalArc.center.x),
            Number(originalArc.center.y),
            Number(originalArc.center.z || 0)
        );
        const radius = Number(originalArc.radius);
        const direction = originalArc.direction === -1 ? -1 : 1;
        const oldStart = Number(originalArc.startAngle);
        const oldSweep = Number(originalArc.sweep);
        const oldEnd = oldStart + direction * oldSweep;
        if (!(radius > 0) || !Number.isFinite(oldStart) ||
            !Number.isFinite(oldSweep) || oldSweep <= 1e-8) return;

        const axisU = cadArcAxis(originalArc.axesU, new THREE.Vector3(1, 0, 0));
        const axisV = cadArcAxis(originalArc.axesV, new THREE.Vector3(0, 1, 0));
        const radial = localPoint.clone().sub(center);
        const nextAngle = Math.atan2(radial.dot(axisV), radial.dot(axisU));
        const normalize = angle => ((angle % (Math.PI * 2)) + Math.PI * 2) %
            (Math.PI * 2);
        let nextStart = oldStart;
        let nextSweep = oldSweep;

        if (drag.descriptor.arcEnd === 'start') {
            nextStart = nextAngle;
            nextSweep = normalize(direction * (oldEnd - nextStart));
        } else {
            nextSweep = normalize(direction * (nextAngle - oldStart));
        }

        // Keep a valid open arc; do not allow a zero-length or full-circle
        // result through a single endpoint grip.
        if (nextSweep < 1e-5 || nextSweep > Math.PI * 2 - 1e-5) return;

        const count = Math.max(2, Math.ceil(nextSweep / (Math.PI * 2 / 64)));
        const arcPoints = [];
        for (let i = 0; i <= count; i++) {
            const angle = nextStart + direction * nextSweep * (i / count);
            arcPoints.push(center.clone()
                .addScaledVector(axisU, Math.cos(angle) * radius)
                .addScaledVector(axisV, Math.sin(angle) * radius));
        }

        object.geometry.dispose();
        object.geometry = new THREE.BufferGeometry().setFromPoints(arcPoints);
        object.geometry.computeBoundingBox();
        object.geometry.computeBoundingSphere();
        object.userData.arcData = {
            ...originalArc,
            startAngle: nextStart,
            sweep: nextSweep
        };
        object.userData.points = arcPoints.map(point => ({
            x: point.x, y: point.y, z: point.z
        }));
        object.userData.curveType = 'arc';
        object.updateMatrixWorld(true);
        updateSelectionGrips();
        return;
    }

    if (drag.descriptor.kind === 'circle-center') {
        const startLocal = drag.startPoint.clone().applyMatrix4(inverse);
        const deltaLocal = localPoint.clone().sub(startLocal);
        object.geometry.translate(deltaLocal.x, deltaLocal.y, deltaLocal.z);
        const center = object.userData.center;
        if (center) {
            center.x += worldPoint.x - drag.startPoint.x;
            center.y += worldPoint.y - drag.startPoint.y;
            center.z = (center.z || 0) + worldPoint.z - drag.startPoint.z;
        }
    } else if (drag.descriptor.kind === 'circle-radius') {
        // Resize the circle uniformly from its centre. Never distort it into
        // an ellipse, and always rebuild from the original mouse-down geometry.
        const centerData = object.userData.center;
        const originalRadius = Number(drag.originalUserData && drag.originalUserData.radius);
        const attribute = object.geometry && object.geometry.getAttribute('position');

        if (!centerData || !attribute || !Number.isFinite(originalRadius) || originalRadius <= 1e-10) {
            return;
        }

        const centerWorld = centerData.isVector3
            ? centerData.clone()
            : new THREE.Vector3(centerData.x, centerData.y, centerData.z || 0);
        const centerLocal = centerWorld.applyMatrix4(inverse);
        const newRadius = Math.hypot(
            localPoint.x - centerLocal.x,
            localPoint.y - centerLocal.y
        );

        // Prevent a zero-radius entity, which would be invisible and difficult
        // to select. The lower bound is intentionally tiny relative to drawing units.
        if (!Number.isFinite(newRadius) || newRadius <= 1e-8) return;

        const scale = newRadius / originalRadius;
        const sourceAttribute = drag.originalGeometry.getAttribute('position');

        for (let i = 0; i < attribute.count; i++) {
            const x = sourceAttribute.getX(i);
            const y = sourceAttribute.getY(i);
            const z = sourceAttribute.getZ(i);
            attribute.setXYZ(
                i,
                centerLocal.x + (x - centerLocal.x) * scale,
                centerLocal.y + (y - centerLocal.y) * scale,
                z
            );
        }

        attribute.needsUpdate = true;
        object.userData.radius = newRadius;
    } else {
        const attribute = object.geometry.getAttribute('position');
        const index = drag.descriptor.index;
        if (!attribute || index < 0 || index >= attribute.count) return;
        attribute.setXYZ(index, localPoint.x, localPoint.y, localPoint.z);
        attribute.needsUpdate = true;

        const points = object.userData.points;
        if (Array.isArray(points) && points[index]) {
            points[index].x = worldPoint.x;
            points[index].y = worldPoint.y;
            points[index].z = worldPoint.z;
            // Keep a closed polyline closed when its first node is moved.
            if (index === 0 && points.length > 2) {
                const last = points[points.length - 1];
                if (Math.hypot(last.x - drag.originalUserData.points[0].x,
                    last.y - drag.originalUserData.points[0].y) < 1e-7) {
                    last.x = worldPoint.x; last.y = worldPoint.y; last.z = worldPoint.z;
                    const lastIndex = attribute.count - 1;
                    const lastLocal = new THREE.Vector3().copy(localPoint);
                    attribute.setXYZ(lastIndex, lastLocal.x, lastLocal.y, lastLocal.z);
                }
            }
        }
        if (object.userData.type === 'rect') object.userData.type = 'polyline';
    }
    object.geometry.computeBoundingBox();
    object.geometry.computeBoundingSphere();
    updateSelectionGrips();
}


/**
 * SAFAR EDGE CAD
 * Command Context Provider
 *
 * Provides a controlled interface between
 * the CAD engine and independent commands.
 */


function createCADCommandContext() {

    return Object.freeze({

        // ---------------------------------
        // CAD STATE
        // ---------------------------------

        getState() {

            return Object.freeze({

                currentTool: currentTool,
                isDrawing: isDrawing,

                basePoint: basePoint ? basePoint.clone() : null,

                currentPoints: currentPoints.map(
                    point => point.clone()
                ),

                lineChainStart: lineChainStart
                    ? lineChainStart.clone()
                    : null,

                lineSegCount: lineSegCount,
                toolStep: toolStep,

                units: sysUnits,
                precision: sysPrecision,
                limits: { ...sysLimits },

                drawnObjects: [...drawnObjects],
                selectedObjects: [...selectedObjects]

            });

        },


        // ---------------------------------
        // CONTROLLED STATE UPDATE
        // ---------------------------------

        updateState(patch) {

            if (!patch || typeof patch !== 'object') return;

            if ('isDrawing' in patch) {
                isDrawing = Boolean(patch.isDrawing);
            }

            if ('basePoint' in patch) {
                basePoint = patch.basePoint
                    ? patch.basePoint.clone()
                    : null;
            }

            if ('currentPoints' in patch) {
                currentPoints = Array.isArray(patch.currentPoints)
                    ? patch.currentPoints.map(point => point.clone())
                    : [];
            }

            if ('lineChainStart' in patch) {
                lineChainStart = patch.lineChainStart
                    ? patch.lineChainStart.clone()
                    : null;
            }

            if ('lineSegCount' in patch) {
                lineSegCount = Math.max(
                    0,
                    Number(patch.lineSegCount) || 0
                );
            }

            if ('toolStep' in patch) {
                toolStep = Number(patch.toolStep) || 0;
            }

        },


        // ---------------------------------
        // THREE.JS ENGINE
        // ---------------------------------

        getScene() {
            return scene;
        },

        getCamera() {
            return camera;
        },

        getRenderer() {
            return renderer;
        },

        // ---------------------------------
        // LOCAL PROJECT FILE SUPPORT
        // ---------------------------------

        // Reset history when opening or creating a project.
        resetHistory() {
            undoStack.length = 0;
            redoStack.length = 0;
        },

        // Restore drawing measurement settings.
        setDrawingSettings(units, precision) {
            if (typeof units === 'string' && units) {
                sysUnits = units;
            }

            if (precision !== undefined && Number.isFinite(Number(precision))) {
                sysPrecision = Number(precision);
            }
        },

        // Drawing limits support
        getDrawingLimits() {
            return { ...sysLimits };
        },

        setDrawingLimits(limits) {
            if (!limits || typeof limits !== 'object') {
                throw new Error('Invalid drawing limits.');
            }

            const minX = Number(limits.minX);
            const minY = Number(limits.minY);
            const maxX = Number(limits.maxX);
            const maxY = Number(limits.maxY);

            if (![minX, minY, maxX, maxY].every(Number.isFinite)) {
                throw new Error('Drawing limits must contain valid coordinates.');
            }

            if (maxX <= minX || maxY <= minY) {
                throw new Error('Upper-right corner must be greater than lower-left corner.');
            }

            sysLimits = {
                active: Boolean(limits.active),
                minX,
                minY,
                maxX,
                maxY
            };

            if (window.SafarEdgeProjectFiles) {
                window.SafarEdgeProjectFiles.markDirty();
            }

            return { ...sysLimits };
        },

        isPointWithinLimits(point) {
            if (!sysLimits.active) return true;

            return (
                point.x >= sysLimits.minX &&
                point.x <= sysLimits.maxX &&
                point.y >= sysLimits.minY &&
                point.y <= sysLimits.maxY
            );
        },

        // ---------------------------------
        // TOOL OPERATIONS
        // ---------------------------------

        setTool(toolName, options) {
            return setTool(toolName, options);
        },

        finishCurrentTool() {
            return finishTool();
        },

        // ---------------------------------
        // ENTITY OPERATIONS
        // ---------------------------------
        addEntity(object, record) {
            const capture = window.__SAFAR_CUTOUT_PROFILE_CAPTURE;

            // CUTOUT captures the profile instead of adding it permanently
            // to the drawing.
            if (capture && typeof capture.onProfile === 'function') {
                const onProfile = capture.onProfile;

                // Defer CUTOUT processing until the native drawing command
                // has completed its own reset and cleanup operations.
                Promise.resolve().then(() => {
                    try {
                        onProfile(object);
                    } catch (error) {
                        console.error(
                            'SAFAR EDGE CUTOUT profile capture failed:',
                            error
                        );
                    }
                });

                return object;
            }

            // Apply current drawing defaults only to newly created entities.
            // Loaded project entities (record === false) must retain their
            // saved colour, lineweight, linetype and other property overrides.
            const objectProperties = window.SafarEdgeObjectProperties;

            if (
                record !== false &&
                objectProperties &&
                typeof objectProperties.applyDefaultsToNewObject === 'function'
            ) {
                objectProperties.applyDefaultsToNewObject(object);
            }

            const result = addEntity(object, record);

            if (window.SafarEdgeProjectFiles) {
                window.SafarEdgeProjectFiles.markDirty();
            }

            return result;
        },

        addEntities(objects, record) {
            const result = addEntities(objects, record);
            return result;
        },

        removeEntity(object) {
            const result = removeEntity(object);
            // removeEntity() already updates the OSNAP cache incrementally. Do not invalidate it here.
            if (window.SafarEdgeProjectFiles) {
                window.SafarEdgeProjectFiles.markDirty();
            }
            return result;
        },

        removeEntities(objects) {
            const result = removeEntities(objects);
            // removeEntities() already updates the OSNAP cache incrementally. Do not invalidate it here.
            if (window.SafarEdgeProjectFiles) {
                window.SafarEdgeProjectFiles.markDirty();
            }
            return result;
        },


        // ---------------------------------
        // PREVIEW OPERATIONS
        // ---------------------------------

        setPreview(object) {

            clearActiveBuffer();

            activeBufferObj = object;

            if (scene && object) {
                scene.add(object);
            }

            return object;

        },

        clearPreview() {
            return clearActiveBuffer();
        },


        // ---------------------------------
        // HISTORY
        // ---------------------------------

        undo() {
            return undo();
        },

        redo() {
            return redo();
        },


        // ---------------------------------
        // VIEW
        // ---------------------------------

        zoomExtents() {
            return zoomExtents();
        },


        // ---------------------------------
        // SELECTION
        // ---------------------------------

        deleteSelectedObjects() {
            return deleteSelectedObjects();
        },


        // ---------------------------------
        // USER INTERFACE
        // ---------------------------------

        setPrompt(message) {
            return setCommandPrompt(message);
        },

        writeHistory(message) {
            return logHistory(message);
        },

        notify(message) {
            return notify(message);
        },

        formatValue(value) {
            return formatVal(value);
        },


        // ---------------------------------
        // MODIFY COMMAND SUPPORT
        // ---------------------------------

        getObjects() { return [...drawnObjects]; },
        getSelectedObjects() { return [...selectedObjects]; },
        // Return all top-level CAD entities hit by the current pointer, in
        // nearest-first order. Nested meshes are resolved to their owning entity.
        // This is useful for commands such as EXPLODE where the nearest raw hit
        // may be an unsupported overlay/entity while a supported entity is also
        // under the pick aperture.
        getObjectsAtPointer() {
            if (!raycaster || !camera || !mouse) return [];
            const pickable = drawnObjects.filter(o => !(o.userData && o.userData.layerLocked));
            const hits = window.CADPicking && typeof window.CADPicking.getIntersections === 'function'
                ? window.CADPicking.getIntersections(pickable)
                : (raycaster.setFromCamera(mouse, camera), raycaster.intersectObjects(pickable, true));
            const objects = [];
            hits.forEach(hit => {
                let object = hit.object;
                while (object && !drawnObjects.includes(object)) object = object.parent;
                if (object && !objects.includes(object)) objects.push(object);
            });
            return objects;
        },
        // Backward-compatible single-object picker.
        getObjectAtPointer() {
            return this.getObjectsAtPointer()[0] || null;
        },
        // World-space tolerance corresponding to a small screen pick aperture.
        getPickTolerance(pixels = 14) {
            if (!camera || !renderer) return 1;
            const width = renderer.domElement.clientWidth || 1;
            const worldWidth = (camera.right - camera.left) / (camera.zoom || 1);
            return Math.max(1e-6, worldWidth / width * pixels);
        },
        getWorldBounds(object) { return getWorldBounds(object); },
        cloneObject(object) { return cloneCadObject(object); },
        translateObjects(objects, dx, dy, dz = 0) {
            const result = translateCadObjects(objects, dx, dy, dz);
            // A committed translation changes screen-space bounds. Invalidate
            // the hover/selection broad-phase index so moved entities are
            // immediately pickable at their new positions.
            if (window.CADSelectionSpatialIndex &&
                typeof window.CADSelectionSpatialIndex.invalidate === 'function') {
                window.CADSelectionSpatialIndex.invalidate('objects-translated');
            }
            return result;
        },
        applyMatrix(objects, matrix) {
            (objects || []).forEach(object => {
                const applyChild = child => {
                    // Sprite geometry is a camera-facing quad. Transform the
                    // Sprite object position, never the quad's vertex buffer.
                    if (child !== object && child.geometry && !child.isSprite) {
                        child.geometry.applyMatrix4(matrix);
                        child.geometry.computeBoundingSphere();
                    }
                    if (child !== object && child.isSprite) child.position.applyMatrix4(matrix);
                };
                if (object.geometry && !object.isSprite) {
                    object.geometry.applyMatrix4(matrix);
                    object.geometry.computeBoundingSphere();
                }
                if (object.isSprite) object.position.applyMatrix4(matrix);
                if (object.traverse) object.traverse(applyChild);
                const data = object.userData || {};
                const transformPoint = point => {
                    const v = new THREE.Vector3(point.x, point.y, point.z || 0).applyMatrix4(matrix);
                    point.x = v.x; point.y = v.y; if ('z' in point) point.z = v.z;
                };
                const transformArray = arr => {
                    if (!Array.isArray(arr) || arr.length < 2) return;
                    const v = new THREE.Vector3(arr[0], arr[1], arr[2] || 0).applyMatrix4(matrix);
                    arr[0] = v.x; arr[1] = v.y; if (arr.length > 2) arr[2] = v.z;
                };
                if (data.center) transformPoint(data.center);
                if (Array.isArray(data.points)) data.points.forEach(transformPoint);

                // Keep analytic circle/arc metadata aligned with the actual
                // transformed vertices. Geometry is transformed above; the
                // centre and plane basis must receive the same matrix.
                const transformDirection = axis => {
                    if (!axis) return null;
                    const origin = new THREE.Vector3(0, 0, 0).applyMatrix4(matrix);
                    const endpoint = new THREE.Vector3(
                        Number(axis.x), Number(axis.y), Number(axis.z || 0)
                    ).applyMatrix4(matrix);
                    const direction = endpoint.sub(origin);
                    const scale = direction.length();
                    if (scale > 1e-12) direction.normalize();
                    axis.x = direction.x;
                    axis.y = direction.y;
                    axis.z = direction.z;
                    return scale;
                };
                let circleScale = null;
                if (data.circleAxesU && data.circleAxesV) {
                    const su = transformDirection(data.circleAxesU);
                    const sv = transformDirection(data.circleAxesV);
                    if (su && sv) circleScale = (su + sv) / 2;
                }
                if (data.arcData) {
                    if (data.arcData.center) transformPoint(data.arcData.center);
                    const su = transformDirection(data.arcData.axesU);
                    const sv = transformDirection(data.arcData.axesV);
                    if (su && sv) data.arcData.radius *= (su + sv) / 2;
                }
                if (data.dimensionData) {
                    [
                        'p1',
                        'p2',
                        'location',
                        'vertex',
                        'ray1',
                        'ray2',
                        'arcPoint',
                        'center',
                        'point',
                        'textPosition'
                    ].forEach(k => transformArray(data.dimensionData[k]));
                    const sx = new THREE.Vector3(1, 0, 0).applyMatrix4(matrix).length();
                    const sy = new THREE.Vector3(0, 1, 0).applyMatrix4(matrix).length();
                    if (data.dimensionData.radius !== undefined) data.dimensionData.radius *= (sx + sy) / 2;
                }
                if ((data.type === 'circle' || data.type === 'dimension') && data.radius !== undefined) {
                    if (data.type === 'circle' && circleScale !== null) {
                        data.radius *= circleScale;
                    } else {
                        const sx = new THREE.Vector3(1, 0, 0).applyMatrix4(matrix).length();
                        const sy = new THREE.Vector3(0, 1, 0).applyMatrix4(matrix).length();
                        data.radius *= (sx + sy) / 2;
                    }
                }
            });
            // recordModify() updates the affected entities after the operation is committed.
        },
        captureObjects(objects) {
            const captureMaterialRotations = material => {
                const materials = Array.isArray(material) ? material : [material];
                return materials.filter(Boolean).map(item => ({
                    material: item,
                    rotation: Number.isFinite(item.rotation) ? item.rotation : null
                }));
            };
            return (objects || []).map(object => {
                const children = [];
                if (object.traverse) object.traverse(child => {
                    if (child === object) return;
                    children.push({
                        child,
                        parent: child.parent,
                        geometry: child.geometry ? child.geometry.clone() : null,
                        position: child.position.clone(),
                        quaternion: child.quaternion.clone(),
                        scale: child.scale.clone(),
                        materialRotations: captureMaterialRotations(child.material)
                    });
                });
                return {
                    object,
                    geometry: object.geometry ? object.geometry.clone() : null,
                    position: object.position.clone(),
                    quaternion: object.quaternion.clone(),
                    scale: object.scale.clone(),
                    materialRotations: captureMaterialRotations(object.material),
                    userData: JSON.parse(JSON.stringify(object.userData || {})),
                    children
                };
            });
        },
        
        restoreObjects(snapshots) {
            const restoreMaterialRotations = entries => (entries || []).forEach(entry => {
                if (entry.material && entry.rotation !== null &&
                    Number.isFinite(entry.rotation)) {
                    entry.material.rotation = entry.rotation;
                }
            });

            (snapshots || []).forEach(snapshot => {
                const object = snapshot.object;
                if (!object) return;

                // Identify the original direct children saved before the edit.
                const savedDirectChildren = new Set(
                    (snapshot.children || [])
                        .filter(item => item.parent === object)
                        .map(item => item.child)
                );

                // Remove newly generated children that did not exist
                // in the original snapshot.
                object.children.slice().forEach(child => {
                    if (!savedDirectChildren.has(child)) {
                        object.remove(child);
                    }
                });

                // Restore the root object.
                if (object.geometry) object.geometry.dispose();

                object.geometry = snapshot.geometry
                    ? snapshot.geometry.clone()
                    : object.geometry;

                object.position.copy(snapshot.position);
                object.quaternion.copy(snapshot.quaternion);
                object.scale.copy(snapshot.scale);

                restoreMaterialRotations(snapshot.materialRotations);

                object.userData = JSON.parse(
                    JSON.stringify(snapshot.userData || {})
                );

                // Restore every original child, including its original parent.
                (snapshot.children || []).forEach(childSnapshot => {
                    const child = childSnapshot.child;
                    if (!child) return;

                    if (child.geometry) child.geometry.dispose();

                    child.geometry = childSnapshot.geometry
                        ? childSnapshot.geometry.clone()
                        : child.geometry;

                    child.position.copy(childSnapshot.position);
                    child.quaternion.copy(childSnapshot.quaternion);
                    child.scale.copy(childSnapshot.scale);

                    restoreMaterialRotations(childSnapshot.materialRotations);

                    const originalParent = childSnapshot.parent || object;

                    if (child.parent !== originalParent) {
                        originalParent.add(child);
                    }
                });

                object.updateMatrixWorld(true);
            });

            // Refresh PDF GPU rendering after restoration.
            if (window.SafarEdgePdfGpuRenderer &&
                typeof window.SafarEdgePdfGpuRenderer.markDirty === 'function') {
                window.SafarEdgePdfGpuRenderer.markDirty(
                    (snapshots || []).map(snapshot => snapshot.object)
                );
            }

            const restoredObjects = (snapshots || []).map(
                snapshot => snapshot.object
            );

            if (window.CAD && window.CAD.Dimension &&
                typeof window.CAD.Dimension.applyLayerState === 'function') {
                restoredObjects.forEach(object =>
                    window.CAD.Dimension.applyLayerState(object)
                );
            }

            if (window.CADSnapping &&
                typeof window.CADSnapping.update === 'function') {
                window.CADSnapping.update(restoredObjects);
            } else {
                invalidateCadSnapGeometry('objects-restored');
            }

            restoredObjects.forEach(object => {
                object.updateMatrixWorld(true);
                if (object.parent) object.parent.updateMatrixWorld(true);
            });
        },

        // MOVE is a pure translation. Store its delta rather than cloning
        // every geometry/material snapshot; this keeps large multi-entity moves
        // lightweight while preserving one-step Undo/Redo.
        recordMove(objects, dx, dy, dz = 0) {
            const unique = Array.from(new Set((objects || []).filter(Boolean)));
            if (!unique.length) return false;
            undoStack.push({
                type: 'move',
                objs: unique,
                dx: Number(dx) || 0,
                dy: Number(dy) || 0,
                dz: Number(dz) || 0
            });
            redoStack = [];
            if (window.SafarEdgePdfGpuRenderer &&
                typeof window.SafarEdgePdfGpuRenderer.markDirty === 'function') {
                window.SafarEdgePdfGpuRenderer.markDirty(unique);
            }
            if (window.SafarEdgeProjectFiles) window.SafarEdgeProjectFiles.markDirty();
            if (window.SafarEdgeMeasurements) window.SafarEdgeMeasurements.scheduleSync();
            // MOVE/COPY workflows may translate objects outside the pointer
            // drag handler. Refresh the screen-space pick index after commit.
            if (window.CADSelectionSpatialIndex &&
                typeof window.CADSelectionSpatialIndex.invalidate === 'function') {
                window.CADSelectionSpatialIndex.invalidate('move-recorded');
            }
            return true;
        },
        recordModify(objects, before) {
            undoStack.push({ type: 'modify', before, after: this.captureObjects(objects) });
            redoStack = [];
            // SAFAR EDGE V8: refresh spatial GPU batches after committed edits.
            if (window.SafarEdgePdfGpuRenderer &&
                typeof window.SafarEdgePdfGpuRenderer.markDirty === 'function') {
                window.SafarEdgePdfGpuRenderer.markDirty(objects);
            }
            if (window.SafarEdgeProjectFiles) window.SafarEdgeProjectFiles.markDirty();
            if (window.SafarEdgeMeasurements) window.SafarEdgeMeasurements.scheduleSync();
            if (window.CADSnapping && typeof window.CADSnapping.update === 'function') {
                window.CADSnapping.update(objects || []);
            } else {
                invalidateCadSnapGeometry('objects-modified');
            }
        },
        recordReplace(beforeObjects, afterObjects) {
            undoStack.push({
                type: 'replace',
                beforeObjects: [...(beforeObjects || [])],
                afterObjects: [...(afterObjects || [])]
            });
            redoStack = [];
            if (window.SafarEdgeProjectFiles) window.SafarEdgeProjectFiles.markDirty();
            if (window.SafarEdgeMeasurements) window.SafarEdgeMeasurements.scheduleSync();
            invalidateCadSnapGeometry('entities-replaced');
        },
        recordTrimBatch(data) {
            const {
                beforeModified = [],
                afterModified = [],
                removedObjects = [],
                addedObjects = []
            } = data || {};

            if (
                !beforeModified.length &&
                !removedObjects.length
            ) return false;

            undoStack.push({
                type: 'trimBatch',
                beforeModified,
                afterModified,
                removedObjects,
                addedObjects
            });

            redoStack = [];

            if (window.SafarEdgeProjectFiles) {
                window.SafarEdgeProjectFiles.markDirty();
            }

            if (window.SafarEdgeMeasurements) {
                window.SafarEdgeMeasurements.scheduleSync();
            }

            invalidateCadSnapGeometry('trim-batch-recorded');

            return true;
        },
        setSelection(objects) {
            clearSelection();
            (objects || []).forEach(object => {
                if (drawnObjects.includes(object) && !selectedObjects.includes(object)) {
                    selectedObjects.push(object);
                    // Use the same recursive visual-state handling as ordinary
                    // canvas selection so Mesh solids and their edge children
                    // retain their original colours when deselected.
                    if (typeof setCadObjectSelectedState === 'function') {
                        setCadObjectSelectedState(object, true);
                    } else if (object.material && object.material.color) {
                        object.material.color.setHex(0x00ffff);
                    }
                }
            });
            updateSelectionGrips();
            if (window.SafarEdgeRefreshSidePanel) window.SafarEdgeRefreshSidePanel();
        },
        clearSelection() {
            const result = clearSelection();
            if (window.SafarEdgeRefreshSidePanel) window.SafarEdgeRefreshSidePanel();
            return result;
        },
        getThree() { return THREE; },
        getPendingCommand() { return pendingCommand; },
        setPendingCommand(value) { pendingCommand = value; },
        getToolName() { return currentTool; },
        setToolName(name, options) { return setTool(name, options); },
        getLastPoint() { return lastPoint ? lastPoint.clone() : null; }

    });

}

// Connect context provider with the registry
if (
    window.CAD &&
    typeof window.CAD.setContextProvider === 'function'
) {
    window.CAD.setContextProvider(createCADCommandContext);
}

// ==========================================
