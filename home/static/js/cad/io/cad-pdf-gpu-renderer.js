/* SAFAR EDGE V8 — Incremental PDF vector GPU batch renderer.
 *
 * Original PDF entities remain independent editable CAD objects in drawnObjects.
 * The renderer maintains a per-entity contribution inside spatial cells. When
 * one entity changes, only the cells previously/now occupied by that entity are
 * rebuilt; other cell meshes and their GPU buffers remain untouched.
 * A full rebuild is retained for initial import/recovery and global layer changes.
 */
(function (global) {
    'use strict';

    if (!global.THREE || !global.CAD) {
        console.warn('SAFAR EDGE PDF GPU renderer: Three.js/CAD not ready.');
        return;
    }

    const THREE = global.THREE;
    const CELL_SIZE = 250; // V8.1: finer spatial tiles for this PDF drawing scale
    const records = new Map();                 // CAD object -> { selected }
    const entityCells = new Map();             // CAD object -> Set(cell key)
    const cellEntities = new Map();            // cell key -> Map(CAD object -> geometry contribution)
    const cellMeshes = new Map();              // cell key -> THREE.LineSegments
    const pendingEntities = new Set();
    const pendingCellRebuilds = new Set();
    let batchGroup = null;
    let batchDepth = 0;
    let rebuildQueued = false;
    let fullRebuildQueued = false;
    let rebuildTimer = 0;
    let nextEntityId = 1;
    let lastRebuildMs = 0;
    let lastSegmentCount = 0;
    let lastBatchCount = 0;
    let fullRebuildCount = 0;
    let incrementalFlushCount = 0;
    let lastUpdatedEntityCount = 0;
    let lastUpdatedCellCount = 0;
    let lastUpdateMode = 'initial';
    let lastSubrangeEntityCount = 0;
    let lastCellRebuildEntityCount = 0;

    function getScene() {
        try { return global.CAD.createContext().getScene(); }
        catch (_) { return global.scene || null; }
    }

    function ensureGroup() {
        const scene = getScene();
        if (!scene) return null;
        if (!batchGroup) {
            batchGroup = new THREE.Group();
            batchGroup.name = 'SAFAR_EDGE_PDF_GPU_BATCHES';
            batchGroup.renderOrder = 5;
            scene.add(batchGroup);
        } else if (batchGroup.parent !== scene) scene.add(batchGroup);
        return batchGroup;
    }

    // Ordinary imported PDF paths are native CAD scene entities. Keep this
    // optional batch renderer opt-in only, so it cannot silently divert normal
    // editable PDF LINE/POLYLINE objects away from the standard CAD pipeline.
    function isPdfLine(object) {
        return !!(object && object.userData && object.userData.pdfGpuBatch === true &&
            object.userData.importedPDF && object.geometry && object.geometry.attributes &&
            object.geometry.attributes.position && !object.isSprite);
    }

    function getObjectColor(object) {
        const material = Array.isArray(object.material) ? object.material[0] : object.material;
        const source = material && material.color && material.color.isColor
            ? material.color.clone() : new THREE.Color(0xffffff);
        // PDF GPU batches store colour in per-vertex buffers, not material uniforms.
        // Apply the same drawing-only appearance transform while building batch data.
        const appearance = global.SafarEdgeDrawingAppearance;
        if (appearance && typeof appearance.adjustColor === 'function') {
            return appearance.adjustColor(source);
        }
        return source;
    }

    function disposeMesh(mesh) {
        if (!mesh) return;
        if (mesh.parent) mesh.parent.remove(mesh);
        if (mesh.geometry) mesh.geometry.dispose();
        if (mesh.material) {
            (Array.isArray(mesh.material) ? mesh.material : [mesh.material])
                .forEach(material => material.dispose());
        }
    }

    function removeCellContribution(object, affected) {
        const previous = entityCells.get(object);
        if (!previous) return;
        previous.forEach(key => {
            const entries = cellEntities.get(key);
            if (entries) {
                const contribution = entries.get(object);
                if (contribution) lastSegmentCount -= contribution.count;
                entries.delete(object);
                if (!entries.size) cellEntities.delete(key);
            }
            affected.add(key);
        });
        entityCells.delete(object);
    }

    function buildContribution(object) {
        if (!isPdfLine(object) || object.visible === false) return null;
        const attribute = object.geometry.attributes.position;
        if (!attribute || attribute.count < 2) return null;

        object.updateMatrix();
        object.updateMatrixWorld(true);
        const matrix = object.matrixWorld;
        const color = getObjectColor(object);
        const cells = new Map();
        const p0 = new THREE.Vector3();
        const p1 = new THREE.Vector3();

        for (let i = 0; i < attribute.count - 1; i++) {
            p0.fromBufferAttribute(attribute, i).applyMatrix4(matrix);
            p1.fromBufferAttribute(attribute, i + 1).applyMatrix4(matrix);
            const mx = (p0.x + p1.x) * 0.5;
            const my = (p0.y + p1.y) * 0.5;
            const key = Math.floor(mx / CELL_SIZE) + ':' + Math.floor(my / CELL_SIZE);
            let cell = cells.get(key);
            if (!cell) { cell = { positions: [], colors: [], count: 0 }; cells.set(key, cell); }
            cell.positions.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z);
            cell.colors.push(color.r, color.g, color.b, color.r, color.g, color.b);
            cell.count++;
        }
        return cells;
    }

    function rebuildCell(key) {
        const group = ensureGroup();
        if (!group) return;
        disposeMesh(cellMeshes.get(key));
        cellMeshes.delete(key);

        const entries = cellEntities.get(key);
        if (!entries || !entries.size) {
            lastBatchCount = cellMeshes.size;
            return;
        }

        let positionLength = 0, colorLength = 0, segmentCount = 0;
        let segmentOffset = 0;
        entries.forEach(part => {
            part.offset = segmentOffset;
            segmentOffset += part.count;
            positionLength += part.positions.length;
            colorLength += part.colors.length;
            segmentCount += part.count;
        });
        const positions = new Float32Array(positionLength);
        const colors = new Float32Array(colorLength);
        let pOffset = 0, cOffset = 0;
        entries.forEach(part => {
            positions.set(part.positions, pOffset); pOffset += part.positions.length;
            colors.set(part.colors, cOffset); cOffset += part.colors.length;
        });

        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        geometry.computeBoundingSphere();
        const material = new THREE.LineBasicMaterial({
            vertexColors: true, transparent: false, depthTest: true,
            depthWrite: false, toneMapped: false
        });
        const mesh = new THREE.LineSegments(geometry, material);
        mesh.name = 'SAFAR_EDGE_PDF_BATCH_' + key;
        mesh.frustumCulled = true;
        mesh.renderOrder = 5;
        mesh.userData = { safarPdfGpuBatch: true, cell: key, segmentCount };
        group.add(mesh);
        cellMeshes.set(key, mesh);
        lastBatchCount = cellMeshes.size;
    }

    function markAttributeRange(attribute, floatOffset, floatCount) {
        if (typeof attribute.addUpdateRange === 'function') {
            // Do not clear earlier ranges: several entities can be edited in
            // one animation frame and all of their ranges must reach the GPU.
            attribute.addUpdateRange(floatOffset, floatCount);
        } else if (attribute.updateRange) {
            // Three.js r128 uses one updateRange per attribute. Merge multiple
            // edits in the same frame into their smallest covering range.
            const range = attribute.updateRange;
            if (range.count < 0) {
                range.offset = floatOffset;
                range.count = floatCount;
            } else {
                const start = Math.min(range.offset, floatOffset);
                const end = Math.max(range.offset + range.count, floatOffset + floatCount);
                range.offset = start;
                range.count = end - start;
            }
        }
        attribute.needsUpdate = true;
    }

    function expandBoundingSphere(mesh, positions) {
        if (!mesh || !mesh.geometry || !mesh.geometry.boundingSphere) return;
        const sphere = mesh.geometry.boundingSphere;
        const center = sphere.center;
        let radiusSq = sphere.radius * sphere.radius;
        for (let i = 0; i < positions.length; i += 3) {
            const dx = positions[i] - center.x;
            const dy = positions[i + 1] - center.y;
            const dz = positions[i + 2] - center.z;
            radiusSq = Math.max(radiusSq, dx * dx + dy * dy + dz * dz);
        }
        // Keep a conservative sphere. It can grow during edits but never becomes
        // too small and incorrectly culls a moved entity from the viewport.
        sphere.radius = Math.sqrt(radiusSq);
    }

    function refreshEntityNow(object, deferredCells) {
        if (!records.has(object)) return null;
        const record = records.get(object);
        const oldKeys = entityCells.get(object) || new Set();
        const nextContribution = record && !record.selected
            ? (buildContribution(object) || new Map()) : new Map();
        const nextKeys = new Set(nextContribution.keys());

        // Fast path: same cells and same segment counts. Patch only this entity's
        // reserved vertex ranges in the existing GPU buffers; do not recreate a
        // cell mesh or upload the other entities in that cell.
        let canPatchInPlace = oldKeys.size === nextKeys.size;
        if (canPatchInPlace) {
            for (const key of oldKeys) {
                if (!nextKeys.has(key)) { canPatchInPlace = false; break; }
                const entries = cellEntities.get(key);
                const oldPart = entries && entries.get(object);
                const newPart = nextContribution.get(key);
                if (!oldPart || !newPart || oldPart.count !== newPart.count) {
                    canPatchInPlace = false;
                    break;
                }
            }
        }

        if (canPatchInPlace && oldKeys.size) {
            oldKeys.forEach(key => {
                const entries = cellEntities.get(key);
                const oldPart = entries.get(object);
                const newPart = nextContribution.get(key);
                newPart.offset = oldPart.offset;
                entries.set(object, newPart);
                const mesh = cellMeshes.get(key);
                const positionAttribute = mesh.geometry.attributes.position;
                const colorAttribute = mesh.geometry.attributes.color;
                const positionOffset = oldPart.offset * 6;
                const colorOffset = oldPart.offset * 6;
                positionAttribute.array.set(newPart.positions, positionOffset);
                colorAttribute.array.set(newPart.colors, colorOffset);
                markAttributeRange(positionAttribute, positionOffset, newPart.positions.length);
                markAttributeRange(colorAttribute, colorOffset, newPart.colors.length);
                expandBoundingSphere(mesh, newPart.positions);
            });
            return { cells: oldKeys.size, mode: 'subrange' };
        }

        const affected = new Set();
        removeCellContribution(object, affected);
        nextContribution.forEach((part, key) => {
            let entries = cellEntities.get(key);
            if (!entries) { entries = new Map(); cellEntities.set(key, entries); }
            entries.set(object, part);
            let keys = entityCells.get(object);
            if (!keys) { keys = new Set(); entityCells.set(object, keys); }
            keys.add(key);
            affected.add(key);
            lastSegmentCount += part.count;
        });
        if (deferredCells) affected.forEach(key => deferredCells.add(key));
        else affected.forEach(rebuildCell);
        return { cells: affected.size, mode: 'cell-rebuild' };
    }

    function flushIncremental() {
        rebuildQueued = false;
        if (batchDepth) return;
        if (fullRebuildQueued) {
            fullRebuildQueued = false;
            pendingEntities.clear();
            rebuild();
            return;
        }

        const started = global.performance && global.performance.now
            ? global.performance.now() : Date.now();
        const MAX_ENTITIES_PER_FRAME = 120;
        const MAX_CELLS_PER_FRAME = 60;
        const objects = [];
        const iterator = pendingEntities.values();
        while (objects.length < MAX_ENTITIES_PER_FRAME) {
            const next = iterator.next();
            if (next.done) break;
            objects.push(next.value);
        }
        objects.forEach(object => pendingEntities.delete(object));

        const affectedCells = pendingCellRebuilds;
        let subrangeCount = 0, cellRebuildCount = 0;
        objects.forEach(object => {
            const result = refreshEntityNow(object, affectedCells);
            if (!result) return;
            if (result.mode === 'subrange') subrangeCount++;
            else if (result.mode === 'cell-rebuild') cellRebuildCount++;
        });

        let rebuiltCells = 0;
        const cellIterator = affectedCells.values();
        while (rebuiltCells < MAX_CELLS_PER_FRAME) {
            const next = cellIterator.next();
            if (next.done) break;
            const key = next.value;
            affectedCells.delete(key);
            rebuildCell(key);
            rebuiltCells++;
        }

        incrementalFlushCount++;
        lastUpdatedEntityCount = objects.length;
        lastUpdatedCellCount = rebuiltCells;
        lastSubrangeEntityCount = subrangeCount;
        lastCellRebuildEntityCount = cellRebuildCount;
        lastUpdateMode = pendingEntities.size || affectedCells.size
            ? 'incremental-progressive'
            : (cellRebuildCount ? 'incremental-cell-rebuild' :
                (subrangeCount ? 'incremental-subrange' : 'incremental-noop'));
        lastRebuildMs = ((global.performance && global.performance.now)
            ? global.performance.now() : Date.now()) - started;
        lastBatchCount = cellMeshes.size;

        if (pendingEntities.size || affectedCells.size) {
            rebuildQueued = true;
            global.requestAnimationFrame(flushIncremental);
        }
    }

    function scheduleIncremental(object) {
        if (!records.has(object)) return;
        pendingEntities.add(object);
        if (batchDepth || rebuildQueued) return;
        rebuildQueued = true;
        global.requestAnimationFrame(flushIncremental);
    }

    function scheduleRebuild(delay) {
        // A layer/visibility change invalidates all PDF contributions, but a
        // synchronous full rebuild can freeze the browser on very large plans.
        // Queue the affected entities and let the bounded incremental flusher
        // refresh them over multiple animation frames instead.
        records.forEach(function (_, object) {
            pendingEntities.add(object);
        });
        if (batchDepth || rebuildQueued) return;
        const queueFlush = function () {
            rebuildTimer = 0;
            if (!rebuildQueued && (pendingEntities.size || pendingCellRebuilds.size)) {
                rebuildQueued = true;
                global.requestAnimationFrame(flushIncremental);
            }
        };
        if (delay > 0) {
            if (rebuildTimer) global.clearTimeout(rebuildTimer);
            rebuildTimer = global.setTimeout(queueFlush, delay);
        } else {
            queueFlush();
        }
    }

    function clearAllBatches() {
        cellMeshes.forEach(disposeMesh);
        cellMeshes.clear();
        cellEntities.clear();
        entityCells.clear();
        pendingCellRebuilds.clear();
        lastSegmentCount = 0;
        lastBatchCount = 0;
    }

    function registerEntity(object) {
        if (!isPdfLine(object)) return false;
        if (!records.has(object)) {
            const data = object.userData || (object.userData = {});
            if (!data.pdfEntityId || Array.from(records.keys()).some(existing =>
                existing !== object && existing.userData &&
                existing.userData.pdfEntityId === data.pdfEntityId)) {
                data.pdfEntityId = 'pdf-' + (nextEntityId++);
            }
            records.set(object, { selected: false });
        }
        const scene = getScene();
        if (scene && object.parent === scene) scene.remove(object);
        scheduleIncremental(object);
        return true;
    }

    function unregisterEntity(object) {
        if (!records.has(object)) return false;
        records.delete(object);
        pendingEntities.delete(object);
        const affected = new Set();
        removeCellContribution(object, affected);
        const scene = getScene();
        if (scene && object.parent === scene) scene.remove(object);
        if (affected.size) {
            affected.forEach(key => pendingCellRebuilds.add(key));
            lastRebuildMs = 0;
            if (!batchDepth && !rebuildQueued) {
                rebuildQueued = true;
                global.requestAnimationFrame(flushIncremental);
            }
        }
        return true;
    }

    function beginImport() { batchDepth++; }
    function endImport() {
        batchDepth = Math.max(0, batchDepth - 1);
        if (!batchDepth && (pendingEntities.size || pendingCellRebuilds.size) && !rebuildQueued) {
            rebuildQueued = true;
            global.requestAnimationFrame(flushIncremental);
        }
    }

    function rebuild() {
        if (batchDepth) return;
        const group = ensureGroup();
        if (!group) return;
        const started = global.performance && global.performance.now
            ? global.performance.now() : Date.now();
        fullRebuildCount++;
        lastUpdateMode = 'full-rebuild';
        lastUpdatedEntityCount = records.size;
        lastUpdatedCellCount = 0;
        clearAllBatches();
        records.forEach((record, object) => {
            if (record.selected) return;
            const contribution = buildContribution(object);
            if (!contribution) return;
            const keys = new Set();
            contribution.forEach((part, key) => {
                let entries = cellEntities.get(key);
                if (!entries) { entries = new Map(); cellEntities.set(key, entries); }
                entries.set(object, part);
                keys.add(key);
                lastSegmentCount += part.count;
            });
            entityCells.set(object, keys);
        });
        Array.from(cellEntities.keys()).forEach(rebuildCell);
        lastBatchCount = cellMeshes.size;
        lastRebuildMs = ((global.performance && global.performance.now)
            ? global.performance.now() : Date.now()) - started;
    }

    function setEntitySelected(object, selected) {
        const record = records.get(object);
        if (!record) return false;
        record.selected = !!selected;
        const scene = getScene();
        if (scene) {
            if (record.selected) {
                if (object.parent !== scene) scene.add(object);
            } else if (object.parent === scene) scene.remove(object);
        }
        scheduleIncremental(object);
        return true;
    }

    function updateSelectionBounds(object) {
        const data = object && object.userData;
        const attribute = object && object.geometry && object.geometry.attributes &&
            object.geometry.attributes.position;
        if (!data || !attribute || !data.importedPDF) return;
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (let i = 0; i < attribute.count; i++) {
            const x = attribute.getX(i), y = attribute.getY(i), z = attribute.getZ(i);
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
            if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        }
        data.pdfSelectionBounds = { minX, minY, minZ, maxX, maxY, maxZ };
    }

    function markDirty(objects) {
        if (!objects) { scheduleRebuild(80); return; }
        const list = Array.isArray(objects) ? objects : [objects];
        list.forEach(object => {
            if (!records.has(object)) return;
            updateSelectionBounds(object);
            scheduleIncremental(object);
        });
    }

    function getStats() {
        return {
            active: true,
            entityCount: records.size,
            batchCount: cellMeshes.size,
            segmentCount: lastSegmentCount,
            rebuildMs: Number(lastRebuildMs.toFixed(2)),
            cellSize: CELL_SIZE,
            updateMode: 'incremental-subrange-with-cell-fallback',
            lastUpdateMode,
            lastSubrangeEntityCount,
            lastCellRebuildEntityCount,
            lastUpdatedEntityCount,
            lastUpdatedCellCount,
            incrementalFlushCount,
            fullRebuildCount,
            pendingEntityCount: pendingEntities.size,
            pendingCellCount: pendingCellRebuilds.size
        };
    }

    const originalAddEntity = global.addEntity;
    if (typeof originalAddEntity === 'function' && !originalAddEntity.__safarPdfGpuWrapped) {
        const wrappedAddEntity = function (object, record) {
            const result = originalAddEntity.apply(this, arguments);
            if (isPdfLine(object)) registerEntity(object);
            return result;
        };
        wrappedAddEntity.__safarPdfGpuWrapped = true;
        global.addEntity = wrappedAddEntity;
    }

    const originalRemoveEntity = global.removeEntity;
    if (typeof originalRemoveEntity === 'function' && !originalRemoveEntity.__safarPdfGpuWrapped) {
        const wrappedRemoveEntity = function (object) {
            unregisterEntity(object);
            return originalRemoveEntity.apply(this, arguments);
        };
        wrappedRemoveEntity.__safarPdfGpuWrapped = true;
        global.removeEntity = wrappedRemoveEntity;
    }

    const originalTranslate = global.translateCadObjects;
    if (typeof originalTranslate === 'function' && !originalTranslate.__safarPdfGpuWrapped) {
        const wrappedTranslate = function (objects) {
            const result = originalTranslate.apply(this, arguments);
            markDirty(objects);
            return result;
        };
        wrappedTranslate.__safarPdfGpuWrapped = true;
        global.translateCadObjects = wrappedTranslate;
    }

    const originalSelectionState = global.setCadObjectSelectedState;
    if (typeof originalSelectionState === 'function' &&
        !originalSelectionState.__safarPdfGpuWrapped) {
        const wrappedSelectionState = function (object, selected) {
            const result = originalSelectionState.apply(this, arguments);
            setEntitySelected(object, selected);
            return result;
        };
        wrappedSelectionState.__safarPdfGpuWrapped = true;
        global.setCadObjectSelectedState = wrappedSelectionState;
    }

    const dimensionApi = global.CAD.Dimension;
    if (dimensionApi && typeof dimensionApi.applyLayerStates === 'function' &&
        !dimensionApi.applyLayerStates.__safarPdfGpuWrapped) {
        const applyAllLayers = dimensionApi.applyLayerStates;
        dimensionApi.applyLayerStates = function () {
            const result = applyAllLayers.apply(this, arguments);
            scheduleRebuild(80);
            return result;
        };
        dimensionApi.applyLayerStates.__safarPdfGpuWrapped = true;
    }

    global.SafarEdgePdfGpuRenderer = {
        beginImport, endImport, registerEntity, unregisterEntity,
        setEntitySelected, markDirty, rebuild, getStats
    };
    console.info('SAFAR EDGE PDF GPU renderer ready (incremental cell updates).');
})(window);
