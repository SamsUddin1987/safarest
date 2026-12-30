
/* =========================================================
   SAFAR EDGE — LOCAL PROJECT FILE SYSTEM
   Native file extension: .est
   Storage: User's local computer (no server upload)
   ========================================================= */

(function (global) {
    'use strict';

    const FORMAT_ID = 'safaredge.est';
    const FORMAT_MAGIC = 'SAFAREDGE_EST';
    // Version 2 adds drawing-level shared PDF vector material definitions.
    // Version 1 projects remain readable because sharedMaterials is optional.
    const FORMAT_VERSION = 2;

    let currentFileHandle = null;
    let currentFileName = '';
    let currentProjectId = null;
    let temporaryFileHandle = null;
    let temporaryFileName = '';
    let temporaryStorageMode = 'unavailable';

    function createProjectId() {
        if (global.crypto && typeof global.crypto.randomUUID === 'function') {
            return global.crypto.randomUUID();
        }
        return 'safar-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
    }
    let isDirty = false;
    let openInput = null;

    // AutoSave writes directly to the active .est file when the browser
    // grants write access. Otherwise it keeps a local IndexedDB recovery copy.
    const RECOVERY_DB_NAME = 'SAFAREDGE_PROJECT_RECOVERY';
    const RECOVERY_STORE_NAME = 'snapshots';
    const RECOVERY_KEY = 'active-project';
    const PERSISTED_FILE_HANDLE_KEY = 'active-file-handle';
    const ACTIVE_PROJECT_META_KEY = 'active-project-meta';
    const RECENT_FILE_HANDLES_KEY = 'recent-file-handles';
    const AUTOSAVE_INTERVAL_KEY = 'safaredge.autosave.intervalSeconds';
    const DEFAULT_AUTOSAVE_SECONDS = 60;
    let autoSaveTimer = null;
    let autoSaveDebounceTimer = null;
    let autoSaveInProgress = false;
    let isRestoringProject = false;
    let dirtyVersion = 0;
    let lastAutoSavedVersion = 0;
    let recoveryNoticeShown = false;
    let recoveryDbPromise = null;
    let startupMode = 'pending';
    const FRESH_LAUNCH_QUERY_KEY = 'safarEdgeCadLaunch';

    const RECOVERY_SESSION_ID =
    (global.crypto && typeof global.crypto.randomUUID === 'function')
        ? global.crypto.randomUUID()
        : 'recovery-' + Date.now() + '-' + Math.random().toString(36).slice(2);

    function consumeFreshLaunchFlag() {
        try {
            const currentUrl = new URL(global.location.href);
            const isFresh = currentUrl.searchParams.get(FRESH_LAUNCH_QUERY_KEY) === 'fresh';
            if (isFresh) {
                // Consume the launch marker before any asynchronous startup work.
                // Removing it from the address bar ensures Ctrl+F5 / reload
                // follows the normal restore path instead of creating another blank drawing.
                currentUrl.searchParams.delete(FRESH_LAUNCH_QUERY_KEY);
                global.history.replaceState(
                    global.history.state,
                    '',
                    currentUrl.pathname + currentUrl.search + currentUrl.hash
                );
            }
            return isFresh;
        } catch (error) {
            console.warn('SAFAR EDGE: could not read/consume the CAD launch URL marker:', error);
            return false;
        }
    }

    // Capture the one-time launch intent synchronously, before page load handlers
    // or recovery timers can run. A hard refresh sees the cleaned URL and restores.
    const freshHomeLaunchRequested = consumeFreshLaunchFlag();

    function getContext() {
        if (!global.CAD || typeof global.CAD.createContext !== 'function') {
            throw new Error('CAD engine is not initialized.');
        }
        return global.CAD.createContext();
    }

    function cloneJSON(value) {
        return JSON.parse(JSON.stringify(value));
    }

    // Path Extrusion creates THREE.ExtrudeGeometry with a CurvePath in its
    // constructor parameters. Three.js r128 ObjectLoader cannot reliably
    // reconstruct that CurvePath from Object3D.toJSON(). Persist the finished
    // vertices as ordinary BufferGeometry instead; the mesh no longer needs
    // its construction-time Shape or CurvePath to render.
    function bufferGeometryJSON(geometry, uuid) {
        if (!geometry || !global.THREE || !global.THREE.BufferGeometry) {
            throw new Error('Cannot serialize Path Extrusion: Three.js BufferGeometry is unavailable.');
        }
        const buffer = new global.THREE.BufferGeometry();
        buffer.copy(geometry);
        const json = buffer.toJSON();
        json.uuid = uuid || geometry.uuid;
        json.type = 'BufferGeometry';
        if (geometry.name) json.name = geometry.name;
        if (geometry.userData && Object.keys(geometry.userData).length) {
            json.userData = cloneJSON(geometry.userData);
        }
        buffer.dispose();
        return json;
    }

    function serializeEntity(object) {
        // Object3D.toJSON() delegates to ExtrudeGeometry.toJSON(). In Three.js
        // r128 that method calls parameters.extrudePath.toJSON() whenever the
        // parameter exists. Older/live Path Extrusion meshes may still hold a
        // CurvePath without a toJSON method, so temporarily remove that
        // construction-only parameter while serializing. The finished sweep
        // vertices are preserved below as BufferGeometry, and the live
        // geometry parameters are restored immediately afterwards.
        const geometries = new Map();
        const derivedGeometryIds = new Set();
        const strippedExtrudePaths = [];
        if (object && typeof object.traverse === 'function') {
            object.traverse(function (child) {
                if (!child) return;
                const isDerivedEdge =
                    child !== object &&
                    child.userData &&
                    child.userData.isCadSolidEdges;
                if (child.geometry && child.geometry.uuid) {
                    if (isDerivedEdge) derivedGeometryIds.add(child.geometry.uuid);
                    else geometries.set(child.geometry.uuid, child.geometry);
                }
                const geometry = child.geometry;

                if (geometry && geometry.type === 'ExtrudeGeometry' && geometry.parameters) {

                    // Three.js r128 stores extrudePath inside parameters.options.
                    const options = geometry.parameters.options;

                    if (
                        options &&
                        Object.prototype.hasOwnProperty.call(options, 'extrudePath')
                    ) {
                        strippedExtrudePaths.push({
                            target: options,
                            value: options.extrudePath
                        });

                        delete options.extrudePath;
                    }

                    // Also handle older geometries that stored it directly.
                    if (
                        Object.prototype.hasOwnProperty.call(
                            geometry.parameters,
                            'extrudePath'
                        )
                    ) {
                        strippedExtrudePaths.push({
                            target: geometry.parameters,
                            value: geometry.parameters.extrudePath
                        });

                        delete geometry.parameters.extrudePath;
                    }
                }
            });
        }

        let json;
        const wideLineSerialization = global.SafarEdgeWideLines &&
            typeof global.SafarEdgeWideLines.beginSerialization === 'function'
            ? global.SafarEdgeWideLines.beginSerialization(object)
            : null;
        try {
            json = object.toJSON();
        } finally {
            if (wideLineSerialization && global.SafarEdgeWideLines &&
                typeof global.SafarEdgeWideLines.endSerialization === 'function') {
                global.SafarEdgeWideLines.endSerialization(wideLineSerialization);
            }
            strippedExtrudePaths.forEach(function (item) {
                item.target.extrudePath = item.value;
            });
        }

        // SAFAR EDGE FIX:
        // Explicitly preserve authoritative CAD entity metadata.
        // This ensures Custom colour overrides survive .est save and reload.
        if (json && json.object && object.userData) {
            json.object.userData = cloneJSON(object.userData);
        }

        if (!Array.isArray(json.geometries) || !object.traverse) return json;

        // Solid outlines are derived display helpers. They are rebuilt from
        // the authoritative solid mesh after load, so do not persist them.
        function removeDerivedChildren(node) {
            if (!node || !Array.isArray(node.children)) return;
            node.children = node.children.filter(function (child) {
                const data = child && child.userData;
                return !(data && data.isCadSolidEdges) &&
                    !(child && child.name === 'SAFAR_EDGE_SOLID_OUTLINES');
            });
            node.children.forEach(removeDerivedChildren);
        }
        removeDerivedChildren(json.object);

        json.geometries = json.geometries
            .filter(function (entry) {
                return entry && !derivedGeometryIds.has(entry.uuid);
            })
            .map(function (entry) {
                if (!entry || entry.type !== 'ExtrudeGeometry') return entry;
                const liveGeometry = geometries.get(entry.uuid);
                if (!liveGeometry || !liveGeometry.getAttribute || !liveGeometry.getAttribute('position')) {
                    throw new Error('Path Extrusion geometry is missing its vertex data; recreate the sweep before saving.');
                }
                return bufferGeometryJSON(liveGeometry, entry.uuid);
            });

        // Shape construction data is unnecessary once the finished sweep has
        // been baked into BufferGeometry.
        if (!json.geometries.some(function (entry) { return entry.type === 'ExtrudeGeometry'; })) {
            delete json.shapes;
        }
        return json;
    }

    function removeSerializedEdgeHelpers(entityJSON) {
        if (!entityJSON || !entityJSON.object) return;
        const helperIds = new Set();
        (entityJSON.geometries || []).forEach(function (entry) {
            if (entry && entry.type === 'EdgesGeometry') helperIds.add(entry.uuid);
        });
        function clean(node) {
            if (!node || !Array.isArray(node.children)) return;
            node.children = node.children.filter(function (child) {
                const data = child && child.userData;
                const isHelper = (data && data.isCadSolidEdges) ||
                    (child && child.name === 'SAFAR_EDGE_SOLID_OUTLINES') ||
                    (child && child.name === 'SAFAR_EDGE_WIDE_LINE_VISUAL') ||
                    (data && data.safarWideLineVisual === true) ||
                    (child && helperIds.has(child.geometry));
                return !isHelper;
            });
            node.children.forEach(clean);
        }
        clean(entityJSON.object);
        entityJSON.geometries = (entityJSON.geometries || []).filter(function (entry) {
            return entry && entry.type !== 'EdgesGeometry' && !helperIds.has(entry.uuid);
        });

        // Earlier wide-line builds serialized their hidden display-only material
        // clone. That clone is not authoritative CAD state. Restore normal native
        // line-material visibility so older .est files remain drawable on reload.
        const materialById = new Map((entityJSON.materials || []).map(function (material) {
            return [material.uuid, material];
        }));
        function restoreLineMaterials(node) {
            if (!node) return;
            if (node.type === 'Line' || node.type === 'LineSegments' || node.type === 'LineLoop') {
                const ids = Array.isArray(node.material) ? node.material : [node.material];
                ids.forEach(function (id) {
                    const material = materialById.get(id);
                    if (!material) return;
                    material.visible = true;
                    material.colorWrite = true;
                });
            }
            (node.children || []).forEach(restoreLineMaterials);
        }
        restoreLineMaterials(entityJSON.object);
    }

    // Migrate .est files written before Path Extrusion was normalized to
    // BufferGeometry. The legacy file stores the original Shape and path
    // coordinates, so rebuild the sweep once, then hand ObjectLoader a plain
    // BufferGeometry definition. This also repairs files saved by the earlier
    // workaround that removed geometry.parameters.extrudePath.
    function shapeFromLegacyJSON(shapeData) {
        if (!shapeData || !Array.isArray(shapeData.curves) || !shapeData.curves.length) {
            throw new Error('Legacy Path Extrusion file is missing its profile shape data.');
        }
        const shape = new global.THREE.Shape();
        const curves = shapeData.curves;
        const first = curves[0];
        if (!first || !Array.isArray(first.v1)) {
            throw new Error('Legacy Path Extrusion profile contains an unsupported curve.');
        }
        shape.moveTo(Number(first.v1[0]), Number(first.v1[1]));
        curves.forEach(function (curve) {
            if (!curve || curve.type !== 'LineCurve' || !Array.isArray(curve.v2)) {
                throw new Error('Legacy Path Extrusion profile contains a curve type that cannot be migrated safely.');
            }
            shape.lineTo(Number(curve.v2[0]), Number(curve.v2[1]));
        });
        (shapeData.holes || []).forEach(function (holeData) {
            if (!holeData || !Array.isArray(holeData.curves) || !holeData.curves.length) return;
            const hole = new global.THREE.Path();
            const holeCurves = holeData.curves;
            if (!Array.isArray(holeCurves[0].v1)) return;
            hole.moveTo(Number(holeCurves[0].v1[0]), Number(holeCurves[0].v1[1]));
            holeCurves.forEach(function (curve) {
                if (curve.type !== 'LineCurve' || !Array.isArray(curve.v2)) {
                    throw new Error('Legacy Path Extrusion hole contains an unsupported curve type.');
                }
                hole.lineTo(Number(curve.v2[0]), Number(curve.v2[1]));
            });
            shape.holes.push(hole);
        });
        return shape;
    }

    function pathFromLegacyJSON(pathData) {
        if (!pathData || !Array.isArray(pathData.curves) || !pathData.curves.length) {
            throw new Error('Legacy Path Extrusion file is missing its path coordinates.');
        }
        const path = new global.THREE.CurvePath();
        pathData.curves.forEach(function (curve) {
            if (!curve || curve.type !== 'LineCurve3' || !Array.isArray(curve.v1) || !Array.isArray(curve.v2)) {
                throw new Error('Legacy Path Extrusion contains an unsupported path curve. Use an open polyline path.');
            }
            path.add(new global.THREE.LineCurve3(
                new global.THREE.Vector3().fromArray(curve.v1),
                new global.THREE.Vector3().fromArray(curve.v2)
            ));
        });
        return path;
    }

    function migrateLegacyExtrusionGeometries(entityJSON) {
        if (!entityJSON || !Array.isArray(entityJSON.geometries)) return;
        entityJSON.geometries = entityJSON.geometries.map(function (entry) {
            if (!entry || entry.type !== 'ExtrudeGeometry') return entry;
            const shapeId = Array.isArray(entry.shapes) ? entry.shapes[0] : null;
            const shapeData = (entityJSON.shapes || []).find(function (item) {
                return item && item.uuid === shapeId;
            });
            const options = entry.options || {};
            const shape = shapeFromLegacyJSON(shapeData);
            const path = pathFromLegacyJSON(options.extrudePath);
            const geometry = new global.THREE.ExtrudeGeometry(shape, {
                steps: Math.max(8, Math.min(128, (options.extrudePath.curves.length || 1) * 8)),
                bevelEnabled: false,
                curveSegments: 24,
                extrudePath: path
            });
            geometry.computeVertexNormals();
            geometry.computeBoundingBox();
            geometry.computeBoundingSphere();
            const result = bufferGeometryJSON(geometry, entry.uuid);
            geometry.dispose();
            return result;
        });
    }

    function normalizeSpreadsheetSheets(sheets) {
        if (!Array.isArray(sheets)) return [];

        const normalized = sheets
            .filter(function (sheet) {
                return sheet && typeof sheet === 'object' && !Array.isArray(sheet);
            })
            .map(function (sheet, index) {
                const item = cloneJSON(sheet);

                // Luckysheet requires config to be an object on EVERY sheet.
                // Older/recovery workbooks can contain null or missing config.
                if (!item.config || typeof item.config !== 'object' || Array.isArray(item.config)) {
                    item.config = {};
                }

                // Merge settings are also expected to be an object. Preserve
                // valid merge definitions and discard only malformed entries.
                const merge = item.config.merge;
                if (!merge || typeof merge !== 'object' || Array.isArray(merge)) {
                    item.config.merge = {};
                } else {
                    const validMerge = {};
                    Object.keys(merge).forEach(function (key) {
                        const cell = merge[key];
                        if (!cell || typeof cell !== 'object' || Array.isArray(cell)) return;
                        const r = Number(cell.r);
                        const c = Number(cell.c);
                        const rs = Number(cell.rs);
                        const cs = Number(cell.cs);
                        if (
                            Number.isInteger(r) && r >= 0 &&
                            Number.isInteger(c) && c >= 0 &&
                            Number.isInteger(rs) && rs > 0 &&
                            Number.isInteger(cs) && cs > 0
                        ) {
                            validMerge[key] = { ...cell, r: r, c: c, rs: rs, cs: cs };
                        }
                    });
                    item.config.merge = validMerge;
                }

                // A worksheet must have a stable identity and an initial cell
                // collection. Do not replace runtime `data` when it is present.
                if (item.index === undefined || item.index === null || item.index === '') {
                    item.index = 'sheet_' + (index + 1);
                }
                if (item.name === undefined || item.name === null || item.name === '') {
                    item.name = 'Sheet' + (index + 1);
                }
                if (item.order === undefined || item.order === null || item.order === '') {
                    item.order = index;
                }
                if (item.status === undefined || item.status === null) {
                    item.status = index === 0 ? 1 : 0;
                }
                if (!Array.isArray(item.celldata) && !Array.isArray(item.data)) {
                    item.celldata = [];
                }

                return item;
            });

        // At least one sheet must be active. Preserve existing active status
        // whenever the workbook already contains one.
        if (normalized.length && !normalized.some(function (sheet) {
            return Number(sheet.status) === 1;
        })) {
            normalized[0].status = 1;
        }

        return normalized;
    }

    function getSpreadsheetSheets() {
        if (
            !global.luckysheet ||
            typeof global.luckysheet.getAllSheets !== 'function'
        ) {
            return [];
        }

        // Save a structurally safe workbook while retaining existing cells,
        // formatting, valid merges, dimensions and other sheet properties.
        return normalizeSpreadsheetSheets(global.luckysheet.getAllSheets());
    }

    function viewportStorageKey() {
        return 'safaredge.viewport.' + (currentProjectId || 'unsaved-workspace');
    }

    // Store viewport navigation synchronously. Unlike drawing AutoSave, this
    // must survive Ctrl+Shift+R even when no drawing entity was edited.
    function persistViewportState() {
        try {
            const camera = getContext().getCamera();
            if (!camera) return false;
            const data = {
                version: 2,
                camera: getCameraData(),
                viewMode: global.SafarEdge3D &&
                    typeof global.SafarEdge3D.getMode === 'function'
                    ? global.SafarEdge3D.getMode() : '3D',
                navigation3D: global.SafarEdge3D &&
                    typeof global.SafarEdge3D.getNavigationState === 'function'
                    ? global.SafarEdge3D.getNavigationState() : null,
                savedAt: Date.now()
            };
            global.localStorage.setItem(viewportStorageKey(), JSON.stringify(data));
            return true;
        } catch (error) {
            console.warn('SAFAR EDGE: viewport state could not be saved:', error);
            return false;
        }
    }

    function restoreViewportState() {
        try {
            const raw = global.localStorage.getItem(viewportStorageKey());
            if (!raw) return false;
            const data = JSON.parse(raw);
            if (!data || !data.camera) return false;
            restoreCamera(data.camera);
            if (global.SafarEdge3D &&
                typeof global.SafarEdge3D.restoreNavigationState === 'function') {
                global.SafarEdge3D.restoreNavigationState(data.navigation3D || null);
            }
            const camera = getContext().getCamera();
            if (camera) {
                camera.updateProjectionMatrix();
                camera.updateMatrixWorld(true);
            }
            if (global.SafarEdge3D && typeof global.SafarEdge3D.syncStandardViewFromCamera === 'function' &&
                !(data.navigation3D && data.navigation3D.activeStandardView)) {
                global.SafarEdge3D.syncStandardViewFromCamera();
            }
            return true;
        } catch (error) {
            console.warn('SAFAR EDGE: viewport state could not be restored:', error);
            return false;
        }
    }

    function bindViewportPersistence() {
        const bind = function () {
            const canvas = document.querySelector('#cad-canvas-container canvas');
            const saveAfterInteraction = function () {
                // Wait until the navigation handler has completed its camera update.
                global.requestAnimationFrame(() => persistViewportState());
            };
            if (canvas && canvas.dataset.safarViewportPersistenceBound !== '1') {
                canvas.dataset.safarViewportPersistenceBound = '1';
                ['pointerup', 'mouseup', 'wheel', 'touchend'].forEach(type => {
                    canvas.addEventListener(type, saveAfterInteraction, { capture: true, passive: true });
                });
            }
            // The standard-view buttons are created inside this actual side-panel
            // navigation element, not #safar-3d-navigation. The custom event also
            // covers late-created controls and guarantees persistence after the
            // camera has changed.
            const navigation = document.getElementById('safar-cad-side-panel-navigation');
            if (navigation && navigation.dataset.safarViewportPersistenceBound !== '1') {
                navigation.dataset.safarViewportPersistenceBound = '1';
                navigation.addEventListener('click', saveAfterInteraction, true);
            }
            if (!document.documentElement.dataset.safarStandardViewPersistenceBound) {
                document.documentElement.dataset.safarStandardViewPersistenceBound = '1';
                document.addEventListener('safar:standard-view-changed', saveAfterInteraction, true);
            }
        };
        bind();
        global.addEventListener('load', bind, { once: true });
        global.addEventListener('pageshow', bind);
    }

    function getCameraData() {
        const camera = getContext().getCamera();

        if (!camera) return null;

        return {
            position: camera.position.toArray(),
            rotation: camera.rotation.toArray(),
            quaternion: camera.quaternion ? camera.quaternion.toArray() : null,
            up: camera.up ? camera.up.toArray() : null,
            zoom: camera.zoom,
            near: camera.near,
            far: camera.far
        };
    }

    function buildProjectData() {
        if (!currentProjectId) currentProjectId = createProjectId();
        const context = getContext();
        const state = context.getState();
        const objects = context.getObjects();

        const sharedImagesById = new Map();
        const sharedPdfMaterialsBySignature = new Map();
        // ISO dimensions are temporary analysis marks, not drawing content.
        // Exclude them from manual saves, autosaves and recovery snapshots.
        const persistentObjects = objects.filter(object => !(object && object.userData &&
            object.userData.type === 'dimension' &&
            object.userData.isIsoTemporaryDimension === true));
        const entities = persistentObjects.map((object, index) => {
            if (!object || typeof object.toJSON !== 'function') {
                throw new Error(
                    `Drawing entity ${index + 1} cannot be serialized.`
                );
            }

            const entityJSON = serializeEntity(object);
            // Three.js Object3D.toJSON() embeds every referenced image in
            // every entity. Textured solids often share the same four image
            // assets, so store each image once at drawing level instead.
            (entityJSON.images || []).forEach(function (image) {
                if (image && image.uuid && !sharedImagesById.has(image.uuid)) {
                    sharedImagesById.set(image.uuid, image);
                }
            });
            delete entityJSON.images;

            // Deduplicate identical PDF vector materials.
            deduplicatePdfVectorMaterials(
                entityJSON,
                sharedPdfMaterialsBySignature
            );

            return entityJSON;
        });
        const sharedImages = Array.from(sharedImagesById.values());

        const sharedMaterials =
            Array.from(sharedPdfMaterialsBySignature.values());

        return {
            magic: FORMAT_MAGIC,
            format: 'SAFAR EDGE Project',
            formatId: FORMAT_ID,
            formatVersion: FORMAT_VERSION,

            project: {
                id: currentProjectId,
                name: currentFileName.replace(/\.est$/i, '') || 'Untitled',
                createdAt: new Date().toISOString(),
                modifiedAt: new Date().toISOString(),
                workspace: global.SafarEdgeSplitView &&
                    typeof global.SafarEdgeSplitView.getProjectSettings === 'function'
                    ? global.SafarEdgeSplitView.getProjectSettings()
                    : { splitViewEnabled: false, splitRatio: 0.5 }
            },

            drawing: {
                units: state.units,
                precision: state.precision,
                limits: state.limits,
                dimensionSettings: global.CAD.Dimension.getSettings(),
                camera: getCameraData(),
                viewMode: global.SafarEdge3D && typeof global.SafarEdge3D.getMode === 'function'
                    ? global.SafarEdge3D.getMode() : '2D',
                navigation3D: global.SafarEdge3D && typeof global.SafarEdge3D.getNavigationState === 'function'
                    ? global.SafarEdge3D.getNavigationState() : null,
                entities: entities,
                sharedImages: sharedImages,
                sharedMaterials: sharedMaterials
            },

            spreadsheet: {
                sheets: getSpreadsheetSheets()
            },

            // SAFAR EDGE Structural Component Library
            componentLibrary: global.SafarEdgeComponentLibrary &&
                typeof global.SafarEdgeComponentLibrary.getData === 'function'
                ? global.SafarEdgeComponentLibrary.getData()
                : null
        };
    }

    // PDF vector entities often have identical materials but different Three.js
    // UUIDs. Store each equivalent, texture-free PDF vector material once at
    // drawing level, and rewrite entity material references to its shared UUID.
    //
    // Runtime entities are still parsed independently, so editing one entity's
    // material after opening does not change another entity's material.

    function stableMaterialValue(value) {
        if (Array.isArray(value)) {
            return value.map(stableMaterialValue);
        }

        if (value && typeof value === 'object') {
            const result = {};

            Object.keys(value).sort().forEach(function (key) {
                result[key] = stableMaterialValue(value[key]);
            });

            return result;
        }

        return value;
    }

    function deduplicatePdfVectorMaterials(
        entityJSON,
        sharedMaterialsBySignature
    ) {
        const rootData =
            entityJSON &&
            entityJSON.object &&
            entityJSON.object.userData;

        if (
            !rootData ||
            rootData.importedPDF !== true ||
            rootData.type === 'text'
        ) {
            return;
        }

        const materials = Array.isArray(entityJSON.materials)
            ? entityJSON.materials
            : [];

        if (!materials.length) return;

        const retainedMaterials = [];
        const uuidRemap = new Map();

        materials.forEach(function (material) {
            if (!material || !material.uuid) {
                retainedMaterials.push(material);
                return;
            }

            // Do not deduplicate materials that use textures.
            const hasTextureMap = Object.keys(material).some(function (key) {
                return /map$/i.test(key) &&
                    material[key] !== null &&
                    material[key] !== undefined;
            });

            if (hasTextureMap) {
                retainedMaterials.push(material);
                return;
            }

            // UUID and name do not affect the material's visual definition.
            const signatureSource = {};

            Object.keys(material).sort().forEach(function (key) {
                if (key !== 'uuid' && key !== 'name') {
                    signatureSource[key] = material[key];
                }
            });

            const signature = JSON.stringify(
                stableMaterialValue(signatureSource)
            );

            let sharedMaterial =
                sharedMaterialsBySignature.get(signature);

            if (!sharedMaterial) {
                sharedMaterial = cloneJSON(material);
                sharedMaterialsBySignature.set(
                    signature,
                    sharedMaterial
                );
            }

            uuidRemap.set(
                material.uuid,
                sharedMaterial.uuid
            );
        });

        if (!uuidRemap.size) return;

        // Change material references in the entity hierarchy.
        function rewriteMaterialReferences(node) {
            if (!node) return;

            if (typeof node.material === 'string') {
                node.material =
                    uuidRemap.get(node.material) || node.material;

            } else if (Array.isArray(node.material)) {
                node.material = node.material.map(function (id) {
                    return uuidRemap.get(id) || id;
                });
            }

            (node.children || []).forEach(
                rewriteMaterialReferences
            );
        }

        rewriteMaterialReferences(entityJSON.object);

        if (retainedMaterials.length) {
            entityJSON.materials = retainedMaterials;
        } else {
            delete entityJSON.materials;
        }
    }

    function validateProject(data) {
        if (!data || typeof data !== 'object') {
            throw new Error('The selected file is not a valid project.');
        }

        if (
            data.magic !== FORMAT_MAGIC ||
            data.formatId !== FORMAT_ID
        ) {
            throw new Error(
                'This is not a SAFAR EDGE .est project file.'
            );
        }

        if (Number(data.formatVersion) > FORMAT_VERSION) {
            throw new Error(
                'This project was created by a newer SAFAR EDGE version.'
            );
        }

        if (!data.drawing || !Array.isArray(data.drawing.entities)) {
            throw new Error('The project drawing data is incomplete.');
        }

        if (
            !data.spreadsheet ||
            !Array.isArray(data.spreadsheet.sheets)
        ) {
            throw new Error('The project Spreadsheet data is incomplete.');
        }
    }

    function disposeObject(object) {
        if (!object) return;

        object.traverse(function (child) {
            if (child.geometry) {
                child.geometry.dispose();
            }

            if (child.material) {
                const materials = Array.isArray(child.material)
                    ? child.material
                    : [child.material];

                materials.forEach(function (material) {
                    if (material) material.dispose();
                });
            }
        });
    }

    function restoreCamera(cameraData) {
        const camera = getContext().getCamera();

        if (!camera || !cameraData) {
            getContext().zoomExtents();
            return;
        }

        if (Array.isArray(cameraData.position)) {
            camera.position.fromArray(cameraData.position);
        }

        if (Array.isArray(cameraData.rotation)) {
            camera.rotation.fromArray(cameraData.rotation);
        }
        if (Array.isArray(cameraData.quaternion) && camera.quaternion) {
            camera.quaternion.fromArray(cameraData.quaternion);
        }
        if (Array.isArray(cameraData.up) && camera.up) {
            camera.up.fromArray(cameraData.up);
        }
        if (Number.isFinite(Number(cameraData.near))) camera.near = Number(cameraData.near);
        if (Number.isFinite(Number(cameraData.far))) camera.far = Number(cameraData.far);

        if (Number.isFinite(Number(cameraData.zoom))) {
            camera.zoom = Number(cameraData.zoom);
        }

        camera.updateProjectionMatrix();
        camera.updateMatrixWorld(true);
    }

    function restoreSpreadsheet(sheets) {
        if (
            !global.luckysheet ||
            typeof global.luckysheet.create !== 'function'
        ) {
            throw new Error('Spreadsheet engine is not available.');
        }

        // Normalise every restored worksheet before Luckysheet reads its
        // configuration. This protects startup recovery and older .est files
        // where a sheet may have config missing, null, or malformed merge data.
        const safeSheets = normalizeSpreadsheetSheets(sheets);

        if (!safeSheets.length) {
            throw new Error('The project contains no valid spreadsheet worksheets.');
        }

        if (typeof global.luckysheet.destroy === 'function') {
            global.luckysheet.destroy();
        }

        global.luckysheet.create({
            container: 'luckysheet',
            lang: 'en',
            showinfobar: false,
            showsheetbar: true,
            showstatisticBar: false,
            enableAddRow: true,
            allowCopy: true,
            showtoolbar: true,
            data: safeSheets,
            hook: createSpreadsheetHooks()
        });

        // Clear Luckysheet's transient copied-range outline after the restored
        // grid has mounted. Luckysheet's keyboard handler reads event.keyCode;
        // the native KeyboardEvent constructor ignores attempts to set this
        // legacy read-only property in modern browsers. Use a jQuery Event so
        // keyCode/which are populated and trigger it on the actual Luckysheet
        // container where keyboardInitial() registers its keydown handler.
        // Escape runs Luckysheet's own cleargridelement() path, preserving the
        // normal clipboard and Copy/Paste behaviour for subsequent user input.
        global.setTimeout(function () {
            const container = document.getElementById('luckysheet');
            if (!container || !global.jQuery) return;
            const escapeEvent = global.jQuery.Event('keydown');
            escapeEvent.key = 'Escape';
            escapeEvent.code = 'Escape';
            escapeEvent.keyCode = 27;
            escapeEvent.which = 27;
            global.jQuery(container).trigger(escapeEvent);
        }, 120);

        // Rebuild the CAD measurement schedule only after the restored
        // workbook has been created, so the existing project sheet is retained.
        global.setTimeout(function () {
            if (global.SafarEdgeMeasurements &&
                typeof global.SafarEdgeMeasurements.scheduleSync === 'function') {
                global.SafarEdgeMeasurements.scheduleSync(250);
            }
        }, 300);
    }

    function restoreCadCrosshairCursor() {
        // Reapply the same crosshair + centre-pickbox cursor used by the
        // normal selection state, including after loading an existing .est.
        if (global.SafarEdgeCadCursor && typeof global.SafarEdgeCadCursor.restore === 'function') {
            global.SafarEdgeCadCursor.restore();
            return;
        }
        const container = document.getElementById('cad-canvas-container');
        const canvas = container && container.querySelector('canvas');
        if (container) container.style.cursor = 'crosshair';
        if (canvas) canvas.style.cursor = 'crosshair';
    }

    function yieldToBrowser() {
        return new Promise(function (resolve) {
            if (typeof global.requestAnimationFrame === 'function') {
                global.requestAnimationFrame(function () { resolve(); });
            } else {
                global.setTimeout(resolve, 0);
            }
        });
    }

    async function loadProjectData(data) {
        validateProject(data);
        currentProjectId = data.project && data.project.id
            ? String(data.project.id)
            : createProjectId();
        isRestoringProject = true;

        const context = getContext();
        const entities = data.drawing.entities || [];
        const totalEntities = entities.length;
        const RESTORE_BATCH_SIZE = 120;
        const gpuRenderer = global.SafarEdgePdfGpuRenderer;
        const canBatchGpu = !!(gpuRenderer &&
            typeof gpuRenderer.beginImport === 'function' &&
            typeof gpuRenderer.endImport === 'function');
        let gpuBatchStarted = false;

        try {
            if (!global.CAD.Dimension ||
                typeof global.CAD.Dimension.setSettings !== 'function') {
                throw new Error(
                    'Dimension settings restore method is missing. Please check the CAD dimension engine.'
                );
            }
            if (typeof context.resetHistory !== 'function' ||
                typeof context.setDrawingSettings !== 'function') {
                throw new Error(
                    'CAD project support methods are missing. Please check cad-core.js.'
                );
            }

            // Restore project-specific settings before entities are attached.
            global.CAD.Dimension.setSettings(data.drawing.dimensionSettings);
            context.setDrawingSettings(data.drawing.units, data.drawing.precision);
            context.setDrawingLimits(data.drawing.limits || {
                active: false, minX: 0, minY: 0, maxX: 420, maxY: 297
            });

            // Build the shared image lookup once.
            // Images are stored once at drawing level during project saving.
            const sharedImageMap = new Map(
                (data.drawing.sharedImages || []).map(function (image) {
                    return [image.uuid, image];
                })
            );

            // Restore drawing-level shared PDF vector materials.
            const sharedMaterialMap = new Map(
                (data.drawing.sharedMaterials || []).map(function (material) {
                    return [material.uuid, material];
                })
            );

            if (canBatchGpu) {
                gpuRenderer.beginImport();
                gpuBatchStarted = true;
            }

            // Clear selection and remove the old drawing in bounded batches.
            context.clearSelection();
            const oldObjects = context.getObjects().slice();
            for (let offset = 0; offset < oldObjects.length; offset += RESTORE_BATCH_SIZE) {
                const end = Math.min(offset + RESTORE_BATCH_SIZE, oldObjects.length);
                for (let i = offset; i < end; i++) {
                    const object = oldObjects[i];
                    context.removeEntity(object);
                    disposeObject(object);
                }
                if (end < oldObjects.length) {
                    if (typeof global.setCommandPrompt === 'function') {
                        global.setCommandPrompt(
                            'Opening project… clearing previous drawing ' +
                            end.toLocaleString() + ' / ' + oldObjects.length.toLocaleString()
                        );
                    }
                    await yieldToBrowser();
                }
            }

            const loader = new global.THREE.ObjectLoader();
            let restoredCount = 0;
            let dimensionCount = 0;

            // Parse and attach in bounded batches. This avoids building a second
            // 97k-object array before adding anything to the scene, and yields to
            // the browser so input, painting and cancellation remain responsive.
            for (let offset = 0; offset < totalEntities; offset += RESTORE_BATCH_SIZE) {
                const end = Math.min(offset + RESTORE_BATCH_SIZE, totalEntities);
                for (let i = offset; i < end; i++) {
                    const entityJSON = cloneJSON(entities[i]);

                    if (!Array.isArray(entityJSON.images) || !entityJSON.images.length) {
                        const requiredImageIds = new Set(
                            (entityJSON.textures || [])
                                .map(function (texture) { return texture.image; })
                                .filter(Boolean)
                        );
                        entityJSON.images = Array.from(requiredImageIds)
                            .map(function (id) { return sharedImageMap.get(id); })
                            .filter(Boolean);
                    }

                    // Add shared material definitions required by this entity.
                    // ObjectLoader creates independent runtime materials for each entity.
                    if (sharedMaterialMap.size) {

                        const localMaterials = Array.isArray(entityJSON.materials)
                            ? entityJSON.materials
                            : [];

                        const materialIds = new Set(
                            localMaterials.map(function (material) {
                                return material && material.uuid;
                            }).filter(Boolean)
                        );

                        sharedMaterialMap.forEach(function (material, id) {
                            if (!materialIds.has(id)) {
                                localMaterials.push(material);
                            }
                        });

                        entityJSON.materials = localMaterials;
                    }

                    removeSerializedEdgeHelpers(entityJSON);
                    migrateLegacyExtrusionGeometries(entityJSON);

                    const object = loader.parse(entityJSON);
                    // Older recovery snapshots may contain temporary ISO
                    // dimensions created before they were excluded on save.
                    if (object && object.userData &&
                        object.userData.type === 'dimension' &&
                        object.userData.isIsoTemporaryDimension === true) {
                        disposeObject(object);
                        continue;
                    }
                    context.addEntity(object, false);

                    if (object && object.userData &&
                        object.userData.type === 'dimension' &&
                        object.userData.dimensionData &&
                        global.CAD.Dimension &&
                        typeof global.CAD.Dimension.refreshEntity === 'function') {

                        // Preserve the saved, manually stretched extension geometry.
                        const savedExtension = object.children.find(child =>
                            child.userData && child.userData.isDimensionExtension
                        );

                        const savedExtensionState = savedExtension?.geometry
                            ? {
                                geometry: savedExtension.geometry.clone(),
                                position: savedExtension.position.clone(),
                                quaternion: savedExtension.quaternion.clone(),
                                scale: savedExtension.scale.clone()
                            }
                            : null;

                        // Preserve independently positioned dimension text.
                        // Sprite position is stored relative to the dimension entity.
                        const savedText = object.children.find(child =>
                            child.userData && child.userData.isDimensionText
                        );

                        const savedTextState = savedText
                            ? {
                                position: savedText.position.clone(),
                                quaternion: savedText.quaternion.clone(),
                                scale: savedText.scale.clone()
                            }
                            : null;

                        try {
                            // Make the saved local text position available to refreshEntity().
                            if (savedTextState && object.userData.dimensionData) {
                                object.userData.dimensionData.textPosition =
                                    savedTextState.position.toArray();
                            }

                            global.CAD.Dimension.refreshEntity(object, false);
                            dimensionCount++;

                            // Restore the saved extension geometry after dimension rebuilding.
                            if (savedExtensionState) {
                                const restoredExtension = object.children.find(child =>
                                    child.userData && child.userData.isDimensionExtension
                                );

                                if (restoredExtension) {
                                    if (restoredExtension.geometry) {
                                        restoredExtension.geometry.dispose();
                                    }

                                    restoredExtension.geometry = savedExtensionState.geometry;
                                    restoredExtension.position.copy(savedExtensionState.position);
                                    restoredExtension.quaternion.copy(savedExtensionState.quaternion);
                                    restoredExtension.scale.copy(savedExtensionState.scale);
                                    restoredExtension.updateMatrix();
                                    restoredExtension.updateMatrixWorld(true);

                                    // Ownership transferred to the restored extension.
                                    savedExtensionState.geometry = null;
                                }
                            }

                            // Restore the independently positioned text sprite.
                            if (savedTextState) {
                                const restoredText = object.children.find(child =>
                                    child.userData && child.userData.isDimensionText
                                );

                                if (restoredText) {
                                    restoredText.position.copy(savedTextState.position);
                                    restoredText.quaternion.copy(savedTextState.quaternion);
                                    restoredText.scale.copy(savedTextState.scale);

                                    restoredText.updateMatrix();
                                    restoredText.updateMatrixWorld(true);

                                    // Keep the saved local position as authoritative metadata.
                                    object.userData.dimensionData.textPosition =
                                        savedTextState.position.toArray();
                                }
                            }

                            object.updateMatrixWorld(true);

                        } catch (error) {
                            console.warn(
                                'SAFAR EDGE: Could not refresh one saved dimension:',
                                error
                            );
                        } finally {
                            if (savedExtensionState?.geometry) {
                                savedExtensionState.geometry.dispose();
                            }
                        }
                    }
                    restoredCount++;
                }

                if (typeof global.setCommandPrompt === 'function') {
                    global.setCommandPrompt(
                        'Restoring project… ' + restoredCount.toLocaleString() +
                        ' / ' + totalEntities.toLocaleString() + ' entities'
                    );
                }
                if (end < totalEntities) await yieldToBrowser();
            }

            global.CAD.Dimension.applyLayerStates();

            // Rebuild display-only patterned ribbons after ObjectLoader and layer
            // properties have restored the authoritative CAD entities. Older
            // project files may contain a hidden renderer clone; normalize native
            // line materials before attaching the current renderer instance.
            const wideLines = global.SafarEdgeWideLines;
            if (wideLines && typeof wideLines.attachTree === 'function') {
                context.getObjects().forEach(function (entity) {
                    if (!entity) return;
                    if (typeof entity.traverse === 'function') {
                        entity.traverse(function (node) {
                            if (!(node.isLine || node.isLineSegments || node.isLineLoop)) return;
                            const materials = Array.isArray(node.material) ? node.material : [node.material];
                            materials.forEach(function (material) {
                                if (!material) return;
                                material.visible = true;
                                material.colorWrite = true;
                                material.needsUpdate = true;
                            });
                        });
                    }
                    wideLines.attachTree(entity);
                });
            }

            // Restore viewport only after the complete entity set is attached.
            if (global.SafarEdge3D &&
                typeof global.SafarEdge3D.restoreNavigationState === 'function') {
                global.SafarEdge3D.restoreNavigationState(data.drawing.navigation3D || null);
            }
            if (global.SafarEdge3D &&
                typeof global.SafarEdge3D.restoreMode === 'function') {
                global.SafarEdge3D.restoreMode(data.drawing.viewMode || '2D');
            }
            // Restore the complete camera last. Mode/lighting/control setup must
            // never overwrite saved pan, zoom, orientation or ISO quaternion.
            restoreCamera(data.drawing.camera);
            if (global.SafarEdge3D && typeof global.SafarEdge3D.syncStandardViewFromCamera === 'function' &&
                !(data.drawing.navigation3D && data.drawing.navigation3D.activeStandardView)) {
                global.SafarEdge3D.syncStandardViewFromCamera();
            }

            context.resetHistory();
            context.setToolName('select');
            restoreCadCrosshairCursor();
            restoreSpreadsheet(data.spreadsheet.sheets);

            // Restore the Structural Component Library saved inside the .est project.
            if (
                global.SafarEdgeComponentLibrary &&
                typeof global.SafarEdgeComponentLibrary.setData === 'function'
            ) {
                if (data.componentLibrary) {
                    global.SafarEdgeComponentLibrary.setData(
                        data.componentLibrary
                    );
                } else {
                    // Compatibility with older .est projects.
                    // Older projects do not contain Structural Component Library data.
                    global.SafarEdgeComponentLibrary.reset({
                        silent: true
                    });
                }
            }

            if (global.SafarEdgeSplitView &&
                typeof global.SafarEdgeSplitView.restoreProjectSettings === 'function') {
                global.SafarEdgeSplitView.restoreProjectSettings(data.project.workspace);
            }

            isDirty = false;
            lastAutoSavedVersion = dirtyVersion;
            if (typeof global.setCommandPrompt === 'function') {
                global.setCommandPrompt(
                    'Project restored: ' + restoredCount.toLocaleString() +
                    ' entities, ' + dimensionCount.toLocaleString() + ' dimensions refreshed.'
                );
            }
        } finally {
            if (gpuBatchStarted) {
                gpuRenderer.endImport();
            }
            isRestoringProject = false;
        }
    }

    // .est files are stored as GZIP-compressed JSON. The GZIP magic bytes
    // (1F 8B) distinguish compressed projects from legacy plain-JSON projects.
    // Recovery snapshots in IndexedDB remain ordinary objects.
    async function createProjectBlob(data) {
        const json = JSON.stringify(data);

        if (typeof global.CompressionStream !== 'function') {
            // Keep compatibility with browsers that do not support CompressionStream.
            return new Blob([json], { type: 'application/json' });
        }

        const source = new Blob([json]).stream();
        const compressedStream = source.pipeThrough(
            new global.CompressionStream('gzip')
        );

        const blob = await new Response(compressedStream, {
            headers: { 'Content-Type': 'application/gzip' }
        }).blob();
        if (!blob || blob.size <= 0) {
            throw new Error('Project serialization produced an empty file. The drawing was not saved.');
        }
        return blob;
    }

    async function readProjectFile(file) {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);

        // GZIP signature: 1F 8B. Files without it are legacy JSON .est files.
        const isGzip = bytes.length >= 2 &&
            bytes[0] === 0x1f &&
            bytes[1] === 0x8b;

        if (isGzip) {
            if (typeof global.DecompressionStream !== 'function') {
                throw new Error(
                    'This compressed SAFAR EDGE project requires a browser with GZIP decompression support. Please open it in a current Chrome or Edge browser.'
                );
            }

            const decompressed = new Blob([buffer])
                .stream()
                .pipeThrough(new global.DecompressionStream('gzip'));

            const json = await new Response(decompressed).text();
            return JSON.parse(json);
        }

        return JSON.parse(new TextDecoder().decode(buffer));
    }

    async function downloadProject(data, filename) {
        const finalName = filename.toLowerCase().endsWith('.est')
            ? filename
            : filename + '.est';

        const blob = await createProjectBlob(data);

        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');

        link.href = url;
        link.download = finalName;

        document.body.appendChild(link);
        link.click();
        link.remove();

        // Give the browser time to start the download.
        setTimeout(function () {
            URL.revokeObjectURL(url);
        }, 1000);
    }

    async function writeToHandle(handle, data) {
        const writable = await handle.createWritable();

        try {
            await writable.write(await createProjectBlob(data));

            await writable.close();
        } catch (error) {
            await writable.abort();
            throw error;
        }
    }

    // Each CAD Workspace visit starts with a fresh, private local working file.
    // OPFS is browser-managed disk storage: it is local to this device/profile,
    // is never uploaded to the SAFAR EDGE server, and is not a user-visible folder.
    async function createTemporaryWorkingFile() {
        temporaryFileHandle = null;
        temporaryStorageMode = 'unavailable';
        temporaryFileName = 'SAFAR_EDGE_TEMP_' + createProjectId() + '.est';

        try {
            if (global.navigator && global.navigator.storage &&
                typeof global.navigator.storage.getDirectory === 'function') {
                const root = await global.navigator.storage.getDirectory();
                temporaryFileHandle = await root.getFileHandle(temporaryFileName, { create: true });
                temporaryStorageMode = 'OPFS';
                console.info('SAFAR EDGE temporary working file ready:', temporaryFileName, '(OPFS/local device)');
                return true;
            }
        } catch (error) {
            console.warn('SAFAR EDGE OPFS temporary file unavailable; using IndexedDB recovery storage:', error);
        }

        // IndexedDB is the compatibility fallback. It is also local to the
        // browser profile and is cleared when the next workspace session starts.
        temporaryStorageMode = 'IndexedDB';
        console.info('SAFAR EDGE temporary working file using IndexedDB fallback:', temporaryFileName);
        return false;
    }

    async function deleteTemporaryWorkingFile() {
        const oldHandle = temporaryFileHandle;
        const oldName = temporaryFileName;
        temporaryFileHandle = null;
        temporaryFileName = '';
        temporaryStorageMode = 'unavailable';

        if (oldHandle && global.navigator && global.navigator.storage &&
            typeof global.navigator.storage.getDirectory === 'function') {
            try {
                const root = await global.navigator.storage.getDirectory();
                await root.removeEntry(oldName);
                console.info('SAFAR EDGE temporary working file removed:', oldName);
            } catch (error) {
                // A missing file is already effectively cleaned up.
                if (error && error.name !== 'NotFoundError') {
                    console.warn('SAFAR EDGE temporary file cleanup failed:', error);
                }
            }
        }
    }

    function detachTemporaryWorkingFile() {
        // Keep the OPFS entry as a recoverable recent file; only detach it
        // from the current session so the next AutoSave cannot overwrite it.
        temporaryFileHandle = null;
        temporaryFileName = '';
        temporaryStorageMode = 'unavailable';
    }

    async function rememberRecentFileHandle(handle, fileName) {
        if (!handle || !handle.getFile) return;
        try {
            const db = await openRecoveryDatabase();
            if (!db) return;
            const entries = await new Promise(function (resolve, reject) {
                const tx = db.transaction(RECOVERY_STORE_NAME, 'readonly');
                const req = tx.objectStore(RECOVERY_STORE_NAME).get(RECENT_FILE_HANDLES_KEY);
                req.onsuccess = function () { resolve(req.result && Array.isArray(req.result.entries) ? req.result.entries : []); };
                req.onerror = function () { reject(req.error); };
            });
            const name = fileName || handle.name || 'Untitled.est';
            const next = [{ name: name, handle: handle, savedAt: new Date().toISOString() }]
                .concat(entries.filter(function (item) { return item && item.name !== name; }))
                .slice(0, 12);
            await new Promise(function (resolve, reject) {
                const tx = db.transaction(RECOVERY_STORE_NAME, 'readwrite');
                tx.objectStore(RECOVERY_STORE_NAME).put({ id: RECENT_FILE_HANDLES_KEY, entries: next });
                tx.oncomplete = resolve;
                tx.onerror = function () { reject(tx.error); };
                tx.onabort = function () { reject(tx.error); };
            });
        } catch (error) {
            console.warn('SAFAR EDGE recent file list could not be updated:', error);
        }
    }

    async function readRecentFileHandles() {
        try {
            const db = await openRecoveryDatabase();
            if (!db) return [];
            return await new Promise(function (resolve, reject) {
                const tx = db.transaction(RECOVERY_STORE_NAME, 'readonly');
                const req = tx.objectStore(RECOVERY_STORE_NAME).get(RECENT_FILE_HANDLES_KEY);
                req.onsuccess = function () { resolve(req.result && Array.isArray(req.result.entries) ? req.result.entries : []); };
                req.onerror = function () { reject(req.error); };
            });
        } catch (error) {
            console.warn('SAFAR EDGE recent files could not be read:', error);
            return [];
        }
    }

    async function listRecentProjects() {
        const items = [];
        // Temporary working files are retained in OPFS between CAD sessions.
        try {
            if (global.navigator && global.navigator.storage && typeof global.navigator.storage.getDirectory === 'function') {
                const root = await global.navigator.storage.getDirectory();
                for await (const pair of root.entries()) {
                    const name = pair[0];
                    const handle = pair[1];
                    if (handle.kind !== 'file' || !/^SAFAR_EDGE_TEMP_.*\.est$/i.test(name)) continue;
                    try {
                        const file = await handle.getFile();
                        if (!file.size) continue;
                        items.push({ type: 'temporary', name: name, savedAt: file.lastModified, handle: handle, size: file.size });
                    } catch (_) {}
                }
            }
        } catch (error) {
            console.warn('SAFAR EDGE could not enumerate temporary projects:', error);
        }

        // Include the last files the user explicitly opened/saved, where the
        // browser supports persistent FileSystemFileHandle storage.
        const recentHandles = await readRecentFileHandles();
        for (const entry of recentHandles) {
            if (!entry || !entry.handle || items.some(function (item) { return item.name === entry.name; })) continue;
            items.push({ type: 'project', name: entry.name, savedAt: entry.savedAt, handle: entry.handle });
        }
        const archivedRecoveries = await readRecentRecoverySnapshots();
        for (const recovery of archivedRecoveries) {
            items.push({
                type: 'recovery',
                id: recovery.id,
                name: recovery.fileName || 'Recovered working copy',
                savedAt: recovery.savedAt,
                data: recovery.data
            });
        }
        items.sort(function (a, b) {
            const at = typeof a.savedAt === 'number' ? a.savedAt : Date.parse(a.savedAt || '') || 0;
            const bt = typeof b.savedAt === 'number' ? b.savedAt : Date.parse(b.savedAt || '') || 0;
            return bt - at;
        });
        return items.slice(0, 20);
    }

    async function openRecentTemporaryProject(name) {
        const root = await global.navigator.storage.getDirectory();
        const handle = await root.getFileHandle(name);
        const file = await handle.getFile();
        const data = await readProjectFile(file);
        await loadProjectData(data);
        currentFileHandle = null;
        currentFileName = '';
        currentProjectId = data.project && data.project.id ? String(data.project.id) : currentProjectId;
        temporaryFileHandle = handle;
        temporaryFileName = name;
        temporaryStorageMode = 'OPFS';
        await deletePersistedFileHandle();
        await deleteActiveProjectMetadata();
        isDirty = false;
        lastAutoSavedVersion = dirtyVersion;
        restoreCadCrosshairCursor();
        getContext().notify('Recovered temporary working file: ' + name + '. Use Save As to keep it permanently.');
    }

    async function openRecentProject(entry) {
        if (!entry) return;
        if (isDirty && !global.confirm('Open this recent file? Unsaved changes in the current drawing will remain in its temporary recovery file.')) return;
        if (entry.type === 'temporary') {
            await openRecentTemporaryProject(entry.name);
            return;
        }
        if (entry.type === 'recovery') {
            await loadProjectData(entry.data);
            detachTemporaryWorkingFile();
            currentFileHandle = null;
            currentFileName = '';
            // loadProjectData already restores the camera embedded in this
            // recovery snapshot; do not override it with another project's viewport key.
            isDirty = false;
            lastAutoSavedVersion = dirtyVersion;
            restoreCadCrosshairCursor();
            getContext().notify('Recovered local AutoSave copy. Use Save As to keep it permanently.');
            return;
        }
        const handle = entry.handle;
        const permission = typeof handle.queryPermission === 'function'
            ? await handle.queryPermission({ mode: 'read' }) : 'granted';
        if (permission !== 'granted' && typeof handle.requestPermission === 'function') {
            const requested = await handle.requestPermission({ mode: 'read' });
            if (requested !== 'granted') throw new Error('Read permission was not granted for ' + entry.name);
        }
        const file = await handle.getFile();
        await openProjectFile(file, handle);
    }

    async function showRecentProjects() {
        const items = await listRecentProjects();
        const old = document.getElementById('safar-edge-recent-projects');
        if (old) old.remove();
        const overlay = document.createElement('div');
        overlay.id = 'safar-edge-recent-projects';
        overlay.style.cssText = 'position:fixed;inset:0;z-index:50000;background:rgba(0,0,0,.68);display:flex;align-items:center;justify-content:center;padding:20px;';
        const panel = document.createElement('div');
        panel.style.cssText = 'width:min(620px,96vw);max-height:80vh;overflow:auto;background:#20242a;color:#f4f4f4;border:1px solid #555;border-radius:10px;padding:18px;box-shadow:0 12px 40px #0009;font:14px Arial,sans-serif;';
        const heading = document.createElement('h2');
        heading.textContent = 'Recent CAD Files';
        heading.style.cssText = 'margin:0 0 8px;font-size:19px;';
        panel.appendChild(heading);
        const note = document.createElement('p');
        note.textContent = 'Temporary working files are stored locally in this browser. Select one to recover it. They are not uploaded to the server.';
        note.style.cssText = 'color:#bbb;line-height:1.45;margin:0 0 14px;';
        panel.appendChild(note);
        if (!items.length) {
            const empty = document.createElement('p');
            empty.textContent = 'No recent local CAD files were found.';
            panel.appendChild(empty);
        }
        items.forEach(function (entry) {
            const button = document.createElement('button');
            button.type = 'button';
            button.style.cssText = 'display:block;width:100%;text-align:left;margin:7px 0;padding:11px 12px;border:1px solid #555;border-radius:7px;background:#2b3139;color:#fff;cursor:pointer;';
            const title = document.createElement('strong');
            title.textContent = entry.name;
            const meta = document.createElement('small');
            const date = typeof entry.savedAt === 'number' ? new Date(entry.savedAt) : new Date(entry.savedAt || Date.now());
            meta.textContent = (entry.type === 'temporary' ? 'Temporary local working file' : (entry.type === 'recovery' ? 'Archived AutoSave recovery copy' : 'Saved project')) + ' · ' + (isNaN(date.getTime()) ? '' : date.toLocaleString());
            meta.style.cssText = 'display:block;color:#b9c1ca;margin-top:4px;';
            button.appendChild(title);
            button.appendChild(meta);
            button.addEventListener('click', async function () {
                button.disabled = true;
                try {
                    await openRecentProject(entry);
                    overlay.remove();
                } catch (error) {
                    button.disabled = false;
                    global.alert('Unable to open recent file: ' + error.message);
                }
            });
            panel.appendChild(button);
        });
        const footer = document.createElement('div');
        footer.style.cssText = 'display:flex;justify-content:flex-end;margin-top:14px;';
        const close = document.createElement('button');
        close.textContent = 'Close';
        close.style.cssText = 'padding:8px 18px;border-radius:6px;border:1px solid #777;background:#444;color:#fff;cursor:pointer;';
        close.addEventListener('click', function () { overlay.remove(); });
        footer.appendChild(close);
        panel.appendChild(footer);
        overlay.addEventListener('click', function (event) { if (event.target === overlay) overlay.remove(); });
        overlay.appendChild(panel);
        document.body.appendChild(overlay);
    }

    async function saveProject() {
        // Chrome / Edge: overwrite the currently selected project file.
        if (currentFileHandle) {
            if (typeof currentFileHandle.queryPermission === 'function') {
                let permission = await currentFileHandle.queryPermission({ mode: 'readwrite' });
                if (permission !== 'granted' && typeof currentFileHandle.requestPermission === 'function') {
                    permission = await currentFileHandle.requestPermission({ mode: 'readwrite' });
                }
                if (permission !== 'granted') {
                    throw new Error('Write permission was not granted for ' + currentFileName + '. Use Save As to choose a writable project file.');
                }
            }
            const data = buildProjectData();
            await writeToHandle(currentFileHandle, data);
            await persistFileHandle(currentFileHandle);
            await rememberRecentFileHandle(currentFileHandle, currentFileName);
            if (global.SafarEdgeSplitView &&
                typeof global.SafarEdgeSplitView.restoreForProject === 'function') {
                global.SafarEdgeSplitView.restoreForProject(
                    currentFileName,
                    data.project && data.project.workspace,
                    currentProjectId
                );
            }
            await persistActiveProjectMetadata(currentFileName);
            isDirty = false;
            lastAutoSavedVersion = dirtyVersion;
            // Keep a browser-local recovery image as well as the .est file.
            // This lets the same drawing return immediately after a hard refresh.
            await saveRecoverySnapshot(data);

            getContext().notify(
                'Project saved: ' + currentFileName
            );
            return;
        }

        // First save in any browser must go through Save As.
        if (!currentFileName) {
            return saveProjectAs();
        }

        // Firefox does not support the File System Access write API.
        // Save therefore downloads an updated copy using the same filename.
        if (typeof global.showSaveFilePicker !== 'function') {
            const data = buildProjectData();
            await downloadProject(data, currentFileName);
            isDirty = false;
            lastAutoSavedVersion = dirtyVersion;
            currentFileHandle = null;
            await deletePersistedFileHandle();
            await persistActiveProjectMetadata(currentFileName);
            // Firefox downloads a new copy instead of overwriting the opened
            // file. Retain the exact current state locally for refresh recovery.
            await saveRecoverySnapshot(data);

            getContext().notify(
                'Updated project download started: ' + currentFileName
            );
            return;
        }

        // If a previously opened/saved handle is unavailable, ask the user
        // to select a file again rather than silently saving somewhere else.
        return saveProjectAs();
    }

    async function saveProjectAs() {
        // Chrome / Edge: use the native file picker and retain its handle.
        if (typeof global.showSaveFilePicker === 'function') {
            const handle = await global.showSaveFilePicker({
                suggestedName: currentFileName || 'Untitled.est',
                types: [{
                    description: 'SAFAR EDGE Project',
                    accept: {
                        'application/json': ['.est']
                    }
                }]
            });

            const previousHandle = currentFileHandle;
            const previousName = currentFileName;

            try {
                // Set the candidate name before building project metadata.
                currentFileName = handle.name;
                const data = buildProjectData();

                await writeToHandle(handle, data);

                currentFileHandle = handle;
                currentFileName = handle.name;
                await persistFileHandle(handle);
                await rememberRecentFileHandle(handle, currentFileName);
                await persistActiveProjectMetadata(currentFileName);
                isDirty = false;
                lastAutoSavedVersion = dirtyVersion;
                await saveRecoverySnapshot(data);
                await deleteTemporaryWorkingFile();

                getContext().notify(
                    'Project saved: ' + currentFileName
                );
            } catch (error) {
                currentFileHandle = previousHandle;
                currentFileName = previousName;
                throw error;
            }

            return;
        }

        // Firefox fallback: initiate a download without a JavaScript prompt.
        // The browser controls the download folder and any save confirmation.
        const filename = currentFileName || 'Untitled.est';
        const data = buildProjectData();

        await downloadProject(data, filename);
        currentFileName = filename;
        currentFileHandle = null;
        isDirty = false;
        lastAutoSavedVersion = dirtyVersion;
        await deletePersistedFileHandle();
        await persistActiveProjectMetadata(currentFileName);
        await saveRecoverySnapshot(data);
        await deleteTemporaryWorkingFile();

        getContext().notify(
            'Project download started: ' + currentFileName
        );
    }

    async function openProjectFile(file, handle = null) {
        const data = await readProjectFile(file);

        await loadProjectData(data);

        currentFileHandle = handle;
        currentFileName = file.name || handle?.name || 'Untitled.est';
        detachTemporaryWorkingFile();
        if (handle) await rememberRecentFileHandle(handle, currentFileName);
        if (global.SafarEdgeSplitView &&
            typeof global.SafarEdgeSplitView.restoreForProject === 'function') {
            global.SafarEdgeSplitView.restoreForProject(
                currentFileName,
                data.project && data.project.workspace,
                currentProjectId
            );
        }
        // Keep the actual FileSystemFileHandle in IndexedDB so Save and
        // AutoSave can continue targeting this same .est file after refresh.
        if (handle) await persistFileHandle(handle);
        else await deletePersistedFileHandle();
        await persistActiveProjectMetadata(currentFileName);
        restoreCadCrosshairCursor();

        isDirty = false;
        lastAutoSavedVersion = dirtyVersion;
        // Seed recovery as soon as an existing project is opened. This is
        // essential in Firefox, where a file handle cannot be retained.
        await saveRecoverySnapshot(buildProjectData());

        global.CAD.createContext().notify(
            `Opened project: ${currentFileName}`
        );
    }

    // Receive .est files opened from Windows through an installed
    // Chromium-based SAFAR EDGE PWA (Chrome / Edge desktop).
    function registerOperatingSystemFileHandler() {
        if (
            !('launchQueue' in global) ||
            typeof global.launchQueue.setConsumer !== 'function'
        ) {
            return;
        }

        global.launchQueue.setConsumer(async function (launchParams) {
            const handles = launchParams && launchParams.files;
            if (!handles || !handles.length) return;

            try {
                // Wait until the CAD and Spreadsheet workspace has completed
                // its DOMContentLoaded initialization before restoring data.
                if (document.readyState === 'loading') {
                    await new Promise(function (resolve) {
                        document.addEventListener(
                            'DOMContentLoaded', resolve, { once: true }
                        );
                    });
                }

                if (handles.length !== 1) {
                    throw new Error(
                        'Please open one SAFAR EDGE .est project at a time.'
                    );
                }

                if (isDirty && !global.confirm(
                    'Discard unsaved project changes and open the selected file?'
                )) {
                    return;
                }

                const handle = handles[0];
                if (!handle || handle.kind !== 'file') {
                    throw new Error('The launched item is not a file.');
                }

                const file = await handle.getFile();
                if (!file.name || !file.name.toLowerCase().endsWith('.est')) {
                    throw new Error('Only SAFAR EDGE .est project files can be opened here.');
                }

                await openProjectFile(file, handle);
            } catch (error) {
                global.alert('Unable to open launched project:\n' + error.message);
            }
        });
    }

    function getOpenInput() {
        if (openInput) return openInput;

        openInput = document.createElement('input');
        openInput.type = 'file';
        openInput.accept = '.est,application/json';
        openInput.style.display = 'none';

        document.body.appendChild(openInput);

        openInput.addEventListener('change', async function () {
            const file = openInput.files && openInput.files[0];

            if (!file) return;

            try {
                await openProjectFile(file);
            } catch (error) {
                global.alert('Unable to open project:\n' + error.message);
            }

            openInput.value = '';
        });

        return openInput;
    }

    async function openProject() {
        if (
            isDirty &&
            !global.confirm('Discard unsaved project changes?')
        ) {
            return;
        }

        if (typeof global.showOpenFilePicker === 'function') {
            const handles = await global.showOpenFilePicker({
                multiple: false,
                types: [{
                    description: 'SAFAR EDGE Project',
                    accept: {
                        'application/json': ['.est']
                    }
                }]
            });

            const handle = handles[0];
            const file = await handle.getFile();

            await openProjectFile(file, handle);
            return;
        }

        // Firefox fallback.
        getOpenInput().click();
    }

    function createBlankSpreadsheet() {
        restoreSpreadsheet([{
            name: 'Sheet1',
            color: '',
            index: '0',
            status: 1,
            order: '0',
            row: 36,
            column: 18,
            celldata: [],
            config: {}
        }]);
    }

    function newProject() {
        if (
            isDirty &&
            !global.confirm('Discard unsaved project changes and create a new project?')
        ) {
            return;
        }

        const context = getContext();

        // A new project must not inherit the previous project's
        // Structural Component Library.
        if (
            global.SafarEdgeComponentLibrary &&
            typeof global.SafarEdgeComponentLibrary.reset === 'function'
        ) {
            global.SafarEdgeComponentLibrary.reset({
                silent: true
            });
        }

        context.clearSelection();

        context.getObjects().forEach(function (object) {
            context.removeEntity(object);
            disposeObject(object);
        });

        global.CAD.Dimension.setSettings(
            cloneJSON(global.SAFAR_EDGE_DEFAULT_DIMENSION_SETTINGS)
        );
        // A new blank drawing always starts on layer 0, regardless of the
        // current layer saved by the previous project.
        if (global.CAD.Dimension && typeof global.CAD.Dimension.setCurrentLayer === 'function') {
            global.CAD.Dimension.setCurrentLayer('0');
        }

        context.setDrawingSettings('mm', 2);
        context.resetHistory();
        context.setToolName('select');

        createBlankSpreadsheet();

        // A new blank sheet must start with a clean, fitted default view.
        // This is deliberately confined to newProject(); existing drawings
        // continue to restore their previously saved camera and viewport.
        context.zoomExtents();

        const applyNewSheetZoomAll = function () {
            if (typeof global.requestAnimationFrame === 'function') {
                global.requestAnimationFrame(function () {
                    global.requestAnimationFrame(function () {
                        context.zoomExtents();
                    });
                });
            } else {
                global.setTimeout(function () {
                    context.zoomExtents();
                }, 50);
            }
        };

        applyNewSheetZoomAll();

        currentFileHandle = null;
        currentFileName = '';
        currentProjectId = null;
        if (global.SafarEdgeSplitView &&
            typeof global.SafarEdgeSplitView.restoreProjectSettings === 'function') {
            global.SafarEdgeSplitView.restoreProjectSettings({ splitViewEnabled: false, splitRatio: 0.5 });
        }
        isDirty = false;
        lastAutoSavedVersion = dirtyVersion;
        deletePersistedFileHandle();
        deleteActiveProjectMetadata();

        context.notify('New project created.');
        // Archive the previous IndexedDB recovery copy before clearing the
        // active slot. OPFS temporary files are retained separately as well.
        detachTemporaryWorkingFile();
        return archiveRecoverySnapshot()
            .then(deleteRecoverySnapshot)
            .then(createTemporaryWorkingFile);
    }

    function scheduleRecoveryAutoSave(delay = 350) {
        if (autoSaveDebounceTimer) global.clearTimeout(autoSaveDebounceTimer);
        autoSaveDebounceTimer = global.setTimeout(function () {
            autoSaveDebounceTimer = null;
            autoSaveProject();
        }, delay);
    }

    // -------------------------------------------------
    // STRUCTURAL COMPONENT LIBRARY PROJECT PERSISTENCE
    // -------------------------------------------------

    function bindComponentLibraryChanges() {
        const library = global.SafarEdgeComponentLibrary;

        if (
            !library ||
            typeof library.getData !== 'function'
        ) {
            console.warn(
                'SAFAR EDGE: Structural Component Library is not available.'
            );
            return false;
        }

        if (global.__safarEdgeComponentLibraryProjectListenerBound) {
            return true;
        }

        global.addEventListener(
            'safar:component-library-changed',
            function (event) {
                if (
                    event.detail &&
                    event.detail.libraryId === library.libraryId
                ) {
                    markDirty();
                }
            }
        );

        global.__safarEdgeComponentLibraryProjectListenerBound = true;
        return true;
    }

    function markDirty() {
        if (isRestoringProject) return;
        isDirty = true;
        dirtyVersion += 1;
        // Save a local recovery snapshot shortly after each completed edit.
        // This avoids losing recent work when the user refreshes before the
        // normal periodic AutoSave interval has elapsed.
        scheduleRecoveryAutoSave();
    }

    function createSpreadsheetHooks() {
        // These are Luckysheet hooks (not Handsontable hooks).
        // `updated` runs after workbook operations recorded in Luckysheet
        // history, including edits, formatting, paste, row/column changes,
        // sheet operations, and undo/redo.
        const changed = function () {
            markDirty();
        };

        return {
            cellUpdated: changed,
            updated: changed,
            sheetCreateAfter: changed,
            sheetDeleteAfter: changed,
            sheetMoveAfter: changed,
            sheetEditNameAfter: changed,
            sheetEditColorAfter: changed
        };
    }

    function getAutoSaveIntervalSeconds() {
        try {
            const value = Number(global.localStorage.getItem(AUTOSAVE_INTERVAL_KEY));
            if (Number.isFinite(value) && value >= 15 && value <= 600) return Math.round(value);
        } catch (_) {}
        return DEFAULT_AUTOSAVE_SECONDS;
    }

    function setAutoSaveIntervalSeconds(seconds) {
        const value = Math.round(Number(seconds));
        if (!Number.isFinite(value) || value < 15 || value > 600) {
            throw new Error('AutoSave interval must be between 15 and 600 seconds.');
        }
        global.localStorage.setItem(AUTOSAVE_INTERVAL_KEY, String(value));
        startAutoSaveTimer();
        getContext().notify('AutoSave interval set to ' + value + ' seconds.');
        return value;
    }

    function openRecoveryDatabase() {
        if (!global.indexedDB) return Promise.resolve(null);
        if (recoveryDbPromise) return recoveryDbPromise;
        recoveryDbPromise = new Promise(function (resolve, reject) {
            const request = global.indexedDB.open(RECOVERY_DB_NAME, 1);
            request.onupgradeneeded = function () {
                const db = request.result;
                if (!db.objectStoreNames.contains(RECOVERY_STORE_NAME)) {
                    db.createObjectStore(RECOVERY_STORE_NAME, { keyPath: 'id' });
                }
            };
            request.onsuccess = function () { resolve(request.result); };
            request.onerror = function () { reject(request.error || new Error('Could not open local recovery storage.')); };
        });
        return recoveryDbPromise;
    }

    // A writable file handle is retained in IndexedDB where the browser
    // supports the File System Access API. The active filename is stored
    // separately for browsers that can only save by downloading a copy.
    async function deletePersistedFileHandle() {
        try {
            const db = await openRecoveryDatabase();
            if (!db) return;
            await new Promise(function (resolve, reject) {
                const tx = db.transaction(RECOVERY_STORE_NAME, 'readwrite');
                tx.objectStore(RECOVERY_STORE_NAME).delete('active-file-handle');
                tx.oncomplete = resolve;
                tx.onerror = function () { reject(tx.error); };
                tx.onabort = function () { reject(tx.error); };
            });
        } catch (error) {
            console.warn('SAFAR EDGE saved file handle cleanup failed:', error);
        }
    }

    async function persistActiveProjectMetadata(fileName) {
        try {
            const db = await openRecoveryDatabase();
            if (!db) return false;
            await new Promise(function (resolve, reject) {
                const tx = db.transaction(RECOVERY_STORE_NAME, 'readwrite');
                tx.objectStore(RECOVERY_STORE_NAME).put({
                    id: ACTIVE_PROJECT_META_KEY,
                    fileName: fileName || '',
                    savedAt: new Date().toISOString()
                });
                tx.oncomplete = resolve;
                tx.onerror = function () { reject(tx.error || new Error('Could not remember the active project name.')); };
                tx.onabort = function () { reject(tx.error || new Error('Remembering the active project name was cancelled.')); };
            });
            return true;
        } catch (error) {
            console.warn('SAFAR EDGE could not persist the active project name:', error);
            return false;
        }
    }

    async function deleteActiveProjectMetadata() {
        try {
            const db = await openRecoveryDatabase();
            if (!db) return;
            await new Promise(function (resolve, reject) {
                const tx = db.transaction(RECOVERY_STORE_NAME, 'readwrite');
                tx.objectStore(RECOVERY_STORE_NAME).delete(ACTIVE_PROJECT_META_KEY);
                tx.oncomplete = resolve;
                tx.onerror = function () { reject(tx.error); };
                tx.onabort = function () { reject(tx.error); };
            });
        } catch (error) {
            console.warn('SAFAR EDGE active project metadata cleanup failed:', error);
        }
    }

    async function restorePersistedProjectMetadata() {
        try {
            const db = await openRecoveryDatabase();
            if (!db) return;
            const record = await new Promise(function (resolve, reject) {
                const tx = db.transaction(RECOVERY_STORE_NAME, 'readonly');
                const request = tx.objectStore(RECOVERY_STORE_NAME).get(ACTIVE_PROJECT_META_KEY);
                request.onsuccess = function () { resolve(request.result || null); };
                request.onerror = function () { reject(request.error || new Error('Could not read the active project name.')); };
            });
            if (record && typeof record.fileName === 'string') {
                currentFileName = record.fileName;
            }
        } catch (error) {
            console.warn('SAFAR EDGE could not restore the active project name:', error);
        }
    }

    async function persistFileHandle(handle) {
        if (!handle || typeof handle.getFile !== 'function') return false;
        try {
            const db = await openRecoveryDatabase();
            if (!db) return false;
            await new Promise(function (resolve, reject) {
                const tx = db.transaction(RECOVERY_STORE_NAME, 'readwrite');
                tx.objectStore(RECOVERY_STORE_NAME).put({
                    id: PERSISTED_FILE_HANDLE_KEY,
                    handle: handle,
                    fileName: handle.name || currentFileName,
                    savedAt: new Date().toISOString()
                });
                tx.oncomplete = resolve;
                tx.onerror = function () { reject(tx.error || new Error('Could not remember the active project file.')); };
                tx.onabort = function () { reject(tx.error || new Error('Remembering the active project file was cancelled.')); };
            });
            return true;
        } catch (error) {
            // Saving the drawing must continue even if the browser disallows
            // persisting a FileSystemFileHandle in IndexedDB.
            console.warn('SAFAR EDGE could not persist the active file handle:', error);
            return false;
        }
    }

    async function restorePersistedFileHandle() {
        try {
            const db = await openRecoveryDatabase();
            if (!db) return false;
            const record = await new Promise(function (resolve, reject) {
                const tx = db.transaction(RECOVERY_STORE_NAME, 'readonly');
                const request = tx.objectStore(RECOVERY_STORE_NAME).get(PERSISTED_FILE_HANDLE_KEY);
                request.onsuccess = function () { resolve(request.result || null); };
                request.onerror = function () { reject(request.error || new Error('Could not read the active project file handle.')); };
            });
            const handle = record && record.handle;
            if (!handle || handle.kind !== 'file' || typeof handle.getFile !== 'function') {
                if (record) await deletePersistedFileHandle();
                return false;
            }
            currentFileHandle = handle;
            currentFileName = handle.name || record.fileName || 'Untitled.est';
            // Do not request permission during page load. Save (a user action)
            // can request it if the browser reports "prompt".
            return true;
        } catch (error) {
            console.warn('SAFAR EDGE could not restore the active project file:', error);
            currentFileHandle = null;
            return false;
        }
    }

    async function restorePersistedProjectState() {
        await restorePersistedProjectMetadata();
        await restorePersistedFileHandle();
    }

    async function saveRecoverySnapshot(data, version = dirtyVersion) {
        const db = await openRecoveryDatabase();
        if (!db) return false;

        return new Promise(function (resolve, reject) {
            const tx = db.transaction(RECOVERY_STORE_NAME, 'readwrite');
            const store = tx.objectStore(RECOVERY_STORE_NAME);
            const request = store.get(RECOVERY_KEY);

            let skipped = false;

            request.onsuccess = function () {
                const existing = request.result;

                // An older AutoSave must never overwrite a newer snapshot
                // created during the same browser session.
                if (
                    existing &&
                    existing.sessionId === RECOVERY_SESSION_ID &&
                    Number(existing.version || 0) > Number(version || 0)
                ) {
                    skipped = true;
                    return;
                }

                store.put({
                    id: RECOVERY_KEY,
                    savedAt: new Date().toISOString(),
                    fileName: currentFileName || 'Unsaved project',
                    sessionId: RECOVERY_SESSION_ID,
                    version: Number(version) || 0,
                    data: data
                });
            };

            request.onerror = function () {
                reject(request.error || new Error('Could not read the existing recovery snapshot.'));
            };

            tx.oncomplete = function () {
                resolve(!skipped);
            };

            tx.onerror = function () {
                reject(tx.error || new Error('Could not write the local recovery copy.'));
            };

            tx.onabort = function () {
                reject(tx.error || new Error('Local recovery write was cancelled.'));
            };
        });
    }

    async function readRecoverySnapshot() {
        const db = await openRecoveryDatabase();
        if (!db) return null;
        return new Promise(function (resolve, reject) {
            const tx = db.transaction(RECOVERY_STORE_NAME, 'readonly');
            const request = tx.objectStore(RECOVERY_STORE_NAME).get(RECOVERY_KEY);
            request.onsuccess = function () { resolve(request.result || null); };
            request.onerror = function () { reject(request.error || new Error('Could not read the local recovery copy.')); };
        });
    }

    async function archiveRecoverySnapshot() {
        try {
            const snapshot = await readRecoverySnapshot();
            if (!snapshot || !snapshot.data) return false;
            const db = await openRecoveryDatabase();
            if (!db) return false;
            const id = 'recent-recovery-' + Date.now();
            await new Promise(function (resolve, reject) {
                const tx = db.transaction(RECOVERY_STORE_NAME, 'readwrite');
                tx.objectStore(RECOVERY_STORE_NAME).put({
                    id: id,
                    savedAt: snapshot.savedAt || new Date().toISOString(),
                    fileName: snapshot.fileName || 'Recovered working copy',
                    data: snapshot.data
                });
                tx.oncomplete = resolve;
                tx.onerror = function () { reject(tx.error); };
                tx.onabort = function () { reject(tx.error); };
            });
            return true;
        } catch (error) {
            console.warn('SAFAR EDGE could not archive the previous recovery snapshot:', error);
            return false;
        }
    }

    async function readRecentRecoverySnapshots() {
        try {
            const db = await openRecoveryDatabase();
            if (!db) return [];
            return await new Promise(function (resolve, reject) {
                const tx = db.transaction(RECOVERY_STORE_NAME, 'readonly');
                const req = tx.objectStore(RECOVERY_STORE_NAME).getAll();
                req.onsuccess = function () {
                    resolve((req.result || []).filter(function (item) {
                        return item && typeof item.id === 'string' && item.id.indexOf('recent-recovery-') === 0 && item.data;
                    }));
                };
                req.onerror = function () { reject(req.error); };
            });
        } catch (error) {
            console.warn('SAFAR EDGE archived recovery list could not be read:', error);
            return [];
        }
    }

    async function deleteRecoverySnapshot() {
        try {
            const db = await openRecoveryDatabase();
            if (!db) return;
            await new Promise(function (resolve, reject) {
                const tx = db.transaction(RECOVERY_STORE_NAME, 'readwrite');
                tx.objectStore(RECOVERY_STORE_NAME).delete(RECOVERY_KEY);
                tx.oncomplete = resolve;
                tx.onerror = function () { reject(tx.error); };
                tx.onabort = function () { reject(tx.error); };
            });
            recoveryNoticeShown = false;
        } catch (error) {
            console.warn('SAFAR EDGE recovery cleanup failed:', error);
        }
    }

    async function autoSaveProject() {
        if (!isDirty || autoSaveInProgress || dirtyVersion <= lastAutoSavedVersion) return;
        autoSaveInProgress = true;
        const versionBeingSaved = dirtyVersion;

        try {
            const data = buildProjectData();

            // Unsaved drawings are written to the private temporary local file.
            // This file is never treated as the user's permanent project.
            if (!currentFileHandle && temporaryFileHandle &&
                typeof temporaryFileHandle.createWritable === 'function') {
                await writeToHandle(temporaryFileHandle, data);
                lastAutoSavedVersion = versionBeingSaved;
                if (dirtyVersion === versionBeingSaved) isDirty = false;
                getContext().notify('Temporary working copy saved locally. Use Save or Save As to choose a permanent file.');
                return;
            }

            // If a project file is open and write permission is already granted,
            // update that exact .est file. Do not trigger permission prompts in a timer.
            if (currentFileHandle && typeof currentFileHandle.createWritable === 'function') {
                let permission = 'granted';
                if (typeof currentFileHandle.queryPermission === 'function') {
                    permission = await currentFileHandle.queryPermission({ mode: 'readwrite' });
                }
                if (permission === 'granted') {
                    await writeToHandle(currentFileHandle, data);
                    // Persist the browser recovery copy before marking this
                    // version clean. If IndexedDB fails, the retry path below
                    // remains active instead of silently losing refresh recovery.
                    await saveRecoverySnapshot(data, versionBeingSaved);
                    lastAutoSavedVersion = versionBeingSaved;
                    if (dirtyVersion === versionBeingSaved) isDirty = false;
                    getContext().notify('AutoSaved: ' + currentFileName);
                    return;
                }
            }

            // No file handle / no silent write permission: keep a recovery copy
            // in this browser's IndexedDB. This is local to this browser profile.
            const stored = await saveRecoverySnapshot(data, versionBeingSaved);
            if (stored) {
                lastAutoSavedVersion = versionBeingSaved;
                if (!recoveryNoticeShown) {
                    recoveryNoticeShown = true;
                    getContext().notify(currentFileHandle
                        ? 'AutoSave recovery copy stored locally. Use Save to retry writing ' + currentFileName + '.'
                        : 'AutoSave recovery copy stored locally. Use Save to download an updated .est copy of ' + (currentFileName || 'this project') + '.');
                }
            }
        } catch (error) {
            console.error('SAFAR EDGE AutoSave failed:', error);
            // If writing the selected .est file fails (for example, the
            // browser revoked file permission), fall back to a local snapshot
            // so a refresh still cannot discard the current drawing.
            try {
                const fallbackData = buildProjectData();
                const stored = await saveRecoverySnapshot(fallbackData, versionBeingSaved);
                if (stored) {
                    lastAutoSavedVersion = versionBeingSaved;
                    recoveryNoticeShown = true;
                    getContext().notify('File AutoSave was unavailable; your working copy was saved in browser recovery storage.');
                } else {
                    getContext().notify('AutoSave failed: ' + error.message);
                }
            } catch (recoveryError) {
                console.error('SAFAR EDGE recovery fallback failed:', recoveryError);
                try { getContext().notify('AutoSave failed: ' + recoveryError.message); } catch (_) {}
            }
        } finally {
            autoSaveInProgress = false;
            if (isDirty && dirtyVersion > lastAutoSavedVersion) {
                scheduleRecoveryAutoSave(500);
            }
        }
    }

    function startAutoSaveTimer() {
        if (autoSaveTimer) global.clearInterval(autoSaveTimer);
        autoSaveTimer = global.setInterval(autoSaveProject, getAutoSaveIntervalSeconds() * 1000);
    }

    async function offerRecoveryOnStartup() {
        try {
            const snapshot = await readRecoverySnapshot();
            if (!snapshot || !snapshot.data) return;

            const snapshotName = snapshot.fileName || 'Untitled project';
            const activeName = currentFileName || '';
            const sameActiveProject = !activeName || activeName === snapshotName;

            // When the recovery belongs to the active project, restore it
            // automatically. A hard refresh should not require the user to
            // remember to reopen the same .est file or accept a recovery prompt.
            if (!sameActiveProject && !global.confirm(
                'A local AutoSave recovery copy was found for "' + snapshotName + '".\n\n' +
                'The currently remembered project is "' + activeName + '". Restore the recovery copy?'
            )) {
                // Never delete a recovery copy merely because the user chooses
                // not to restore it on this page load.
                getContext().notify('Recovery copy for ' + snapshotName + ' was kept locally.');
                return;
            }

            isRestoringProject = true;
            try { await loadProjectData(snapshot.data); }
            finally { isRestoringProject = false; }

            // The latest viewport may be newer than the last drawing AutoSave.
            // Restore this independent camera snapshot after geometry recovery.
            restoreViewportState();

            // Keep an unsaved drawing unnamed so its first Save still opens
            // Save As; named existing projects retain their original filename.
            if (snapshotName !== 'Unsaved project' && (!currentFileName || currentFileName !== snapshotName)) {
                currentFileName = snapshotName;
            }
            await persistActiveProjectMetadata(currentFileName);
            isDirty = false;
            lastAutoSavedVersion = dirtyVersion;
            recoveryNoticeShown = true;
            restoreCadCrosshairCursor();
            getContext().notify('Restored your latest local working copy: ' + currentFileName + '.');
        } catch (error) {
            console.error('SAFAR EDGE recovery restore failed:', error);
            global.alert('Unable to restore AutoSave recovery copy: ' + error.message);
        }
    }

    function registerProjectShortcuts() {
        global.addEventListener('keydown', function (event) {
            if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
            const key = String(event.key || '').toLowerCase();
            if (key !== 's' && key !== 'o') return;
            if (!document.getElementById('cad-canvas-container')) return;

            event.preventDefault();
            event.stopImmediatePropagation();

            const run = key === 'o'
                ? openProject()
                : (event.shiftKey ? saveProjectAs() : saveProject());
            Promise.resolve(run).catch(function (error) {
                if (error && error.name !== 'AbortError') {
                    global.alert((key === 'o' ? 'Unable to open project: ' : 'Unable to save project: ') + error.message);
                }
            });
        }, true);
    }

    // Defaults for newly-created blank drawings. Existing saved projects
    // retain their own dimension styles when reopened; New Project uses this
    // fresh default profile.
    global.SAFAR_EDGE_DEFAULT_DIMENSION_SETTINGS =
        cloneJSON(global.CAD.Dimension.getSettings());

    ['ISO-25', 'CIVIL-2.5'].forEach(function (styleName) {
        const style = global.SAFAR_EDGE_DEFAULT_DIMENSION_SETTINGS.styles &&
            global.SAFAR_EDGE_DEFAULT_DIMENSION_SETTINGS.styles[styleName];
        if (!style) return;
        style.textHeight = 15;
        style.arrowSize = 3;
    });
    global.SAFAR_EDGE_DEFAULT_DIMENSION_SETTINGS.currentStyle = 'ISO-25';

    global.SafarEdgeProjectFiles = {
        newProject,
        openProject,
        saveProject,
        saveProjectAs,
        showRecentProjects,
        listRecentProjects,
        markDirty,
        createSpreadsheetHooks,
        getAutoSaveIntervalSeconds,
        setAutoSaveIntervalSeconds,
        autoSaveNow: autoSaveProject,
        persistViewportState,

        getCurrentFileName: function () {
            return currentFileName;
        },

        getCurrentProjectId: function () {
            return currentProjectId;
        },

        getStartupMode: function () {
            return startupMode;
        },

        getTemporaryWorkingFileInfo: function () {
            return { name: temporaryFileName, mode: temporaryStorageMode, ready: !!temporaryFileHandle };
        },

        isDirty: function () {
            return isDirty;
        }
    };

    // Register project shortcuts before the CAD engine's bubbling key handler.
    registerProjectShortcuts();
    bindViewportPersistence();

    // Startup has two deliberately separate paths:
    // 1) A new window launched from Home carries a one-use session marker and
    //    starts blank.
    // 2) A reload/hard refresh has no marker, so restore the existing project,
    //    local recovery snapshot, camera and viewport exactly as before.
    global.addEventListener('load', async function () {
        try {
            // The library script loads after this project-files script.
            // By the window load event, all scripts are available.
            bindComponentLibraryChanges();
            if (freshHomeLaunchRequested) {
                startupMode = 'fresh-home-launch';
                // newProject() clears the prior active recovery state and
                // creates a new temporary local working file. This branch is
                // never run by a hard refresh because the marker is consumed
                // on the first load of the newly opened CAD window.
                await newProject();
                // A fresh drawing must not inherit the previous unsaved
                // workspace camera. The normal reload path deliberately keeps
                // this key so camera/zoom/pan restore exactly after refresh.
                try {
                    global.localStorage.removeItem('safaredge.viewport.unsaved-workspace');
                } catch (storageError) {
                    console.warn('SAFAR EDGE: could not clear the previous blank-workspace viewport:', storageError);
                }
                console.info('SAFAR EDGE: new blank CAD session launched from Home.');
            } else {
                startupMode = 'restore-existing-session';
                await restorePersistedProjectState();
                startAutoSaveTimer();
                await offerRecoveryOnStartup();
            }
        } catch (error) {
            console.error('SAFAR EDGE CAD startup failed:', error);
            try {
                getContext().notify('CAD startup recovery encountered an issue: ' + error.message);
            } catch (_) {}
        }

        if (!autoSaveTimer) startAutoSaveTimer();
    }, { once: true });

    // Flush pending edits when the user switches tabs or refreshes/closes.
    // The debounced save above is the primary protection; these lifecycle
    // hooks provide an additional best-effort final snapshot.
    global.addEventListener('pagehide', function () {
        if (autoSaveDebounceTimer) {
            global.clearTimeout(autoSaveDebounceTimer);
            autoSaveDebounceTimer = null;
        }
        autoSaveProject();
    });

    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') autoSaveProject();
    });

    // Register the .est operating-system launch receiver when supported.
    registerOperatingSystemFileHandler();

})(window);
