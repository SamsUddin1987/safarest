// 4. MULTI-SELECTION & MOUSE INTERACTION
// ==========================================

// AutoCAD-style rollover highlighting. Hover is deliberately different from
// persistent selection: orange = rollover, cyan = selected. Store each
// material's original colour so grouped entities and material arrays restore
// correctly after the pointer leaves.
const cadOriginalMaterialColors = new WeakMap();
const cadPersistentBoundaryHighlights = new WeakSet();

function forEachCadMaterial(object, callback) {
    if (!object || typeof callback !== 'function') return;
    const visit = node => {
        const materials = Array.isArray(node.material)
            ? node.material
            : (node.material ? [node.material] : []);
        materials.forEach(material => {
            if (material && material.color &&
                typeof material.color.setHex === 'function') {
                callback(material);
            }
        });
    };
    if (typeof object.traverse === 'function') object.traverse(visit);
    else visit(object);
}

// Always choose a selection colour that contrasts with the object's
// original colour. Cyan remains the preferred colour; alternatives are
// used automatically when cyan is too similar to the original.
function getCadSelectionHighlightHex(material) {
    const primary = 0x00ffff;

    // Safely handle objects without a valid material colour.
    if (!material) return primary;

    const baseColor = cadOriginalMaterialColors.get(material);

    const sourceColor = baseColor || material.color;

    if (!sourceColor || typeof sourceColor.getHex !== 'function') {
        return primary;
    }

    const originalHex = sourceColor.getHex();

    const rgb = hex => [
        (hex >> 16) & 255,
        (hex >> 8) & 255,
        hex & 255
    ];

    const distance = (a, b) => {
        const A = rgb(a);
        const B = rgb(b);

        return Math.sqrt(
            (A[0] - B[0]) ** 2 +
            (A[1] - B[1]) ** 2 +
            (A[2] - B[2]) ** 2
        );
    };

    // Keep cyan unless it is too close to the original object colour.
    if (distance(originalHex, primary) >= 110) {
        return primary;
    }

    const fallbackColors = [
        0xffff00,
        0xff00ff,
        0x00ff00,
        0xffffff,
        0xff3333,
        0x3366ff,
        0xff8800
    ];

    let bestColor = fallbackColors[0];
    let bestDistance = -1;

    fallbackColors.forEach(color => {
        const contrast = distance(originalHex, color);

        if (contrast > bestDistance) {
            bestDistance = contrast;
            bestColor = color;
        }
    });

    return bestColor;
}

function setCadWideLineSelectionState(object, selected) {
    if (!object) return;

    const isBoundary = selected === 'boundary';
    const isHighlighted = selected === true || isBoundary;

    const selectionHex = isBoundary
        ? 0xff00ff
        : (isHighlighted
            ? getCadSelectionHighlightHex({
                color: cadOriginalMaterialColors.get(object.material)
                    || object.material?.color
            })
            : null);

    object.traverse(node => {
        if (!node.isLine || !node.userData) return;

        const hasWideLineVisual = (node.children || []).some(
            child => child.userData &&
                child.userData.safarWideLineVisual === true
        );

        if (!hasWideLineVisual) return;

        if (isHighlighted) {
            node.userData.__cadSelectionHighlightHex = selectionHex;
        } else {
            delete node.userData.__cadSelectionHighlightHex;
        }
    });
}

function applyCadObjectVisualState(object, state) {
    if (!object) return;
        setCadWideLineSelectionState(
        object,
        state === 'boundary' ? 'boundary' : state === 'selected'
    );
    if (state === 'boundary') cadPersistentBoundaryHighlights.add(object);
    forEachCadMaterial(object, material => {
        if (!cadOriginalMaterialColors.has(material)) {
            cadOriginalMaterialColors.set(material, material.color.clone());
        }
        if (state === 'selected') {
            material.color.setHex(getCadSelectionHighlightHex(material));
        } else if (state === 'hover') {
            material.color.setHex(0xffa500); // rollover: amber/orange
        } else if (state === 'boundary') {
            material.color.setHex(0xff00ff); // persistent EXTEND boundary: magenta
        } else {
            material.color.copy(cadOriginalMaterialColors.get(material));
        }
    });
}

// Public visual-state bridge for command modules that need a persistent
// temporary highlight (for example, EXTEND's accepted boundary set).
window.CADVisualState = window.CADVisualState || {};
window.CADVisualState.apply = function (object, state) {
    applyCadObjectVisualState(object, state);
};
// Property edits (colour, layer colour, etc.) change the material's real/base
// colour. Refresh the cached base before the selected cyan/orange overlay is
// reapplied, otherwise deselection restores the stale pre-edit colour.
window.CADVisualState.syncBase = function (object) {
    if (!object) return false;
    let updated = 0;
    forEachCadMaterial(object, material => {
        cadOriginalMaterialColors.set(material, material.color.clone());
        updated++;
    });
    return updated > 0;
};
window.CADVisualState.clearBoundary = function (object) {
    if (!object) return;
    cadPersistentBoundaryHighlights.delete(object);
    applyCadObjectVisualState(object, 'normal');
};

function resolveTopLevelCadEntity(object) {
    while (object && !drawnObjects.includes(object)) {
        object = object.parent;
    }
    return object || null;
}

// CAD pick aperture: a hit anywhere inside the visible 12px pickbox counts,
// not only a hit at the exact centre of the cursor. The centre ray is tested
// first, followed by the eight points around the pickbox perimeter. A small
// screen-space line threshold also makes thin CAD lines easier to select.
function getCadIntersectionsAtPointer(objects = null) {
    if (!raycaster || !camera || !mouse || !renderer) return [];

    const canvas = renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const candidates = objects || drawnObjects.filter(object =>
        !(object.userData && object.userData.layerLocked)
    );

    const worldPerPixel = Math.max(
        1e-7,
        ((camera.right - camera.left) / (camera.zoom || 1)) / width
    );
    // Three.js line/point thresholds are world units; convert a small
    // tolerance from screen pixels so selection remains consistent at zoom.
    raycaster.params = raycaster.params || {};
    raycaster.params.Line = raycaster.params.Line || {};
    raycaster.params.Points = raycaster.params.Points || {};
    raycaster.params.Line.threshold = worldPerPixel * 1.25;
    raycaster.params.Points.threshold = worldPerPixel * 3;

    const aperture = 6; // half of the 12px CAD pickbox
    const offsets = [
        [0, 0],
        [-aperture, -aperture], [0, -aperture], [aperture, -aperture],
        [-aperture, 0],                         [aperture, 0],
        [-aperture, aperture],  [0, aperture],  [aperture, aperture]
    ];
    const baseMouseX = mouse.x;
    const baseMouseY = mouse.y;

    // First honour an exact centre hit. This keeps ordinary picking fast and
    // gives the centre of the pickbox priority when objects overlap.
    raycaster.setFromCamera(new THREE.Vector2(baseMouseX, baseMouseY), camera);
    const centreHits = raycaster.intersectObjects(candidates, true);
    if (centreHits.length) return centreHits;

    // If the centre misses, accept an object touched by any edge/corner of the
    // pickbox. This is the forgiving CAD selection aperture users expect.
    const hits = [];
    offsets.slice(1).forEach(([dx, dy], sampleIndex) => {
        const samplePointer = new THREE.Vector2(
            baseMouseX + (dx * 2 / width),
            baseMouseY - (dy * 2 / height)
        );
        raycaster.setFromCamera(samplePointer, camera);
        raycaster.intersectObjects(candidates, true).forEach(hit => {
            hits.push({ ...hit, _cadPickSample: sampleIndex + 1 });
        });
    });

    // Prefer the nearest depth; when distances are effectively equal, prefer
    // the closest pickbox sample.
    hits.sort((a, b) => {
        const delta = a.distance - b.distance;
        return Math.abs(delta) > 1e-5 ? delta : a._cadPickSample - b._cadPickSample;
    });
    return hits;
}

window.CADPicking = window.CADPicking || {};
window.CADPicking.getIntersections = getCadIntersectionsAtPointer;

let lastCadRolloverCheck = 0;
function updateCadRolloverHighlight() {
    // PAN and active drags should not produce object rollover. All other
    // commands (including EXTEND/TRIM/MOVE/COPY and drawing tools) do.
    if (currentTool === 'pan' || isPanning || selectionGripDrag || objectDrag) {
        clearHover();
        return;
    }

    // Rollover is a visual aid, not a selection operation. Throttle it and
    // use the existing cached screen-space selection index to narrow the
    // raycast candidates around the cursor. On dense PDF imports this avoids
    // raycasting tens of thousands of off-screen entities on every hover.
    const now = performance.now();
    if (now - lastCadRolloverCheck < 40) return;
    lastCadRolloverCheck = now;
    const canvasRect = renderer.domElement.getBoundingClientRect();
    const px = ((mouse.x + 1) * 0.5) * canvasRect.width;
    const py = ((1 - mouse.y) * 0.5) * canvasRect.height;
    let pickable = drawnObjects;
    if (typeof cadGetSelectionSpatialCandidates === 'function') {
        const nearby = cadGetSelectionSpatialCandidates({
            minX: px - 8, maxX: px + 8, minY: py - 8, maxY: py + 8
        }, canvasRect);
        if (nearby && Array.isArray(nearby.candidates)) pickable = nearby.candidates;
    }
    raycaster.setFromCamera(mouse, camera);
    const hits = raycaster.intersectObjects(pickable, true);
    let nextHover = null;

    for (const hit of hits) {
        const candidate = resolveTopLevelCadEntity(hit.object);
        if (candidate && !(candidate.userData && candidate.userData.layerLocked)) {
            nextHover = candidate;
            break;
        }
    }

    if (nextHover === hoverObject) return;
    clearHover();
    hoverObject = nextHover;

    if (hoverObject && !selectedObjects.includes(hoverObject) &&
        !cadPersistentBoundaryHighlights.has(hoverObject)) {
        applyCadObjectVisualState(hoverObject, 'hover');
    }
}

function onMouseMove(event) {
    const rect = renderer.domElement.getBoundingClientRect();

    mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    const pt = getDrawPoint();

    // Update coordinate display
    const coordEl = document.getElementById('cad-coords');
    if (coordEl) {
        coordEl.innerText =
            `X: ${formatVal(pt.x)} | Y: ${formatVal(pt.y)}`;
    }

    // Dynamic input position
    if (dynamicInputHUD) {
        dynamicInputHUD.style.left =
            `${event.clientX - rect.left + 18}px`;
        dynamicInputHUD.style.top =
            `${event.clientY - rect.top + 18}px`;
    }

    // MIDDLE MOUSE PAN
    if (isPanning) {
        const worldPerPixel =
            (camera.right - camera.left) /
            camera.zoom / rect.width;

        camera.position.x -=
            (event.clientX - panLastX) * worldPerPixel;

        camera.position.y +=
            (event.clientY - panLastY) * worldPerPixel;

        panLastX = event.clientX;
        panLastY = event.clientY;

        camera.updateProjectionMatrix();
        camera.updateMatrixWorld(true);

        const panPt = getDrawPoint();

        const activeTool = CAD.getTool(currentTool);
        if (activeTool && typeof activeTool.onPreview === 'function') activeTool.onPreview(panPt, CAD.createContext());
        else if (isDrawing && basePoint) updateActiveBufferPreview(panPt);

        return;
    }

    // AUTOCAD-STYLE GRIP DRAGGING. Grip edits take priority over ordinary
    // selection dragging and update the selected vertex/centre in real time.
    if (selectionGripDrag) {
        const drag = selectionGripDrag;
        const gripPoint = getGripPointOnCameraPlane(event, drag.gripWorldPoint || drag.startPoint);
        if (drag.pointerOffset) gripPoint.add(drag.pointerOffset);

        const isSolidGrip = String((drag.object.userData || {}).type || '').toLowerCase() === 'solid';
        const isDimensionExtensionGrip =
            drag.descriptor.kind === 'dimension-extension-stretch';
        // Keep existing 2D OSNAP behaviour. 3D solid grips use a camera-plane
        // drag and must not be flattened onto the XY drawing plane.
        if (!isSolidGrip && !isDimensionExtensionGrip && osnapOn && typeof computeOsnap === 'function' && typeof getSnapData === 'function') {
            const snapItems = drawnObjects
                .filter(object => object !== drag.object)
                .map(getSnapData);
            const snap = computeOsnap(
                snapItems,
                gripPoint,
                drag.startPoint,
                OSNAP_APERTURE_PX * worldPerPixel(),
                osnapModes
            );
            if (snap) {
                gripPoint.set(snap.x, snap.y, 0);
                currentSnap = snap;
                showSnapMarker(snap);
                if (otrackOn) updateOtrackAcquisition(snap, snapItems);
                hideOtrackGuide();
            } else {
                currentSnap = null;
                hideSnapMarker();
                cancelOtrackAcquisition();
            }
        }

        // Object tracking is the next priority after an exact OSNAP solution.
        // It is available while dragging a selected vertex/centre grip.
        let gripOtrackActive = false;
        if (!isDimensionExtensionGrip && !currentSnap && otrackOn) {
            const tracked = computeOtrackPoint(gripPoint);
            if (tracked) {
                gripPoint.set(tracked.x, tracked.y, 0);
                showOtrackGuide(
                    tracked.anchor,
                    gripPoint,
                    tracked.axis,
                    tracked.direction,
                    tracked
                );
                gripOtrackActive = true;
            } else {
                hideOtrackGuide();
            }
        }

        if (!isSolidGrip && !isDimensionExtensionGrip && gridSnapOn && !gripOtrackActive && !currentSnap) {
            gripPoint.x = Math.round(gripPoint.x / GRID_SPACING) * GRID_SPACING;
            gripPoint.y = Math.round(gripPoint.y / GRID_SPACING) * GRID_SPACING;
        }

        const gripReferencePoint = drag.descriptor.kind === 'solid-vertex'
            ? drag.gripWorldPoint
            : drag.startPoint;
        if (gripPoint.distanceTo(gripReferencePoint) > 1e-7) {
            drag.moved = true;
            renderer.domElement.style.cursor = 'grabbing';
            applySelectionGripPoint(drag, gripPoint);
        }
        return;
    }

    // EXTEND / SELECT BOX DRAG — process before object-drag handling.
    if (boxSel.down && updateBoxSelect(event)) {
        return;
    }

    // DIRECT OBJECT DRAGGING
    if (objectDrag) {

        const screenDistance = Math.hypot(
            event.clientX - objectDrag.startClientX,
            event.clientY - objectDrag.startClientY
        );

        // Ignore small accidental mouse movements
        if (!objectDrag.moved) {
            if (screenDistance < OBJECT_DRAG_THRESHOLD) {
                return;
            }

            objectDrag.moved = true;
            renderer.domElement.style.cursor = 'grabbing';
        }

        // Calculate movement in drawing coordinates

        // Calculate movement in drawing coordinates
        const dx = pt.x - objectDrag.lastPoint.x;
        const dy = pt.y - objectDrag.lastPoint.y;
        const dz = (pt.z || 0) - (objectDrag.lastPoint.z || 0);

        if (dx !== 0 || dy !== 0 || dz !== 0) {
            translateCadObjects(
                objectDrag.objects,
                dx,
                dy,
                dz
            );

            objectDrag.dx = (objectDrag.dx || 0) + dx;
            objectDrag.dy = (objectDrag.dy || 0) + dy;
            objectDrag.dz = (objectDrag.dz || 0) + dz;
        }

        // Update the previous cursor position after every movement.
        objectDrag.lastPoint.copy(pt);

        return;

    }

    // WINDOW / CROSSING SELECTION
    if (!boxSel.down && updateBoxSelect(event)) {
        return;
    }

    // AutoCAD-style rollover highlight is available during idle selection
    // and while commands request an entity pick. It resolves child meshes to
    // their owning CAD entity and uses a distinct colour from selection.
    updateCadRolloverHighlight();

    const activeTool = CAD.getTool(currentTool);
    if (activeTool && typeof activeTool.onPreview === 'function') {
        try {
            activeTool.onPreview(pt, CAD.createContext());
        } catch (error) {
            console.error(`[SAFAR EDGE CAD] ${currentTool} live preview failed:`, error);
            setCommandPrompt(`${String(currentTool).toUpperCase()} preview error: ${error.message}`);
        }
        return;
    }

    // NORMAL DRAWING PREVIEW
    if (isDrawing && basePoint) {
        updateActiveBufferPreview(pt);
    }
}

function clearHover() {
    if (!hoverObject) return;
    const previous = hoverObject;
    hoverObject = null;
    applyCadObjectVisualState(
        previous,
        cadPersistentBoundaryHighlights.has(previous)
            ? 'boundary'
            : (selectedObjects.includes(previous) ? 'selected' : 'normal')
    );
}

// Keep selection highlighting consistent for simple clicks, window/crossing
// selection, and grouped entities containing child meshes.
function setCadObjectSelectedState(obj, selected) {
    setCadWideLineSelectionState(obj, selected);
    if (!obj) return;
    applyCadObjectVisualState(
        obj,
        cadPersistentBoundaryHighlights.has(obj)
            ? 'boundary'
            : (selected ? 'selected' : (hoverObject === obj ? 'hover' : 'normal'))
    );
}

// Apply a selection-state change to many entities while visiting each unique
// material only once. Imported PDF drawings often reuse materials across many
// objects; the previous per-object path repeatedly wrote the same material.
// This keeps the same colour states while reducing redundant material writes.
function applyCadObjectsSelectedState(objects, selected) {
    const startedAt = performance.now();
    const materialStates = new Map();
    const priority = { normal: 0, hover: 1, selected: 2, boundary: 3 };
    const addMaterial = (material, state) => {
        if (!material || !material.color || typeof material.color.setHex !== 'function') return;
        const previous = materialStates.get(material);
        if (!previous || priority[state] > priority[previous]) materialStates.set(material, state);
    };

    for (let i = 0; i < objects.length; i++) {
        const object = objects[i];
        if (!object) continue;
        setCadWideLineSelectionState(object, selected);
        const state = cadPersistentBoundaryHighlights.has(object)
            ? 'boundary'
            : (selected ? 'selected' : (hoverObject === object ? 'hover' : 'normal'));
        const visit = node => {
            const materials = Array.isArray(node.material)
                ? node.material
                : (node.material ? [node.material] : []);
            for (let j = 0; j < materials.length; j++) addMaterial(materials[j], state);
        };
        if (typeof object.traverse === 'function') object.traverse(visit);
        else visit(object);
    }

    materialStates.forEach((state, material) => {
        if (!cadOriginalMaterialColors.has(material)) {
            cadOriginalMaterialColors.set(material, material.color.clone());
        }
        if (state === 'selected') {
            material.color.setHex(getCadSelectionHighlightHex(material));
        }
        else if (state === 'hover') material.color.setHex(0xffa500);
        else if (state === 'boundary') material.color.setHex(0xff00ff);
        else material.color.copy(cadOriginalMaterialColors.get(material));
    });

    // PDF line entities are rendered by the merged GPU-cell renderer, not by
    // their original Three.js materials. Material highlighting alone therefore
    // cannot recolour those lines. Update their renderer selection state as one
    // batch so the GPU renderer rebuilds the affected cells with selection colour.

    const pdfRenderer = window.SafarEdgePdfGpuRenderer;

    if (pdfRenderer && typeof pdfRenderer.setEntitiesSelected === 'function') {
        pdfRenderer.setEntitiesSelected(objects, !!selected);
    } else if (pdfRenderer && typeof pdfRenderer.setEntitySelected === 'function') {
        for (let i = 0; i < objects.length; i++) {
            if (objects[i]) {
                pdfRenderer.setEntitySelected(objects[i], !!selected);
            }
        }
    }

    // PDF GPU entities use their original Three.js objects while selected.
    // Apply the selection colour AFTER switching them out of the GPU batch.
    for (let i = 0; i < objects.length; i++) {
        const object = objects[i];

        if (!object || !object.userData ||
            object.userData.pdfGpuBatch !== true) continue;

        forEachCadMaterial(object, material => {
            if (selected) {
                material.color.setHex(0xffff00); // bright yellow selection
            } else if (cadOriginalMaterialColors.has(material)) {
                material.color.copy(cadOriginalMaterialColors.get(material));
            }
        });
    }

    return {
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
        objectCount: objects.length,
        uniqueMaterialCount: materialStates.size
    };
}

function clearSelection() {
    if (selectedObjects.length) applyCadObjectsSelectedState(selectedObjects, false);
    selectedObjects = [];
    if (typeof updateSelectionGrips === 'function') updateSelectionGrips();
    if (window.SafarEdgeRefreshSidePanel) window.SafarEdgeRefreshSidePanel();
}

function removeSelectedObject(obj) {
    if (!obj || !selectedObjects.includes(obj)) return false;
    selectedObjects = selectedObjects.filter(item => item !== obj);
    setCadObjectSelectedState(obj, false);
    if (window.SafarEdgeRefreshSidePanel) window.SafarEdgeRefreshSidePanel();
    return true;
}

function addSelectedObject(obj) {
    if (!obj || selectedObjects.includes(obj)) return false;
    selectedObjects.push(obj);
    setCadObjectSelectedState(obj, true);

    // Grip visibility is derived from the live selection count. A group
    // selection hides grips; returning to one selected entity in SELECT mode
    // may show that entity's grips again.
    if (window.SafarEdgeRefreshSidePanel) window.SafarEdgeRefreshSidePanel();
    return true;
}

// Public selection bridge for CAD modify commands.
window.CADSelection = window.CADSelection || {};

window.CADSelection.getObjects = function () {
    return selectedObjects.slice();
};

window.CADSelection.remove = function (object) {
    return removeSelectedObject(object);
};

window.CADSelection.clear = function () {
    clearSelection();
};

function onCanvasClick(event) {
    if (window.SafarEdge3D && window.SafarEdge3D.isNavigationGestureActive && window.SafarEdge3D.isNavigationGestureActive()) return;

    // Ignore the click following a completed box selection or drag
    if (suppressNextClick) {
        suppressNextClick = false;
        return;
    }

    // Hide cursor input when the user clicks the drawing area
    hideDynamicInput();

    // Refresh mouse coordinates from the actual click location
    const rect = renderer.domElement.getBoundingClientRect();
    
    mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    // When a drawing command starts on a visible solid face, lock a temporary
    // drafting plane to that exact frontmost face. Subsequent points stay on this
    // plane even when the cursor moves beyond the face boundary.
    const surfaceDrawingTools = new Set(['line', 'polyline', 'rect', 'rectangle', 'circle', 'arc']);
    if (surfaceDrawingTools.has(currentTool) && !isDrawing && window.SafarEdge3D &&
        typeof window.SafarEdge3D.setDrawingSurfaceFrame === 'function') {
        raycaster.setFromCamera(mouse, camera);
        const faceHits = raycaster.intersectObjects(drawnObjects.filter(object =>
            object && object.visible && object.geometry && object.geometry.isBufferGeometry &&
            (String(object.userData?.type || '').toLowerCase() === 'solid' ||
             String(object.userData?.type || '').toLowerCase() === 'extrusion' ||
             object.userData?.representation === 'mesh')
        ), true);
        const faceHit = faceHits.find(hit => hit.face && hit.face.normal);
        if (faceHit) {
            const normalMatrix = new THREE.Matrix3().getNormalMatrix(faceHit.object.matrixWorld);
            const normal = faceHit.face.normal.clone().applyMatrix3(normalMatrix).normalize();
            let u = new THREE.Vector3(1, 0, 0);
            u.addScaledVector(normal, -u.dot(normal));
            if (u.lengthSq() < 1e-8) {
                u.set(0, 1, 0).addScaledVector(normal, -normal.y);
            }
            u.normalize();
            window.SafarEdge3D.setDrawingSurfaceFrame({
                origin: faceHit.point.clone(), normal, u
            });
        }
    }

    // Obtain raw cursor position
    const rawPt = getCursorWorldCoordinates().clone();

    // Obtain final drawing coordinate, including OSNAP.
    let pt = getDrawPoint();

    // MOVE/COPY base-point markers are pickable command points. Resolve a
    // direct marker hit before normal OSNAP so the exact analytic arc centre
    // (or endpoint) is passed to the command instead of the nearby cursor
    // projection on the sampled polyline.
    if ((currentTool === 'move' || currentTool === 'copy') &&
        Array.isArray(selectionGripMeshes) && selectionGripMeshes.length) {
        raycaster.setFromCamera(mouse, camera);
        const basePointHits = raycaster.intersectObjects(selectionGripMeshes, true);
        for (const hit of basePointHits) {
            let grip = hit.object;
            while (grip && !(grip.userData && grip.userData.isCadSelectionGrip)) {
                grip = grip.parent;
            }
            const descriptor = grip?.userData?.cadGrip;
            if (descriptor && descriptor.kind === 'move-copy-base-point' &&
                descriptor.point && descriptor.object) {
                pt = descriptor.point.clone();
                break;
            }
        }
    }

    if (window.CAD_DEBUG_SNAP) {

        console.log('CAD SNAP CLICK:', {

            tool: currentTool,

            rawPoint: {
                x: rawPt.x,
                y: rawPt.y
            },

            selectedSnap: currentSnap,

            finalPoint: {
                x: pt.x,
                y: pt.y
            }

        });

    }

    // CUTOUT face-pick mode: use a real mesh raycast to obtain the exact
    // clicked point and face normal before standard selection logic runs.
    const pendingCutout = window.CAD && typeof window.CAD.createContext === 'function'
        ? window.CAD.createContext().getPendingCommand()
        : null;
    if (pendingCutout && typeof pendingCutout.onPick === 'function') {
        raycaster.setFromCamera(mouse, camera);
        const hits = raycaster.intersectObjects(drawnObjects, true);
        const hit = hits.find(item => resolveTopLevelCadEntity(item.object));
        if (!hit) {
            setCommandPrompt('CUTOUT — Click directly on the selected solid face.');
            return;
        }
        const hitEntity = resolveTopLevelCadEntity(hit.object);
        if (pendingCutout.targetObject && hitEntity !== pendingCutout.targetObject) {
            setCommandPrompt('CUTOUT — Click the selected target solid, not another object.');
            return;
        }
        if (!hit.face || !hit.face.normal) {
            setCommandPrompt('CUTOUT — Could not read the picked face normal. Try another point.');
            return;
        }
        const normalMatrix = new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld);
        const worldNormal = hit.face.normal.clone().applyMatrix3(normalMatrix).normalize();
        // Preserve an active OSNAP point, projected onto the exact picked face plane.
        let cutoutPoint = hit.point.clone();
        if (currentSnap && pt && pt.isVector3) {
            const delta = pt.clone().sub(hit.point);
            const projected = pt.clone().addScaledVector(worldNormal, -delta.dot(worldNormal));
            if (projected.distanceTo(hit.point) <= Math.max(25, hit.point.distanceTo(projected) * 1.5)) cutoutPoint.copy(projected);
        }
        Promise.resolve(pendingCutout.onPick({
            object: hitEntity, point: cutoutPoint, normal: worldNormal,
            faceIndex: hit.faceIndex, snap: currentSnap || null
        })).catch(error => {
            console.error('SAFAR EDGE CUTOUT face-pick failed:', error);
            setCommandPrompt('CUTOUT — ' + (error && error.message ? error.message : error));
        });
        return;
    }

    // CAD selection semantics:
    // - Plain click on an unselected entity ADDS it to the current selection.
    // - Plain click on an already-selected entity leaves the group unchanged.
    // - Shift+click removes only an entity that is already in the selection.
    // - Window/crossing selection adds by default; Shift+window removes hits.
    // - Plain click on empty canvas clears the current selection.
    if (currentTool === 'select') {
        const intersects = getCadIntersectionsAtPointer();

        if (intersects.length > 0) {
            let clickedObj = intersects[0].object;
            while (clickedObj && !drawnObjects.includes(clickedObj)) {
                clickedObj = clickedObj.parent;
            }
            if (!clickedObj) return;

            let selectionChanged = false;
            if (event.shiftKey) {
                // Shift is intentionally subtractive only. It never adds a
                // previously unselected object to the group.
                if (selectedObjects.includes(clickedObj)) {
                    selectionChanged = removeSelectedObject(clickedObj);
                }
            } else if (!selectedObjects.includes(clickedObj)) {
                selectionChanged = addSelectedObject(clickedObj);
            } else {
                // Clicking an already-selected object is a fresh selection
                // gesture after a command/ESC, so recalculate grip eligibility.
                selectionChanged = true;
            }

            if (selectionChanged && typeof allowSelectionGripsForFreshSelection === 'function') {
                allowSelectionGripsForFreshSelection();
            }
            if (typeof updateSelectionGrips === 'function') updateSelectionGrips();
            setCommandPrompt(
                `Selected ${selectedObjects.length} object(s). Click adds; Shift+click removes.`
            );
            return;
        }

        if (!event.shiftKey) {
            clearSelection();
            setCommandPrompt('Command: Ready. Click to add objects or drag a selection window.');
        } else {
            setCommandPrompt(`Selected ${selectedObjects.length} object(s). Shift removes objects.`);
        }
    }

    if (currentTool === 'select' || currentTool === 'pan') return;  // empty click in SELECT must not start a draw

    handleToolClick(pt, event);
}

// ==========================================
// 4B. AUTOCAD WINDOW / CROSSING BOX SELECTION
//     Left -> Right drag = WINDOW   (blue, solid)  : object must be fully inside
//     Right -> Left drag = CROSSING (green, dashed): object only needs to touch
// ==========================================
function setupSelectionBox(container) {
    if (document.getElementById('cad-select-box')) return;
    boxEl = document.createElement('div');
    boxEl.id = 'cad-select-box';
    boxEl.style.cssText = 'position:absolute; display:none; pointer-events:none; z-index:900; box-sizing:border-box;';
    container.appendChild(boxEl);
}

function getGripPointOnCameraPlane(event, planePoint) {
    if (!camera || !renderer || !raycaster || !planePoint) return getCursorWorldCoordinates().clone();
    const rect = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
        ((event.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
        -((event.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1
    );
    raycaster.setFromCamera(ndc, camera);
    const normal = camera.getWorldDirection(new THREE.Vector3()).normalize();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, planePoint);
    const point = new THREE.Vector3();
    return raycaster.ray.intersectPlane(plane, point) || getCursorWorldCoordinates().clone();
}

function onMouseDown(event) {
    if (window.SafarEdge3D && window.SafarEdge3D.isNavigationGestureActive && window.SafarEdge3D.isNavigationGestureActive()) return;
    if (osnapMenuEl) osnapMenuEl.style.display = 'none';

    // Middle button (wheel press) = PAN, works in every tool
    if (event.button === 1) {
        event.preventDefault();  // stops the browser's auto-scroll circle
        const now = performance.now();
        if (now - lastMiddleDown < 350) {

        // Double-click middle mouse button = Zoom Extents

        lastMiddleDown = 0;

        if (window.cadZoomExtents) {
            window.cadZoomExtents();
        } else {
            zoomExtents();
        }

        return;
    }

    lastMiddleDown = now;

    // Save the current view before starting PAN.
    if (window.CADView) {
        window.CADView.capture('middle-pan', false);
    }
        isPanning = true;
        panLastX = event.clientX;
        panLastY = event.clientY;
        renderer.domElement.style.cursor = 'grabbing';
        return;
    }

    // PAN command: left mouse button starts dragging the drawing
    if (event.button === 0 && currentTool === 'pan') {
        event.preventDefault();

        isPanning = true;
        panLastX = event.clientX;
        panLastY = event.clientY;

        renderer.domElement.style.cursor = 'grabbing';
        return;
    }

    const activeCadTool = CAD.getTool(currentTool);

    const supportsCommandBox =
        (currentTool === 'extend' || currentTool === 'trim') &&
        activeCadTool &&
        typeof activeCadTool.onBoxSelect === 'function';

    if (
        event.button !== 0 ||
        (currentTool !== 'select' && !supportsCommandBox)
    ) return;

    const rect = renderer.domElement.getBoundingClientRect();

    // Update mouse coordinates before checking the clicked object
    mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    // If the pointer is on a visible grip, begin editing that node instead
    // of starting a window-selection gesture.
    if (
        currentTool === 'select' &&
        selectedObjects.length &&
        selectionGripMeshes.length
    ) {
        raycaster.setFromCamera(mouse, camera);
        const gripHits = raycaster.intersectObjects(selectionGripMeshes, true);
        if (gripHits.length) {
            // Prefer an extension free-end grip when multiple grip meshes
            // are detected at the same pointer location.
            const resolvedGripHits = gripHits.map(hit => {
                let candidate = hit.object;

                while (
                    candidate &&
                    !(candidate.userData && candidate.userData.isCadSelectionGrip)
                ) {
                    candidate = candidate.parent;
                }

                return candidate;
            });

            const grip =
                resolvedGripHits.find(candidate =>
                    candidate?.userData?.cadGrip?.kind === 'dimension-extension-stretch'
                ) ||
                resolvedGripHits.find(Boolean);

            const descriptor = grip?.userData?.cadGrip || null;
            if (descriptor && descriptor.object && selectedObjects.includes(descriptor.object)) {
                const context = CAD.createContext();
                descriptor.object.updateMatrixWorld(true);
                const gripPoint = descriptor.point.clone();
                const cursorPoint = getGripPointOnCameraPlane(event, gripPoint);
                selectionGripDrag = {
                    object: descriptor.object,
                    descriptor,
                    before: context.captureObjects([descriptor.object]),
                    originalGeometry: descriptor.object.geometry.clone(),
                    originalUserData: JSON.parse(JSON.stringify(descriptor.object.userData || {})),
                    originalExtensionGeometry: (() => {
                        if (descriptor.kind !== 'dimension-extension-stretch') return null;

                        const extension = descriptor.object.children.find(child =>
                            child.userData && child.userData.isDimensionExtension
                        );

                        return extension?.geometry ? extension.geometry.clone() : null;
                    })(),
                    originalPosition: descriptor.object.position.clone(),
                    originalMatrixWorld: descriptor.object.matrixWorld.clone(),
                    originalWorldBox: new THREE.Box3().setFromObject(descriptor.object).clone(),
                    startPoint: cursorPoint,
                    gripWorldPoint: gripPoint,
                    pointerOffset: (
                        descriptor.kind === 'solid-vertex' ||
                        descriptor.kind === 'dimension-extension-stretch'
                    )
                        ? gripPoint.clone().sub(cursorPoint)
                        : null,
                    moved: false
                };
                renderer.domElement.style.cursor = 'grabbing';
                event.preventDefault();
                return;
            }
        }
    }

    boxSel.down = true;
    boxSel.active = false;
    boxSel.startX = boxSel.curX = event.clientX - rect.left;
    boxSel.startY = boxSel.curY = event.clientY - rect.top;
    boxSel.shift = event.shiftKey;
}

// Returns true while a box drag is in progress (so hover is skipped)
function updateBoxSelect(event) {
    if (!boxSel.down) return false;
    const rect = renderer.domElement.getBoundingClientRect();
    boxSel.curX = event.clientX - rect.left;
    boxSel.curY = event.clientY - rect.top;

    const dx = boxSel.curX - boxSel.startX;
    const dy = boxSel.curY - boxSel.startY;

    if (!boxSel.active) {
        if (Math.hypot(dx, dy) < BOX_DRAG_THRESHOLD) return false;  // still just a click
        boxSel.active = true;
        clearHover();
    }

    const crossing = dx < 0;  // right-to-left
    boxEl.style.display = 'block';
    boxEl.style.left = Math.min(boxSel.startX, boxSel.curX) + 'px';
    boxEl.style.top = Math.min(boxSel.startY, boxSel.curY) + 'px';
    boxEl.style.width = Math.abs(dx) + 'px';
    boxEl.style.height = Math.abs(dy) + 'px';
    if (crossing) {
        boxEl.style.border = '1px dashed #3aff6a';
        boxEl.style.background = 'rgba(58, 255, 106, 0.15)';
    } else {
        boxEl.style.border = '1px solid #3a8bff';
        boxEl.style.background = 'rgba(58, 139, 255, 0.18)';
    }
    if (currentTool === 'extend') {
        setCommandPrompt(
            crossing
                ? 'EXTEND — CROSSING: release to extend every touched source line.'
                : 'EXTEND — WINDOW: release to extend completely enclosed source lines.'
        );
    } else if (currentTool === 'trim') {
        setCommandPrompt(
            crossing
                ? 'TRIM — CROSSING: release to trim every touched eligible object.'
                : 'TRIM — WINDOW: release to trim completely enclosed eligible objects.'
        );
    } else {
        setCommandPrompt(
            crossing
                ? 'SELECT — CROSSING (right to left): touch objects.'
                : 'SELECT — WINDOW (left to right): enclose objects.'
        );
    }
    return true;
}

function onMouseUp(event) {
    if (window.SafarEdge3D && window.SafarEdge3D.isNavigationGestureActive && window.SafarEdge3D.isNavigationGestureActive()) return;
    // Commit one grip edit as a single undoable operation.
    if (event.button === 0 && selectionGripDrag) {
        const drag = selectionGripDrag;
        selectionGripDrag = null;
        setCadCursorMode(currentTool);
        if (drag.moved) {
            if (
                drag.descriptor.kind === 'dimension-extension-stretch' &&
                drag.originalUserData?.dimensionData
            ) {
                drag.object.userData.dimensionData = JSON.parse(
                    JSON.stringify(drag.originalUserData.dimensionData)
                );
            }

            CAD.createContext().recordModify([drag.object], drag.before);
            updateSelectionGrips();
            notify('Grip edit applied. (Ctrl+Z to undo)');
        }
        if (drag.originalGeometry) drag.originalGeometry.dispose();
        if (drag.originalExtensionGeometry) {
            drag.originalExtensionGeometry.dispose();
        }
        suppressNextClick = true;
        setTimeout(() => { suppressNextClick = false; }, 0);
        return;
    }

    // Finish PAN drag; remain in PAN mode for another drag
    if (event.button === 0 && currentTool === 'pan' && isPanning) {
        isPanning = false;
        setCadCursorMode(currentTool);

        suppressNextClick = true;
        setTimeout(() => {
            suppressNextClick = false;
        }, 0);
        if (window.SafarEdgeProjectFiles &&
            typeof window.SafarEdgeProjectFiles.persistViewportState === 'function') {
            window.SafarEdgeProjectFiles.persistViewportState();
        }

        return;
    }

    // Finish direct object dragging
    if (event.button === 0 && objectDrag) {

        const drag = objectDrag;
        objectDrag = null;

        setCadCursorMode(currentTool);

        if (drag.moved &&
            (Math.abs(drag.dx) > 0.000001 ||
             Math.abs(drag.dy) > 0.000001 ||
             Math.abs(drag.dz || 0) > 0.000001)) {

            undoStack.push({
                type: 'move',
                objs: drag.objects,
                dx: drag.dx || 0,
                dy: drag.dy || 0,
                dz: drag.dz || 0
            });

            redoStack = [];
            if (window.SafarEdgeProjectFiles) window.SafarEdgeProjectFiles.markDirty();
            // Direct pointer dragging bypasses context.translateObjects().
            // Rebuild the broad-phase index before the next hover/pick.
            if (window.CADSelectionSpatialIndex &&
                typeof window.CADSelectionSpatialIndex.invalidate === 'function') {
                window.CADSelectionSpatialIndex.invalidate('pointer-drag-committed');
            }

            notify(`Moved ${drag.objects.length} object(s).`);

            // Prevent the click event following the drag
            suppressNextClick = true;

            setTimeout(() => {
                suppressNextClick = false;
            }, 0);
        }

        return;
    }

    if (event.button === 1 && isPanning) {
        isPanning = false;
        setCadCursorMode(currentTool);
        if (window.SafarEdgeProjectFiles &&
            typeof window.SafarEdgeProjectFiles.persistViewportState === 'function') {
            window.SafarEdgeProjectFiles.persistViewportState();
        }
        return;
    }
    if (!boxSel.down) return;
    const wasActive = boxSel.active;
    boxSel.down = false;
    boxSel.active = false;
    if (boxEl) boxEl.style.display = 'none';
    if (!wasActive) return;  // plain click -> onCanvasClick handles it

    // Swallow the click event that the browser fires right after this mouseup
    suppressNextClick = true;
    setTimeout(() => { suppressNextClick = false; }, 0);

    const crossing = boxSel.curX < boxSel.startX;
    const r = {
        minX: Math.min(boxSel.startX, boxSel.curX), maxX: Math.max(boxSel.startX, boxSel.curX),
        minY: Math.min(boxSel.startY, boxSel.curY), maxY: Math.max(boxSel.startY, boxSel.curY)
    };

    if (currentTool === 'extend' || currentTool === 'trim') {
        // Get the active tool instead of always calling EXTEND.
        const activeCadTool = CAD.getTool(currentTool);

        if (activeCadTool && typeof activeCadTool.onBoxSelect === 'function') {
            activeCadTool.onBoxSelect(
                r,
                crossing,
                CAD.createContext()
            );
        }

        return;
    }

    applyBoxSelection(r, crossing, boxSel.shift || event.shiftKey);
}

function cancelBoxSelect() {
    boxSel.down = false;
    boxSel.active = false;
    if (boxEl) boxEl.style.display = 'none';
}

function applyBoxSelection(r, crossing, removeMode) {
    const selectionStartedAt = performance.now();
    // Evaluate geometry without allocating a Vector3/screen-point object for
    // every vertex. Imported PDF schedules can contain thousands of vertices.
    const hits = [];
    const canvasRect = renderer.domElement.getBoundingClientRect();
    // Refresh the scene graph once, not once per selected entity.
    if (scene && typeof scene.updateMatrixWorld === 'function') scene.updateMatrixWorld(true);

    const selectionIndex = cadGetSelectionSpatialCandidates(r, canvasRect);
    const candidates = selectionIndex.candidates;
    for (let i = 0; i < candidates.length; i++) {
        const obj = candidates[i];
        if (!obj || (obj.userData && obj.userData.layerLocked)) continue;
        if (cadEntityMatchesSelectionRect(obj, r, crossing, canvasRect)) hits.push(obj);
    }

    // Window/crossing selection is additive by default. Shift+window is
    // subtractive and removes every currently selected entity touched by the
    // selection rectangle. This supports building groups without modifier keys.
    // Batch selection changes. Calling addSelectedObject/removeSelectedObject
    // for every hit refreshes the properties side panel each time and makes a
    // large PDF window selection needlessly expensive (often thousands of
    // full panel rebuilds). Refresh the panel only once after the batch.
    let changed = false;
    const changedObjects = [];
    if (removeMode) {
        const hitSet = new Set(hits);
        if (hitSet.size) {
            const kept = [];
            for (let i = 0; i < selectedObjects.length; i++) {
                const obj = selectedObjects[i];
                if (hitSet.has(obj)) {
                    changedObjects.push(obj);
                    changed = true;
                } else {
                    kept.push(obj);
                }
            }
            if (changed) selectedObjects = kept;
        }
    } else {
        const alreadySelected = new Set(selectedObjects);
        for (let i = 0; i < hits.length; i++) {
            const obj = hits[i];
            if (alreadySelected.has(obj)) continue;
            alreadySelected.add(obj);
            selectedObjects.push(obj);
            changedObjects.push(obj);
            changed = true;
        }
    }

    const highlightStats = changed
        ? applyCadObjectsSelectedState(changedObjects, !removeMode)
        : { durationMs: 0, objectCount: 0, uniqueMaterialCount: 0 };
    let sidePanelMs = 0;
    if (changed && window.SafarEdgeRefreshSidePanel) {
        const panelStartedAt = performance.now();
        window.SafarEdgeRefreshSidePanel();
        sidePanelMs = Number((performance.now() - panelStartedAt).toFixed(2));
    }
    if (hits.length && typeof allowSelectionGripsForFreshSelection === 'function') {
        allowSelectionGripsForFreshSelection();
    }
    let gripsMs = 0;
    if (typeof updateSelectionGrips === 'function') {
        const gripsStartedAt = performance.now();
        updateSelectionGrips();
        gripsMs = Number((performance.now() - gripsStartedAt).toFixed(2));
    }
    const selectionDurationMs = performance.now() - selectionStartedAt;
    window.CADSelectionPerformance = window.CADSelectionPerformance || {};
    window.CADSelectionPerformance.last = {
        durationMs: Number(selectionDurationMs.toFixed(2)),
        totalEntityCount: drawnObjects.length,
        scannedEntityCount: candidates.length,
        candidateEntityCount: candidates.length,
        broadPhaseExcludedCount: Math.max(0, drawnObjects.length - candidates.length),
        spatialIndexBuildMs: Number(selectionIndex.buildMs.toFixed(2)),
        spatialIndexReused: selectionIndex.reused,
        hitCount: hits.length,
        changedObjectCount: changedObjects.length,
        highlightMs: highlightStats.durationMs,
        highlightedMaterialCount: highlightStats.uniqueMaterialCount,
        sidePanelMs,
        gripsMs,
        selectedCount: selectedObjects.length,
        mode: crossing ? 'crossing' : 'window',
        removeMode: !!removeMode,
        timestamp: Date.now()
    };
    setCommandPrompt(`${crossing ? 'Crossing' : 'Window'}: ${selectedObjects.length} object(s) selected. ${removeMode ? 'Shift removed touched objects' : 'Selection added; hold Shift to remove by box'}.`);
}

// Cached screen-space broad-phase index for box selection. The index only
// filters candidates; the existing exact geometry test remains authoritative.
// Camera/viewport changes rebuild it, while CADSnapping add/remove/update hooks
// invalidate it after geometry or entity mutations.
const CAD_SELECTION_GRID_SIZE = 128;
const CAD_SELECTION_MAX_CELLS_PER_ENTITY = 256;
let cadSelectionSpatialIndex = null;
let cadSelectionSpatialStats = { buildCount: 0, queryCount: 0, lastCandidateCount: 0 };
const cadSelectionIndexWorldBox = new THREE.Box3();
const cadSelectionIndexNodeBox = new THREE.Box3();
const cadSelectionIndexProjectVector = new THREE.Vector3();
const cadSelectionIndexCorner = new Float64Array(24);

function cadSelectionCameraKey(rect) {
    if (!camera) return 'no-camera';
    camera.updateMatrixWorld(true);
    const values = [];
    camera.matrixWorld.elements.forEach(v => values.push(Number(v).toFixed(5)));
    camera.projectionMatrix.elements.forEach(v => values.push(Number(v).toFixed(5)));
    values.push(rect.width.toFixed(2), rect.height.toFixed(2), drawnObjects.length);
    return values.join(',');
}

function cadSelectionProjectWorldBounds(object, rect) {
    cadSelectionIndexWorldBox.makeEmpty();
    let hasGeometry = false;
    let unsafe = false;
    const visit = node => {
        if (!node || node.visible === false) return;
        if (node.isSprite) {
            cadSelectionIndexWorldBox.expandByObject(node);
            hasGeometry = true;
            return;
        }
        const geometry = node.geometry;
        if (!geometry) return;
        if (!geometry.boundingBox && typeof geometry.computeBoundingBox === 'function') {
            geometry.computeBoundingBox();
        }
        if (!geometry.boundingBox || geometry.boundingBox.isEmpty()) {
            unsafe = true;
            return;
        }
        const local = geometry.boundingBox;
        const world = cadSelectionIndexNodeBox.copy(local).applyMatrix4(node.matrixWorld);
        cadSelectionIndexWorldBox.union(world);
        hasGeometry = true;
    };
    if (object && typeof object.traverse === 'function') object.traverse(visit);
    else visit(object);
    if (!hasGeometry || unsafe || cadSelectionIndexWorldBox.isEmpty()) return null;

    const b = cadSelectionIndexWorldBox;
    const x0=b.min.x,x1=b.max.x,y0=b.min.y,y1=b.max.y,z0=b.min.z,z1=b.max.z;
    cadSelectionIndexCorner.set([x0,y0,z0, x1,y0,z0, x1,y1,z0, x0,y1,z0,
        x0,y0,z1, x1,y0,z1, x1,y1,z1, x0,y1,z1]);
    let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
    for (let i=0;i<24;i+=3) {
        const v = cadSelectionIndexProjectVector.set(
            cadSelectionIndexCorner[i], cadSelectionIndexCorner[i+1], cadSelectionIndexCorner[i+2]
        ).project(camera);
        // Conservative fallback for clipped/behind-camera geometry: keep it
        // in the overflow list rather than risk a false-negative selection.
        if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z) || v.z < -1 || v.z > 1) return null;
        const sx=((v.x+1)/2)*rect.width;
        const sy=((1-v.y)/2)*rect.height;
        minX=Math.min(minX,sx); maxX=Math.max(maxX,sx);
        minY=Math.min(minY,sy); maxY=Math.max(maxY,sy);
    }
    return { minX, minY, maxX, maxY };
}

function cadBuildSelectionSpatialIndex(rect, key) {
    const started = performance.now();
    const grid = new Map();
    const overflow = [];
    const cell = CAD_SELECTION_GRID_SIZE;
    const width = Math.max(1, rect.width), height = Math.max(1, rect.height);
    for (let i=0;i<drawnObjects.length;i++) {
        const object = drawnObjects[i];
        if (!object) continue;
        const bounds = cadSelectionProjectWorldBounds(object, rect);
        if (!bounds) { overflow.push(object); continue; }
        if (bounds.maxX < 0 || bounds.maxY < 0 || bounds.minX > width || bounds.minY > height) continue;
        const minCol=Math.max(0,Math.floor(bounds.minX/cell));
        const maxCol=Math.min(Math.floor((width-1)/cell),Math.floor(bounds.maxX/cell));
        const minRow=Math.max(0,Math.floor(bounds.minY/cell));
        const maxRow=Math.min(Math.floor((height-1)/cell),Math.floor(bounds.maxY/cell));
        const count=(maxCol-minCol+1)*(maxRow-minRow+1);
        if (!Number.isFinite(count) || count <= 0) continue;
        if (count > CAD_SELECTION_MAX_CELLS_PER_ENTITY) { overflow.push(object); continue; }
        for (let row=minRow;row<=maxRow;row++) {
            for (let col=minCol;col<=maxCol;col++) {
                const id=`${col}:${row}`;
                let bucket=grid.get(id);
                if (!bucket) grid.set(id,bucket=[]);
                bucket.push(object);
            }
        }
    }
    cadSelectionSpatialIndex = {
        key, grid, overflow, cellSize: cell,
        buildMs: performance.now()-started,
        entityCount: drawnObjects.length,
        cellCount: grid.size
    };
    cadSelectionSpatialStats.buildCount++;
    return cadSelectionSpatialIndex;
}

function cadGetSelectionSpatialCandidates(rect, canvasRect) {
    const key = cadSelectionCameraKey(canvasRect);
    const reused = !!(cadSelectionSpatialIndex && cadSelectionSpatialIndex.key === key);
    const index = reused ? cadSelectionSpatialIndex : cadBuildSelectionSpatialIndex(canvasRect, key);
    const found = new Set(index.overflow);
    const cell = index.cellSize;
    const maxCol=Math.floor(Math.max(0,canvasRect.width-1)/cell);
    const maxRow=Math.floor(Math.max(0,canvasRect.height-1)/cell);
    const minCol=Math.max(0,Math.min(maxCol,Math.floor(rect.minX/cell)));
    const endCol=Math.max(0,Math.min(maxCol,Math.floor(rect.maxX/cell)));
    const minRow=Math.max(0,Math.min(maxRow,Math.floor(rect.minY/cell)));
    const endRow=Math.max(0,Math.min(maxRow,Math.floor(rect.maxY/cell)));
    const queryCellCount=(endCol-minCol+1)*(endRow-minRow+1);
    const totalGridCellCount=(maxCol+1)*(maxRow+1);
    // A very large query is cheaper and safer as a full scan than enumerating
    // most of the screen grid. Compare against the viewport grid, not occupied
    // cells: sparse drawings still benefit from querying one or two cells.
    if (queryCellCount > totalGridCellCount * 0.75) {
        cadSelectionSpatialStats.queryCount++;
        cadSelectionSpatialStats.lastCandidateCount=drawnObjects.length;
        return { candidates: drawnObjects.slice(), buildMs: reused ? 0 : index.buildMs, reused };
    }
    for (let row=minRow;row<=endRow;row++) {
        for (let col=minCol;col<=endCol;col++) {
            const bucket=index.grid.get(`${col}:${row}`);
            if (bucket) for (let i=0;i<bucket.length;i++) found.add(bucket[i]);
        }
    }
    const candidates=Array.from(found);
    cadSelectionSpatialStats.queryCount++;
    cadSelectionSpatialStats.lastCandidateCount=candidates.length;
    return { candidates, buildMs: reused ? 0 : index.buildMs, reused };
}

window.CADSelectionSpatialIndex = {
    invalidate(reason='manual') {
        cadSelectionSpatialIndex = null;
        this.lastInvalidationReason = reason;
    },
    getStats() {
        const index=cadSelectionSpatialIndex;
        return {
            ...cadSelectionSpatialStats,
            built: !!index,
            indexedEntityCount: index ? index.entityCount : 0,
            cellCount: index ? index.cellCount : 0,
            overflowEntityCount: index ? index.overflow.length : 0,
            lastCandidateCount: cadSelectionSpatialStats.lastCandidateCount,
            lastInvalidationReason: this.lastInvalidationReason || null
        };
    },
    lastInvalidationReason: 'initial'
};



// Reusable scratch objects: this routine is called once per entity during a
// window/crossing selection. Reusing them avoids thousands of short-lived
// THREE.Vector3 and point-object allocations for large imported PDFs.
const cadSelectionProjectVector = new THREE.Vector3();
const cadSelectionSpriteBox = new THREE.Box3();
const cadSelectionWorldBox = new THREE.Box3();
const cadSelectionCornerCoords = new Float64Array(24);

function cadEntityMatchesSelectionRect(obj, r, crossing, rect) {
    if (!obj || !camera) return false;

    let hasGeometry = false;
    let allInside = true;
    let crossed = false;
    let hasSprite = false;

    const projectWorld = (x, y, z) => {
        const v = cadSelectionProjectVector.set(x, y, z).project(camera);
        return { x: ((v.x + 1) / 2) * rect.width, y: ((1 - v.y) / 2) * rect.height };
    };

    // Broad phase: project only the eight corners of each node's cached local
    // bounding box. A box wholly inside a WINDOW is an immediate hit; a box
    // wholly outside the selection is rejected without visiting its vertices.
    const projectedBounds = node => {
        const geometry = node.geometry;
        if (!geometry) return null;
        if (!geometry.boundingBox && typeof geometry.computeBoundingBox === 'function') geometry.computeBoundingBox();
        const b = geometry.boundingBox;
        if (!b || b.isEmpty()) return null;
        const world = cadSelectionWorldBox.copy(b).applyMatrix4(node.matrixWorld);
        const values = cadSelectionCornerCoords;
        const x0=world.min.x,x1=world.max.x,y0=world.min.y,y1=world.max.y,z0=world.min.z,z1=world.max.z;
        values.set([x0,y0,z0, x1,y0,z0, x1,y1,z0, x0,y1,z0, x0,y0,z1, x1,y0,z1, x1,y1,z1, x0,y1,z1]);
        let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
        for (let i=0;i<24;i+=3) {
            const q=projectWorld(values[i],values[i+1],values[i+2]);
            minX=Math.min(minX,q.x); maxX=Math.max(maxX,q.x);
            minY=Math.min(minY,q.y); maxY=Math.max(maxY,q.y);
        }
        return {minX,minY,maxX,maxY};
    };

    const visit = node => {
        if (!node || node.visible === false || crossed) return;
        if (node.isSprite) {
            hasSprite = true; hasGeometry = true;
            cadSelectionSpriteBox.setFromObject(node);
            if (cadSelectionSpriteBox.isEmpty()) { allInside = false; return; }
            const b=cadSelectionSpriteBox;
            // Sprite world bounds are already world-space; project directly.
            const values=cadSelectionCornerCoords;
            const x0=b.min.x,x1=b.max.x,y0=b.min.y,y1=b.max.y,z0=b.min.z,z1=b.max.z;
            values.set([x0,y0,z0, x1,y0,z0, x1,y1,z0, x0,y1,z0, x0,y0,z1, x1,y0,z1, x1,y1,z1, x0,y1,z1]);
            let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
            for(let i=0;i<24;i+=3){const v=projectWorld(values[i],values[i+1],values[i+2]);minX=Math.min(minX,v.x);maxX=Math.max(maxX,v.x);minY=Math.min(minY,v.y);maxY=Math.max(maxY,v.y);}
            const overlaps=!(maxX<r.minX||minX>r.maxX||maxY<r.minY||minY>r.maxY);
            const contained=minX>=r.minX&&maxX<=r.maxX&&minY>=r.minY&&maxY<=r.maxY;
            if (crossing && overlaps) crossed=true;
            if (!crossing && !contained) allInside=false;
            return;
        }

        const geometry=node.geometry;
        const position=geometry&&geometry.attributes&&geometry.attributes.position;
        if (!position || !position.count) return;
        hasGeometry=true;
        const bounds=projectedBounds(node);
        if (bounds) {
            const overlaps=!(bounds.maxX<r.minX||bounds.minX>r.maxX||bounds.maxY<r.minY||bounds.minY>r.maxY);
            const contained=bounds.minX>=r.minX&&bounds.maxX<=r.maxX&&bounds.minY>=r.minY&&bounds.maxY<=r.maxY;
            if (!overlaps) { if (!crossing) allInside=false; return; }
            if (contained) { if (crossing) crossed=true; return; }
            if (!crossing) { allInside=false; return; }
        }

        const index=geometry.index;
        const getIndex=i=>index?index.getX(i):i;
        const matrix=node.matrixWorld;
        // Store projected coordinates in a typed array instead of allocating a
        // JavaScript object for every vertex in large imported PDF entities.
        const projected=new Float64Array(position.count*2);
        for(let i=0;i<position.count;i++) {
            const v=cadSelectionProjectVector.fromBufferAttribute(position,i).applyMatrix4(matrix).project(camera);
            projected[i*2]=((v.x+1)/2)*rect.width;
            projected[i*2+1]=((1-v.y)/2)*rect.height;
        }
        const test=(ia,ib)=>{ const a=ia*2,b=ib*2; if(!crossed&&cadSegmentIntersectsRect(projected[a],projected[a+1],projected[b],projected[b+1],r)) crossed=true; };
        const count=index?index.count:position.count;
        if(node.isLineSegments) {
            for(let i=0;i+1<count&&!crossed;i+=2)test(getIndex(i),getIndex(i+1));
        } else if(node.isLine||node.isLineLoop) {
            for(let i=0;i+1<count&&!crossed;i++)test(getIndex(i),getIndex(i+1));
            if(node.isLineLoop&&count>2&&!crossed)test(getIndex(count-1),getIndex(0));
        } else if(node.isMesh) {
            for(let i=0;i+2<count&&!crossed;i+=3){const a=getIndex(i),b=getIndex(i+1),c=getIndex(i+2);test(a,b);test(b,c);test(c,a);}
        } else {
            for(let i=0;i+1<count&&!crossed;i+=2)test(getIndex(i),getIndex(i+1));
        }
    };

    if (typeof obj.traverse === 'function') obj.traverse(visit); else visit(obj);
    if (!hasGeometry) return false;
    if (!crossing) return allInside;
    return crossed;
}

// Liang–Barsky segment vs rectangle
function cadSegmentIntersectsRect(ax, ay, bx, by, r) {
    let t0 = 0, t1 = 1;
    const dx = bx - ax, dy = by - ay;
    let p = -dx, q = ax - r.minX;
    if (p === 0) { if (q < 0) return false; }
    else { const t = q / p; if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; } }
    p = dx; q = r.maxX - ax;
    if (p === 0) { if (q < 0) return false; }
    else { const t = q / p; if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; } }
    p = -dy; q = ay - r.minY;
    if (p === 0) { if (q < 0) return false; }
    else { const t = q / p; if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; } }
    p = dy; q = r.maxY - ay;
    if (p === 0) { if (q < 0) return false; }
    else { const t = q / p; if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; } }
    return true;
}

// ==========================================


// Shared cancellation hook used by the 3D navigation layer when a two-button
// orbit chord begins. It clears every CAD-core drag/selection gesture so the
// remaining mouseup/click cannot select an object or finish a box selection.
window.CADInteraction = window.CADInteraction || {};
window.CADInteraction.cancelPointerGesture = function () {
    if (typeof cancelBoxSelect === 'function') cancelBoxSelect();
    if (typeof boxSel !== 'undefined') { boxSel.down = false; boxSel.active = false; }
    if (typeof selectionGripDrag !== 'undefined' && selectionGripDrag) {
        if (selectionGripDrag.originalGeometry) selectionGripDrag.originalGeometry.dispose();
        selectionGripDrag = null;
    }
    if (typeof objectDrag !== 'undefined') objectDrag = null;
    if (typeof isPanning !== 'undefined') isPanning = false;
    if (typeof suppressNextClick !== 'undefined') {
        suppressNextClick = true;
        setTimeout(() => { suppressNextClick = false; }, 250);
    }
};
