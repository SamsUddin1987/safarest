/**
 * SAFAR EDGE — native structural grid system.
 * Grid axes are ordinary serializable CAD line entities on the Grid layer.
 * Bubble geometry and label sprites are children of the axis entity, so they
 * move, save, restore, copy and undo with that entity.
 */
(function (global) {
    'use strict';
    const THREE = global.THREE;
    const GRID_LAYER = 'Grid';
    // Default structural-grid bubble radius in drawing units.
    // The bubble is tangent to the grid-axis endpoint (offset = radius).
    function getGridSettings() {
        const dim = window.CAD && window.CAD.Dimension;
        const settings = dim && dim.getSettings
            ? dim.getSettings().grid
            : {};

        return {
            bubbleRadius: Number(settings?.bubbleRadius) || 200,
            bubbleOffset: Number(settings?.bubbleOffset) || 200,
            labelTextSize: Number(settings?.labelTextSize) || 15
        };
    }

    const COLOR = 0x35c6d4;

    function getDimensionTextStyle() {
        try {
            const dim = global.CAD && global.CAD.Dimension;
            if (dim && typeof dim.currentStyle === 'function') return dim.currentStyle();
        } catch (_) {}
        return { textHeight: 15, dimensionScale: 1, textFont: 'Arial' };
    }

    function getGridLabelMetrics(label) {
        const style = getDimensionTextStyle();
        const settings = getGridSettings();

        // Grid Annotation's "Grid number / letter size" is the authoritative
        // control. Do not silently substitute the dimension style textHeight.
        const textHeight = Math.max(0.1, Number(settings.labelTextSize) || 15);
        const dimensionScale = Math.max(0.001, Number(style.dimensionScale) || 1);
        const dimensionTextDisplayFactor = 10;
        const h = textHeight * dimensionTextDisplayFactor * dimensionScale;
        const text = String(label == null ? '' : label);
        const fontPx = 64;
        const fontFamily = style.textFont || 'Arial';
        let measuredWidth = text.length * fontPx * 0.62;
        if (typeof document !== 'undefined' && document.createElement) {
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            if (ctx) {
                ctx.font = `${fontPx}px ${fontFamily}`;
                measuredWidth = ctx.measureText(text || ' ').width;
            }
        }
        return {
            style, text, fontPx, fontFamily,
            width: Math.max(h * 1.2, h * (text.length || 1) * 0.62),
            height: h * 1.35,
            measuredWidth
        };
    }

    function planeAxes(plane) {
        plane = String(plane || 'XY').toUpperCase();
        if (plane === 'XZ') return { u: 'x', v: 'z' };
        if (plane === 'YZ') return { u: 'y', v: 'z' };
        return { u: 'x', v: 'y' };
    }
    function coord(point, axis) { return Number(point && point[axis]) || 0; }
    function alphaLabel(index) {
        let n = Math.max(0, Number(index) || 0) + 1, out = '';
        while (n > 0) { n--; out = String.fromCharCode(65 + (n % 26)) + out; n = Math.floor(n / 26); }
        return out;
    }
    function getObjects() {
        try { return global.CAD.createContext().getObjects() || []; } catch (_) { return []; }
    }
    function getActiveGridView() {
        try {
            const api = global.SafarEdge3D;
            const nav = api && typeof api.getNavigationState === 'function'
                ? api.getNavigationState() : null;
            const view = String(nav && nav.activeStandardView || '').toLowerCase();
            if (['top', 'bottom', 'front', 'back', 'left', 'right', 'iso'].includes(view)) return view;
            const plane = String(api && typeof api.getWorkPlane === 'function'
                ? api.getWorkPlane() : 'XY').toUpperCase();
            return ({ XY: 'top', XZ: 'front', YZ: 'left', ISO: 'iso' })[plane] || 'top';
        } catch (_) { return 'top'; }
    }
    function isIsoMode() {
        return getActiveGridView() === 'iso';
    }
    function getGridLines(plane) {
        return getObjects().filter(o => o && o.userData && o.userData.isStructuralGrid === true &&
            String(o.userData.workPlane || 'XY').toUpperCase() === String(plane || 'XY').toUpperCase());
    }

    function createBubble(axis, label, center, uAxis, vAxis) {
        if (!THREE || !THREE.Group || !THREE.Mesh || !THREE.RingGeometry) return null;

        // Read values from Dimension Settings Manager
        const settings = getGridSettings();

        // Default bubble radius = 200 drawing units
        const bubbleRadius = Math.max(
            2,
            Number(settings.bubbleRadius) || 200
        );

        const metrics = getGridLabelMetrics(label);
        const group = new THREE.Group();
        group.name = 'SAFAR_EDGE_GRID_BUBBLE';
        group.frustumCulled = false;
        group.renderOrder = 30000;
        group.userData = { isGridAnnotation: true, isGridAnnotationGraphic: true, axis, label };

        // Use a mesh ring rather than THREE.LineLoop. A LineLoop inherited the
        // Grid layer's dashed material and could disappear into the axis dash pattern.
        // Use a proportional stroke so a large 200-unit bubble does not become
        // a hairline at normal drawing zoom levels.
        const ringThickness = Math.max(4, bubbleRadius * 0.04);

        const ringGeometry = new THREE.RingGeometry(
            bubbleRadius - ringThickness,
            bubbleRadius,
            96
        );
        const ringMaterial = new THREE.MeshBasicMaterial({
            color: COLOR, side: THREE.DoubleSide, depthTest: false,
            depthWrite: false, toneMapped: false
        });
        const ring = new THREE.Mesh(ringGeometry, ringMaterial);
        ring.name = 'SAFAR_EDGE_GRID_BUBBLE_RING';
        ring.userData.isGridAnnotationGraphic = true;
        ring.renderOrder = 30000;
        ring.frustumCulled = false;
        // RingGeometry is created in XY. Rotate it to match the active work plane.
        if (uAxis === 'x' && vAxis === 'z') ring.rotation.x = Math.PI / 2;
        else if (uAxis === 'y' && vAxis === 'z') ring.rotation.y = -Math.PI / 2;
        ring.position.set(center.x, center.y, center.z);
        group.add(ring);

        if (typeof document !== 'undefined' && document.createElement && THREE.Sprite) {
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(128, Math.ceil(metrics.measuredWidth + 32));
            canvas.height = 96;
            const ctx = canvas.getContext('2d');
            if (ctx) {
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                ctx.fillStyle = '#ffffff'; ctx.font = `${metrics.fontPx}px ${metrics.fontFamily}`;
                ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
                ctx.fillText(metrics.text, canvas.width / 2, canvas.height / 2);
                const texture = new THREE.CanvasTexture(canvas);
                texture.needsUpdate = true;
                const spriteMaterial = new THREE.SpriteMaterial({
                    map: texture, transparent: true, depthTest: false,
                    depthWrite: false, toneMapped: false
                });
                const sprite = new THREE.Sprite(spriteMaterial);
                sprite.name = 'SAFAR_EDGE_GRID_BUBBLE_LABEL';
                sprite.userData.isGridAnnotationGraphic = true;
                sprite.position.set(center.x, center.y, center.z);
                // Offset along the work-plane normal, not always world Z.
                if (uAxis === 'x' && vAxis === 'y') sprite.position.z += 0.1;
                else if (uAxis === 'x' && vAxis === 'z') sprite.position.y -= 0.1;
                else sprite.position.x += 0.1;
                // Match makeTextSprite() after dimension-engine's ×10 display
                // conversion; disable child culling so the label follows the ring.
                sprite.scale.set(metrics.width, metrics.height, 1);
                sprite.frustumCulled = false;
                sprite.renderOrder = 30001;
                group.add(sprite);
            }
        }
        return group;
    }
    function clearAnnotation(entity) {
        if (!entity || !entity.children) return;
        entity.children.slice().forEach(child => {
            if (child && child.userData && child.userData.isGridAnnotation) {
                entity.remove(child);
                child.traverse && child.traverse(node => {
                    if (node.geometry) node.geometry.dispose();
                    if (node.material) {
                        if (node.material.map) node.material.map.dispose();
                        node.material.dispose();
                    }
                });
            }
        });
    }
    function drawAnnotation(entity) {
        const data = entity && entity.userData;
        if (!data || !data.isStructuralGrid || !entity.geometry || !entity.geometry.attributes.position) return;
        // The bubble extends beyond the axis geometry bounds. Disable parent
        // frustum culling so the annotation is not culled independently at zoom/view edges.
        entity.frustumCulled = false;
        clearAnnotation(entity);
        const plane = String(data.workPlane || 'XY').toUpperCase();
        const axes = planeAxes(plane);
        const pos = entity.geometry.attributes.position;
        if (!pos || pos.count < 2) return;
        const a = new THREE.Vector3(pos.getX(0), pos.getY(0), pos.getZ(0));
        const b = new THREE.Vector3(pos.getX(1), pos.getY(1), pos.getZ(1));
        const vertical = data.gridAxis === 'number';
        const end = vertical ? (coord(a, axes.v) >= coord(b, axes.v) ? a : b)
            : (coord(a, axes.u) <= coord(b, axes.u) ? a : b);
        const center = end.clone();
        // Put the circle's nearest outer periphery exactly on the grid tip.
        // Vertical grids approach the bubble from below; horizontal grids
        // approach it from the right (bubble sits to the left of the tip).
        const settings = getGridSettings();

        const bubbleRadius = Math.max(
            2,
            Number(settings.bubbleRadius) || 200
        );

        // Keep bubble circumference touching the grid endpoint
        center[vertical ? axes.v : axes.u] +=
            vertical ? bubbleRadius : -bubbleRadius;
        const bubble = createBubble(data.gridAxis, data.gridLabel, center, axes.u, axes.v);
        if (bubble) {
            bubble.visible = true;
            bubble.userData.gridId = data.gridId;
            entity.add(bubble);
            entity.updateMatrixWorld(true);
        }
    }
    function markDirty() {
        const manager = global.SafarEdgeProjectFiles;
        if (manager && typeof manager.markDirty === 'function') manager.markDirty();
        if (global.SafarEdgeMeasurements && typeof global.SafarEdgeMeasurements.scheduleSync === 'function') global.SafarEdgeMeasurements.scheduleSync(100);
    }
    function registerLine(line, p1, p2, plane) {
        const currentPlane = String(plane || 'XY').toUpperCase();
        if (currentPlane === 'ISO' || isIsoMode()) return false;
        const dim = global.CAD && global.CAD.Dimension;
        const layer = dim && typeof dim.getCurrentLayer === 'function' ? dim.getCurrentLayer() : '0';
        if (String(layer).toLowerCase() !== GRID_LAYER.toLowerCase()) return false;
        const axes = planeAxes(currentPlane);
        const du = Math.abs(coord(p2, axes.u) - coord(p1, axes.u));
        const dv = Math.abs(coord(p2, axes.v) - coord(p1, axes.v));
        if (du < 0.001 && dv < 0.001) return false;
        // Allow tiny drafting imprecision, but reject genuine diagonal lines.
        const axisTolerance = Math.max(2, Math.max(du, dv) * 0.005);
        if (du > axisTolerance && dv > axisTolerance) return false;
        const axis = du <= axisTolerance ? 'number' : 'letter';
        const position = line.geometry && line.geometry.attributes && line.geometry.attributes.position;
        if (position) {
            const component = axis === 'number' ? axes.u : axes.v;
            if (component === 'x') position.setX(1, coord(p1, component));
            else if (component === 'y') position.setY(1, coord(p1, component));
            else position.setZ(1, coord(p1, component));
            position.needsUpdate = true;
            line.geometry.computeBoundingBox();
            line.geometry.computeBoundingSphere();
        }
        const existing = getGridLines(currentPlane).filter(o => o !== line && o.userData.gridAxis === axis);
        const used = new Set(existing.map(o => String(o.userData.gridLabel || '').toUpperCase()));
        let labelIndex = 0;
        let label = '';
        do { label = axis === 'number' ? String(labelIndex + 1) : alphaLabel(labelIndex); labelIndex++; }
        while (used.has(label.toUpperCase()));
        line.userData = Object.assign({}, line.userData || {}, {
            layer: GRID_LAYER, type: 'line', isStructuralGrid: true,
            gridAxis: axis, gridLabel: label, gridId: (global.crypto && crypto.randomUUID) ? crypto.randomUUID() : ('grid-' + Date.now() + '-' + Math.random().toString(36).slice(2)),
            workPlane: currentPlane, gridLabelEdited: false
        });
        try {
            const layerStyle = global.CAD && global.CAD.Dimension && global.CAD.Dimension.getLayer(GRID_LAYER);
            if (layerStyle && line.material && line.material.color) line.material.color.set(layerStyle.color || '#35c6d4');
        } catch (_) {}
        drawAnnotation(line);
        // Apply the Grid layer's real linetype and scale immediately. Without
        // this, a newly-created line retained its initial LineBasicMaterial.
        try {
            if (dim && typeof dim.applyLayerState === 'function') dim.applyLayerState(line);
        } catch (error) { console.warn('Grid layer style could not be applied:', error); }
        markDirty();
        return true;
    }
    function makeGridId() {
        try {
            if (global.crypto && typeof global.crypto.randomUUID === 'function') return global.crypto.randomUUID();
        } catch (_) {}
        return 'grid-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    }

    function ensureUniqueGridIds(grids) {
        const seen = new Set();
        let changed = false;
        grids.forEach(entity => {
            if (!entity || !entity.userData) return;
            let id = String(entity.userData.gridId || '');
            if (!id || seen.has(id)) {
                id = makeGridId();
                entity.userData.gridId = id;
                changed = true;
            }
            seen.add(id);
        });
        if (changed) markDirty();
    }

    // Prefer the exact live entity reference. This is important because CAD
    // COPY can duplicate userData.gridId; searching by ID can edit a neighbour.
    function editGridLabel(entityOrId, nextLabel) {
        const label = String(nextLabel == null ? '' : nextLabel).trim();
        if (!label) return false;
        const objects = getObjects();
        let entity = entityOrId && typeof entityOrId === 'object'
            ? entityOrId
            : objects.find(o => o && o.userData && o.userData.isStructuralGrid && o.userData.gridId === entityOrId);
        if (!entity || !objects.includes(entity) || !entity.userData || !entity.userData.isStructuralGrid) return false;

        entity.userData.gridLabel = label;
        entity.userData.gridLabelEdited = true;
        drawAnnotation(entity);
        entity.updateMatrixWorld && entity.updateMatrixWorld(true);
        markDirty();
        return true;
    }

    function openGridManager() {
        const grids = getObjects().filter(o => o && o.userData && o.userData.isStructuralGrid);
        if (!grids.length) {
            global.alert('No structural grid lines found. Set the current layer to Grid and draw vertical or horizontal lines.');
            return;
        }
        ensureUniqueGridIds(grids);

        const wrap = document.createElement('div');
        wrap.style.cssText = 'position:fixed;inset:0;background:#0009;z-index:100000;display:grid;place-items:center;padding:20px';
        const panel = document.createElement('div');
        panel.style.cssText = 'background:var(--panel,#20242b);color:var(--text,#fff);padding:18px;border-radius:10px;width:min(620px,95vw);max-height:80vh;overflow:auto';
        const title = document.createElement('h3');
        title.textContent = 'Structural Grid Labels';
        panel.append(title);
        const note = document.createElement('p');
        note.textContent = 'Edit a label and click Apply. Each change is written to its own grid entity.';
        panel.append(note);

        grids.forEach(entity => {
            const row = document.createElement('div');
            row.style.cssText = 'display:grid;grid-template-columns:minmax(150px,1fr) 110px auto;gap:10px;align-items:center;margin:9px 0';
            const desc = document.createElement('span');
            desc.textContent = (entity.userData.gridAxis === 'number' ? 'Vertical / Number' : 'Horizontal / Letter') + ' · ' + String(entity.userData.gridId).slice(0, 8);
            const input = document.createElement('input');
            input.value = String(entity.userData.gridLabel || '');
            input.maxLength = 12;
            input.style.cssText = 'width:100%;min-width:0;padding:7px';
            const status = document.createElement('span');
            status.style.cssText = 'font-size:12px;min-width:54px';
            const apply = () => {
                const ok = editGridLabel(entity, input.value);
                status.textContent = ok ? 'Applied' : 'Failed';
                status.style.color = ok ? '#42c77a' : '#ff7777';
                if (ok) input.value = entity.userData.gridLabel;
            };
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = 'Apply';
            button.className = 'safar-btn primary';
            button.addEventListener('click', apply);
            input.addEventListener('keydown', event => {
                if (event.key === 'Enter') { event.preventDefault(); apply(); }
            });
            input.addEventListener('change', apply);
            row.append(desc, input, button);
            panel.append(row, status);
        });
        const close = document.createElement('button');
        close.type = 'button';
        close.textContent = 'Close';
        close.className = 'safar-btn';
        close.style.marginTop = '12px';
        close.addEventListener('click', () => wrap.remove());
        panel.append(close);
        wrap.append(panel);
        document.body.append(wrap);
    }

    function sortedAxes(plane) {
        const axes = planeAxes(plane);
        return getGridLines(plane).map(o => {
            const p = o.geometry && o.geometry.attributes && o.geometry.attributes.position;
            if (!p || p.count < 2) return null;
            const x1 = { x: p.getX(0), y: p.getY(0), z: p.getZ(0) };
            const x2 = { x: p.getX(1), y: p.getY(1), z: p.getZ(1) };
            const key = o.userData.gridAxis === 'number' ? axes.u : axes.v;
            return { axis: o.userData.gridAxis, label: String(o.userData.gridLabel || ''), value: (coord(x1, key) + coord(x2, key)) / 2 };
        }).filter(Boolean);
    }
    // Return one grid for a point-like footprint (e.g. a column), or the
    // bounding grid pair/range for an element spanning a bay (beam, slab, wall).
    function rangeLabels(lines, min, max, center) {
        if (!lines || !lines.length) return '';
        const sorted = lines.slice().sort((a, b) => a.value - b.value);
        const nearest = sorted.reduce((best, item) =>
            !best || Math.abs(item.value - center) < Math.abs(best.value - center) ? item : best, null);
        if (!nearest) return '';

        // Estimate local grid spacing around the nearest grid. A footprint
        // smaller than 15% of that spacing is treated as a point location.
        let spacing = Infinity;
        for (let i = 1; i < sorted.length; i++) {
            const d = Math.abs(sorted[i].value - sorted[i - 1].value);
            if (d > 1e-6) spacing = Math.min(spacing, d);
        }
        const span = Math.max(0, max - min);
        // Structural columns have a finite footprint, so their bounding-box
        // width can exceed 15% of the grid spacing even when centred directly
        // on a grid line. Use a 25% threshold to classify these column-sized
        // footprints as point locations instead of incorrectly assigning the
        // next grid line as the far side of a bay.
        const pointTolerance = Number.isFinite(spacing) ? spacing * 0.25 : 1;
        if (span <= Math.max(1, pointTolerance)) return nearest.label;

        // Include grid lines touching the element bounds. If the geometry lies
        // inside a bay without touching either line, use the two surrounding
        // grid lines rather than incorrectly assigning only the nearest one.
        const eps = Math.max(1e-5, span * 1e-6);
        let chosen = sorted.filter(x => x.value >= min - eps && x.value <= max + eps);
        if (chosen.length < 2) {
            const lower = sorted.filter(x => x.value <= min + eps).slice(-1)[0];
            const upper = sorted.find(x => x.value >= max - eps);
            chosen = [];
            if (lower) chosen.push(lower);
            if (upper && upper !== lower) chosen.push(upper);
        }
        if (!chosen.length) return nearest.label;
        if (chosen.length === 1) return chosen[0].label;
        return chosen[0].label + '-' + chosen[chosen.length - 1].label;
    }
    function getGridLocation(object) {
        if (!object || !object.userData || object.userData.isStructuralGrid) return '';
        const plane = String(object.userData.workPlane || (global.SafarEdge3D && global.SafarEdge3D.getWorkPlane && global.SafarEdge3D.getWorkPlane()) || 'XY').toUpperCase();
        if (plane === 'ISO') return '';
        const axes = planeAxes(plane);
        try {
            object.updateMatrixWorld(true);
            const box = new THREE.Box3().setFromObject(object);
            if (box.isEmpty()) return '';
            const minU = box.min[axes.u], maxU = box.max[axes.u], minV = box.min[axes.v], maxV = box.max[axes.v];
            const nums = sortedAxes(plane).filter(x => x.axis === 'number');
            const lets = sortedAxes(plane).filter(x => x.axis === 'letter');
            const numberText = rangeLabels(nums, minU, maxU, (minU + maxU) / 2);
            const letterText = rangeLabels(lets, minV, maxV, (minV + maxV) / 2);
            return letterText && numberText ? letterText + '/' + numberText : '';
        } catch (_) { return ''; }
    }
    let elevationOverlayGroup = null;

    function disposeElevationOverlays() {
        if (!elevationOverlayGroup) return;
        const wide = global.SafarEdgeWideLines;
        if (wide && typeof wide.dispose === 'function') wide.dispose(elevationOverlayGroup);
        if (elevationOverlayGroup.parent) elevationOverlayGroup.parent.remove(elevationOverlayGroup);
        elevationOverlayGroup.traverse(node => {
            if (node.geometry && typeof node.geometry.dispose === 'function') node.geometry.dispose();
            const materials = Array.isArray(node.material) ? node.material : (node.material ? [node.material] : []);
            materials.forEach(material => {
                if (material.map && typeof material.map.dispose === 'function') material.map.dispose();
                if (typeof material.dispose === 'function') material.dispose();
            });
        });
        elevationOverlayGroup = null;
    }

    function getModelZRange(objects, fallbackGrid) {
        const bounds = new THREE.Box3();
        let found = false;
        objects.forEach(object => {
            if (!object || !object.geometry || object.userData?.isStructuralGrid ||
                object.userData?.isGridAnnotation || object.userData?.isGridAnnotationGraphic ||
                object.userData?.isDimension || object.userData?.isDimensionAnnotation) return;
            try {
                object.updateMatrixWorld(true);
                const box = new THREE.Box3().setFromObject(object);
                if (!box.isEmpty() && Number.isFinite(box.min.z) && Number.isFinite(box.max.z)) {
                    bounds.union(box);
                    found = true;
                }
            } catch (_) {}
        });
        if (found && Number.isFinite(bounds.min.z) && Number.isFinite(bounds.max.z) && bounds.max.z - bounds.min.z > 0.001) {
            return { min: bounds.min.z, max: bounds.max.z };
        }
        const pos = fallbackGrid?.geometry?.attributes?.position;
        if (pos && pos.count >= 2) {
            return {
                min: Math.min(pos.getZ(0), pos.getZ(1)),
                max: Math.max(pos.getZ(0), pos.getZ(1))
            };
        }
        return { min: 0, max: 3000 };
    }

    function createElevationOverlays(view, grids, objects, scene) {
        if (!THREE || !scene || !THREE.Group || !THREE.BufferGeometry || !THREE.Line) return;
        const frontBack = view === 'front' || view === 'back';
        const expectedAxis = frontBack ? 'number' : 'letter';
        const planeAxesForBubble = frontBack ? { u: 'x', v: 'z' } : { u: 'y', v: 'z' };
        const candidates = grids.filter(grid =>
            String(grid.userData?.workPlane || 'XY').toUpperCase() === 'XY' &&
            String(grid.userData?.gridAxis || '').toLowerCase() === expectedAxis
        );
        if (!candidates.length) return;

        elevationOverlayGroup = new THREE.Group();
        elevationOverlayGroup.name = 'SAFAR_EDGE_ELEVATION_GRID_OVERLAYS';
        elevationOverlayGroup.userData.__safarElevationGridOverlay = true;
        elevationOverlayGroup.renderOrder = 10000;
        const fallback = candidates[0];
        const zRange = getModelZRange(objects, fallback);
        const settings = getGridSettings();
        const radius = Math.max(2, Number(settings.bubbleRadius) || 200);
        const wide = global.SafarEdgeWideLines;

        candidates.forEach(grid => {
            const pos = grid.geometry?.attributes?.position;
            if (!pos || pos.count < 2) return;
            grid.updateMatrixWorld(true);
            const a = new THREE.Vector3(pos.getX(0), pos.getY(0), pos.getZ(0)).applyMatrix4(grid.matrixWorld);
            const b = new THREE.Vector3(pos.getX(1), pos.getY(1), pos.getZ(1)).applyMatrix4(grid.matrixWorld);
            const x = frontBack ? (a.x + b.x) / 2 : (a.x + b.x) / 2;
            const y = frontBack ? (a.y + b.y) / 2 : (a.y + b.y) / 2;
            // Number grids have constant X and letter grids have constant Y.
            const screenX = frontBack ? (a.x + b.x) / 2 : (a.x + b.x) / 2;
            const screenY = frontBack ? (a.y + b.y) / 2 : (a.y + b.y) / 2;
            const lineGeometry = new THREE.BufferGeometry();

            // Keep the bubble's lower edge 1000 mm above the highest model geometry.
            const bubbleClearance = 1000;
            const lineTopZ = zRange.max + bubbleClearance;

            lineGeometry.setFromPoints([
                new THREE.Vector3(screenX, screenY, zRange.min),
                new THREE.Vector3(screenX, screenY, lineTopZ)
            ]);

            // Update geometry bounds for reliable rendering and visibility.
            lineGeometry.computeBoundingBox();
            lineGeometry.computeBoundingSphere();

            let sourceMaterial = grid.material;
            if (Array.isArray(sourceMaterial)) {
                sourceMaterial = sourceMaterial[0];
            }

            // Clone the original Grid layer material.
            // This preserves its colour, linetype, dash/gap sizes and scale.
            const lineMaterial = sourceMaterial && sourceMaterial.clone
                ? sourceMaterial.clone()
                : new THREE.LineBasicMaterial({ color: COLOR });

            lineMaterial.visible = true;
            lineMaterial.depthTest = false;
            lineMaterial.depthWrite = false;

            const line = new THREE.Line(lineGeometry, lineMaterial);

            line.name = 'SAFAR_EDGE_ELEVATION_GRID_LINE_' +
                String(grid.userData.gridLabel || '');

            line.frustumCulled = false;
            line.renderOrder = 10000;

            // CRITICAL: Dashed and centre linetypes require line-distance data.
            // Without this, cloned LineDashedMaterial may render incorrectly or disappear.
            line.computeLineDistances();

            line.userData = Object.assign({}, grid.userData, {
                isStructuralGrid: false,
                __safarElevationGridOverlay: true,
                gridSourceId: grid.userData.gridId,
                elevationView: view
            });

            elevationOverlayGroup.add(line);

            // Retain the existing wide-line integration.
            if (wide && typeof wide.attach === 'function') {
                wide.attach(line);
            }
            const center = new THREE.Vector3(
                screenX,
                screenY,
                lineTopZ + radius
            );
            const bubble = createBubble(grid.userData.gridAxis, grid.userData.gridLabel,
                center, planeAxesForBubble.u, planeAxesForBubble.v);
            if (bubble) {
                bubble.userData.gridId = grid.userData.gridId;
                bubble.userData.__safarElevationGridOverlay = true;
                elevationOverlayGroup.add(bubble);
            }
        });
        if (elevationOverlayGroup.children.length) scene.add(elevationOverlayGroup);
        else elevationOverlayGroup = null;
    }

    // Rebuild the bubble and its text from the grid line's current geometry.
    // CAD MOVE and direct drag both translate the grid line geometry; without
    // rebuilding, the child annotation can retain its old local coordinates.
    function refreshEntity(entity) {
        if (!entity || !entity.userData || entity.userData.isStructuralGrid !== true) return false;
        drawAnnotation(entity);
        if (typeof entity.updateWorldMatrix === 'function') entity.updateWorldMatrix(true, true);
        else if (typeof entity.updateMatrixWorld === 'function') entity.updateMatrixWorld(true);
        return true;
    }

    function installTranslateHook() {
        const original = global.translateCadObjects;
        if (typeof original !== 'function' || original.__safarGridAnnotationHook) return;
        const wrapped = function (objects) {
            const result = original.apply(this, arguments);
            (Array.isArray(objects) ? objects : []).forEach(refreshEntity);
            return result;
        };
        wrapped.__safarGridAnnotationHook = true;
        global.translateCadObjects = wrapped;
    }

    function refreshAll() {
        const view = getActiveGridView();
        const planeByView = {
            top: 'XY', bottom: 'XY',
            front: 'XZ', back: 'XZ',
            left: 'YZ', right: 'YZ',
            iso: 'ISO'
        };
        const activePlane = planeByView[view] || 'XY';
        const iso = view === 'iso';
        const objects = getObjects();
        const grids = objects.filter(o => o && o.userData && o.userData.isStructuralGrid);
        const scene = !iso && (view === 'front' || view === 'back' || view === 'left' || view === 'right')
            ? (() => { try { return global.CAD.createContext().getScene(); } catch (_) { return null; } })()
            : null;

        disposeElevationOverlays();
        grids.forEach(o => {
            const layer = global.CAD && global.CAD.Dimension && global.CAD.Dimension.getLayer
                ? global.CAD.Dimension.getLayer(o.userData.layer || GRID_LAYER) : null;
            const entityPlane = String(o.userData.workPlane || 'XY').toUpperCase();
            const gridAxis = String(o.userData.gridAxis || '').toLowerCase();
            let viewMatches = false;
            if (view === 'top' || view === 'bottom') {
                viewMatches = entityPlane === 'XY';
            } else if (view === 'front' || view === 'back') {
                // The Y-parallel (constant-X / number) plan grids become vertical Z lines.
                viewMatches = entityPlane === 'XZ';
            } else if (view === 'left' || view === 'right') {
                // The X-parallel (constant-Y / letter) plan grids become vertical Z lines.
                viewMatches = entityPlane === 'YZ';
            }
            // Original XY plan entities are hidden in elevations; independent,
            // view-only Z-axis overlays are generated below from their metadata.
            if (entityPlane === 'XY' && (view === 'front' || view === 'back' || view === 'left' || view === 'right')) {
                viewMatches = false;
            }
            o.visible = !iso && viewMatches &&
                (!layer || (layer.visible !== false && layer.frozen !== true));
            if (o.visible) drawAnnotation(o);
        });

        if (scene && (view === 'front' || view === 'back' || view === 'left' || view === 'right')) {
            // Use plan grids only when the Grid layer itself is visible/unfrozen.
            const gridLayer = global.CAD?.Dimension?.getLayer
                ? global.CAD.Dimension.getLayer(GRID_LAYER) : null;
            if (!gridLayer || (gridLayer.visible !== false && gridLayer.frozen !== true)) {
                createElevationOverlays(view, grids, objects, scene);
            }
        }
    }
    function installViewHooks() {
        const api = global.SafarEdge3D;
        if (!api || api.__safarGridHooksInstalled) return;
        ['setStandardView', 'restoreNavigationState', 'restoreMode'].forEach(name => {
            if (typeof api[name] !== 'function') return;
            const original = api[name];
            api[name] = function () {
                const result = original.apply(this, arguments);
                global.setTimeout(refreshAll, 0);
                return result;
            };
        });
        api.__safarGridHooksInstalled = true;
        global.setTimeout(refreshAll, 0);
    }

    global.addEventListener('load', () => {
        installViewHooks();
        installTranslateHook();
    }, { once: true });
    installViewHooks();
    installTranslateHook();
    global.SafarEdgeGridSystem = {
        layerName: GRID_LAYER, registerLine, editGridLabel, openGridManager,
        getGridLocation, refreshAll, refreshEntity, getGridLines,
        isGridEntity: object => !!(object && object.userData && object.userData.isStructuralGrid)
    };
})(window);
