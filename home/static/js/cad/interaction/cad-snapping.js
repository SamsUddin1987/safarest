// 4C. OSNAP (OBJECT SNAP), ORTHO, GRID SNAP
// ==========================================

// OTRACK acquires an object-snap reference only after a deliberate hover.
// This avoids collecting every snap point crossed by a moving cursor.
let otrackAcquireTimer = null;
let otrackAcquireCandidate = null;
const OTRACK_ACQUIRE_DELAY_MS = 350;
const OTRACK_ACQUIRE_APERTURE_PX = 5;

function cancelOtrackAcquisition() {
    if (otrackAcquireTimer !== null) {
        clearTimeout(otrackAcquireTimer);
        otrackAcquireTimer = null;
    }
    otrackAcquireCandidate = null;
}

function updateOtrackAcquisition(snap, items = []) {
    if (!otrackOn || !osnapOn || !snap) {
        cancelOtrackAcquisition();
        return;
    }

    const allowedTypes = new Set([
        'endpoint', 'midpoint', 'intersection', 'node',
        'center', 'quadrant'
    ]);
    if (!allowedTypes.has(snap.type)) {
        cancelOtrackAcquisition();
        return;
    }

    const tolerance = OTRACK_ACQUIRE_APERTURE_PX * worldPerPixel();
    const sameCandidate = otrackAcquireCandidate &&
        otrackAcquireCandidate.type === snap.type &&
        Math.hypot(otrackAcquireCandidate.x - snap.x, otrackAcquireCandidate.y - snap.y) <= tolerance;

    if (sameCandidate) return;

    cancelOtrackAcquisition();
    otrackAcquireCandidate = {
        x: snap.x, y: snap.y, type: snap.type,
        snap: { ...snap },
        items
    };

    const candidate = otrackAcquireCandidate;
    otrackAcquireTimer = setTimeout(() => {
        if (otrackAcquireCandidate !== candidate || !otrackOn) return;
        rememberOtrackPoint(candidate.snap, candidate.items);
        otrackAcquireTimer = null;
    }, OTRACK_ACQUIRE_DELAY_MS);
}


// Cached OSNAP geometry plus a world-XY uniform grid. The cache is lazy:
// it is built on the first real snap query, not merely on workspace load.
let cadSnapCacheItems = null;
let cadSnapCacheSource = null;
let cadSnapCacheEntityCount = -1;
let cadSnapCacheBuildCount = 0;
let cadSnapCacheEntityCountBuilt = 0;
let cadSnapSpatialGrid = null;
let cadSnapGridCellSize = 0;
let cadSnapIndexCellCount = 0;
let cadSnapOversizedItems = [];
let cadSnapLastCandidateCount = 0;
let cadSnapLastQueryMs = 0;
let cadSnapLastBuildMs = 0;
let cadSnapInvalidationReason = 'initial';
let cadMoveNodeCache = null;
let cadMoveNodeBuildCount = 0;
let cadMoveNodeLastBuildMs = 0;
let cadMoveNodeSolidCount = 0;
let cadMoveScreenIndex = null;
let cadMoveScreenSignature = '';
let cadSnapItemByObject = new Map();
let cadSnapItemCells = new Map();
let cadSnapIncrementalUpdateCount = 0;
let cadSnapIncrementalRemoveCount = 0;
let cadSnapFullRebuildReason = 'initial';

function invalidateCadSnapCache(reason = 'geometry-changed') {
    cadSnapCacheItems = null;
    cadSnapCacheSource = null;
    cadSnapCacheEntityCount = -1;
    cadSnapCacheEntityCountBuilt = 0;
    cadSnapIndexCellCount = 0;
    cadSnapGridCellSize = 0;
    cadSnapLastCandidateCount = 0;
    cadSnapLastQueryMs = 0;
    cadSnapLastBuildMs = 0;
    cadSnapItemByObject.clear();
    cadSnapItemCells.clear();
    cadSnapSpatialGrid = null;
    cadSnapOversizedItems = [];
    cadMoveNodeCache = null;
    cadMoveScreenIndex = null;
    cadMoveScreenSignature = '';
    cadSnapInvalidationReason = reason;
}

function cadSnapCellKey(x, y) {
    return `${x},${y}`;
}

function cadSnapItemBounds(item) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const include = p => {
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
        minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
    };
    item.endpoints.forEach(include);
    item.mids.forEach(include);
    item.nodes.forEach(include);
    (item.centers || []).forEach(include);
    item.segs.forEach(seg => { include(seg[0]); include(seg[1]); });
    if (item.circle) {
        include({ x: item.circle.cx - item.circle.r, y: item.circle.cy - item.circle.r });
        include({ x: item.circle.cx + item.circle.r, y: item.circle.cy + item.circle.r });
    }
    return minX === Infinity ? null : { minX, minY, maxX, maxY };
}

function buildCadSnapSpatialIndex(items) {
    const bounds = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    items.forEach(item => {
        const b = cadSnapItemBounds(item);
        if (!b) return;
        bounds.push({ item, bounds: b });
        minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY);
        maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
    });
    const width = Math.max(1, maxX - minX);
    const height = Math.max(1, maxY - minY);
    const targetCell = Math.sqrt((width * height) / Math.max(1, bounds.length));
    cadSnapGridCellSize = Math.max(10, Math.min(2000, Number.isFinite(targetCell) ? targetCell : 250));
    cadSnapSpatialGrid = new Map();
    cadSnapOversizedItems = [];
    cadSnapItemByObject = new Map(items.map(item => [item.object, item]));
    cadSnapItemCells = new Map();
    items.forEach(item => cadSnapInsertItemIntoGrid(item));
}

function cadSnapInsertItemIntoGrid(item) {
    const b = cadSnapItemBounds(item);
    if (!b || !cadSnapSpatialGrid || !cadSnapGridCellSize) return;
    const x0 = Math.floor(b.minX / cadSnapGridCellSize);
    const x1 = Math.floor(b.maxX / cadSnapGridCellSize);
    const y0 = Math.floor(b.minY / cadSnapGridCellSize);
    const y1 = Math.floor(b.maxY / cadSnapGridCellSize);
    const count = (x1 - x0 + 1) * (y1 - y0 + 1);
    if (!Number.isFinite(count) || count > 64) {
        if (!cadSnapOversizedItems.includes(item)) cadSnapOversizedItems.push(item);
        cadSnapItemCells.set(item, []);
        return;
    }
    const keys = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const key = cadSnapCellKey(x, y);
        let bucket = cadSnapSpatialGrid.get(key);
        if (!bucket) cadSnapSpatialGrid.set(key, bucket = []);
        bucket.push(item); keys.push(key);
    }
    cadSnapItemCells.set(item, keys);
    cadSnapIndexCellCount = cadSnapSpatialGrid.size;
}

function cadSnapRemoveItemFromGrid(item) {
    const keys = cadSnapItemCells.get(item) || [];
    keys.forEach(key => {
        const bucket = cadSnapSpatialGrid && cadSnapSpatialGrid.get(key);
        if (!bucket) return;
        const index = bucket.indexOf(item);
        if (index >= 0) bucket.splice(index, 1);
        if (!bucket.length) cadSnapSpatialGrid.delete(key);
    });
    cadSnapItemCells.delete(item);
    cadSnapOversizedItems = cadSnapOversizedItems.filter(entry => entry !== item);
    cadSnapIndexCellCount = cadSnapSpatialGrid ? cadSnapSpatialGrid.size : 0;
}

function cadSnapIncrementalUpdate(objects, mode) {
    const list = Array.from(new Set((objects || []).filter(Boolean)));
    if (!list.length) return;
    // If the cache/index has not been built, preserve lazy construction.
    if (!cadSnapCacheItems || !cadSnapSpatialGrid) return;

    const started = performance.now();
    const liveObjects = new Set(drawnObjects);
    const removedItems = new Set();
    const additions = [];

    list.forEach(obj => {
        const previous = cadSnapItemByObject.get(obj);
        if (previous) {
            cadSnapRemoveItemFromGrid(previous);
            removedItems.add(previous);
            cadSnapItemByObject.delete(obj);
        }

        if (mode !== 'remove' && liveObjects.has(obj)) {
            const item = getSnapData(obj);
            item.object = obj;
            additions.push(item);
            cadSnapItemByObject.set(obj, item);
        } else if (previous && mode === 'remove') {
            cadSnapIncrementalRemoveCount++;
        }

        if (mode !== 'remove' && liveObjects.has(obj)) {
            cadSnapIncrementalUpdateCount++;
        }
    });

    // Avoid Array.indexOf + splice for every entity in a large batch. One
    // linear compaction keeps bulk ERASE/REPLACE work O(N + K), not O(N*K).
    if (removedItems.size) {
        cadSnapCacheItems = cadSnapCacheItems.filter(item => !removedItems.has(item));
    }
    additions.forEach(item => {
        cadSnapCacheItems.push(item);
        cadSnapInsertItemIntoGrid(item);
    });

    cadSnapCacheSource = drawnObjects;
    cadSnapCacheEntityCount = drawnObjects.length;
    cadSnapCacheEntityCountBuilt = cadSnapCacheItems.length;
    cadSnapLastBuildMs = performance.now() - started;
    cadSnapInvalidationReason = `incremental-${mode}`;
    // Move-node data is derived from the same geometry and must be refreshed.
    cadMoveNodeCache = null;
    cadMoveScreenIndex = null;
    cadMoveScreenSignature = '';
}

function getCachedCadSnapItems() {
    const source = drawnObjects;
    const count = Array.isArray(source) ? source.length : 0;
    if (cadSnapCacheItems && cadSnapCacheSource === source && cadSnapCacheEntityCount === count) {
        return cadSnapCacheItems;
    }
    const started = performance.now();
    cadSnapCacheItems = source.map(obj => { const item = getSnapData(obj); item.object = obj; return item; });
    cadSnapCacheSource = source;
    cadSnapCacheEntityCount = count;
    cadSnapCacheBuildCount += 1;
    cadSnapCacheEntityCountBuilt = count;
    buildCadSnapSpatialIndex(cadSnapCacheItems);
    cadSnapLastBuildMs = performance.now() - started;
    return cadSnapCacheItems;
}

function getNearbyCadSnapItems(cur, aperture) {
    const allItems = getCachedCadSnapItems();
    if (!cadSnapSpatialGrid || !cadSnapGridCellSize) return allItems;
    const started = performance.now();
    const x0 = Math.floor((cur.x - aperture) / cadSnapGridCellSize);
    const x1 = Math.floor((cur.x + aperture) / cadSnapGridCellSize);
    const y0 = Math.floor((cur.y - aperture) / cadSnapGridCellSize);
    const y1 = Math.floor((cur.y + aperture) / cadSnapGridCellSize);
    const cellCount = (x1 - x0 + 1) * (y1 - y0 + 1);
    if (cellCount > 256) {
        cadSnapLastCandidateCount = allItems.length;
        cadSnapLastQueryMs = performance.now() - started;
        return allItems;
    }
    const found = new Set(cadSnapOversizedItems);
    for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
            const bucket = cadSnapSpatialGrid.get(cadSnapCellKey(x, y));
            if (bucket) bucket.forEach(item => found.add(item));
        }
    }
    const result = Array.from(found);
    cadSnapLastCandidateCount = result.length;
    cadSnapLastQueryMs = performance.now() - started;
    return result;
}

window.CADSnapping = window.CADSnapping || {};

let dimensionBasePoint = null;

window.CADSnapping.setDimensionBasePoint = function (point) {
    dimensionBasePoint = point && point.isVector3
        ? point.clone()
        : point
            ? new THREE.Vector3(point.x, point.y, point.z || 0)
            : null;
};
window.CADSnapping.getDimensionBasePoint = function () {
    return dimensionBasePoint
        ? dimensionBasePoint.toArray()
        : null;
};

window.CADSnapping.invalidate = invalidateCadSnapCache;
// Temporarily suppress drafting aids for commands such as OFFSET.
// Original workspace preferences are preserved.
window.CADSnapping.suspendInteractionAids = function () {
    const previous = {
        osnapOn,
        otrackOn
    };

    osnapOn = false;
    otrackOn = false;

    currentSnap = null;

    if (typeof hideSnapMarker === 'function') {
        hideSnapMarker();
    }

    if (typeof cancelOtrackAcquisition === 'function') {
        cancelOtrackAcquisition();
    }

    if (typeof hideOtrackGuide === 'function') {
        hideOtrackGuide();
    }

    updateStatusBar();

    let restored = false;

    return function restoreInteractionAids() {
        if (restored) return;
        restored = true;

        osnapOn = previous.osnapOn;
        otrackOn = previous.otrackOn;

        currentSnap = null;

        if (typeof hideSnapMarker === 'function') {
            hideSnapMarker();
        }

        if (typeof cancelOtrackAcquisition === 'function') {
            cancelOtrackAcquisition();
        }

        if (typeof hideOtrackGuide === 'function') {
            hideOtrackGuide();
        }

        updateStatusBar();
    };
};
function invalidateCadSelectionIndex(reason) {
    if (window.CADSelectionSpatialIndex && typeof window.CADSelectionSpatialIndex.invalidate === 'function') {
        window.CADSelectionSpatialIndex.invalidate(reason);
    }
}
window.CADSnapping.add = objects => {
    const result = cadSnapIncrementalUpdate(objects, 'add');
    invalidateCadSelectionIndex('osnap-add');
    return result;
};
window.CADSnapping.remove = objects => {
    const result = cadSnapIncrementalUpdate(objects, 'remove');
    invalidateCadSelectionIndex('osnap-remove');
    return result;
};
window.CADSnapping.update = objects => {
    // Geometry may have changed even when the general snap cache has not
    // yet been built. Always invalidate MOVE/COPY candidates independently.
    cadMoveNodeCache = null;
    cadMoveScreenIndex = null;
    cadMoveScreenSignature = '';

    const result = cadSnapIncrementalUpdate(objects, 'update');
    invalidateCadSelectionIndex('osnap-update');
    return result;
};
window.CADSnapping.getStats = function () {
    return {
        cacheBuilt: !!cadSnapCacheItems,
        buildCount: cadSnapCacheBuildCount,
        cachedEntityCount: cadSnapCacheEntityCountBuilt,
        currentEntityCount: Array.isArray(drawnObjects) ? drawnObjects.length : 0,
        spatialIndexBuilt: !!cadSnapSpatialGrid,
        indexCellCount: cadSnapIndexCellCount,
        gridCellSize: cadSnapGridCellSize,
        oversizedEntityCount: cadSnapOversizedItems.length,
        lastCandidateCount: cadSnapLastCandidateCount,
        lastQueryMs: Number(cadSnapLastQueryMs.toFixed(3)),
        lastBuildMs: Number(cadSnapLastBuildMs.toFixed(3)),
        invalidationReason: cadSnapInvalidationReason,
        moveNodeCacheBuilt: !!cadMoveNodeCache,
        moveNodeCount: cadMoveNodeCache ? cadMoveNodeCache.length : 0,
        moveNodeEndpointCount: cadMoveNodeCache ? cadMoveNodeCache.filter(node => node.type === 'endpoint').length : 0,
        moveNodeMidpointCount: cadMoveNodeCache ? cadMoveNodeCache.filter(node => node.type === 'midpoint').length : 0,
        moveNodeSolidCount: cadMoveNodeSolidCount,
        moveNodeLastBuildMs: Number(cadMoveNodeLastBuildMs.toFixed(3)),
        moveNodeBuildCount: cadMoveNodeBuildCount,
        incrementalUpdateCount: cadSnapIncrementalUpdateCount,
        incrementalRemoveCount: cadSnapIncrementalRemoveCount,
        indexedObjectCount: cadSnapItemByObject.size
    };
};
// --- pure geometry helpers (world units) ---
function closestOnSeg(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    if (l2 === 0) return { x: a.x, y: a.y, t: 0 };
    let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
    t = Math.max(0, Math.min(1, t));
    return { x: a.x + t * dx, y: a.y + t * dy, t };
}

function segSegIntersect(a, b, c, d) {
    const rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y;
    const den = rx * sy - ry * sx;
    if (Math.abs(den) < 1e-12) return null;   // parallel
    const qx = c.x - a.x, qy = c.y - a.y;
    const t = (qx * sy - qy * sx) / den;
    const u = (qx * ry - qy * rx) / den;
    const e = 1e-9;
    if (t < -e || t > 1 + e || u < -e || u > 1 + e) return null;
    return { x: a.x + t * rx, y: a.y + t * ry };
}

function segCircleIntersect(a, b, c) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const fx = a.x - c.cx, fy = a.y - c.cy;
    const A = dx * dx + dy * dy;
    if (A === 0) return [];
    const B = 2 * (fx * dx + fy * dy);
    const C = fx * fx + fy * fy - c.r * c.r;
    let disc = B * B - 4 * A * C;
    if (disc < 0) return [];
    disc = Math.sqrt(disc);
    const out = [];
    [(-B - disc) / (2 * A), (-B + disc) / (2 * A)].forEach(t => {
        if (t >= -1e-9 && t <= 1 + 1e-9) out.push({ x: a.x + t * dx, y: a.y + t * dy });
    });
    return out;
}

function circleCircleIntersect(c1, c2) {
    const dx = c2.cx - c1.cx, dy = c2.cy - c1.cy;
    const d = Math.hypot(dx, dy);
    if (d === 0 || d > c1.r + c2.r || d < Math.abs(c1.r - c2.r)) return [];
    const a = (c1.r * c1.r - c2.r * c2.r + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, c1.r * c1.r - a * a));
    const mx = c1.cx + (a * dx) / d, my = c1.cy + (a * dy) / d;
    return [{ x: mx + (h * dy) / d, y: my - (h * dx) / d },
            { x: mx - (h * dy) / d, y: my + (h * dx) / d }];
}

function getDimensionOsnapEndpoints(obj) {
    const points = [];
    const seen = new Set();

    obj.updateWorldMatrix(true, true);

    const addPoint = point => {
        const key = [
            point.x.toFixed(5),
            point.y.toFixed(5),
            point.z.toFixed(5)
        ].join(',');

        if (seen.has(key)) return;
        seen.add(key);

        points.push({
            x: point.x,
            y: point.y,
            z: point.z
        });
    };

    obj.traverse(child => {
        const attr = child.geometry?.getAttribute('position');
        if (!attr) return;

        child.updateWorldMatrix(true, false);

        // Arrowhead: only the actual tip, never triangle corners.
        if (child.userData?.isDimensionArrowFill) {
            for (let i = 0; i + 2 < attr.count; i += 3) {
                const tip = new THREE.Vector3()
                    .fromBufferAttribute(attr, i)
                    .applyMatrix4(child.matrixWorld);

                addPoint(tip);
            }
        }

        // Extension lines: expose their actual line endpoints.
        if (child.userData?.isDimensionExtension) {
            for (let i = 0; i < attr.count; i++) {
                const endpoint = new THREE.Vector3()
                    .fromBufferAttribute(attr, i)
                    .applyMatrix4(child.matrixWorld);

                addPoint(endpoint);
            }
        }
    });

    return points;
}

// Break an entity into snap-able pieces (all in world coordinates)
function getSnapData(obj) {

    const d = {
        segs: [],
        endpoints: [],
        mids: [],
        nodes: [],
        centers: [],
        circle: null
    };

    const ud = obj.userData || {};

    // DIMENSIONS: only arrow tips and extension-line endpoints.
    // Text is deliberately excluded from OSNAP.
    if (ud.dimensionData) {
        d.endpoints.push(...getDimensionOsnapEndpoints(obj));
        return d;
    }

    // Ensure the object's world transformation is current
    obj.updateWorldMatrix(true, false);

    // TEXT: insertion point
    if (obj.isSprite) {

        const p = new THREE.Vector3();
        obj.getWorldPosition(p);

        d.nodes.push({
            x: p.x,
            y: p.y
        });

        return d;
    }

    // CIRCLE
    if (ud.type === 'circle') {
        const centerLocal = ud.center && ud.center.isVector3
            ? ud.center.clone()
            : new THREE.Vector3(ud.center.x, ud.center.y, ud.center.z || 0);
        const centerWorld = obj.localToWorld(centerLocal);
        d.circle = {
            cx: centerWorld.x,
            cy: centerWorld.y,
            r: Number(ud.radius)
        };
        d.centers.push({ x: centerWorld.x, y: centerWorld.y });
        return d;
    }

    // Trimmed circles/arcs are represented as sampled polylines. Their
    // analytic centre is not one of those vertices, so expose it explicitly
    // to CENTER OSNAP without treating the arc as a complete circle.
    if (ud.arcData && ud.arcData.center) {
        const centerData = ud.arcData.center;
        const centerLocal = centerData.isVector3
            ? centerData.clone()
            : new THREE.Vector3(
                Number(centerData.x),
                Number(centerData.y),
                Number(centerData.z || 0)
            );
        const centerWorld = obj.localToWorld(centerLocal);
        if ([centerWorld.x, centerWorld.y, centerWorld.z].every(Number.isFinite)) {
            // The analytic arc centre is a true CAD NODE for MOVE/COPY
            // base-point snapping. Keep CENTER OSNAP too, but do not create
            // or display an editable centre grip for this purpose.
            d.nodes.push({
                x: centerWorld.x,
                y: centerWorld.y,
                z: centerWorld.z
            });
            d.centers.push({ x: centerWorld.x, y: centerWorld.y });
        }
    }

    // LINE / POLYLINE / RECTANGLE
    const pos = obj.geometry?.attributes?.position;

    if (!pos) return d;

    const pts = [];
    const v = new THREE.Vector3();

    for (let i = 0; i < pos.count; i++) {

        v.fromBufferAttribute(pos, i)
         .applyMatrix4(obj.matrixWorld);

        pts.push({
            x: v.x,
            y: v.y
        });
    }

    const sampled = snapDataFromPoints(pts);
    sampled.centers = d.centers;
    return sampled;
}

// Snap pieces for a plain list of points (also used for the polyline being drawn)
function snapDataFromPoints(pts) {
    const d = { segs: [], endpoints: [], mids: [], nodes: [], centers: [], circle: null };
    pts.forEach((p, i) => {
        const prev = pts[i - 1];
        if (!prev || prev.x !== p.x || prev.y !== p.y) d.endpoints.push({ x: p.x, y: p.y });
    });
    for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        if (a.x === b.x && a.y === b.y) continue;   // zero-length
        d.segs.push([{ x: a.x, y: a.y }, { x: b.x, y: b.y }]);
        d.mids.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    }
    return d;
}

// Find the best snap near the cursor. items = getSnapData() results.
function computeOsnap(items, cur, base, ap, modes) {
    const cands = [];
    const add = (type, x, y, maxDistance = ap) => {
        const dist = Math.hypot(x - cur.x, y - cur.y);
        if (dist <= maxDistance) {
            cands.push({ type, x, y, score: dist + (SNAP_PENALTY[type] || 0) * ap });
        }
    };
    const nearSegs = [], nearCircles = [];

    items.forEach(it => {
        if (modes.endpoint) it.endpoints.forEach(p => add('endpoint', p.x, p.y));
        if (modes.midpoint) it.mids.forEach(p => add('midpoint', p.x, p.y));
        if (modes.node) it.nodes.forEach(p => add('node', p.x, p.y));
        if (modes.center && Array.isArray(it.centers)) {
            it.centers.forEach(p => add('center', p.x, p.y));
        }

        if (it.circle) {
            const c = it.circle;
            if (modes.center) add('center', c.cx, c.cy);
            if (modes.quadrant) {
                add('quadrant', c.cx + c.r, c.cy); add('quadrant', c.cx - c.r, c.cy);
                add('quadrant', c.cx, c.cy + c.r); add('quadrant', c.cx, c.cy - c.r);
            }
            if (modes.perpendicular && base) {
                const d = Math.hypot(base.x - c.cx, base.y - c.cy);
                if (d > 1e-9) {
                    const ux = (base.x - c.cx) / d, uy = (base.y - c.cy) / d;
                    // Perpendicular is a precision snap, not a background
                    // tracking magnet. Require the cursor to be very close
                    // to the actual projected foot before displaying it.
                    const perpendicularAperture = ap * 0.4;
                    add('perpendicular', c.cx + ux * c.r, c.cy + uy * c.r, perpendicularAperture);
                    add('perpendicular', c.cx - ux * c.r, c.cy - uy * c.r, perpendicularAperture);
                }
            }
            const dc = Math.hypot(cur.x - c.cx, cur.y - c.cy);
            if (modes.nearest && dc > 1e-9) add('nearest', c.cx + ((cur.x - c.cx) / dc) * c.r, c.cy + ((cur.y - c.cy) / dc) * c.r);
            if (Math.abs(dc - c.r) <= ap) nearCircles.push(c);
        }

        it.segs.forEach(([a, b]) => {
            const cp = closestOnSeg(cur, a, b);
            if (Math.hypot(cp.x - cur.x, cp.y - cur.y) <= ap) {
                nearSegs.push([a, b]);
                if (modes.nearest) add('nearest', cp.x, cp.y);
            }
            if (modes.perpendicular && base) {
                const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
                if (l2 > 0) {
                    const t = ((base.x - a.x) * dx + (base.y - a.y) * dy) / l2;
                    if (t >= 0 && t <= 1) {
                        const footX = a.x + t * dx;
                        const footY = a.y + t * dy;
                        // Only show perpendicular when the cursor is actually
                        // close to this segment/foot. Previously every segment
                        // could generate a candidate from the fixed base point,
                        // creating distracting perpendicular markers elsewhere.
                        const perpendicularAperture = ap * 0.4;
                        const cursorToSegment = closestOnSeg(cur, a, b);
                        if (Math.hypot(cursorToSegment.x - cur.x, cursorToSegment.y - cur.y) <= perpendicularAperture) {
                            add('perpendicular', footX, footY, perpendicularAperture);
                        }
                    }
                }
            }
        });
    });

    // Intersections: both objects must pass within the aperture, so only test those
    if (modes.intersection) {
        const S = nearSegs.slice(0, 40), C = nearCircles.slice(0, 20);
        for (let i = 0; i < S.length; i++) {
            for (let j = i + 1; j < S.length; j++) {
                const p = segSegIntersect(S[i][0], S[i][1], S[j][0], S[j][1]);
                if (p) add('intersection', p.x, p.y);
            }
            C.forEach(c => segCircleIntersect(S[i][0], S[i][1], c).forEach(p => add('intersection', p.x, p.y)));
        }
        for (let i = 0; i < C.length; i++) {
            for (let j = i + 1; j < C.length; j++) {
                circleCircleIntersect(C[i], C[j]).forEach(p => add('intersection', p.x, p.y));
            }
        }
    }

    let best = null;
    cands.forEach(c => { if (!best || c.score < best.score) best = c; });
    return best;
}

function worldPerPixel() {
    const rect = renderer.domElement.getBoundingClientRect();

    if (!rect.width) return 0;

    return (camera.right - camera.left) /
           camera.zoom /
           rect.width;
}

function worldToScreen(x, y, z = 0) {
    camera.updateMatrixWorld(true);

    const rect = renderer.domElement.getBoundingClientRect();

    const v = new THREE.Vector3(x, y, z || 0).project(camera);

    return {
        x: ((v.x + 1) / 2) * rect.width,
        y: ((1 - v.y) / 2) * rect.height
    };
}

// Apply AutoCAD-style ORTHO from a fixed base point. Used by drawing,
// MOVE and COPY/COPY-PASTE previews after OSNAP/OTRACK has resolved.
function constrainPointToOrtho(point, origin) {
    if (!orthoOn || !point || !origin) return point;

    const frame = window.SafarEdge3D &&
        typeof window.SafarEdge3D.getDrawingFrame === 'function'
        ? window.SafarEdge3D.getDrawingFrame() : null;
    if (frame && frame.origin && frame.u && frame.v) {
        const delta = point.clone().sub(origin);
        const dx = delta.dot(frame.u);
        const dy = delta.dot(frame.v);
        const constrained = origin.clone();
        if (Math.abs(dx) >= Math.abs(dy)) {
            constrained.addScaledVector(frame.u, dx);
        } else {
            constrained.addScaledVector(frame.v, dy);
        }
        point.copy(constrained);
        return point;
    }

    const dx = point.x - origin.x;
    const dy = point.y - origin.y;
    if (Math.abs(dx) >= Math.abs(dy)) point.y = origin.y;
    else point.x = origin.x;
    return point;
}

function shouldApplyPointOrtho() {
    return orthoOn && isDrawing && basePoint &&
        ['line', 'polyline', 'move', 'copy'].includes(currentTool);
}

function getActiveOsnapWorkPlane() {
    try {
        const name = window.SafarEdge3D &&
            typeof window.SafarEdge3D.getWorkPlane === 'function'
            ? String(window.SafarEdge3D.getWorkPlane() || 'XY').toUpperCase()
            : 'XY';
        return ['XY', 'XZ', 'YZ'].includes(name) ? name : 'XY';
    } catch (_) {
        return 'XY';
    }
}

// MOVE/COPY node candidates are cached in world space, then projected into a
// screen-space grid only when the camera/viewport changes. Cursor movement
// therefore examines nearby screen cells instead of all 10k+ CAD entities.
function buildMoveNodeCache() {
    const startedAt = performance.now();
    const nodes = [];
    let solidObjectCount = 0;
    const isSolidEdgeSnap = object => {
        const type = String(object?.userData?.type || '').toLowerCase();
        return type === 'solid' || type === 'extrusion' ||
            object?.userData?.representation === 'mesh';
    };

    drawnObjects.forEach(object => {
        if (!object || !object.visible || !object.geometry) return;
        object.updateWorldMatrix(true, false);
        const ud = object.userData || {};
        // Dimension objects expose only arrow tips and extension-line endpoints.
        // Never index their triangular arrow geometry as ordinary CAD edges.
        if (ud.dimensionData) {
            getDimensionOsnapEndpoints(object).forEach(point => {
                nodes.push({
                    point: new THREE.Vector3(point.x, point.y, point.z),
                    type: 'endpoint',
                    object
                });
            });

            return;
        }

        const addLocal = (point, type) => {
            if (!point || ![point.x, point.y, point.z].every(Number.isFinite)) return;
            nodes.push({ point: object.localToWorld(point.clone()), type, object });
        };

        if (String(ud.type || '').toLowerCase() === 'circle' && ud.center) {
            const c = ud.center.isVector3 ? ud.center : new THREE.Vector3(
                Number(ud.center.x), Number(ud.center.y), Number(ud.center.z || 0)
            );
            addLocal(c, 'node');
        }
        if (ud.arcData && ud.arcData.center) {
            const c = ud.arcData.center.isVector3 ? ud.arcData.center : new THREE.Vector3(
                Number(ud.arcData.center.x), Number(ud.arcData.center.y),
                Number(ud.arcData.center.z || 0)
            );
            addLocal(c, 'node');
        }

        const type = String(ud.type || '').toLowerCase();
        const attr = object.geometry.getAttribute && object.geometry.getAttribute('position');
        if (!attr || attr.count < 2) return;

        // Extruded CAD solids are indexed triangle meshes, not LINE/POLYLINE
        // entities. Derive their real visible model edges so triangulation
        // diagonals do not become false OSNAP candidates.
        if (isSolidEdgeSnap(object)) solidObjectCount++;
        if (isSolidEdgeSnap(object) && THREE.EdgesGeometry) {
            const nodeCountBeforeEdges = nodes.length;
            let edgeGeometry = null;
            // Avoid a long synchronous stall on unusually dense imported meshes.
            // Large meshes use a bounded vertex fallback below.
            const MAX_EDGE_SOURCE_VERTICES = 180000;
            try {
                if (attr.count <= MAX_EDGE_SOURCE_VERTICES) {
                    edgeGeometry = new THREE.EdgesGeometry(object.geometry, 1);
                }
                const edgeAttr = edgeGeometry && edgeGeometry.getAttribute('position');
                if (edgeAttr && edgeAttr.count >= 2) {
                    const seenEndpoints = new Set();
                    const seenMidpoints = new Set();
                    const localA = new THREE.Vector3();
                    const localB = new THREE.Vector3();
                    const keyOf = p =>
                        `${Math.round(p.x * 1e6)},${Math.round(p.y * 1e6)},${Math.round(p.z * 1e6)}`;

                    for (let i = 0; i + 1 < edgeAttr.count; i += 2) {
                        localA.fromBufferAttribute(edgeAttr, i);
                        localB.fromBufferAttribute(edgeAttr, i + 1);
                        const a = localA.clone();
                        const b = localB.clone();
                        const ka = keyOf(a), kb = keyOf(b);
                        if (!seenEndpoints.has(ka)) {
                            seenEndpoints.add(ka);
                            addLocal(a, 'endpoint');
                        }
                        if (!seenEndpoints.has(kb)) {
                            seenEndpoints.add(kb);
                            addLocal(b, 'endpoint');
                        }
                        const midpoint = a.clone().add(b).multiplyScalar(0.5);
                        const km = keyOf(midpoint);
                        if (!seenMidpoints.has(km)) {
                            seenMidpoints.add(km);
                            addLocal(midpoint, 'midpoint');
                        }
                    }
                }
            } catch (error) {
                console.warn('SAFAR EDGE OSNAP: Solid edge extraction failed; using mesh vertices.', error);
                // Fall through to the geometry-vertex fallback below.
            } finally {
                if (edgeGeometry) edgeGeometry.dispose();
            }

            // A successful edge extraction is authoritative for a solid.
            // If EdgesGeometry is unavailable/empty, fall back to mesh vertices.
            if (nodes.length > nodeCountBeforeEdges) return;
        }

        // Existing 2D line/polyline/rectangle behaviour.
        const linear = ['line', 'polyline', 'rect', 'rectangle'].includes(type);
        if (linear) {
            const local = new THREE.Vector3();
            let previous = null;
            for (let i = 0; i < attr.count; i++) {
                local.fromBufferAttribute(attr, i);
                const current = local.clone();
                if (previous) {
                    addLocal(previous.clone().add(current).multiplyScalar(0.5), 'midpoint');
                }
                addLocal(current, 'endpoint');
                previous = current;
            }
            return;
        }

        // Fallback for solid meshes when EdgesGeometry is not available.
        if (isSolidEdgeSnap(object)) {
            const local = new THREE.Vector3();
            const seen = new Set();
            const maxFallbackVertices = 60000;
            const stride = Math.max(1, Math.ceil(attr.count / maxFallbackVertices));
            for (let i = 0; i < attr.count; i += stride) {
                local.fromBufferAttribute(attr, i);
                const key = `${Math.round(local.x * 1e6)},${Math.round(local.y * 1e6)},${Math.round(local.z * 1e6)}`;
                if (seen.has(key)) continue;
                seen.add(key);
                addLocal(local, 'endpoint');
            }
        }
    });

    cadMoveNodeCache = nodes;
    cadMoveNodeSolidCount = solidObjectCount;
    cadMoveNodeLastBuildMs = performance.now() - startedAt;
    cadMoveNodeBuildCount += 1;
    cadMoveScreenIndex = null;
    cadMoveScreenSignature = '';
}

function ensureMoveScreenIndex(rect) {
    if (!cadMoveNodeCache) buildMoveNodeCache();
    camera.updateMatrixWorld(true);
    const signature = [
        ...camera.matrixWorld.elements,
        ...camera.projectionMatrix.elements,
        rect.width, rect.height
    ].map(value => Number(value).toFixed(6)).join(',');
    if (cadMoveScreenIndex && signature === cadMoveScreenSignature) return;
    const grid = new Map();
    const cellSize = 32;
    const add = (x, y, entry) => {
        const key = `${Math.floor(x / cellSize)},${Math.floor(y / cellSize)}`;
        let bucket = grid.get(key);
        if (!bucket) grid.set(key, bucket = []);
        bucket.push(entry);
    };
    cadMoveNodeCache.forEach(entry => {
        const projected = entry.point.clone().project(camera);
        if (projected.z < -1 || projected.z > 1) return;
        const sx = (projected.x + 1) * 0.5 * rect.width;
        const sy = (1 - projected.y) * 0.5 * rect.height;
        if (sx < -cellSize || sy < -cellSize ||
            sx > rect.width + cellSize || sy > rect.height + cellSize) return;
        add(sx, sy, { ...entry, screenX: sx, screenY: sy });
    });
    cadMoveScreenIndex = grid;
    cadMoveScreenSignature = signature;
}

function cadSnapTopLevelObject(object) {
    while (object && !drawnObjects.includes(object)) object = object.parent;
    return object || null;
}

function isCadSnapCandidateVisible(entry, screenDistance) {
    if (!entry || !entry.point || !entry.object || !raycaster || !camera) {
        return true;
    }

    const cameraPosition = camera.getWorldPosition(new THREE.Vector3());
    const toPoint = entry.point.clone().sub(cameraPosition);
    const candidateDistance = toPoint.length();

    if (candidateDistance < 1e-8) return true;

    const oldNear = raycaster.near;
    const oldFar = raycaster.far;

    try {
        raycaster.set(cameraPosition, toPoint.normalize());
        raycaster.near = 0;
        raycaster.far = candidateDistance + Math.max(
            1e-4,
            worldPerPixel() * 5
        );

        const hits = raycaster.intersectObjects(
            drawnObjects.filter(o => o && o.visible),
            true
        );

        const firstHit = hits.find(hit => cadSnapTopLevelObject(hit.object));

        if (!firstHit) return true;

        const firstEntity = cadSnapTopLevelObject(firstHit.object);

        // Allow a small depth tolerance for numerical differences
        // at visible corners and edges of the same solid.
        const depthTolerance = Math.max(
            1e-3,
            worldPerPixel() * 4
        );

        const depthDifference = candidateDistance - firstHit.distance;

        // The first surface belongs to another object:
        // reject it if that object is clearly in front.
        if (firstEntity !== entry.object) {
            return depthDifference <= depthTolerance;
        }

        // Same solid: accept only when the first surface is
        // sufficiently close to the actual candidate depth.
        return Math.abs(depthDifference) <= depthTolerance;

    } catch (error) {
        console.warn('OSNAP visibility check failed:', error);
        return false;
    } finally {
        raycaster.near = oldNear;
        raycaster.far = oldFar;
    }
}

function getCursorSurfaceSnapHit() {
    if (!raycaster || !camera || !mouse) return null;
    const objects = drawnObjects.filter(o => o && o.visible);
    if (!objects.length) return null;
    const oldNear = raycaster.near, oldFar = raycaster.far;
    try {
        raycaster.setFromCamera(mouse, camera);
        raycaster.near = 0;
        raycaster.far = Infinity;
        const hits = raycaster.intersectObjects(objects, true);
        const hit = hits.find(item => cadSnapTopLevelObject(item.object));
        if (!hit) return null;
        return {
            point: hit.point.clone(),
            object: cadSnapTopLevelObject(hit.object),
            face: hit.face || null
        };
    } catch (_) {
        return null;
    } finally {
        raycaster.near = oldNear;
        raycaster.far = oldFar;
    }
}

function findMoveNodeSnap() {
    if (!osnapOn || !renderer || !camera || !mouse) return null;

    const rect = renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;

    // Actual pointer position in renderer-local screen pixels.
    const cursorX = (mouse.x + 1) * 0.5 * rect.width;
    const cursorY = (1 - mouse.y) * 0.5 * rect.height;

    // Strict local acquisition radius.
    const aperture = Math.min(OSNAP_APERTURE_PX, 8);

    ensureMoveScreenIndex(rect);
    camera.updateMatrixWorld(true);

    const cellSize = 32;
    const x0 = Math.floor((cursorX - aperture) / cellSize);
    const x1 = Math.floor((cursorX + aperture) / cellSize);
    const y0 = Math.floor((cursorY - aperture) / cellSize);
    const y1 = Math.floor((cursorY + aperture) / cellSize);

    let best = null;

    for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {

            const bucket = cadMoveScreenIndex.get(`${x},${y}`);
            if (!bucket) continue;

            bucket.forEach(entry => {

                if (!entry.object || !entry.object.visible) return;

                if (entry.type === 'midpoint' && !osnapModes.midpoint) return;
                if (entry.type === 'endpoint' && !osnapModes.endpoint) return;
                if (entry.type === 'node' && !osnapModes.node) return;
                if (entry.type === 'center' && !osnapModes.center) return;
                if (entry.type === 'quadrant' && !osnapModes.quadrant) return;

                // IMPORTANT:
                // Reproject the actual candidate using the current camera.
                // Do not trust previously cached screen coordinates.
                const projected = entry.point.clone().project(camera);

                if (
                    !Number.isFinite(projected.x) ||
                    !Number.isFinite(projected.y) ||
                    !Number.isFinite(projected.z) ||
                    projected.z < -1 ||
                    projected.z > 1
                ) {
                    return;
                }

                const screenX = (projected.x + 1) * 0.5 * rect.width;
                const screenY = (1 - projected.y) * 0.5 * rect.height;

                // Measure actual cursor-to-candidate distance.
                const distance = Math.hypot(
                    screenX - cursorX,
                    screenY - cursorY
                );

                // Never acquire a distant snap point.
                if (distance > aperture) return;

                if (!best || distance < best.distance) {
                    best = {
                        x: entry.point.x,
                        y: entry.point.y,
                        z: entry.point.z,
                        type: entry.type,
                        distance,
                        screenX,
                        screenY,
                        cursorX,
                        cursorY,
                        aperture
                    };
                }
            });
        }
    }

    return best;
}

// The point a drawing command should use: OSNAP > OTRACK > GRID/ORTHO > raw cursor.
function getDrawPoint() {
    const pt = getCursorWorldCoordinates().clone();
    currentSnap = null;

    if (currentTool === 'select') {
        hideOtrackGuide();

        // In SELECT mode, hovering an enabled object-snap point may acquire
        // an OTRACK reference for subsequent grip editing. Acquisition is
        // deliberate (350 ms dwell), not triggered by simply crossing it.
        if (
            otrackOn &&
            osnapOn &&
            typeof selectedObjects !== 'undefined' &&
            selectedObjects.length > 0
        ) {
            const selectItems = getNearbyCadSnapItems(pt, OSNAP_APERTURE_PX * worldPerPixel());
            const snap = computeOsnap(
                selectItems,
                pt,
                null,
                OSNAP_APERTURE_PX * worldPerPixel(),
                osnapModes
            );
            if (snap) {
                currentSnap = snap;
                showSnapMarker(snap);
                updateOtrackAcquisition(snap, selectItems);
            } else {
                hideSnapMarker();
                cancelOtrackAcquisition();
            }
        } else {
            hideSnapMarker();
            cancelOtrackAcquisition();
        }
        return pt;
    }

    // MOVE and COPY: use true 3D node snapping first.
    // If no 3D node is found, continue to the common OSNAP solver.
    // This allows grid-line intersections and other segment snaps
    // to work during MOVE and COPY as well.
    if (currentTool === 'move' || currentTool === 'copy') {
        const moveSnap = findMoveNodeSnap();

        if (moveSnap) {
            currentSnap = moveSnap;
            showSnapMarker(moveSnap);

            const snapped = new THREE.Vector3(
                moveSnap.x,
                moveSnap.y,
                moveSnap.z
            );

            if (shouldApplyPointOrtho()) {
                constrainPointToOrtho(snapped, basePoint);
            }

            return snapped;
        }

        // Do not hide the marker or return here.
        // Continue to the common OSNAP solver below.
    }

    // Acquire exact 3D endpoint/midpoint/node snaps for all drawing commands.
    // The legacy spatial index stores only world X/Y and cannot represent XZ/YZ
    // views or elevated vertices on extruded solids.
    if (
        osnapOn &&
        currentTool !== 'dimlinear' &&
        currentTool !== 'dimaligned'
    ) {
        const projectedSnap = findMoveNodeSnap();
        if (projectedSnap) {
            currentSnap = projectedSnap;
            showSnapMarker(projectedSnap);
            const snapped = new THREE.Vector3(
                projectedSnap.x, projectedSnap.y, projectedSnap.z
            );
            // ORTHO is defined in the active drafting frame, not in world XY.
            // Apply it after 3D OSNAP for XY, XZ and YZ alike. Previously this
            // branch constrained only XY snaps, allowing Front/Back and
            // Left/Right lines to remain slightly diagonal and fail grid
            // registration.
            if (shouldApplyPointOrtho()) {
                constrainPointToOrtho(snapped, basePoint);
            }
            return snapped;
        }
        // The legacy spatial index below is world-XY-only. In vertical views
        // skip that solver, but do not skip ORTHO: constrain the raw cursor
        // point in the active XZ/YZ drawing frame before returning it.
        if (getActiveOsnapWorkPlane() !== 'XY') {
            hideSnapMarker();
            cancelOtrackAcquisition();
            if (shouldApplyPointOrtho()) {
                constrainPointToOrtho(pt, basePoint);
            }
            return pt;
        }
    }

    // OTRACK construction guides are intentionally disabled in EXTEND and
    // TRIM. These commands use boundary geometry rather than tracking guides.
    const suppressOtrackGuides = currentTool === 'extend' || currentTool === 'trim';
    if (suppressOtrackGuides) {
        cancelOtrackAcquisition();
        hideOtrackGuide();
    }

    if (otrackTool !== currentTool) {
        cancelOtrackAcquisition();
        otrackPoints = [];
        otrackTool = currentTool;
    }

    let snapItems = [];
    if (osnapOn) {
        snapItems = getNearbyCadSnapItems(pt, OSNAP_APERTURE_PX * worldPerPixel());
        if (currentTool === 'polyline' && isDrawing && currentPoints.length > 0) {
            snapItems.push(snapDataFromPoints(currentPoints));
        }

        const activeDimensionBase = dimensionBasePoint ||
            (isDrawing ? basePoint : null);

        const snap = computeOsnap(
            snapItems,
            pt,
            activeDimensionBase,
            OSNAP_APERTURE_PX * worldPerPixel(),
            osnapModes
        );

        if (snap) {
            currentSnap = snap;
            showSnapMarker(snap);
            if (otrackOn && !suppressOtrackGuides) updateOtrackAcquisition(snap, snapItems);
            hideOtrackGuide();
            pt.set(snap.x, snap.y, 0);
            if (shouldApplyPointOrtho()) constrainPointToOrtho(pt, basePoint);
            return pt;
        }
    }

    hideSnapMarker();
    cancelOtrackAcquisition();

    if (otrackOn && !suppressOtrackGuides) {
        const tracked = computeOtrackPoint(pt);
        if (tracked) {
            pt.set(tracked.x, tracked.y, 0);
            showOtrackGuide(tracked.anchor, pt, tracked.axis, tracked.direction, tracked);
            if (shouldApplyPointOrtho()) constrainPointToOrtho(pt, basePoint);
            return pt;
        }
    }

    hideOtrackGuide();

    if (gridSnapOn) {
        pt.x = Math.round(pt.x / GRID_SPACING) * GRID_SPACING;
        pt.y = Math.round(pt.y / GRID_SPACING) * GRID_SPACING;
    }

    if (shouldApplyPointOrtho()) {
        constrainPointToOrtho(pt, basePoint);
    }

    return pt;
}

// Acquire an OSNAP point and, where it lies on a straight entity segment,
// remember that segment's direction for arbitrary-angle object tracking.
function rememberOtrackPoint(s, items = []) {
    if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.y)) return;

    // Stable geometric reference points can seed OTRACK. Perpendicular and
    // nearest are cursor-dependent solutions, so they are not persistent
    // tracking references. Midpoints are valid deliberate acquisition points.
    const trackableSnapTypes = new Set([
        'endpoint', 'midpoint', 'intersection', 'node', 'center', 'quadrant'
    ]);
    if (!trackableSnapTypes.has(s.type)) return;

    let anchor = otrackPoints.find(p => Math.hypot(p.x - s.x, p.y - s.y) < 0.25);
    if (!anchor) {
        anchor = { x: s.x, y: s.y, type: s.type, directions: [] };
        otrackPoints.push(anchor);
    }
    if (!Array.isArray(anchor.directions)) anchor.directions = [];

    const tolerance = Math.max(1e-7, 3 * worldPerPixel());
    (items || []).forEach(item => {
        (item.segs || []).forEach(segment => {
            const a = segment[0], b = segment[1];
            if (!a || !b) return;

            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const length = Math.hypot(dx, dy);
            if (length < 1e-10) return;

            const ux = dx / length;
            const uy = dy / length;
            const along = (s.x - a.x) * ux + (s.y - a.y) * uy;
            if (along < -tolerance || along > length + tolerance) return;

            const projectedX = a.x + ux * along;
            const projectedY = a.y + uy * along;
            if (Math.hypot(s.x - projectedX, s.y - projectedY) > tolerance) return;

            // Direction is undirected; either end of the segment can be followed.
            const duplicate = anchor.directions.some(d =>
                Math.abs(Math.abs(d.x * ux + d.y * uy) - 1) < 1e-5
            );
            if (!duplicate) anchor.directions.push({ x: ux, y: uy });
        });

        // For a circle/arc intersection or perimeter snap, acquire the local
        // tangent as another useful OTRACK reference direction.
        if (item.circle) {
            const circle = item.circle;
            const rx = s.x - circle.cx;
            const ry = s.y - circle.cy;
            const radius = Math.hypot(rx, ry);
            const tolerance = Math.max(1e-7, 3 * worldPerPixel());
            if (radius > 1e-10 && Math.abs(radius - circle.r) <= tolerance) {
                const tx = -ry / radius;
                const ty = rx / radius;
                const duplicate = anchor.directions.some(d =>
                    Math.abs(Math.abs(d.x * tx + d.y * ty) - 1) < 1e-5
                );
                if (!duplicate) anchor.directions.push({ x: tx, y: ty });
            }
        }
    });

    // Keep a compact recent reference set. Each anchor can produce X/Y and
    // an entity-direction guide, so a large history quickly congests the view.
    while (otrackPoints.length > 4) otrackPoints.shift();
}

function buildOtrackReferenceLines() {
    const lines = [];
    const anchors = (Array.isArray(otrackPoints) ? otrackPoints : []).slice(-4);

    anchors.forEach(anchor => {
        lines.push({ x: anchor.x, y: anchor.y, dx: 1, dy: 0, anchor, kind: 'x' });
        lines.push({ x: anchor.x, y: anchor.y, dx: 0, dy: 1, anchor, kind: 'y' });

        (anchor.directions || []).forEach(direction => {
            const length = Math.hypot(direction.x, direction.y);
            if (length < 1e-10) return;
            lines.push({
                x: anchor.x, y: anchor.y,
                dx: direction.x / length,
                dy: direction.y / length,
                anchor,
                kind: 'direction'
            });
        });
    });
    return lines;
}

function intersectOtrackGuides(a, b) {
    // Two guides from the same acquired point always intersect at that point;
    // that is not a new destination node, so ignore that pair.
    if (a.anchor === b.anchor) return null;

    const denominator = a.dx * b.dy - a.dy * b.dx;
    if (Math.abs(denominator) < 1e-9) return null;

    const qx = b.x - a.x;
    const qy = b.y - a.y;
    const t = (qx * b.dy - qy * b.dx) / denominator;
    const x = a.x + t * a.dx;
    const y = a.y + t * a.dy;

    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function computeOtrackPoint(cursor) {
    const aperture = 12 * worldPerPixel();
    let best = null;

    const consider = candidate => {
        if (!best || candidate.score < best.score) best = candidate;
    };

    otrackPoints.forEach(anchor => {
        const dx = Math.abs(cursor.x - anchor.x);
        const dy = Math.abs(cursor.y - anchor.y);

        // Standard horizontal and vertical tracking paths.
        if (dx <= aperture) {
            consider({
                x: anchor.x, y: cursor.y,
                anchor, axis: 'x', score: dx
            });
        }
        if (dy <= aperture) {
            consider({
                x: cursor.x, y: anchor.y,
                anchor, axis: 'y', score: dy
            });
        }

        // Arbitrary-angle tracking along any segment through the acquired snap.
        (anchor.directions || []).forEach(direction => {
            const vx = cursor.x - anchor.x;
            const vy = cursor.y - anchor.y;
            const along = vx * direction.x + vy * direction.y;
            const projectedX = anchor.x + along * direction.x;
            const projectedY = anchor.y + along * direction.y;
            const perpendicular = Math.hypot(cursor.x - projectedX, cursor.y - projectedY);

            if (perpendicular <= aperture) {
                consider({
                    x: projectedX,
                    y: projectedY,
                    anchor,
                    axis: 'direction',
                    direction,
                    score: perpendicular
                });
            }
        });
    });

    // AutoCAD-style OTRACK intersection destination: find crossings between
    // the acquired horizontal, vertical and inclined reference guides. When
    // the cursor approaches a crossing, return its exact coordinate so the
    // next drawing click places the endpoint at that node.
    const guides = buildOtrackReferenceLines();
    const intersections = [];
    for (let i = 0; i < guides.length; i++) {
        for (let j = i + 1; j < guides.length; j++) {
            const point = intersectOtrackGuides(guides[i], guides[j]);
            if (!point) continue;

            const distance = Math.hypot(cursor.x - point.x, cursor.y - point.y);
            if (distance > aperture) continue;

            const duplicate = intersections.some(existing =>
                Math.hypot(existing.x - point.x, existing.y - point.y) < Math.max(aperture * 0.2, 1e-8)
            );
            if (duplicate) continue;

            intersections.push(point);
            consider({
                x: point.x,
                y: point.y,
                anchor: guides[i].anchor,
                axis: 'intersection',
                intersection: true,
                score: distance - aperture * 0.2
            });
        }
    }

    return best;
}

function setupOtrackGuide(container) {
    if (otrackGuideEl) otrackGuideEl.remove();
    otrackGuideEl = document.createElement('div');
    otrackGuideEl.id = 'cad-otrack-guide';
    otrackGuideEl.style.cssText =
        'position:absolute;inset:0;pointer-events:none;z-index:940;display:none;';
    container.append(otrackGuideEl);
}

function makeOtrackGuideLine(cssText) {
    const line = document.createElement('div');
    line.className = 'cad-otrack-guide-line';
    line.style.cssText =
        'position:absolute;pointer-events:none;border-color:#43d6a2;' +
        'border-style:dashed;border-width:0;' +
        'filter:drop-shadow(0 0 2px rgba(67,214,162,.35));' + cssText;
    otrackGuideEl.appendChild(line);
    return line;
}

function showOtrackGuide(anchor, point, axis, direction, trackingResult) {
    if (!otrackGuideEl || !anchor || !point) return;

    // Show only the guide currently controlling the cursor. Do not draw all
    // X/Y/directional references from every acquired point simultaneously.
    otrackGuideEl.replaceChildren();

    const rect = renderer.domElement.getBoundingClientRect();
    const addVertical = x => makeOtrackGuideLine(
        `left:${x}px;top:0;width:0;height:${rect.height}px;` +
        'border-left:1px dashed #43d6a2;'
    );
    const addHorizontal = y => makeOtrackGuideLine(
        `left:0;top:${y}px;width:${rect.width}px;height:0;` +
        'border-top:1px dashed #43d6a2;'
    );
    const addDirection = (origin, dir) => {
        if (!dir) return;
        const magnitude = Math.hypot(dir.x, dir.y);
        if (magnitude < 1e-10) return;
        const ux = dir.x / magnitude;
        const uy = dir.y / magnitude;
        const a = worldToScreen(origin.x, origin.y);
        const b = worldToScreen(origin.x + ux, origin.y + uy);
        const angle = Math.atan2(b.y - a.y, b.x - a.x);
        const length = Math.hypot(rect.width, rect.height) * 2.5;
        makeOtrackGuideLine(
            `left:${a.x - length / 2}px;top:${a.y}px;width:${length}px;height:0;` +
            'border-top:1px dashed #43d6a2;' +
            `transform:rotate(${angle}rad);transform-origin:50% 50%;`
        );
    };

    if (axis === 'x') {
        addVertical(worldToScreen(anchor.x, anchor.y).x);
    } else if (axis === 'y') {
        addHorizontal(worldToScreen(anchor.x, anchor.y).y);
    } else if (axis === 'direction') {
        addDirection(anchor, direction);
    } else if (axis === 'intersection' || (trackingResult && trackingResult.intersection)) {
        // An acquired-guide intersection is the active solution. Display a
        // compact crosshair at that solution, not every reference guide.
        const screen = worldToScreen(point.x, point.y);
        addVertical(screen.x);
        addHorizontal(screen.y);
    }

    otrackGuideEl.style.display = otrackGuideEl.childElementCount ? 'block' : 'none';
}

function hideOtrackGuide() {
    if (otrackGuideEl) otrackGuideEl.style.display = 'none';
}

// --- snap marker (yellow AutoCAD-style glyph + tooltip) ---
function setupSnapUI(container) {
    snapMarkerEl = document.createElement('div');
    snapMarkerEl.id = 'cad-snap-marker';
    snapMarkerEl.style.cssText = 'position:absolute; display:none; pointer-events:none; z-index:950; width:0; height:0;';

    snapIconEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    snapIconEl.setAttribute('width', '20');
    snapIconEl.setAttribute('height', '20');
    snapIconEl.setAttribute('viewBox', '0 0 20 20');
    snapIconEl.setAttribute('fill', 'none');
    snapIconEl.setAttribute('stroke', '#ffeb3b');
    snapIconEl.setAttribute('stroke-width', '2');
    snapIconEl.style.cssText = 'position:absolute; left:-10px; top:-10px; overflow:visible;';

    snapLabelEl = document.createElement('span');
    snapLabelEl.style.cssText = `position:absolute; left:14px; top:10px; white-space:nowrap;
        font: 11px Consolas, 'Courier New', monospace; color:#ffeb3b;
        background: rgba(30,30,30,0.92); border:1px solid #555; padding:1px 5px;`;

    snapMarkerEl.appendChild(snapIconEl);
    snapMarkerEl.appendChild(snapLabelEl);
    container.appendChild(snapMarkerEl);
}


function showSnapMarker(s) {
    if (!s) {
        hideSnapMarker();
        return;
    }

    window.__osnapMarkerTrace = window.__osnapMarkerTrace || [];

    // Record OSNAP acquisition diagnostics.
    window.__osnapMarkerTrace.push({
        action: 'SHOW',
        tool: currentTool,
        type: s.type,
        x: s.x,
        y: s.y,
        z: s.z,

        // Cursor and snap screen coordinates
        cursorX: s.cursorX,
        cursorY: s.cursorY,
        screenX: s.screenX,
        screenY: s.screenY,

        // Acquisition distance
        distance: s.distance,
        aperture: s.aperture,

        time: performance.now()
    });

    if (window.__osnapMarkerTrace.length > 100) {
        window.__osnapMarkerTrace.shift();
    }

    if (!snapMarkerEl) return;

    // EXTEND and TRIM: suppress visible glyphs.
    if (currentTool === 'extend' || currentTool === 'trim') {
        snapMarkerEl.style.display = 'none';
        return;
    }

    const sp = worldToScreen(s.x, s.y, s.z || 0);

    snapMarkerEl.style.left = sp.x + 'px';
    snapMarkerEl.style.top = sp.y + 'px';

    if (lastMarkerType !== s.type) {
        snapIconEl.innerHTML = SNAP_ICONS[s.type] || '';
        snapLabelEl.textContent = SNAP_LABELS[s.type] || s.type;
        lastMarkerType = s.type;
    }

    snapMarkerEl.style.display = 'block';
}

function hideSnapMarker() {
    window.__osnapMarkerTrace = window.__osnapMarkerTrace || [];

    window.__osnapMarkerTrace.push({
        action: 'HIDE',
        tool: currentTool,
        time: performance.now()
    });

    if (window.__osnapMarkerTrace.length > 100) {
        window.__osnapMarkerTrace.shift();
    }
    currentSnap = null;
    if (snapMarkerEl) snapMarkerEl.style.display = 'none';
}

// --- OSNAP status button: left-click toggles; right-click opens Settings... ---
let osnapContextMenuEl = null;
let osnapSettingsDialogEl = null;

function setupStatusBar(container) {
    restoreOsnapModes();

    const bar = document.createElement('div');
    bar.id = 'cad-status-bar';

    // Compact controls inside the EXISTING bottom tab ribbon.
    bar.style.cssText = `
        position:static;
        display:flex;
        align-items:center;
        gap:3px;
        width:max-content;
        height:28px;
        flex:0 0 auto;
        margin-left:8px;
        padding:0;
        background:transparent;
        border:none;
        box-sizing:border-box;
    `;

    const mk = (id, label, handler) => {
        const button = document.createElement('button');

        button.id = id;
        button.type = 'button';
        button.textContent = label;

        button.style.cssText = `
            height:26px;
            padding:0 7px;
            margin:0;
            font:10px Consolas,'Courier New',monospace;
            line-height:24px;
            white-space:nowrap;
            cursor:pointer;
            border:1px solid #444;
            border-radius:3px;
            background:#2a2a2a;
            color:#ccc;
            box-sizing:border-box;
        `;

        button.addEventListener('mousedown', event => {
            event.preventDefault();
        });

        button.addEventListener('click', event => {
            event.stopPropagation();
            handler();
        });

        return button;
    };

    const osnapButton = mk('cad-st-osnap', 'OSNAP', toggleOsnap);

    osnapButton.title =
        'Left-click: toggle Object Snap | Right-click: Settings';

    osnapButton.addEventListener('contextmenu', event => {
        event.preventDefault();
        event.stopPropagation();

        showOsnapContextMenu(event.clientX, event.clientY);
    });

    bar.appendChild(osnapButton);

    bar.appendChild(mk('cad-st-otrack', 'OTRACK', toggleOtrack));
    bar.appendChild(mk('cad-st-ortho', 'ORTHO', toggleOrtho));
    bar.appendChild(mk('cad-st-gsnap', 'SNAP', toggleGridSnap));
    bar.appendChild(mk('cad-st-grid', 'GRID', toggleGrid));

    // Manual measurement sync. A current preselection is measured immediately.
    // Otherwise show a per-click chooser over the active CAD working area.
    let measurementScopePopup = null;
    let measurementPopupAnchor = null;
    function closeMeasurementScopePopup() {
        if (measurementScopePopup) {
            measurementScopePopup.remove();
            measurementScopePopup = null;
        }
        if (measurementPopupAnchor) {
            window.removeEventListener('resize', measurementPopupAnchor);
            window.removeEventListener('scroll', measurementPopupAnchor, true);
            measurementPopupAnchor = null;
        }
    }
    function showMeasurementScopePopup() {
        closeMeasurementScopePopup();
        const workArea = document.getElementById('cad-canvas-container');
        if (!workArea) return;
        const popup = document.createElement('div');
        popup.id = 'cad-measurement-scope-popup';
        popup.setAttribute('role', 'dialog');
        popup.setAttribute('aria-label', 'Choose measurement scope');
        popup.style.cssText = [
            'position:fixed', 'z-index:2147483000', 'display:flex',
            'align-items:center', 'flex-wrap:wrap', 'gap:9px',
            'max-width:min(560px,calc(100vw - 24px))',
            'padding:12px 14px', 'background:rgba(27,32,40,.98)',
            'border:1px solid #8290a2', 'border-radius:8px',
            'box-shadow:0 8px 28px rgba(0,0,0,.58)',
            'color:#f8fafc', 'font:13px Arial,sans-serif'
        ].join(';');
        const title = document.createElement('strong');
        title.textContent = 'Measure drawing';
        const hint = document.createElement('span');
        hint.textContent = 'No objects are preselected.';
        hint.style.cssText = 'color:#cbd5e1;font-size:12px;';
        const selectButton = document.createElement('button');
        selectButton.type = 'button';
        selectButton.textContent = 'Select Objects';
        selectButton.style.cssText = 'height:32px;padding:0 13px;background:#334155;color:#fff;border:1px solid #64748b;border-radius:5px;cursor:pointer;';
        const allButton = document.createElement('button');
        allButton.type = 'button';
        allButton.textContent = 'All';
        allButton.style.cssText = 'height:32px;padding:0 18px;background:#2563eb;color:#fff;border:1px solid #3b82f6;border-radius:5px;font-weight:600;cursor:pointer;';
        const closeButton = document.createElement('button');
        closeButton.type = 'button';
        closeButton.textContent = '×';
        closeButton.setAttribute('aria-label', 'Close');
        closeButton.style.cssText = 'height:28px;width:28px;background:transparent;color:#e2e8f0;border:0;font-size:20px;cursor:pointer;';
        selectButton.addEventListener('click', () => {
            closeMeasurementScopePopup();
            if (typeof window.setTool === 'function') window.setTool('select');
            const commandText = document.getElementById('cad-command-text');
            if (commandText) commandText.textContent = 'Select objects, then click MEASURE.';
        });
        allButton.addEventListener('click', () => {
            const result = window.safarRecordCadMeasurements
                ? window.safarRecordCadMeasurements('all') : null;
            if (result && result.ok) closeMeasurementScopePopup();
            else if (result && result.message) hint.textContent = result.message;
        });
        closeButton.addEventListener('click', closeMeasurementScopePopup);
        popup.append(title, hint, selectButton, allButton, closeButton);
        document.body.appendChild(popup);

        // Fixed-position overlay is attached to BODY to escape clipping and stacking
        // contexts in split view, while its position follows the visible CAD canvas.
        const positionPopup = () => {
            if (!popup.isConnected) return;
            const rect = workArea.getBoundingClientRect();
            const margin = 12;
            const maxLeft = Math.max(margin, window.innerWidth - popup.offsetWidth - margin);
            const left = Math.max(margin, Math.min(rect.left + 12, maxLeft));
            const maxTop = Math.max(margin, window.innerHeight - popup.offsetHeight - margin);
            const top = Math.max(margin, Math.min(rect.top + 12, maxTop));
            popup.style.left = left + 'px';
            popup.style.top = top + 'px';
        };
        measurementPopupAnchor = positionPopup;
        positionPopup();
        window.addEventListener('resize', positionPopup);
        window.addEventListener('scroll', positionPopup, true);
        measurementScopePopup = popup;
    }
    const measureButton = mk('cad-st-measure', 'MEASURE', () => {
        if (typeof window.safarRecordCadMeasurements !== 'function') return;
        const result = window.safarRecordCadMeasurements();
        if (result && result.needsScopeChoice) showMeasurementScopePopup();
        else if (result && result.ok) closeMeasurementScopePopup();
    });
    measureButton.title = 'Measure preselected objects; if none are selected, choose Select Objects or All in the drawing area';
    bar.appendChild(measureButton);

    // Split-view toggle sits immediately beside MEASURE.
    const splitButton = mk('cad-st-split-view', 'Split ◧', () => {
        if (window.SafarEdgeSplitView) window.SafarEdgeSplitView.toggle();
    });
    splitButton.title = 'Split: show CAD and Spreadsheet side by side';
    splitButton.setAttribute('aria-label', 'Toggle split screen');
    bar.appendChild(splitButton);

    // 2D / 3D mode switch is placed immediately after Split on the same status line.
    const view3DButton = mk('cad-st-3d-view', '2D / 3D', () => {
        if (window.SafarEdge3D) window.SafarEdge3D.toggleMode();
    });
    view3DButton.title = 'Switch between 2D drafting and 3D modelling/navigation';
    view3DButton.setAttribute('aria-label', 'Switch 2D / 3D view');
    bar.appendChild(view3DButton);

    // IMPORTANT: Append to the existing tab ribbon, after Spreadsheet.
    const tabBar = document.querySelector('.app-tab-bar');

    if (tabBar) {
        tabBar.appendChild(bar);
    } else {
        console.error('Existing .app-tab-bar was not found.');
        return;
    }

    setupOsnapContextMenu(container);
    setupOsnapSettingsDialog(container);
    setupOtrackGuide(container);

    updateStatusBar();
}

function setupOsnapContextMenu(container) {
    if (osnapContextMenuEl) osnapContextMenuEl.remove();

    osnapContextMenuEl = document.createElement('div');
    osnapContextMenuEl.id = 'cad-osnap-context-menu';
    osnapContextMenuEl.style.cssText =
        'position:fixed;display:none;min-width:150px;z-index:5000;padding:4px;' +
        'background:#252526;border:1px solid #555;border-radius:5px;' +
        'box-shadow:0 6px 18px rgba(0,0,0,.45);';

    const settingsItem = document.createElement('button');
    settingsItem.type = 'button';
    settingsItem.textContent = 'Settings...';
    settingsItem.style.cssText =
        'display:block;width:100%;padding:8px 12px;text-align:left;color:#eee;' +
        'background:transparent;border:0;border-radius:3px;cursor:pointer;font:13px Arial,sans-serif;';
    settingsItem.addEventListener('mouseenter', () => {
        settingsItem.style.background = '#094771';
    });
    settingsItem.addEventListener('mouseleave', () => {
        settingsItem.style.background = 'transparent';
    });
    settingsItem.addEventListener('click', event => {
        event.stopPropagation();
        hideOsnapContextMenu();
        openOsnapSettings();
    });

    osnapContextMenuEl.appendChild(settingsItem);
    container.appendChild(osnapContextMenuEl);

    document.addEventListener('pointerdown', event => {
        if (osnapContextMenuEl &&
            !osnapContextMenuEl.contains(event.target) &&
            event.target.id !== 'cad-st-osnap') {
            hideOsnapContextMenu();
        }
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape') hideOsnapContextMenu();
    });
}

function showOsnapContextMenu(clientX, clientY) {
    if (!osnapContextMenuEl) return;
    osnapContextMenuEl.style.display = 'block';
    const rect = osnapContextMenuEl.getBoundingClientRect();
    const left = Math.max(6, Math.min(clientX, window.innerWidth - rect.width - 6));
    const top = Math.max(6, Math.min(clientY, window.innerHeight - rect.height - 6));
    osnapContextMenuEl.style.left = `${left}px`;
    osnapContextMenuEl.style.top = `${top}px`;
}

function hideOsnapContextMenu() {
    if (osnapContextMenuEl) osnapContextMenuEl.style.display = 'none';
}

function setupOsnapSettingsDialog(container) {
    if (osnapSettingsDialogEl) osnapSettingsDialogEl.remove();

    const overlay = document.createElement('div');
    overlay.id = 'cad-osnap-settings-overlay';
    overlay.style.cssText =
        'position:fixed;inset:0;display:none;align-items:center;justify-content:center;' +
        'z-index:5100;background:rgba(0,0,0,.48);padding:16px;box-sizing:border-box;';

    const dialog = document.createElement('section');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'cad-osnap-settings-title');
    dialog.style.cssText =
        'width:min(360px,100%);max-height:min(80vh,520px);overflow:auto;color:#e8e8e8;' +
        'background:#252526;border:1px solid #555;border-radius:8px;' +
        'box-shadow:0 12px 36px rgba(0,0,0,.55);font:13px Arial,sans-serif;';

    const header = document.createElement('div');
    header.style.cssText =
        'display:flex;align-items:center;justify-content:space-between;padding:13px 15px;border-bottom:1px solid #444;';
    const title = document.createElement('strong');
    title.id = 'cad-osnap-settings-title';
    title.textContent = 'Object Snap Settings';
    title.style.cssText = 'font-size:14px;color:#fff;';

    const closeButton = document.createElement('button');
    closeButton.type = 'button';
    closeButton.textContent = '×';
    closeButton.setAttribute('aria-label', 'Close settings');
    closeButton.style.cssText =
        'border:0;background:transparent;color:#bbb;font-size:22px;cursor:pointer;line-height:1;';
    closeButton.addEventListener('click', closeOsnapSettings);
    header.append(title, closeButton);
    dialog.appendChild(header);

    const body = document.createElement('div');
    body.style.cssText =
        'display:grid;grid-template-columns:1fr 1fr;gap:2px 12px;padding:12px 16px 16px;';

    Object.keys(SNAP_LABELS).forEach(key => {
        const label = document.createElement('label');
        label.style.cssText =
            'display:flex;align-items:center;gap:8px;min-height:30px;cursor:pointer;color:#ddd;';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.dataset.osnapMode = key;
        checkbox.checked = !!osnapModes[key];
        checkbox.style.cssText = 'accent-color:#0e8ad6;width:14px;height:14px;';
        checkbox.addEventListener('change', () => {
            osnapModes[key] = checkbox.checked;
            persistOsnapModes();
        });
        label.append(checkbox, document.createTextNode(SNAP_LABELS[key]));
        body.appendChild(label);
    });
    dialog.appendChild(body);

    const footer = document.createElement('div');
    footer.style.cssText =
        'display:flex;justify-content:flex-end;gap:8px;padding:10px 15px;border-top:1px solid #444;';

    const buttonStyle =
        'padding:7px 11px;color:#ddd;background:#333;border:1px solid #555;border-radius:4px;cursor:pointer;';
    const allButton = document.createElement('button');
    allButton.type = 'button';
    allButton.textContent = 'Select All';
    allButton.style.cssText = buttonStyle;
    allButton.addEventListener('click', () => {
        Object.keys(SNAP_LABELS).forEach(key => { osnapModes[key] = true; });
        body.querySelectorAll('input[data-osnap-mode]').forEach(cb => { cb.checked = true; });
        persistOsnapModes();
    });

    const noneButton = document.createElement('button');
    noneButton.type = 'button';
    noneButton.textContent = 'Clear All';
    noneButton.style.cssText = buttonStyle;
    noneButton.addEventListener('click', () => {
        Object.keys(SNAP_LABELS).forEach(key => { osnapModes[key] = false; });
        body.querySelectorAll('input[data-osnap-mode]').forEach(cb => { cb.checked = false; });
        persistOsnapModes();
    });

    const doneButton = document.createElement('button');
    doneButton.type = 'button';
    doneButton.textContent = 'Done';
    doneButton.style.cssText =
        'padding:7px 14px;color:#fff;background:#007acc;border:1px solid #168bd2;border-radius:4px;cursor:pointer;';
    doneButton.addEventListener('click', closeOsnapSettings);
    footer.append(allButton, noneButton, doneButton);
    dialog.appendChild(footer);

    overlay.appendChild(dialog);
    overlay.addEventListener('click', event => {
        if (event.target === overlay) closeOsnapSettings();
    });
    container.appendChild(overlay);
    osnapSettingsDialogEl = overlay;
}

function openOsnapSettings() {
    if (!osnapSettingsDialogEl) return;
    // Refresh checkbox states in case settings changed from another control.
    osnapSettingsDialogEl.querySelectorAll('input[data-osnap-mode]').forEach(checkbox => {
        checkbox.checked = !!osnapModes[checkbox.dataset.osnapMode];
    });
    osnapSettingsDialogEl.style.display = 'flex';
}

function closeOsnapSettings() {
    if (osnapSettingsDialogEl) osnapSettingsDialogEl.style.display = 'none';
}

function restoreOsnapModes() {
    try {
        const saved = JSON.parse(localStorage.getItem('safaredge.cad.osnapModes') || 'null');
        if (!saved || typeof saved !== 'object') return;
        Object.keys(SNAP_LABELS).forEach(key => {
            if (typeof saved[key] === 'boolean') osnapModes[key] = saved[key];
        });
    } catch (error) {
        console.warn('[SAFAR EDGE CAD] Could not restore OSNAP settings:', error);
    }
}

function persistOsnapModes() {
    try {
        localStorage.setItem('safaredge.cad.osnapModes', JSON.stringify(osnapModes));
    } catch (error) {
        console.warn('[SAFAR EDGE CAD] Could not save OSNAP settings:', error);
    }
}

function saveCadWorkspacePreferences() {
    try {
        localStorage.setItem(
            'safarEdge.cad.workspacePreferences.v1',
            JSON.stringify({
                osnapOn,
                orthoOn,
                gridSnapOn,
                otrackOn
            })
        );
    } catch (error) {
        console.warn('CAD workspace preferences could not be saved:', error);
    }
}

function updateStatusBar() {
    const set = (id, on, extra) => {
        const b = document.getElementById(id);
        if (!b) return;
        b.style.background = on ? '#007acc' : '#2a2a2a';
        b.style.color = on ? '#fff' : '#ccc';
        if (extra) b.title = extra;
    };
    set('cad-st-osnap', osnapOn, 'Object Snap (F3)');
    set('cad-st-otrack', otrackOn, 'Object Snap Tracking (F11)');
    set('cad-st-ortho', orthoOn, 'Ortho Mode (F8)');
    set('cad-st-gsnap', gridSnapOn, 'Grid Snap (F9)');
    set('cad-st-grid', gridHelper ? gridHelper.visible : true, 'Grid Display (F7)');
}

function toggleOsnap() {
    osnapOn = !osnapOn;
    saveCadWorkspacePreferences();
    if (!osnapOn) hideSnapMarker();
    updateStatusBar();
    notify(`<Object Snap ${osnapOn ? 'on' : 'off'}>`);
}
function toggleOtrack(force) {
    otrackOn = typeof force === 'boolean' ? force : !otrackOn;
    saveCadWorkspacePreferences();
    cancelOtrackAcquisition();
    otrackPoints = [];
    hideOtrackGuide();
    updateStatusBar();
    notify(`<Object Snap Tracking ${otrackOn ? 'on' : 'off'}>`);
    return otrackOn;
}
function toggleOrtho() {
    orthoOn = !orthoOn;
    saveCadWorkspacePreferences();
    updateStatusBar();
    notify(`<Ortho ${orthoOn ? 'on' : 'off'}>`);
}
function toggleGridSnap() {
    gridSnapOn = !gridSnapOn;
    saveCadWorkspacePreferences();
    updateStatusBar();
    notify(`<Snap mode ${gridSnapOn ? 'on' : 'off'}>`);
}

// ==========================================

// Explicit public toggle for the workspace menu.
window.toggleOtrack = toggleOtrack;
