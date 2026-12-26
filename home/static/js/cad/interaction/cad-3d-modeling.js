/* SAFAR EDGE — Browser-side 3D modelling and navigation layer.
 * Uses the existing Three.js scene, renderer and CAD entity/history APIs.
 * No server-side geometry processing or additional Python packages.
 */
(function (global) {
    'use strict';

    const CAD = global.CAD;
    const THREE = global.THREE;
    if (!CAD || !THREE) throw new Error('SAFAR EDGE 3D: CAD core or Three.js is unavailable.');


    // Closed triangle mesh volume in drawing mm^3. Shift coordinates to the
    // first vertex to reduce floating-point cancellation at large coordinates.
    function calculateClosedMeshVolume(positionValues, indexValues) {
        if (!Array.isArray(positionValues) || positionValues.length < 36) return 0;
        const vertexCount = Math.floor(positionValues.length / 3);
        const indices = Array.isArray(indexValues) && indexValues.length
            ? indexValues : Array.from({ length: vertexCount }, (_, i) => i);
        if (indices.length < 12 || indices.length % 3 !== 0) return 0;
        const ox = Number(positionValues[0]) || 0;
        const oy = Number(positionValues[1]) || 0;
        const oz = Number(positionValues[2]) || 0;
        let sixVolume = 0;
        for (let i = 0; i + 2 < indices.length; i += 3) {
            const ia = Number(indices[i]) * 3;
            const ib = Number(indices[i + 1]) * 3;
            const ic = Number(indices[i + 2]) * 3;
            if (![ia, ib, ic].every(k => Number.isInteger(k) && k >= 0 && k + 2 < positionValues.length)) return 0;
            const ax = Number(positionValues[ia]) - ox, ay = Number(positionValues[ia + 1]) - oy, az = Number(positionValues[ia + 2]) - oz;
            const bx = Number(positionValues[ib]) - ox, by = Number(positionValues[ib + 1]) - oy, bz = Number(positionValues[ib + 2]) - oz;
            const cx = Number(positionValues[ic]) - ox, cy = Number(positionValues[ic + 1]) - oy, cz = Number(positionValues[ic + 2]) - oz;
            sixVolume += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
        }
        const volume = Math.abs(sixVolume / 6);
        return Number.isFinite(volume) ? volume : 0;
    }


    // Attach the independent engineering geometry definition after the legacy
    // CAD userData has been populated. Keep this metadata additive: existing
    // solid properties used by rendering, selection and project files remain intact.
    function attachEngineeringGeometry(solid, options) {
        const manager = global.SafarEdgeGeometry;
        if (!manager || typeof manager.attachNew !== 'function') {
            console.warn('SAFAR EDGE: Geometry manager is unavailable; solid created without engineering metadata.');
            return false;
        }

        options = options || {};
        const data = solid && solid.userData ? solid.userData : {};
        const position = solid && solid.position ? solid.position : { x: 0, y: 0, z: 0 };
        const rotation = solid && solid.rotation ? solid.rotation : { x: 0, y: 0, z: 0 };
        const scale = solid && solid.scale ? solid.scale : { x: 1, y: 1, z: 1 };

        try {
            manager.attachNew(solid, {
                type: options.type || 'extrusion',
                representation: 'mesh',
                name: options.name || 'CAD Solid',
                engine: 'three',
                operation: options.operation || 'extrusion',
                sourceEntityId: options.sourceEntityId || null,
                category: options.category || 'unclassified-solid',
                parameters: options.parameters || {},
                transform: {
                    position: { x: Number(position.x) || 0, y: Number(position.y) || 0, z: Number(position.z) || 0 },
                    rotation: { x: Number(rotation.x) || 0, y: Number(rotation.y) || 0, z: Number(rotation.z) || 0 },
                    scale: { x: Number(scale.x) || 1, y: Number(scale.y) || 1, z: Number(scale.z) || 1 }
                },
                engineering: {
                    category: options.category || 'unclassified-solid',
                    properties: {
                        layer: data.layer || '0',
                        profileType: data.profileType || 'unknown',
                        extrusionMode: data.extrusionMode || 'DISTANCE',
                        measurementStatus: 'not-classified'
                    }
                }
            });
            return true;
        } catch (error) {
            console.error('SAFAR EDGE: Could not attach engineering geometry metadata.', error);
            return false;
        }
    }

    // SAFAR EDGE now runs as one continuous 3D model workspace.
    let mode = '3D';
    let activeStandardView = 'top';
    let activeWorkPlane = 'XY';
    // Temporary drafting frame used only while CUTOUT captures a native profile.
    // It is anchored to the selected solid's actual face hit, not the camera target.
    let cutoutDrawingFrame = null;
    // Temporary face-aligned drafting plane locked for the duration of one drawing command.
    let drawingSurfaceFrame = null;
    let orbitEnabled = false;
    let viewCube = null;
    let sidePanel = null;
    let layerQuickPanel = null;
    let layerQuickSelect = null;
    let extrudeHeightInput = null;
    let extrudeHeightMm = 3000;
    let depthAnchorMode = 'BOTTOM'; // BOTTOM keeps Bottom RL fixed; TOP keeps Top RL fixed.
    // EXTRUDE direction configuration
    let extrudeDirectionMode = 'NORMAL';
    let extrudeSideMode = 'ONE_SIDE';
    let extrudeTaperAngle = 0;
    let extrudeTerminationMode = 'DISTANCE';
    let extrudeTerminationSelect = null;
    let extrudeSideSelect = null;
    let extrudeTaperInput = null;
    let extrudeCustomVector = new THREE.Vector3(0, 0, 1);
    // Phase 4: transient extrusion preview and selectable viewport direction handles.
    let extrusionPreviewGroup = null;
    let extrusionGizmoGroup = null;
    let extrusionPreviewActive = false;
    let extrusionPreviewHeight = 3000;
    let extrusionGizmoHandles = [];

    let extrudeDirectionSelect = null;
    let extrudeVectorInputs = {};
    const viewButtons = Object.create(null);
    let saved2DView = null; // retained only for backwards-compatible project files
    let modelExtent = 1000;
    let target = new THREE.Vector3(0, 0, 0);
    let drag = null;
    let navigationGestureActive = false;
    let suppressNavigationClick = false;
    let benchmarkRL = 100.0; // project datum: world Z=0 corresponds to RL 100.000 m
    let lightsAdded = false;
    let button = null;
    let fillButton = null;
    let solidFillEnabled = true;
    const SOLID_DISPLAY_STATE_VERSION = 2;
    // Keep the user's last FILL setting synchronously in browser storage as
    // well as in the .est/recovery snapshot. This closes the refresh window
    // where pagehide/async autosave may not finish before the browser reloads.
    const SOLID_FILL_STORAGE_PREFIX = 'safaredge.solidFillPreference.v1:';
    let restoreFitToken = 0;
    let environmentControl = null;
    let environmentTexture = null;
    let environmentTarget = null;
    let environmentSource = null;
    let environmentLoadToken = 0;
    let environmentReady = false;
    const ENVIRONMENTS = {
        'Studio softbox': 'https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/studio_small_09_1k.hdr',
        'Outdoor daylight': 'https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/kloofendal_48d_partly_cloudy_1k.hdr',
        'Sunset': 'https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/venice_sunset_1k.hdr'
    };

    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

    function context() { return CAD.createContext(); }
    function camera() { return context().getCamera(); }
    function renderer() { return context().getRenderer(); }
    function scene() { return context().getScene(); }

    function updateButton() {
        // Backward compatibility: remove the obsolete 2D/3D mode switch.
        const obsolete = global.document.getElementById('cad-st-3d-view');
        if (obsolete) obsolete.remove();
        updateFillButton();
    }

    function solidFillStorageKey() {
        let projectId = null;
        try {
            const projectFiles = global.SafarEdgeProjectFiles;
            if (projectFiles && typeof projectFiles.getCurrentProjectId === 'function') {
                projectId = projectFiles.getCurrentProjectId();
            }
        } catch (_) {}
        return SOLID_FILL_STORAGE_PREFIX + (projectId ? String(projectId) : 'unsaved-workspace');
    }

    function persistSolidFillPreference() {
        try {
            global.localStorage.setItem(solidFillStorageKey(), solidFillEnabled ? '1' : '0');
        } catch (_) {
            // The .est navigation state remains the fallback when storage is unavailable.
        }
    }

    function readSolidFillPreference() {
        try {
            const stored = global.localStorage.getItem(solidFillStorageKey());
            if (stored === '1') return true;
            if (stored === '0') return false;
        } catch (_) {}
        return null;
    }

    function updateFillButton() {
        fillButton = global.document.getElementById('cad-st-3d-fill');
        if (!fillButton) return;
        fillButton.textContent = solidFillEnabled ? 'FILL ON' : 'FILL OFF';
        fillButton.classList.toggle('active', solidFillEnabled);
        fillButton.setAttribute('aria-pressed', solidFillEnabled ? 'true' : 'false');
        fillButton.title = 'Toggle 3D solid surface colours. Edges remain visible when fill is OFF.';
    }

    function getSolidLayerColor(object) {
        const layerName = String(
            (object && object.userData && object.userData.layer) || '0'
        );

        const settings = CAD.Dimension &&
            typeof CAD.Dimension.getSettings === 'function'
            ? (CAD.Dimension.getSettings() || {})
            : {};

        const layer = (settings.layers || {})[layerName];

        return layer && layer.color ? layer.color : '#ffffff';
    }

    function isRccSlabForDisplay(object) {
        const layer = String(object && object.userData && object.userData.layer || '').toLowerCase();
        const memberType = String(object && object.userData &&
            (object.userData.memberType || object.userData.structuralMemberType) || '').toLowerCase();
        return layer.includes('slab') || memberType === 'slab';
    }

    function getRccColumnWorldBoxes(exceptObject) {
        // Use one active CAD context for both object-list and scene access.
        // Earlier versions repeatedly created context wrappers and silently
        // fell back to the uncut outline when no owner was discovered.
        const boxes = [];
        const seen = new Set();
        let cadContext = null;
        try { cadContext = context(); } catch (_) {}

        const isColumnMetadata = data => {
            if (!data) return false;
            return [
                data.layer, data.layerName, data.layer_name,
                data.memberType, data.structuralMemberType,
                data.member_type, data.structural_type, data.category
            ].some(value => String(value || '').trim().toLowerCase().includes('column'));
        };

        const candidates = [];
        const add = obj => {
            if (obj && obj !== exceptObject && !candidates.includes(obj)) candidates.push(obj);
        };
        try {
            const list = cadContext && typeof cadContext.getObjects === 'function'
                ? cadContext.getObjects() : [];
            if (Array.isArray(list)) list.forEach(add);
        } catch (_) {}
        try {
            const root = cadContext && typeof cadContext.getScene === 'function'
                ? cadContext.getScene() : null;
            if (root && typeof root.updateMatrixWorld === 'function') root.updateMatrixWorld(true);
            if (root && typeof root.traverse === 'function') root.traverse(add);
        } catch (_) {}

        candidates.forEach(candidate => {
            if (!candidate || candidate === exceptObject) return;
            let owner = candidate;
            let cursor = candidate;
            while (cursor) {
                if (isColumnMetadata(cursor.userData)) { owner = cursor; break; }
                cursor = cursor.parent;
            }
            if (!isColumnMetadata(owner.userData) || seen.has(owner)) return;
            seen.add(owner);
            try {
                if (typeof owner.updateWorldMatrix === 'function') owner.updateWorldMatrix(true, true);
                else if (typeof owner.updateMatrixWorld === 'function') owner.updateMatrixWorld(true);
                const box = new THREE.Box3().setFromObject(owner);
                if (!box.isEmpty() && [box.min.x,box.min.y,box.min.z,box.max.x,box.max.y,box.max.z].every(Number.isFinite)) {
                    boxes.push(box);
                }
            } catch (_) {}
        });
        return boxes;
    }

    function createSlabEdgesClippedAtColumns(object, sourceGeometry) {
        const columns = getRccColumnWorldBoxes(object);
        if (!columns.length) return sourceGeometry;
        if (typeof object.updateMatrixWorld === 'function') object.updateMatrixWorld(true);
        const attr = sourceGeometry && sourceGeometry.getAttribute && sourceGeometry.getAttribute('position');
        if (!attr || attr.count < 2) return sourceGeometry;

        const out = [];
        const toWorld = p => object.localToWorld(p.clone());
        const toLocal = p => object.worldToLocal(p.clone());
        const pointAt = (a, b, t) => new THREE.Vector3(
            a.x + (b.x-a.x)*t, a.y + (b.y-a.y)*t, a.z + (b.z-a.z)*t
        );
        function intervalForBox(a, b, box) {
            // Slab perimeter clipping is a plan-footprint operation. Do not
            // require Z overlap: column/slab top levels can differ by tiny
            // modelling tolerances, while their XY junction must remain clean.
            const e = 1.0;
            const lo = [box.min.x-e, box.min.y-e];
            const hi = [box.max.x+e, box.max.y+e];
            const av = [a.x,a.y], bv = [b.x,b.y];
            let t0=0, t1=1;
            for (let k=0;k<2;k++) {
                const d=bv[k]-av[k];
                if (Math.abs(d)<1e-10) {
                    if (av[k]<lo[k] || av[k]>hi[k]) return null;
                } else {
                    let x=(lo[k]-av[k])/d, y=(hi[k]-av[k])/d;
                    if (x>y) { const q=x; x=y; y=q; }
                    t0=Math.max(t0,x);
                    t1=Math.min(t1,y);
                    if (t0>=t1) return null;
                }
            }
            return [Math.max(0,t0),Math.min(1,t1)];
        }

        // EdgesGeometry is a sequence of independent line segments. Remove only
        // the portions inside column world-space footprints, leaving all other
        // slab edges and all solid surfaces/materials unchanged.
        for (let i=0;i+1<attr.count;i+=2) {
            const a=toWorld(new THREE.Vector3(attr.getX(i),attr.getY(i),attr.getZ(i)));
            const b=toWorld(new THREE.Vector3(attr.getX(i+1),attr.getY(i+1),attr.getZ(i+1)));
            const cuts=[];
            columns.forEach(box => { const r=intervalForBox(a,b,box); if (r && r[1]-r[0]>1e-8) cuts.push(r); });
            if (!cuts.length) {
                const p=toLocal(a), q=toLocal(b); out.push(p.x,p.y,p.z,q.x,q.y,q.z); continue;
            }
            cuts.sort((x,y)=>x[0]-y[0]);
            const merged=[];
            cuts.forEach(r=>{
                const last=merged[merged.length-1];
                if (last && r[0]<=last[1]+1e-8) last[1]=Math.max(last[1],r[1]);
                else merged.push([r[0],r[1]]);
            });
            let cursor=0;
            const emit=(t0,t1)=>{
                if (t1-t0<=1e-8) return;
                const p=toLocal(pointAt(a,b,t0)), q=toLocal(pointAt(a,b,t1));
                out.push(p.x,p.y,p.z,q.x,q.y,q.z);
            };
            merged.forEach(r=>{ emit(cursor,r[0]); cursor=Math.max(cursor,r[1]); });
            emit(cursor,1);
        }
        const geometry=new THREE.BufferGeometry();
        geometry.setAttribute('position',new THREE.Float32BufferAttribute(out,3));
        return geometry;
    }


    // Build a display-only slab mesh with RCC column footprints removed.
    // The source CAD mesh remains intact for selection, editing and takeoff.
    function clipSlabTriangleAgainstColumnBoxes(object, sourceGeometry, boxes) {
        if (typeof object.updateMatrixWorld === 'function') object.updateMatrixWorld(true);
        const pos = sourceGeometry && sourceGeometry.getAttribute && sourceGeometry.getAttribute('position');
        if (!pos || pos.count < 3) return null;
        const index = sourceGeometry.index;
        const triangleCount = index ? index.count / 3 : pos.count / 3;
        const out = [];

        const readVertex = n => {
            const i = index ? index.getX(n) : n;
            const local = new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i));
            return object.localToWorld(local);
        };
        const interpolate = (a, b, t) => new THREE.Vector3(
            a.x + (b.x-a.x)*t, a.y + (b.y-a.y)*t, a.z + (b.z-a.z)*t
        );

        function clipHalfSpace(poly, axis, value, keepLess) {
            if (!poly.length) return [];
            const result = [];
            const inside = p => keepLess ? p[axis] <= value + 1e-7 : p[axis] >= value - 1e-7;
            for (let i=0; i<poly.length; i++) {
                const a = poly[i], b = poly[(i+1)%poly.length];
                const ia = inside(a), ib = inside(b);
                if (ia && ib) result.push(b.clone());
                else if (ia && !ib) {
                    const d = b[axis]-a[axis];
                    if (Math.abs(d)>1e-12) result.push(interpolate(a,b,(value-a[axis])/d));
                } else if (!ia && ib) {
                    const d = b[axis]-a[axis];
                    if (Math.abs(d)>1e-12) result.push(interpolate(a,b,(value-a[axis])/d));
                    result.push(b.clone());
                }
            }
            return result;
        }

        // Return polygon fragments outside one AABB; the remaining inside
        // fragment is intentionally discarded.
        function subtractBox(poly, box) {
            let candidates = [poly];
            const outside = [];
            const planes = [
                ['x', box.min.x, false], ['x', box.max.x, true],
                ['y', box.min.y, false], ['y', box.max.y, true],
                ['z', box.min.z, false], ['z', box.max.z, true]
            ];
            planes.forEach(([axis, value, keepLess]) => {
                const next = [];
                candidates.forEach(candidate => {
                    const outSide = clipHalfSpace(candidate, axis, value, !keepLess);
                    if (outSide.length >= 3) outside.push(outSide);
                    const inSide = clipHalfSpace(candidate, axis, value, keepLess);
                    if (inSide.length >= 3) next.push(inSide);
                });
                candidates = next;
            });
            return outside;
        }

        for (let t=0; t<triangleCount; t++) {
            let pieces = [[readVertex(t*3), readVertex(t*3+1), readVertex(t*3+2)]];
            boxes.forEach(box => {
                const next = [];
                pieces.forEach(poly => next.push(...subtractBox(poly, box)));
                pieces = next;
            });
            pieces.forEach(poly => {
                if (poly.length < 3) return;
                const first = object.worldToLocal(poly[0].clone());
                for (let i=1; i<poly.length-1; i++) {
                    const b = object.worldToLocal(poly[i].clone());
                    const c = object.worldToLocal(poly[i+1].clone());
                    out.push(first.x,first.y,first.z,b.x,b.y,b.z,c.x,c.y,c.z);
                }
            });
        }

        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
        if (geometry.computeVertexNormals) geometry.computeVertexNormals();
        if (geometry.computeBoundingSphere) geometry.computeBoundingSphere();
        return geometry;
    }

    function ensureSlabDisplaySurface(object) {
        if (!object || !object.geometry || !object.children || !isRccSlabForDisplay(object)) return null;
        let display = object.children.find(child =>
            child && child.userData && child.userData.isSafarSlabDisplaySurface
        );
        if (typeof object.updateMatrixWorld === 'function') object.updateMatrixWorld(true);
        const boxes = getRccColumnWorldBoxes(object);
        const sourceVersion = object.geometry.getAttribute('position') &&
            (object.geometry.getAttribute('position').version || 0);
        const objectTransform = object.matrixWorld && object.matrixWorld.elements
            ? object.matrixWorld.elements.map(v => Number(v).toFixed(5)).join(',')
            : '';
        const signature = [
            object.geometry.uuid, sourceVersion, objectTransform,
            ...boxes.map(box => [
                box.min.x,box.min.y,box.min.z,box.max.x,box.max.y,box.max.z
            ].map(v => Number(v).toFixed(3)).join(','))
        ].join('|');

        if (!display) {
            display = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
                color: 0xffffff, side: THREE.DoubleSide,
                depthTest: true, depthWrite: true,
                transparent: false, toneMapped: false
            }));
            display.name = 'SAFAR_EDGE_SLAB_DISPLAY_SURFACE';
            display.userData = display.userData || {};
            display.userData.isSafarSlabDisplaySurface = true;
            display.renderOrder = 0;
            display.frustumCulled = false;
            object.add(display);
        }

        if (display.userData.sourceSignature !== signature) {
            const clipped = boxes.length
                ? clipSlabTriangleAgainstColumnBoxes(object, object.geometry, boxes)
                : object.geometry.clone();
            if (clipped) {
                if (display.geometry) display.geometry.dispose();
                display.geometry = clipped;
                display.userData.sourceSignature = signature;
            }
        }

        const sourceMaterial = Array.isArray(object.material) ? object.material[0] : object.material;
        if (sourceMaterial && sourceMaterial.color && display.material) {
            display.material.color.copy(sourceMaterial.color);
            display.material.opacity = sourceMaterial.opacity === undefined ? 1 : sourceMaterial.opacity;
            display.material.transparent = !!sourceMaterial.transparent;
            display.material.needsUpdate = true;
        }
        display.visible = solidFillEnabled;
        return display;
    }

    function ensureSolidEdges(object) {
        if (!object || !object.geometry || !object.children) return null;
        let edgeLines=object.children.find(child=>child && child.userData && child.userData.isCadSolidEdges);
        if (solidFillEnabled) { if (edgeLines) edgeLines.visible=false; return edgeLines; }

        const position=object.geometry.getAttribute('position');
        if (!position || !position.count) return null;
        const positionVersion=position.version || 0;
        const needsBase=!edgeLines || !edgeLines.userData.baseEdgeGeometry ||
            edgeLines.userData.sourceGeometryId!==object.geometry.uuid ||
            edgeLines.userData.sourcePositionVersion!==positionVersion;

        if (!edgeLines) {
            edgeLines=new THREE.LineSegments(new THREE.BufferGeometry(),new THREE.LineBasicMaterial({
                color:getSolidLayerColor(object), depthTest:true, depthWrite:false,
                transparent:false, toneMapped:false
            }));
            edgeLines.name='SAFAR_EDGE_SOLID_OUTLINES';
            edgeLines.userData=edgeLines.userData || {};
            edgeLines.userData.isCadSolidEdges=true;
            object.add(edgeLines);
        }
        if (needsBase) {
            if (edgeLines.userData.baseEdgeGeometry) edgeLines.userData.baseEdgeGeometry.dispose();
            edgeLines.userData.baseEdgeGeometry=new THREE.EdgesGeometry(object.geometry,5);
            edgeLines.userData.sourceGeometryId=object.geometry.uuid;
            edgeLines.userData.sourcePositionVersion=positionVersion;
        }

        const base=edgeLines.userData.baseEdgeGeometry;
        let display=base;
        if (isRccSlabForDisplay(object)) {
            display=createSlabEdgesClippedAtColumns(object,base);
        }
        if (edgeLines.userData.displayEdgeGeometry && edgeLines.userData.displayEdgeGeometry!==base) {
            edgeLines.userData.displayEdgeGeometry.dispose();
        }
        edgeLines.userData.displayEdgeGeometry=display===base ? null : display;
        edgeLines.userData.columnClipDiagnostics = {
            slabRecognized: isRccSlabForDisplay(object),
            columnBoxCount: isRccSlabForDisplay(object) ? getRccColumnWorldBoxes(object).length : 0,
            baseSegmentCount: base && base.getAttribute('position') ? base.getAttribute('position').count / 2 : 0,
            displaySegmentCount: display && display.getAttribute('position') ? display.getAttribute('position').count / 2 : 0,
            clippedGeometryAssigned: display !== base
        };
        edgeLines.geometry=display;
        const rebuilt=display && display.getAttribute && display.getAttribute('position');
        edgeLines.visible=!!(rebuilt && rebuilt.count);
        edgeLines.renderOrder=1000;
        edgeLines.frustumCulled=false;
        if (edgeLines.material) {
            edgeLines.material.visible=true;
            edgeLines.material.color.set(getSolidLayerColor(object));
            edgeLines.material.depthTest=true;
            edgeLines.material.depthWrite=false;
            edgeLines.material.transparent=false;
            edgeLines.material.toneMapped=false;
            edgeLines.material.needsUpdate=true;
        }
        return edgeLines;
    }

    function normalizeSolidExtrusionMetadata(object) {
        if (
            !object ||
            !object.userData ||
            String(object.userData.type || '').toLowerCase() !== 'solid'
        ) {
            return false;
        }

        const data = object.userData;

        let direction = Array.isArray(data.extrusionDirection) &&
            data.extrusionDirection.length === 3
            ? new THREE.Vector3(
                Number(data.extrusionDirection[0]),
                Number(data.extrusionDirection[1]),
                Number(data.extrusionDirection[2])
            )
            : null;

        if (
            !direction ||
            !Number.isFinite(direction.x) ||
            !Number.isFinite(direction.y) ||
            !Number.isFinite(direction.z) ||
            direction.lengthSq() < 1e-12
        ) {
            // Backward compatibility for solids created before Phase 2B.
            direction = new THREE.Vector3(0, 0, 1);
        }

        direction.normalize();

        let origin = Array.isArray(data.extrusionOrigin) &&
            data.extrusionOrigin.length === 3
            ? data.extrusionOrigin.map(Number)
            : [0, 0, 0];

        if (!origin.every(Number.isFinite)) {
            origin = [0, 0, 0];
        }

        const height = Number(data.extrusionHeight || data.height);

        data.extrusionMetadataVersion = 1;
        data.extrusionDirection = direction.toArray();
        data.extrusionOrigin = origin;
        data.extrusionHeight =
            Number.isFinite(height) && height > 0
                ? height
                : (Number(data.height) > 0 ? Number(data.height) : 0);

        if (!['XY', 'XZ', 'YZ'].includes(data.workPlane)) {
            data.workPlane = 'XY';
        }

        return true;
    }

    // Edges are a render helper, not authoritative project geometry. Rebuild
    // them from each restored solid's actual mesh instead of trusting a
    // serialized EdgesGeometry child, whose cached BufferGeometry can be stale
    // or incomplete after ObjectLoader restores a project.
    function rebuildSolidEdgesAfterRestore() {
        const objects = context().getObjects();
        objects.forEach(object => {
            if (!object || !object.userData ||
                String(object.userData.type || '').toLowerCase() !== 'solid' ||
                !object.geometry || !object.children) return;

            normalizeSolidExtrusionMetadata(object);

            const oldEdges = object.children.filter(child =>
                child && (
                    (child.userData && child.userData.isCadSolidEdges) ||
                    child.name === 'SAFAR_EDGE_SOLID_OUTLINES'
                )
            );

            oldEdges.forEach(edge => {
                object.remove(edge);
                if (edge.geometry && typeof edge.geometry.dispose === 'function') {
                    edge.geometry.dispose();
                }
                const materials = Array.isArray(edge.material)
                    ? edge.material
                    : (edge.material ? [edge.material] : []);
                materials.forEach(material => {
                    if (material && typeof material.dispose === 'function') {
                        material.dispose();
                    }
                });
            });

            ensureSolidEdges(object);
        });
    }

    function applySolidDisplay() {
        context().getObjects().forEach(object => {
            if (!object || !object.userData ||
                String(object.userData.type || '').toLowerCase() !== 'solid') return;
            object.visible = true;
            const isSlab = isRccSlabForDisplay(object);
            const materials = Array.isArray(object.material)
                ? object.material
                : (object.material ? [object.material] : []);
            materials.forEach(material => {
                if (!material) return;
                material.visible = true;
                // Slab source geometry is retained for CAD operations but is
                // not rendered. Its clipped display-only child is rendered in
                // FILL ON, preventing slab faces from covering RCC columns.
                material.colorWrite = isSlab ? false : solidFillEnabled;
                material.depthWrite = isSlab ? false : true;
                material.needsUpdate = true;
            });
            if (isSlab) ensureSlabDisplaySurface(object);
            const edgeLines = ensureSolidEdges(object);
            if (edgeLines) edgeLines.visible = !solidFillEnabled;
        });
        updateFillButton();
    }

    function createFillButton() {
        const anchorButton = global.document.getElementById('cad-st-split-view');
        if (!anchorButton || !anchorButton.parentNode) return;
        let existing = global.document.getElementById('cad-st-3d-fill');
        if (!existing) {
            existing = global.document.createElement('button');
            existing.type = 'button';
            existing.id = 'cad-st-3d-fill';
            existing.style.cssText = anchorButton.style.cssText;
            existing.className = anchorButton.className;
            existing.addEventListener('mousedown', event => event.preventDefault());
            existing.addEventListener('click', event => {
                event.stopPropagation();
                solidFillEnabled = !solidFillEnabled;
                persistSolidFillPreference();
                applySolidDisplay();
                if (global.SafarEdgeProjectFiles) global.SafarEdgeProjectFiles.markDirty();
            });
            anchorButton.insertAdjacentElement('afterend', existing);
        }
        fillButton = existing;
        updateFillButton();
    }

    function setEnvironmentStatus(message) {
        if (environmentControl) environmentControl.title = message;
    }

    function loadEnvironment(name) {
        const s = scene();
        const r = renderer();
        if (!s || !r || !THREE.RGBELoader || !THREE.PMREMGenerator) {
            setEnvironmentStatus('HDR environment loader is unavailable; using standard CAD lighting.');
            return Promise.resolve(false);
        }
        const url = ENVIRONMENTS[name];
        if (!url) {
            if (s.environment) s.environment = null;
            if (environmentTarget) { environmentTarget.dispose(); environmentTarget = null; environmentTexture = null; }
            environmentSource = null;
            setEnvironmentStatus('HDR reflections disabled.');
            return Promise.resolve(true);
        }
        if (environmentSource === url && environmentTexture) return Promise.resolve(true);
        const token = ++environmentLoadToken;
        setEnvironmentStatus('Loading HDR environment…');
        const loader = new THREE.RGBELoader();
        loader.setDataType(THREE.UnsignedByteType);
        return new Promise(resolve => {
            loader.load(url, hdr => {
                if (token !== environmentLoadToken) { hdr.dispose(); resolve(false); return; }
                const pmrem = new THREE.PMREMGenerator(r);
                pmrem.compileEquirectangularShader();
                let generated;
                try { generated = pmrem.fromEquirectangular(hdr); }
                catch (error) { console.warn('SAFAR EDGE HDR conversion failed:', error); hdr.dispose(); pmrem.dispose(); setEnvironmentStatus('HDR conversion failed; standard lighting remains active.'); resolve(false); return; }
                const nextTexture = generated.texture;
                const previousTarget = environmentTarget;
                s.environment = nextTexture;
                environmentTarget = generated;
                environmentTexture = nextTexture;
                environmentSource = url;
                hdr.dispose();
                pmrem.dispose();
                if (previousTarget && previousTarget !== generated) previousTarget.dispose();
                setEnvironmentStatus('HDR reflections active: ' + name);
                resolve(true);
            }, undefined, error => {
                if (token === environmentLoadToken) setEnvironmentStatus('Could not load HDR environment. Check network/CORS; standard lighting remains active.');
                console.warn('SAFAR EDGE HDR load failed:', error);
                resolve(false);
            });
        });
    }

    function createEnvironmentControls() {
        const pane = global.document.getElementById('cad-pane');
        if (!pane) return;
        if (environmentControl && environmentControl.isConnected) return;
        const wrap = global.document.createElement('div');
        wrap.id = 'safar-hdri-controls';
        wrap.style.cssText = 'display:flex;flex-direction:column;align-items:stretch;gap:3px;padding:5px 1px 0;margin-top:2px;border-top:1px solid #435367;font:11px Segoe UI,Arial,sans-serif;color:#dce6f2;';
        const label = global.document.createElement('label');
        label.textContent = 'ENV';
        label.style.cssText = 'font-size:9px;font-weight:700;letter-spacing:.1em;color:#9fb2c8;';
        const select = global.document.createElement('select');
        select.id = 'safar-hdri-select';
        select.style.cssText = 'box-sizing:border-box;width:100%;min-width:0;max-width:100%;background:#263545;color:#edf3f9;border:1px solid #50647a;border-radius:3px;padding:5px 4px;font:10px Segoe UI,Arial,sans-serif;';
        [['Studio softbox','Studio softbox'],['Outdoor daylight','Outdoor daylight'],['Sunset','Sunset'],['No HDR','No HDR']].forEach(([value,text])=>{
            const option=global.document.createElement('option'); option.value=value; option.textContent=text; select.appendChild(option);
        });
        select.value = 'Studio softbox';
        select.addEventListener('mousedown', event => event.stopPropagation());
        select.addEventListener('click', event => event.stopPropagation());
        select.addEventListener('change', () => loadEnvironment(select.value === 'No HDR' ? null : select.value));
        wrap.append(label, select);
        const nav = createViewCube();
        if (nav) nav.appendChild(wrap); else pane.appendChild(wrap);
        environmentControl = select;
        environmentControl.title = 'Choose an HDR environment for realistic material reflections. The selected 1K map is loaded only when needed.';
    }

    function addLighting() {
        if (lightsAdded) return;
        const s = scene();
        if (!s) return;
        const ambient = new THREE.HemisphereLight(0xeaf2ff, 0x66584a, 1.05);
        ambient.name = 'SAFAR_3D_HEMISPHERE';
        const key = new THREE.DirectionalLight(0xfff1dc, 2.15);
        key.name = 'SAFAR_3D_KEY_LIGHT';
        key.position.set(-600, -800, 1200);
        key.castShadow = true;
        if (key.shadow) {
            key.shadow.mapSize.set(1024, 1024);
            key.shadow.camera.near = 1;
            key.shadow.camera.far = 5000;
            key.shadow.bias = -0.00015;
            key.shadow.normalBias = 0.025;
        }
        const fill = new THREE.DirectionalLight(0xc8ddff, 0.72);
        fill.name = 'SAFAR_3D_FILL_LIGHT';
        fill.position.set(700, 500, 450);
        const rim = new THREE.DirectionalLight(0xffffff, 0.38);
        rim.name = 'SAFAR_3D_RIM_LIGHT';
        rim.position.set(0, 900, 650);
        s.add(ambient, key, fill, rim);
        lightsAdded = true;
    }

    function updateViewButtonStates() {
        Object.keys(viewButtons).forEach(view => {
            const btn = viewButtons[view];
            if (!btn) return;
            const active = activeStandardView === view;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            btn.style.background = active ? '#0e7490' : '#303d4b';
            btn.style.borderColor = active ? '#67e8f9' : '#536477';
            btn.style.color = '#ffffff';
            btn.style.boxShadow = active ? 'inset 0 0 0 1px rgba(103,232,249,.35),0 0 7px rgba(34,211,238,.25)' : 'none';
        });
    }

    function placeCadGeneralPropertiesOnRibbon() {
        const propertiesRow = global.document.getElementById(
            'sop-general-properties'
        );

        const ribbonHost = global.document.getElementById(
            'safar-cad-ribbon-properties-host'
        );

        if (!propertiesRow || !ribbonHost) return;

        // Move only the four general controls to the ribbon.
        // Keep the remaining specialised controls in the side panel.
        if (propertiesRow.parentElement !== ribbonHost) {
            ribbonHost.appendChild(propertiesRow);
        }
    }

    function getOrCreateCadSidePanel() {
        const pane = global.document.getElementById('cad-pane');
        if (!pane) return null;

        if (!sidePanel || !sidePanel.isConnected) {
            sidePanel = global.document.getElementById('safar-cad-side-panel');

            if (!sidePanel) {
                sidePanel = global.document.createElement('div');
                sidePanel.id = 'safar-cad-side-panel';
                sidePanel.setAttribute('aria-label', 'CAD Side Panel');

                sidePanel.style.cssText =
                    'position:absolute;right:6px;top:42px;z-index:1200;' +
                    'display:flex;flex-direction:column;align-items:stretch;' +
                    'gap:5px;width:clamp(360px,27vw,410px);' +
                    'min-width:min(340px,calc(100vw - 24px));' +
                    'max-width:calc(100% - 12px);' +
                    'max-height:calc(100% - 48px);resize:horizontal;' +
                    'overflow:auto;overscroll-behavior:contain;' +
                    'box-sizing:border-box;padding:3px;' +
                    'background:rgba(10,16,24,.22);' +
                    'border:1px solid rgba(110,130,150,.35);' +
                    'border-radius:7px;backdrop-filter:blur(5px);' +
                    'font:9px Segoe UI,Arial,sans-serif;' +
                    'pointer-events:auto;scrollbar-width:thin;';

                const panelTitle = global.document.createElement('div');
                panelTitle.textContent = 'CAD SIDE PANEL';
                panelTitle.style.cssText =
                    'flex:none;padding:5px 7px;text-align:center;' +
                    'background:rgba(20,29,40,.97);' +
                    'border:1px solid #435367;border-radius:5px;' +
                    'color:#dce6f2;font-size:9px;font-weight:700;' +
                    'letter-spacing:.12em;box-shadow:0 2px 8px rgba(0,0,0,.22);';

                sidePanel.appendChild(panelTitle);
                pane.appendChild(sidePanel);
            }
        }

        // Create one persistent button outside the panel.
        let toggleButton = global.document.getElementById(
            'safar-cad-side-panel-toggle'
        );

        if (!toggleButton) {
            toggleButton = global.document.createElement('button');
            toggleButton.id = 'safar-cad-side-panel-toggle';
            toggleButton.type = 'button';
            toggleButton.textContent = '☰';
            toggleButton.title = 'Expand CAD side panel';
            toggleButton.setAttribute('aria-label', 'Expand CAD side panel');
            toggleButton.setAttribute('aria-expanded', 'false');

            toggleButton.style.cssText =
                'position:absolute;right:8px;top:40px;z-index:2100;' +
                'width:30px;height:30px;padding:0;' +
                'display:flex;align-items:center;justify-content:center;' +
                'background:#263747;color:#ffffff;' +
                'border:1px solid #71869b;border-radius:5px;' +
                'font: bold 17px Segoe UI,Arial,sans-serif;' +
                'cursor:pointer;box-shadow:0 2px 7px rgba(0,0,0,.35);';

            toggleButton.addEventListener('click', function () {
                const expanded = sidePanel.style.display !== 'none';

                if (expanded) {
                    sidePanel.style.display = 'none';
                    toggleButton.textContent = '☰';
                    toggleButton.title = 'Expand CAD side panel';
                    toggleButton.setAttribute(
                        'aria-label',
                        'Expand CAD side panel'
                    );
                    toggleButton.setAttribute('aria-expanded', 'false');
                } else {
                    sidePanel.style.display = 'flex';
                    toggleButton.textContent = '×';
                    toggleButton.title = 'Minimize CAD side panel';
                    toggleButton.setAttribute(
                        'aria-label',
                        'Minimize CAD side panel'
                    );
                    toggleButton.setAttribute('aria-expanded', 'true');
                }
            });

            pane.appendChild(toggleButton);

            // Start minimized.
            sidePanel.style.display = 'none';
        }

        // Mount Object Properties in the ribbon, not in the side panel.
        const propertiesHost = global.document.getElementById(
            'safar-cad-ribbon-properties-host'
        );

        // Keep the full properties module in the side panel.
        if (
            global.SafarEdgeObjectProperties &&
            typeof global.SafarEdgeObjectProperties.mountInto === 'function'
        ) {
            global.SafarEdgeObjectProperties.mountInto(sidePanel);
            placeCadGeneralPropertiesOnRibbon();
        }
        return sidePanel;
    }

    function createViewCube() {
        if (viewCube && viewCube.isConnected) return viewCube;
        const panel = getOrCreateCadSidePanel();
        if (!panel) return null;
        viewCube = global.document.createElement('div');
        viewCube.id = 'safar-cad-side-panel-navigation';
        viewCube.style.cssText = 'position:sticky;top:0;z-index:5;flex:none;display:flex;flex-direction:column;gap:3px;padding:4px;background:rgba(20,29,40,.98);border:1px solid #435367;border-radius:5px;box-shadow:0 3px 12px rgba(0,0,0,.28);font:10px Segoe UI,Arial,sans-serif;pointer-events:auto;';
        const title = global.document.createElement('div');
        title.textContent = 'VIEW NAVIGATION';
        title.style.cssText = 'font-size:9px;font-weight:700;letter-spacing:.1em;color:#9fb2c8;text-align:left;padding:0 1px 3px;';
        viewCube.appendChild(title);
        const rows = [
            [['TOP', 'top'], ['ISO', 'iso']],
            [['FRONT', 'front'], ['BACK', 'back']],
            [['LEFT', 'left'], ['RIGHT', 'right']],
            [['BOTTOM', 'bottom'], ['FIT', 'fit']]
        ];
        rows.forEach(row => {
            const line = global.document.createElement('div');
            line.style.cssText = 'display:flex;gap:4px;';
            row.forEach(([label, view]) => {
                const btn = global.document.createElement('button');
                btn.type = 'button';
                btn.textContent = label;
                btn.style.cssText = 'flex:1;min-width:0;padding:5px 3px;color:#e5edf6;background:#293747;border:1px solid #46596d;border-radius:3px;cursor:pointer;font-size:10px;font-weight:600;letter-spacing:.02em;transition:background .12s,border-color .12s,box-shadow .12s;';
                btn.title = view === 'iso' ? '3D isometric view: hold the mouse wheel and drag to pan; use the view controls to change orientation' : `${label} orthographic view: hold the mouse wheel and drag to pan`;
                btn.addEventListener('click', event => { event.stopPropagation(); setStandardView(view); });
                viewButtons[view] = btn;
                line.appendChild(btn);
            });
            viewCube.appendChild(line);
        });
        panel.appendChild(viewCube);
        updateViewButtonStates();
        return viewCube;
    }

    function getLayerNames() {
        if (!CAD.Dimension || typeof CAD.Dimension.getSettings !== 'function') return ['0'];
        const settings = CAD.Dimension.getSettings() || {};
        const names = Object.keys(settings.layers || {}).sort((a, b) =>
            a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
        );
        return names.length ? names : ['0'];
    }

    function getCurrentLayerName() {
        const settings = CAD.Dimension && CAD.Dimension.getSettings
            ? (CAD.Dimension.getSettings() || {}) : {};
        return CAD.Dimension && CAD.Dimension.getCurrentLayer
            ? CAD.Dimension.getCurrentLayer()
            : (settings.currentLayer || '0');
    }

    function refreshObjectLayerOptions() {
        if (!layerQuickSelect) return;
        const ctx = CAD.createContext();
        const selected = (ctx.getSelectedObjects() || []).filter(Boolean);
        const layerNames = getLayerNames();
        const selectedLayers = [...new Set(selected.map(object =>
            String((object.userData || {}).layer || '0')
        ))];
        const currentLayer = getCurrentLayerName();

        layerQuickSelect.innerHTML = '';
        layerNames.forEach(name => {
            const option = global.document.createElement('option');
            option.value = name;
            option.textContent = name;
            layerQuickSelect.appendChild(option);
        });

        if (selected.length && selectedLayers.length > 1) {
            const mixed = global.document.createElement('option');
            mixed.value = '__mixed__';
            mixed.textContent = `Mixed layers (${selected.length})`;
            mixed.disabled = true;
            layerQuickSelect.insertBefore(mixed, layerQuickSelect.firstChild);
            layerQuickSelect.value = '__mixed__';
            layerQuickSelect.title = `${selected.length} selected objects belong to different layers. Choose a layer to assign all of them.`;
        } else {
            const shownLayer = selected.length ? selectedLayers[0] : currentLayer;
            if (shownLayer && !layerNames.includes(shownLayer)) {
                const option = global.document.createElement('option');
                option.value = shownLayer;
                option.textContent = shownLayer;
                layerQuickSelect.appendChild(option);
            }
            layerQuickSelect.value = shownLayer;
            layerQuickSelect.title = selected.length
                ? `Layer of ${selected.length} selected object(s). Change to move the selection to another layer.`
                : 'Current drawing layer. Choose a layer for newly created objects.';
        }

        layerQuickSelect.disabled = false;
        layerQuickSelect.dataset.selectionCount = String(selected.length);
    }

    function assignSelectedObjectsToLayer(layerName) {
        const ctx = CAD.createContext();
        const selected = (ctx.getSelectedObjects() || []).filter(Boolean);
        if (!selected.length || !layerName) return false;
        const before = ctx.captureObjects(selected);
        selected.forEach(object => {
            object.userData = object.userData || {};
            object.userData.layer = layerName;
            object.userData.layerName = layerName;
            // A colour override belongs to the previous layer assignment.
            // Clear it so the object inherits the new layer colour.
            object.userData.propertyOverrides =
                object.userData.propertyOverrides || {};

            delete object.userData.propertyOverrides.color;

            if (!Object.keys(object.userData.propertyOverrides).length) {
                delete object.userData.propertyOverrides;
            }

            object.userData.colorMode = 'ByLayer';
            delete object.userData.colorIndex;
            // Update the live material/visibility/linetype immediately.
            // Updating only userData leaves the old rendered colour until reload.
            if (CAD.Dimension && typeof CAD.Dimension.applyLayerState === 'function') {
                CAD.Dimension.applyLayerState(object);
            }
        });
        ctx.recordModify(selected, before);
        if (global.SafarEdgeProjectFiles) global.SafarEdgeProjectFiles.markDirty();
        if (CAD.Dimension && typeof CAD.Dimension.applyLayerStates === 'function') {
            CAD.Dimension.applyLayerStates();
        }
        // Immediately synchronise the ribbon properties with the new layer.
        if (global.SafarEdgeObjectProperties &&
            typeof global.SafarEdgeObjectProperties.refresh === 'function') {
            global.SafarEdgeObjectProperties.refresh();
        }
        refreshObjectLayerOptions();
        ctx.setPrompt(`LAYER — Assigned ${selected.length} selected object(s) to layer "${layerName}".`);
        return true;
    }

    function createWorkPlaneControl(panel) {
        if (!panel) return null;

        let section = global.document.getElementById(
            'safar-cad-work-plane'
        );

        if (section) return section;

        section = global.document.createElement('div');
        section.id = 'safar-cad-work-plane';

        section.style.cssText =
            'position:relative;flex:none;display:flex;' +
            'flex-direction:column;gap:4px;padding:5px;' +
            'background:rgba(20,29,40,.97);' +
            'border:1px solid #435367;border-radius:5px;' +
            'font:11px Segoe UI,Arial,sans-serif;' +
            'pointer-events:auto;';

        const label = global.document.createElement('label');
        label.textContent = 'WORK PLANE';
        label.style.cssText =
            'font-size:9px;font-weight:700;letter-spacing:.1em;' +
            'color:#9fb2c8;padding:0 1px 2px;';

        const select = global.document.createElement('select');
        select.id = 'safar-work-plane-select';

        select.style.cssText =
            'box-sizing:border-box;width:100%;min-width:0;' +
            'background:#263545;color:#edf3f9;' +
            'border:1px solid #50647a;border-radius:3px;' +
            'padding:6px 5px;font:11px Segoe UI,Arial,sans-serif;';

        [
            ['XY', 'XY — Horizontal'],
            ['XZ', 'XZ — Front / Elevation'],
            ['YZ', 'YZ — Side']
        ].forEach(([value, text]) => {
            const option = global.document.createElement('option');
            option.value = value;
            option.textContent = text;
            select.appendChild(option);
        });

        select.value = activeWorkPlane;

        select.addEventListener('mousedown', event =>
            event.stopPropagation()
        );

        select.addEventListener('click', event =>
            event.stopPropagation()
        );

        select.addEventListener('change', () => {
            const views = {
                XY: 'top',
                XZ: 'front',
                YZ: 'left'
            };

            const view = views[select.value];
            if (view) setStandardView(view);
        });

        section.append(label, select);
        panel.appendChild(section);

        return section;
    }

    function compactSidePanelSection(panel, elementId, heading) {
        if (!panel) return null;
        const element = global.document.getElementById(elementId);
        if (!element) return null;
        if (element.parentElement && element.parentElement.tagName === 'DETAILS') return element.parentElement;
        const details = global.document.createElement('details');
        details.className = 'safar-cad-panel-group';
        details.style.cssText = 'flex:none;min-width:0;margin:0;padding:0;background:rgba(20,29,40,.94);border:1px solid #435367;border-radius:5px;overflow:hidden;';
        details.open = false;
        const summary = global.document.createElement('summary');
        summary.textContent = heading;
        summary.style.cssText = 'cursor:pointer;list-style:disclosure-closed;padding:6px 7px;color:#cbd8e6;font-size:9px;font-weight:700;letter-spacing:.06em;user-select:none;outline:none;';
        details.appendChild(summary);
        element.style.margin = '0';
        element.style.border = '0';
        element.style.borderRadius = '0';
        element.style.boxShadow = 'none';
        element.style.padding = '5px';
        element.style.width = '100%';
        element.style.boxSizing = 'border-box';
        panel.insertBefore(details, element);
        details.appendChild(element);
        return details;
    }

    function keepExtrudeHeightVisible(panel) {
        if (!panel) return;
        const section = global.document.getElementById('safar-cad-side-panel-extrude');
        const input = section && section.querySelector('#safar-extrude-height-input');
        const field = input && input.parentElement;
        if (!section || !field) return;

        let pinned = global.document.getElementById('safar-cad-extrude-height-pinned');
        if (!pinned) {
            pinned = global.document.createElement('div');
            pinned.id = 'safar-cad-extrude-height-pinned';
            pinned.style.cssText = 'display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:7px;flex:none;min-width:0;padding:5px 7px;background:rgba(20,29,40,.98);border:1px solid #435367;border-radius:5px;box-shadow:0 2px 8px rgba(0,0,0,.2);';
            const heading = global.document.createElement('span');
            heading.textContent = 'EXTRUDE';
            heading.style.cssText = 'color:#d5e4f3;font:700 9px Segoe UI,Arial,sans-serif;letter-spacing:.06em;white-space:nowrap;';
            pinned.appendChild(heading);
        }
        // Move only the height row out of the collapsible group. Direction,
        // taper, extent, termination and dimension fields remain compact below.
        if (field.parentElement !== pinned) {
            field.style.margin = '0';
            field.style.padding = '0';
            field.style.gridTemplateColumns = 'minmax(0,1fr)';
            field.style.gap = '0';
            const label = field.firstChild;
            if (label && label.nodeType === 3) label.textContent = 'HEIGHT (mm)';
            pinned.appendChild(field);
        }
        const sectionContainer = section.parentElement;
        if (pinned.parentElement !== panel) {
            panel.insertBefore(pinned, sectionContainer && sectionContainer.parentElement === panel ? sectionContainer : section);
        }
    }

    function compactSidePanelSections(panel) {
        if (!panel) return;
        keepExtrudeHeightVisible(panel);
        compactSidePanelSection(panel, 'safar-cad-work-plane', 'DRAWING PLANE');
        compactSidePanelSection(panel, 'safar-cad-side-panel-extrude', 'MORE DIMENSIONS & EXTRUDE OPTIONS');
        const nav = global.document.getElementById('safar-cad-side-panel-navigation');
        if (nav) {
            nav.style.position = 'sticky';
            nav.style.top = '0';
            nav.style.zIndex = '10';
            nav.style.flex = 'none';
        }
    }

    function createQuickLayerSelector() {
        const panel = getOrCreateCadSidePanel();
        const nav = createViewCube();

        const ribbonLayerHost = global.document.getElementById(
            'safar-cad-ribbon-layer-host'
        );

        if (!panel || !nav || !ribbonLayerHost) return null;
        if (layerQuickPanel && layerQuickPanel.isConnected) {
            refreshObjectLayerOptions();
            compactSidePanelSections(panel);
            return layerQuickPanel;
        }

        layerQuickPanel = global.document.createElement('div');
        layerQuickPanel.id = 'safar-cad-side-panel-object-layer';
        layerQuickPanel.style.cssText = 'position:sticky;top:0;z-index:5;flex:none;display:flex;flex-direction:column;gap:3px;padding:4px;background:rgba(20,29,40,.98);border:1px solid #435367;border-radius:5px;box-shadow:0 3px 12px rgba(0,0,0,.28);font:10px Segoe UI,Arial,sans-serif;pointer-events:auto;';

        const label = global.document.createElement('label');
        label.htmlFor = 'safar-object-layer-select';
        label.textContent = 'OBJECT LAYER';
        label.style.cssText = 'font-size:9px;font-weight:700;letter-spacing:.1em;color:#9fb2c8;padding:0 1px 2px;';

        layerQuickSelect = global.document.createElement('select');
        layerQuickSelect.id = 'safar-object-layer-select';
        layerQuickSelect.style.cssText = 'box-sizing:border-box;width:100%;min-width:0;background:#263545;color:#edf3f9;border:1px solid #50647a;border-radius:3px;padding:6px 5px;font:11px Segoe UI,Arial,sans-serif;outline:none;';
        layerQuickSelect.addEventListener('mousedown', event => event.stopPropagation());
        layerQuickSelect.addEventListener('click', event => event.stopPropagation());
        layerQuickSelect.addEventListener('focus', refreshObjectLayerOptions);
        layerQuickSelect.addEventListener('change', () => {
            const value = layerQuickSelect.value;
            if (!value || value === '__mixed__') {
                refreshObjectLayerOptions();
                return;
            }
            const selected = CAD.createContext().getSelectedObjects().filter(Boolean);
            if (selected.length) {
                assignSelectedObjectsToLayer(value);
            } else if (CAD.Dimension && CAD.Dimension.setCurrentLayer(value)) {
                if (global.SafarEdgeProjectFiles) {
                    global.SafarEdgeProjectFiles.markDirty();
                }

                // Changing the current layer resets the drawing colour mode.
                // A new current layer starts in ByLayer mode.
                global.SafarEdgeCurrentObjectProperties =
                    global.SafarEdgeCurrentObjectProperties || {};

                global.SafarEdgeCurrentObjectProperties.color = 'ByLayer';
                delete global.SafarEdgeCurrentObjectProperties.colorIndex;

                // Refresh the ribbon after the current layer has changed.
                refreshObjectLayerOptions();

                if (global.SafarEdgeObjectProperties &&
                    typeof global.SafarEdgeObjectProperties.refresh === 'function') {
                    global.SafarEdgeObjectProperties.refresh();
                }
            }
        });

        layerQuickPanel.append(label, layerQuickSelect);

        // Place Layer label and selector on one horizontal line.
        ribbonLayerHost.appendChild(layerQuickPanel);

        layerQuickPanel.style.cssText =
            'display:flex;flex-direction:row;align-items:center;' +
            'gap:6px;min-width:0;padding:0;background:transparent;' +
            'border:0;box-shadow:none;font:10px Segoe UI,Arial,sans-serif;';

        label.textContent = 'LAYER';
        label.style.cssText =
            'font-size:9px;font-weight:600;color:#cbd5df;' +
            'white-space:nowrap;padding:0;margin:0;';

        layerQuickSelect.style.cssText =
            'box-sizing:border-box;width:135px;min-width:110px;' +
            'height:23px;padding:2px 5px;background:#263545;' +
            'color:#edf3f9;border:1px solid #50647a;' +
            'border-radius:3px;font:10px Segoe UI,Arial,sans-serif;';

        createExtrudeHeightControl(panel);
        refreshObjectLayerOptions();
        compactSidePanelSections(panel);

        return layerQuickPanel;
    }

    let dimensionInputs = {};
    function createExtrudeHeightControl(panel) {
        if (!panel) return null;
        let section = global.document.getElementById('safar-cad-side-panel-extrude');
        if (section && section.isConnected) {
            extrudeHeightInput = section.querySelector('#safar-extrude-height-input');
            dimensionInputs = {
                length: section.querySelector('#safar-object-length-input'),
                width: section.querySelector('#safar-object-width-input'),
                depth: section.querySelector('#safar-object-depth-input'),
                radius: section.querySelector('#safar-object-radius-input'),
                benchmark: section.querySelector('#safar-benchmark-rl-input'),
                bottomRL: section.querySelector('#safar-bottom-rl-input'),
                topRL: section.querySelector('#safar-top-rl-input')
            };
            refreshDimensionPanel();
            return section;
        }
        section = global.document.createElement('div');
        section.id = 'safar-cad-side-panel-extrude';
        section.style.cssText = 'position:relative;flex:none;display:grid;grid-template-columns:1fr;gap:4px;padding:6px;background:rgba(20,29,40,.98);border:1px solid #435367;border-radius:5px;box-shadow:0 3px 12px rgba(0,0,0,.28);font:10px Segoe UI,Arial,sans-serif;pointer-events:auto;box-sizing:border-box;';
        const makeField = (id, labelText, title) => {
            const wrap = global.document.createElement('label');
            wrap.style.cssText = 'display:grid;grid-template-columns:minmax(78px, .9fr) minmax(0,1.1fr);align-items:center;gap:5px;color:#b7c7d8;font-size:9px;font-weight:650;letter-spacing:.02em;min-width:0;';
            wrap.textContent = labelText;
            const input = global.document.createElement('input');
            input.type = 'number'; input.id = id; input.min = '-100000000'; input.step = 'any'; input.title = title;
            input.style.cssText = 'box-sizing:border-box;width:100%;min-width:0;height:25px;background:#263545;color:#edf3f9;border:1px solid #50647a;border-radius:3px;padding:3px 5px;font:10px Segoe UI,Arial,sans-serif;outline:none;';
            input.addEventListener('mousedown', event => event.stopPropagation());
            input.addEventListener('click', event => event.stopPropagation());
            wrap.appendChild(input); section.appendChild(wrap); return input;
        };
        extrudeHeightInput = makeField('safar-extrude-height-input', 'EXTRUDE HEIGHT (mm)', 'Select a profile and press Enter to extrude, or a solid and press Enter to change its height.');
        // --------------------------------------------------
        // EXTRUSION DIRECTION
        // --------------------------------------------------

        const directionLabel = global.document.createElement('label');
        directionLabel.textContent = 'EXTRUDE DIRECTION';
        directionLabel.style.cssText =
            'display:flex;flex-direction:column;gap:4px;' +
            'color:#b7c7d8;font-size:9px;font-weight:650;';

        extrudeDirectionSelect = global.document.createElement('select');
        extrudeDirectionSelect.id = 'safar-extrude-direction';

        extrudeDirectionSelect.style.cssText =
            'box-sizing:border-box;width:100%;height:25px;' +
            'background:#263545;color:#edf3f9;' +
            'border:1px solid #50647a;border-radius:3px;' +
            'padding:3px 5px;font:10px Segoe UI,Arial,sans-serif;';

        [
            ['NORMAL', 'Normal to Profile'],
            ['X', 'World X Axis'],
            ['Y', 'World Y Axis'],
            ['Z', 'World Z Axis'],
            ['CUSTOM', 'Custom Vector']
        ].forEach(([value, label]) => {
            const option = global.document.createElement('option');
            option.value = value;
            option.textContent = label;
            extrudeDirectionSelect.appendChild(option);
        });

        extrudeDirectionSelect.value = extrudeDirectionMode;

        extrudeDirectionSelect.addEventListener('mousedown', event =>
            event.stopPropagation()
        );

        extrudeDirectionSelect.addEventListener('click', event =>
            event.stopPropagation()
        );

        directionLabel.appendChild(extrudeDirectionSelect);
        section.appendChild(directionLabel);

        // --------------------------------------------------
        // CUSTOM VECTOR INPUTS
        // --------------------------------------------------

        const vectorPanel = global.document.createElement('div');

        vectorPanel.id = 'safar-extrude-vector-panel';

        vectorPanel.style.cssText =
            'display:none;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;';

        ['X', 'Y', 'Z'].forEach(axis => {
            const wrap = global.document.createElement('label');

            wrap.style.cssText =
                'display:flex;flex-direction:column;gap:2px;' +
                'color:#b7c7d8;font-size:9px;font-weight:650;';

            wrap.textContent = axis;

            const input = global.document.createElement('input');

            input.type = 'number';
            input.step = 'any';
            input.value = axis === 'Z' ? '1' : '0';

            input.style.cssText =
                'box-sizing:border-box;width:100%;min-width:0;' +
                'height:25px;background:#263545;color:#edf3f9;' +
                'border:1px solid #50647a;border-radius:3px;' +
                'padding:3px 4px;font:10px Segoe UI,Arial,sans-serif;';

            input.addEventListener('mousedown', event =>
                event.stopPropagation()
            );

            input.addEventListener('click', event =>
                event.stopPropagation()
            );

            extrudeVectorInputs[axis.toLowerCase()] = input;
            input.addEventListener('input', () => {
                extrudeCustomVector.set(
                    Number(extrudeVectorInputs.x && extrudeVectorInputs.x.value || 0),
                    Number(extrudeVectorInputs.y && extrudeVectorInputs.y.value || 0),
                    Number(extrudeVectorInputs.z && extrudeVectorInputs.z.value || 0)
                );
                updateExtrusionPreview();
            });

            wrap.appendChild(input);
            vectorPanel.appendChild(wrap);
        });

        section.appendChild(vectorPanel);

        // Phase 3: extrusion side and direction treatment.
        const sideLabel = global.document.createElement('label');
        sideLabel.textContent = 'EXTRUSION EXTENT';
        sideLabel.style.cssText = 'display:flex;flex-direction:column;gap:4px;color:#b7c7d8;font-size:9px;font-weight:650;';
        extrudeSideSelect = global.document.createElement('select');
        extrudeSideSelect.id = 'safar-extrude-side-mode';
        extrudeSideSelect.style.cssText = extrudeDirectionSelect.style.cssText;
        [
            ['ONE_SIDE', 'One Side'],
            ['REVERSE', 'Reverse Direction'],
            ['TWO_SIDES', 'Two Sides (height each side)'],
            ['SYMMETRIC', 'Symmetric (total height)']
        ].forEach(([value, label]) => {
            const option = global.document.createElement('option');
            option.value = value; option.textContent = label;
            extrudeSideSelect.appendChild(option);
        });
        extrudeSideSelect.value = extrudeSideMode;
        extrudeSideSelect.addEventListener('mousedown', event => event.stopPropagation());
        extrudeSideSelect.addEventListener('click', event => event.stopPropagation());
        extrudeSideSelect.addEventListener('change', () => { extrudeSideMode = extrudeSideSelect.value; updateExtrusionPreview(); });
        sideLabel.appendChild(extrudeSideSelect);
        section.appendChild(sideLabel);

        const taperLabel = global.document.createElement('label');
        taperLabel.textContent = 'TAPER ANGLE (DEG)';
        taperLabel.style.cssText = 'display:flex;flex-direction:column;gap:4px;color:#b7c7d8;font-size:9px;font-weight:650;';
        extrudeTaperInput = global.document.createElement('input');
        extrudeTaperInput.type = 'number'; extrudeTaperInput.id = 'safar-extrude-taper-angle';
        extrudeTaperInput.min = '-30'; extrudeTaperInput.max = '30'; extrudeTaperInput.step = '0.5';
        extrudeTaperInput.value = '0'; extrudeTaperInput.title = 'Positive values taper inward; negative values taper outward. Range: -30 to +30 degrees.';
        extrudeTaperInput.style.cssText = extrudeDirectionSelect.style.cssText;
        extrudeTaperInput.addEventListener('mousedown', event => event.stopPropagation());
        extrudeTaperInput.addEventListener('click', event => event.stopPropagation());
        extrudeTaperInput.addEventListener('change', () => {
            const angle = Number(extrudeTaperInput.value);
            if (!Number.isFinite(angle) || angle < -30 || angle > 30) {
                extrudeTaperInput.value = String(extrudeTaperAngle);
                context().setPrompt('EXTRUDE TAPER — Enter an angle between -30 and +30 degrees.');
                return;
            }
            extrudeTaperAngle = angle;
            updateExtrusionPreview();
        });
        taperLabel.appendChild(extrudeTaperInput);
        section.appendChild(taperLabel);

        const terminationLabel = global.document.createElement('label');
        terminationLabel.textContent = 'EXTRUSION TERMINATION';
        terminationLabel.style.cssText = 'display:flex;flex-direction:column;gap:4px;color:#b7c7d8;font-size:9px;font-weight:650;';
        extrudeTerminationSelect = global.document.createElement('select');
        extrudeTerminationSelect.id = 'safar-extrude-termination';
        extrudeTerminationSelect.style.cssText = extrudeDirectionSelect.style.cssText;
        [['DISTANCE','By Distance'],['TO_OBJECT','To Object (select target solid too)'],['PATH','Along Path (select one open polyline)']].forEach(([value,label]) => {
            const option = global.document.createElement('option'); option.value=value; option.textContent=label;
            extrudeTerminationSelect.appendChild(option);
        });
        extrudeTerminationSelect.value = extrudeTerminationMode;
        extrudeTerminationSelect.addEventListener('mousedown', event => event.stopPropagation());
        extrudeTerminationSelect.addEventListener('click', event => event.stopPropagation());
        extrudeTerminationSelect.addEventListener('change', () => { extrudeTerminationMode = extrudeTerminationSelect.value; updateExtrusionPreview(); });
        terminationLabel.appendChild(extrudeTerminationSelect);
        section.appendChild(terminationLabel);

        extrudeDirectionSelect.addEventListener('change', () => {
            extrudeDirectionMode = extrudeDirectionSelect.value;

            vectorPanel.style.display =
                extrudeDirectionMode === 'CUSTOM' ? 'grid' : 'none';
            updateExtrusionPreview();
        });
        dimensionInputs.length = makeField('safar-object-length-input', 'LENGTH (mm)', 'Selected object overall length. Edit and press Enter to apply.');
        dimensionInputs.width = makeField('safar-object-width-input', 'WIDTH (mm)', 'Selected object overall width. Edit and press Enter to apply.');
        dimensionInputs.depth = makeField('safar-object-depth-input', 'DEPTH (mm)', 'Selected solid extrusion depth. Edit and press Enter to apply.');
        const depthAnchorLabel = global.document.createElement('label');
        depthAnchorLabel.textContent = 'FIXED LEVEL WHEN DEPTH CHANGES';
        depthAnchorLabel.style.cssText = 'display:flex;flex-direction:column;gap:4px;color:#b7c7d8;font-size:9px;font-weight:650;';
        const depthAnchorSelect = global.document.createElement('select');
        depthAnchorSelect.id = 'safar-depth-anchor-select';
        depthAnchorSelect.style.cssText = extrudeDirectionSelect.style.cssText;
        [['BOTTOM','Lock Bottom RL'],['TOP','Lock Top RL']].forEach(([value,label]) => {
            const option = global.document.createElement('option');
            option.value = value;
            option.textContent = label;
            depthAnchorSelect.appendChild(option);
        });
        depthAnchorSelect.value = depthAnchorMode;
        depthAnchorSelect.addEventListener('mousedown', event => event.stopPropagation());
        depthAnchorSelect.addEventListener('click', event => event.stopPropagation());
        depthAnchorSelect.addEventListener('change', () => { depthAnchorMode = depthAnchorSelect.value; });
        depthAnchorLabel.appendChild(depthAnchorSelect);
        section.appendChild(depthAnchorLabel);
        dimensionInputs.radius = makeField('safar-object-radius-input', 'RADIUS (mm)', 'Selected circle/cylinder radius. Edit and press Enter to apply.');
        dimensionInputs.benchmark = makeField('safar-benchmark-rl-input', 'DATUM RL (m)', 'Editable project benchmark. World Z=0 corresponds to this RL.');
        dimensionInputs.bottomRL = makeField('safar-bottom-rl-input', 'BOTTOM RL (m)', 'Selected solid bottom reduced level. Edit and press Enter to move vertically.');
        dimensionInputs.topRL = makeField('safar-top-rl-input', 'TOP RL (m)', 'Selected solid top reduced level. Edit and press Enter to adjust its height.');
        dimensionInputs.benchmark.value = benchmarkRL.toFixed(3);
        [dimensionInputs.length, dimensionInputs.width, dimensionInputs.depth, dimensionInputs.radius, dimensionInputs.benchmark, dimensionInputs.bottomRL, dimensionInputs.topRL].forEach(input => {
            input.addEventListener('keydown', event => {
                if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); applyDimensionInput(input); }
            });
        });
        extrudeHeightInput.addEventListener('input', () => {
            const value = Number(extrudeHeightInput.value);
            if (Number.isFinite(value) && value > 0) {
                extrudeHeightMm = value;
                if (extrusionPreviewActive) updateExtrusionPreview(value);
            }
        });
        extrudeHeightInput.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                applyDimensionInput(extrudeHeightInput);
            } else if (event.key === 'Escape' && extrusionPreviewActive) {
                event.preventDefault();
                event.stopPropagation();
                clearExtrusionPreview();
                context().setPendingCommand(null);
                context().setPrompt('EXTRUDE cancelled.');
            }
        });
        panel.appendChild(section);
        refreshDimensionPanel();
        return section;
    }

    function localGeometryBounds(object) {
        if (!object || !object.geometry) return null;
        object.geometry.computeBoundingBox();
        const box = object.geometry.boundingBox;
        return box && !box.isEmpty() ? box.clone() : null;
    }

    function getSolidExtrusionCapInfo(solid) {
        if (!solid || !solid.geometry || !solid.userData) return null;

        normalizeSolidExtrusionMetadata(solid);
        solid.updateMatrixWorld(true);

        const planeNormals = {
            XY: new THREE.Vector3(0, 0, 1),
            XZ: new THREE.Vector3(0, -1, 0),
            YZ: new THREE.Vector3(1, 0, 0)
        };

        const directionData = solid.userData.extrusionDirection;

        const localDirection = new THREE.Vector3(
            Number(directionData[0]),
            Number(directionData[1]),
            Number(directionData[2])
        );

        if (!Number.isFinite(localDirection.lengthSq()) ||
            localDirection.lengthSq() < 1e-12) {
            return null;
        }

        localDirection.normalize();

        const worldOrigin = solid.localToWorld(
            new THREE.Vector3(0, 0, 0)
        );

        const worldDirection = solid.localToWorld(
            localDirection.clone()
        ).sub(worldOrigin).normalize();

        if (!Number.isFinite(worldDirection.lengthSq()) ||
            worldDirection.lengthSq() < 1e-12) {
            return null;
        }

        const workPlane = String(
            solid.userData.workPlane || 'XY'
        ).toUpperCase();

        const localNormal = planeNormals[workPlane] || planeNormals.XY;

        const normalMatrix = new THREE.Matrix3()
            .getNormalMatrix(solid.matrixWorld);

        const worldNormal = localNormal.clone()
            .applyMatrix3(normalMatrix)
            .normalize();

        const directionDot = worldDirection.dot(worldNormal);

        if (!Number.isFinite(directionDot) ||
            Math.abs(directionDot) < 1e-8) {
            return null;
        }

        const position = solid.geometry.getAttribute('position');

        if (!position || !position.count) return null;

        let minProjection = Infinity;
        let maxProjection = -Infinity;

        const vertices = [];

        for (let i = 0; i < position.count; i++) {
            const point = new THREE.Vector3(
                position.getX(i),
                position.getY(i),
                position.getZ(i)
            );

            solid.localToWorld(point);

            const projection = point.dot(worldNormal);

            vertices.push({
                point,
                projection
            });

            minProjection = Math.min(minProjection, projection);
            maxProjection = Math.max(maxProjection, projection);
        }

        const topProjection = directionDot > 0
            ? maxProjection
            : minProjection;

        const tolerance = Math.max(
            1e-7,
            (maxProjection - minProjection) * 1e-7
        );

        let capMaxZ = -Infinity;

        vertices.forEach(vertex => {
            if (Math.abs(vertex.projection - topProjection) <= tolerance) {
                capMaxZ = Math.max(capMaxZ, vertex.point.z);
            }
        });

        if (!Number.isFinite(capMaxZ)) return null;

        const normalSeparation = maxProjection - minProjection;
        const currentHeight = normalSeparation / Math.abs(directionDot);

        if (!Number.isFinite(currentHeight) || currentHeight <= 0) {
            return null;
        }

        return {
            worldDirection,
            directionZ: worldDirection.z,
            capMaxZ,
            currentHeight
        };
    }

    function refreshDimensionPanel() {
        if (!extrudeHeightInput || !extrudeHeightInput.isConnected) return;
        const selected = context().getSelectedObjects().filter(Boolean);
        const single = selected.length === 1 ? selected[0] : null;
        const data = single && single.userData ? single.userData : {};
        const isSolid = data.type === 'solid';
        const box = single ? localGeometryBounds(single) : null;
        const dims = box ? { length: box.max.x - box.min.x, width: box.max.y - box.min.y, height: box.max.z - box.min.z } : null;
        const circle = single && (data.type === 'circle' || String(data.profileType || '').toLowerCase() === 'circle');
        if (isSolid) {
            // Display the actual transformed extrusion length. Object scaling
            // changes world dimensions without changing the source geometry or
            // its legacy height field, so do not trust data.height here.
            const capInfo = getSolidExtrusionCapInfo(single);
            const actualHeight = capInfo && Number.isFinite(capInfo.currentHeight)
                ? capInfo.currentHeight
                : (Number(data.extrusionHeight) || Number(data.height) || (dims && dims.height) || extrudeHeightMm);
            extrudeHeightInput.value = String(Number(actualHeight.toFixed(6)));
            extrudeHeightInput.title = 'Selected solid extrusion length in current world units (mm). Change and press Enter to resize.';
        } else if (!selected.length) {
            extrudeHeightInput.value = String(extrudeHeightMm);
            extrudeHeightInput.title = 'Default extrusion height. Select a closed profile and press Enter.';
        } else {
            extrudeHeightInput.value = String(extrudeHeightMm);
            extrudeHeightInput.title = 'Select a closed profile, enter height and press Enter to extrude.';
        }
        if (dimensionInputs.length) dimensionInputs.length.value = dims ? String(dims.length) : '';
        if (dimensionInputs.width) dimensionInputs.width.value = dims ? String(dims.width) : '';
        if (dimensionInputs.radius) {
            dimensionInputs.radius.value = circle ? String(Number(data.radius) || (dims ? Math.max(dims.length, dims.width) / 2 : '')) : '';
            dimensionInputs.radius.closest('label').style.display = circle ? 'grid' : 'none';
        }
        ['length','width'].forEach(key => { if (dimensionInputs[key]) dimensionInputs[key].disabled = !single || !!circle; });
        const worldBox = single ? new THREE.Box3().setFromObject(single) : null;
        const showLevels = !!(isSolid && worldBox && !worldBox.isEmpty());
        const extrusionCapInfo = showLevels
            ? getSolidExtrusionCapInfo(single)
            : null;
        if (dimensionInputs.depth) {
            const depthValue = isSolid && extrusionCapInfo && Number.isFinite(extrusionCapInfo.currentHeight)
                ? extrusionCapInfo.currentHeight
                : (dims ? dims.height : null);
            dimensionInputs.depth.value = depthValue == null ? '' : String(Number(depthValue.toFixed(6)));
            dimensionInputs.depth.disabled = !isSolid || !extrusionCapInfo;
            dimensionInputs.depth.title = isSolid
                ? 'Extrusion depth in mm. The selected fixed RL controls which end remains stationary.'
                : 'Select one extruded solid to edit its depth.';
        }
        if (dimensionInputs.benchmark) {
            if (global.document.activeElement !== dimensionInputs.benchmark) dimensionInputs.benchmark.value = benchmarkRL.toFixed(3);
        }
        if (dimensionInputs.bottomRL) {
            dimensionInputs.bottomRL.value = showLevels ? (benchmarkRL + worldBox.min.z / 1000).toFixed(3) : '';
            dimensionInputs.bottomRL.disabled = !showLevels;
        }
        if (dimensionInputs.topRL) {
            const canEditTopRL = !!(
                showLevels &&
                extrusionCapInfo &&
                Math.abs(extrusionCapInfo.directionZ) > 1e-8
            );

            dimensionInputs.topRL.value = canEditTopRL
                ? (benchmarkRL + extrusionCapInfo.capMaxZ / 1000).toFixed(3)
                : '';

            dimensionInputs.topRL.disabled = !canEditTopRL;

            dimensionInputs.topRL.title = canEditTopRL
                ? 'Highest elevation of the extrusion cap. Edit and press Enter to resize.'
                : 'TOP RL cannot be edited because the extrusion direction has no vertical component.';
        }
        if (dimensionInputs.benchmark) dimensionInputs.benchmark.disabled = false;
        if (extrudeHeightInput) extrudeHeightInput.disabled = selected.length > 1;
    }

    function applyDimensionInput(input) {
        const value = Number(input.value);
        const isElevationField = input === dimensionInputs.benchmark || input === dimensionInputs.bottomRL || input === dimensionInputs.topRL;
        if (!Number.isFinite(value) || (!isElevationField && value <= 0)) { context().setPrompt('DIMENSION — Enter a valid positive dimension or a valid elevation.'); return; }
        const selected = context().getSelectedObjects().filter(Boolean);
        if (input === dimensionInputs.benchmark) {
            benchmarkRL = value;
            refreshDimensionPanel();
            if (global.SafarEdgeProjectFiles) global.SafarEdgeProjectFiles.markDirty();
            context().setPrompt(`DATUM RL — Project benchmark set to ${benchmarkRL.toFixed(3)} m.`);
            return;
        }
        if (input === dimensionInputs.bottomRL || input === dimensionInputs.topRL) {
            if (selected.length !== 1 || !selected[0].userData || selected[0].userData.type !== 'solid') {
                context().setPrompt('LEVEL — Select exactly one extruded solid to edit its levels.'); return;
            }
            const object = selected[0];
            const worldBox = new THREE.Box3().setFromObject(object);
            if (worldBox.isEmpty()) return;
            const before = context().captureObjects([object]);
            if (input === dimensionInputs.bottomRL) {
                const targetWorldZ = (value - benchmarkRL) * 1000;
                object.position.z += targetWorldZ - worldBox.min.z;
            } else {
                const capInfo = getSolidExtrusionCapInfo(object);

                if (!capInfo ||
                    !Number.isFinite(capInfo.currentHeight) ||
                    capInfo.currentHeight <= 0) {
                    context().setPrompt(
                        'TOP RL ERROR — Could not determine the extrusion cap and current height.'
                    );
                    return;
                }

                if (Math.abs(capInfo.directionZ) < 1e-8) {
                    context().setPrompt(
                        'TOP RL ERROR — This extrusion direction has no vertical component.'
                    );
                    return;
                }

                const targetWorldZ = (value - benchmarkRL) * 1000;

                const elevationDifference = targetWorldZ - capInfo.capMaxZ;

                const heightDifference =
                    elevationDifference / capInfo.directionZ;

                const requestedHeight =
                    capInfo.currentHeight + heightDifference;

                if (!Number.isFinite(requestedHeight) || requestedHeight <= 0) {
                    context().setPrompt(
                        'TOP RL ERROR — The requested elevation would produce an invalid extrusion height.'
                    );
                    return;
                }

                setSelectedSolidHeight(requestedHeight);
                return;
            }
            object.updateMatrixWorld(true);
            context().recordModify([object], before);
            if (global.SafarEdgeProjectFiles) global.SafarEdgeProjectFiles.markDirty();
            refreshDimensionPanel();
            context().setPrompt('LEVEL — Selected solid elevation updated.');
            return;
        }
        if (input === extrudeHeightInput) {
            extrudeHeightMm = value;
            const solids = selected.filter(o => o.userData && o.userData.type === 'solid');
            const profiles = selected.filter(o => o.userData && ['rect','rectangle','square','polyline','circle'].includes(String(o.userData.type).toLowerCase()));
            if (solids.length && !profiles.length) {
                setSelectedSolidHeight(value);
            } else if (profiles.length && !solids.length) {
                // First Enter opens/refreshes the temporary preview; a second
                // Enter commits it. Never create a permanent solid from the
                // height field's ordinary input/change event.
                if (!extrusionPreviewActive) {
                    extrusionPreviewActive = true;
                    extrusionPreviewHeight = value;
                    updateExtrusionPreview(value);
                    context().setPrompt('EXTRUDE PREVIEW — Review the translucent solid. Press Enter again to create it, or Esc to cancel.');
                } else {
                    commitExtrusionPreview(value);
                }
            } else if (!selected.length) {
                context().setPrompt(`EXTRUDE HEIGHT — ${value} mm saved as default. Select a closed profile and run EXTRUDE to preview.`);
            } else {
                context().setPrompt('DIMENSION — Select only profiles or only solids.');
            }
            return;
        }
        if (selected.length !== 1) { context().setPrompt('DIMENSION — Select exactly one object to edit its dimensions.'); return; }
        const object = selected[0], data = object.userData || {}, isCircle = data.type === 'circle' || String(data.profileType || '').toLowerCase() === 'circle';

        // IMPORTANT: capture the BEFORE state prior to changing vertex positions.
        // The previous implementation captured after resizeGeometryAroundCenter(),
        // causing Undo and Redo to store the same geometry snapshot.
        const before = context().captureObjects([object]);
        let resized = false;

        if (input === dimensionInputs.depth) {
            if (String(data.type || '').toLowerCase() !== 'solid') {
                context().setPrompt('DEPTH — Select one extruded solid to edit its depth.');
                return;
            }
            setSelectedSolidHeight(value, depthAnchorMode);
            return;
        }

        if (input === dimensionInputs.radius && isCircle) resized = resizeGeometryAroundCenter(object, value, value);
        else if (input === dimensionInputs.length) resized = resizeGeometryAroundCenter(object, value, null);
        else if (input === dimensionInputs.width) resized = resizeGeometryAroundCenter(object, null, value);
        else { context().setPrompt('DIMENSION — This field is not applicable to the selected object.'); return; }

        if (!resized) {
            context().setPrompt('DIMENSION — Could not resize the selected object geometry.');
            return;
        }

        if (isCircle && input === dimensionInputs.radius) data.radius = value;
        updateSolidEdges(object);
        if (context().recordModify) context().recordModify([object], before);
        if (global.SafarEdgeProjectFiles) global.SafarEdgeProjectFiles.markDirty();
        if (global.SafarEdgeMeasurements) {
            global.SafarEdgeMeasurements.syncFromMenu({ source: 'manual' });
            const audit = global.SafarEdgeMeasurements.auditCurrentDrawing && global.SafarEdgeMeasurements.auditCurrentDrawing();
            if (audit && !audit.ok) console.warn('SAFAR EDGE measurement audit found issues:', audit);
        }
        refreshDimensionPanel();
        context().setPrompt('DIMENSION — Updated selected object; measurement check completed.');
    }

    function resizeGeometryAroundCenter(object, targetLength, targetWidth) {
        const geometry = object.geometry;
        if (!geometry) return false;
        const box = localGeometryBounds(object); if (!box) return false;
        const oldX = box.max.x - box.min.x, oldY = box.max.y - box.min.y;
        const isCircle = object.userData && (object.userData.type === 'circle' || String(object.userData.profileType || '').toLowerCase() === 'circle');
        const wantedX = targetLength || (isCircle ? targetWidth : oldX);
        const wantedY = targetWidth || (isCircle ? targetLength : oldY);
        const sx = wantedX && oldX > 0 ? wantedX / oldX : 1;
        const sy = wantedY && oldY > 0 ? wantedY / oldY : 1;
        const cx = (box.min.x + box.max.x) / 2, cy = (box.min.y + box.max.y) / 2;
        const pos = geometry.getAttribute('position'); if (!pos) return false;
        for (let i = 0; i < pos.count; i++) { pos.setX(i, cx + (pos.getX(i) - cx) * sx); pos.setY(i, cy + (pos.getY(i) - cy) * sy); }
        pos.needsUpdate = true; geometry.computeVertexNormals(); geometry.computeBoundingBox(); geometry.computeBoundingSphere();
        if (isCircle && object.userData) object.userData.radius = Number(object.userData.radius || oldX / 2) * Math.max(sx, sy);
        return true;
    }

    function updateSolidEdges(object) {
        if (!object || !object.geometry) return;
        const edge = object.children && object.children.find(child =>
            child.userData && child.userData.isCadSolidEdges
        );
        if (edge && edge.geometry) edge.geometry.dispose();
        if (edge) edge.userData.sourcePositionVersion = -1;
        ensureSolidEdges(object);
        applySolidDisplay();
    }

    function getSharedExtrudeHeight() {
        if (extrudeHeightInput) {
            const value = Number(extrudeHeightInput.value);
            if (Number.isFinite(value) && value > 0) extrudeHeightMm = value;
        }
        return Number.isFinite(extrudeHeightMm) && extrudeHeightMm > 0 ? extrudeHeightMm : null;
    }

    global.SafarEdgeRefreshSidePanel = function () {
        refreshObjectLayerOptions();

        const panel = getOrCreateCadSidePanel();

        if (
            panel &&
            global.SafarEdgeObjectProperties &&
            typeof global.SafarEdgeObjectProperties.mountInto === 'function'
        ) {
            global.SafarEdgeObjectProperties.mountInto(panel);
            placeCadGeneralPropertiesOnRibbon();
        }

        refreshDimensionPanel();

        if (
            global.SAFARESTPdfReviewPanel &&
            typeof global.SAFARESTPdfReviewPanel.refresh === 'function'
        ) {
            global.SAFARESTPdfReviewPanel.refresh();
        }
    };
    function setViewVisible(visible) {
        const cube = createViewCube();
        if (cube) cube.style.display = 'flex';
    }

    function save2DView() {
        const cam = camera();
        if (!cam) return;
        saved2DView = {
            position: cam.position.clone(),
            quaternion: cam.quaternion.clone(),
            up: cam.up.clone(),
            zoom: cam.zoom,
            near: cam.near,
            far: cam.far,
            target: target.clone()
        };
    }

    function setCameraPose(direction, up) {
        const cam = camera();
        const r = renderer();
        if (!cam || !r) return;
        const distance = Math.max(1000, modelExtent * 2.5);
        cam.near = 0.1;
        cam.far = Math.max(5000, distance + modelExtent * 10);
        cam.up.copy(up || new THREE.Vector3(0, 0, 1));
        cam.position.copy(target).add(direction.clone().normalize().multiplyScalar(distance));
        cam.lookAt(target);
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld(true);
    }

    function getVisibleModelBounds() {
        const objects = context().getObjects().filter(o => o && o.visible !== false);
        const box = new THREE.Box3();
        objects.forEach(o => {
            if (typeof o.updateMatrixWorld === 'function') o.updateMatrixWorld(true);
            box.expandByObject(o);
        });
        return box;
    }

    function workPlaneForStandardView(view) {
        const mapping = {
            top: 'XY', bottom: 'XY',
            front: 'XZ', back: 'XZ',
            left: 'YZ', right: 'YZ',
            iso: 'ISO', home: 'ISO'
        };
        return mapping[String(view || '').toLowerCase()] || null;
    }

    function inferStandardViewFromCamera() {
        const cam = camera();
        if (!cam) return null;
        const direction = new THREE.Vector3();
        cam.getWorldDirection(direction).normalize();
        const ax = Math.abs(direction.x), ay = Math.abs(direction.y), az = Math.abs(direction.z);
        const dominant = Math.max(ax, ay, az);
        if (dominant < 0.88) return 'iso';
        if (az === dominant) return direction.z < 0 ? 'top' : 'bottom';
        if (ay === dominant) return direction.y > 0 ? 'front' : 'back';
        return direction.x > 0 ? 'left' : 'right';
    }

    function applyActiveViewPlaneVisibility(source) {
        const plane = String(activeWorkPlane || 'XY').toUpperCase();
        // The explicit navigation mode is authoritative. Camera orientation is
        // deliberately not consulted here: an orbit must never reactivate an
        // orthographic view or its annotations.
        if (CAD.Dimension && typeof CAD.Dimension.setActiveWorkPlane === 'function') {
            CAD.Dimension.setActiveWorkPlane(plane);
        }
        if (global.SafarEdgeGridSystem &&
            typeof global.SafarEdgeGridSystem.refreshAll === 'function') {
            global.SafarEdgeGridSystem.refreshAll();
        }
        try {
            if (global.document && typeof global.CustomEvent === 'function') {
                global.document.dispatchEvent(new global.CustomEvent('safar:standard-view-changed', {
                    detail: { view: activeStandardView, workPlane: plane, source: source || 'view-command' }
                }));
            }
        } catch (_) {}
    }

    function syncStandardViewFromCamera() {
        // A completed left+right orbit is an explicit request for free ISO
        // navigation, not a request to select whichever orthographic axis the
        // camera happens to resemble. Keep ISO locked until the user clicks a
        // standard-view button. In particular, never infer TOP/FRONT/LEFT etc.
        // from camera angles during or after an orbit.
        activeStandardView = 'iso';
        activeWorkPlane = 'ISO';
        orbitEnabled = true;

        const workPlaneSelect = global.document &&
            global.document.getElementById('safar-work-plane-select');
        if (workPlaneSelect) workPlaneSelect.value = activeWorkPlane;

        updateViewButtonStates();
        applyActiveViewPlaneVisibility('orbit-iso');
        return activeStandardView;
    }

    function setStandardView(view) {
        view = String(view || 'top').toLowerCase();
        const zUp = new THREE.Vector3(0, 0, 1);
        const yUp = new THREE.Vector3(0, 1, 0);
        activeStandardView = view;
        const nextWorkPlane = workPlaneForStandardView(view);
        if (nextWorkPlane) activeWorkPlane = nextWorkPlane;

        const workPlaneSelect = global.document.getElementById(
            'safar-work-plane-select'
        );

        if (workPlaneSelect) {
            workPlaneSelect.value = activeWorkPlane;
        }

        orbitEnabled = (view === 'iso' || view === 'home');
        if (view === 'fit') {
            // FIT frames the model without changing its coordinates or forcing
            // the camera into ISO. The current view direction is retained.
            fitModel();
        } else {
            // Re-aim the camera at the model's actual world-space centre every
            // time the view changes. Never translate or rotate the CAD objects.
            const box = getVisibleModelBounds();
            if (!box.isEmpty()) {
                box.getCenter(target);
                const size = box.getSize(new THREE.Vector3());
                modelExtent = Math.max(size.x, size.y, size.z, 1);
            }
            if (view === 'top') setCameraPose(new THREE.Vector3(0, 0, 1), yUp);
            else if (view === 'front') setCameraPose(new THREE.Vector3(0, -1, 0), zUp);
            else if (view === 'back') setCameraPose(new THREE.Vector3(0, 1, 0), zUp);
            else if (view === 'left') setCameraPose(new THREE.Vector3(-1, 0, 0), zUp);
            else if (view === 'right') setCameraPose(new THREE.Vector3(1, 0, 0), zUp);
            else if (view === 'bottom') setCameraPose(new THREE.Vector3(0, 0, -1), yUp);
            else if (view === 'iso' || view === 'home') setCameraPose(new THREE.Vector3(1, -1, 0.85), zUp);
        }
        // Apply the selected view's drafting plane immediately. This is based
        // on the explicitly clicked button, never on a camera-angle inference.
        // XY (Top/Bottom) shows all grids; XZ (Front/Back) and YZ (Left/Right)
        // show only their matching grid plane; ISO hides all annotations.
        updateViewButtonStates();
        applyActiveViewPlaneVisibility('view-button');
    }

    function fitModel(extraBounds) {
        const box = getVisibleModelBounds();
        if (extraBounds && extraBounds.isBox3 && !extraBounds.isEmpty()) {
            box.union(extraBounds);
        }
        const cam = camera();
        if (!cam) return;
        if (box.isEmpty()) {
            target.set(0, 0, 0);
            modelExtent = 1000;
            cam.zoom = 1;
            cam.position.copy(target).add(new THREE.Vector3(1, -1, 0.85).normalize().multiplyScalar(modelExtent * 2.5));
            cam.up.set(0, 0, 1);
            cam.lookAt(target);
            cam.updateProjectionMatrix();
            cam.updateMatrixWorld(true);
            return;
        }

        box.getCenter(target);
        const size = box.getSize(new THREE.Vector3());
        modelExtent = Math.max(size.x, size.y, size.z, 1);

        // Keep the current camera direction and projection. Move only the
        // camera target to the model centre, then calculate a zoom that fits
        // every visible object's bounding-box corners inside the viewport.
        let direction = cam.position.clone().sub(target);
        if (direction.lengthSq() < 1e-8) direction.set(1, -1, 0.85);
        direction.normalize();
        const currentUp = cam.up.clone();
        const fitDistance = Math.max(1000, modelExtent * 2.5);
        cam.near = 0.1;
        cam.far = Math.max(5000, fitDistance + modelExtent * 10);
        cam.position.copy(target).add(direction.multiplyScalar(fitDistance));
        cam.up.copy(currentUp);
        cam.lookAt(target);
        cam.updateMatrixWorld(true);

        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const x of [box.min.x, box.max.x]) {
            for (const y of [box.min.y, box.max.y]) {
                for (const z of [box.min.z, box.max.z]) {
                    const v = new THREE.Vector3(x, y, z).sub(target);
                    const px = v.dot(right), py = v.dot(up);
                    minX = Math.min(minX, px); maxX = Math.max(maxX, px);
                    minY = Math.min(minY, py); maxY = Math.max(maxY, py);
                }
            }
        }
        const frustumWidth = Math.abs(cam.right - cam.left);
        const frustumHeight = Math.abs(cam.top - cam.bottom);
        const projectedWidth = Math.max(maxX - minX, 1);
        const projectedHeight = Math.max(maxY - minY, 1);
        cam.zoom = clamp(0.82 * Math.min(frustumWidth / projectedWidth, frustumHeight / projectedHeight), 0.000001, 100000);
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld(true);
    }

    // Return the active drafting plane and its screen-aligned local axes.
    // ISO uses the XY drafting basis but has its own ISO dimension identity; Front/Back use XZ; Left/Right use YZ.
    // The plane passes through the current view target so cursor rays always
    // intersect it instead of becoming parallel to the old fixed XY plane.
    function getDrawingFrame() {
        // CUTOUT temporarily overrides the standard work plane with the
        // selected solid's face plane. Return fresh vectors so callers cannot
        // mutate the stored session frame.
        const activeSurfaceFrame = drawingSurfaceFrame &&
            drawingSurfaceFrame.tool === currentTool ? drawingSurfaceFrame : null;
        if (cutoutDrawingFrame || activeSurfaceFrame) {
            const activeFrame = cutoutDrawingFrame || activeSurfaceFrame;
            const origin = activeFrame.origin.clone();
            const u = activeFrame.u.clone();
            const v = activeFrame.v.clone();
            const normal = activeFrame.normal.clone();
            const plane = new THREE.Plane()
                .setFromNormalAndCoplanarPoint(normal, origin);
            return {
                name: activeFrame.name,
                origin,
                u,
                v,
                normal,
                plane
            };
        }

        const definitions = {
            XY: {
                u: new THREE.Vector3(1, 0, 0),
                v: new THREE.Vector3(0, 1, 0),
                normal: new THREE.Vector3(0, 0, 1)
            },
            XZ: {
                u: new THREE.Vector3(1, 0, 0),
                v: new THREE.Vector3(0, 0, 1),
                normal: new THREE.Vector3(0, -1, 0)
            },
            YZ: {
                u: new THREE.Vector3(0, 1, 0),
                v: new THREE.Vector3(0, 0, 1),
                normal: new THREE.Vector3(1, 0, 0)
            }
        };

        const frame = definitions[activeWorkPlane] || definitions.XY;

        // The working plane must pass through the current view target.
        // A fixed world-origin plane makes Front/Back/Left/Right cursors
        // intersect behind or in front of the model when it is offset.
        const origin = target.clone();
        const u = frame.u.clone();
        const v = frame.v.clone();
        const normal = frame.normal.clone();

        const plane = new THREE.Plane()
            .setFromNormalAndCoplanarPoint(normal, origin);

        return {
            name: activeWorkPlane,
            origin,
            u,
            v,
            normal,
            plane
        };
    }

    function toggleMode() {
        // The workspace is permanently 3D; standard views are orthographic camera views.
        return '3D';
    }

    function cancelCorePointerGesture() {
        if (global.CADInteraction && typeof global.CADInteraction.cancelPointerGesture === 'function') {
            global.CADInteraction.cancelPointerGesture();
        }
    }

    function onDown(event) {
        if (event.target && event.target.closest && event.target.closest('#safar-3d-navigation')) return;
        if (pickExtrusionGizmo(event)) return;
        // A deliberate left+right chord is the ISO orbit gesture. The first
        // button may already have started a SELECT window in the CAD core, so
        // cancel that state as soon as the second button joins the chord.
        if (event.buttons === 3 || (navigationGestureActive && event.buttons !== 0)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            navigationGestureActive = true;
            suppressNavigationClick = true;
            cancelCorePointerGesture();
            const el = renderer()?.domElement;
            if (!drag) drag = { x: event.clientX, y: event.clientY, moved: false, previousCursor: el ? el.style.cursor : '' };
            drag.kind = 'orbit';
            drag.x = event.clientX;
            drag.y = event.clientY;
            if (el) el.style.cursor = 'grabbing';
            return;
        }
        if (event.button !== 1 && event.button !== 2) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const el = renderer()?.domElement;
        drag = {
            x: event.clientX, y: event.clientY, button: event.button,
            moved: false, kind: 'pan', previousCursor: el ? el.style.cursor : ''
        };
        if (el) el.style.cursor = 'grabbing';
    }

    function onMove(event) {
        if (!drag || (!navigationGestureActive && event.buttons === 0)) return;
        event.preventDefault(); event.stopImmediatePropagation();
        const cam = camera();
        const r = renderer();
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        drag.x = event.clientX;
        drag.y = event.clientY;
        if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
        if (!drag.moved) return;
        if (drag.kind === 'orbit') {
            // Z-up orbit, with small incremental angles rather than reapplying
            // the entire mouse displacement on every event.
            const offset = cam.position.clone().sub(target);
            const radius = Math.max(offset.length(), 1);
            let azimuth = Math.atan2(offset.y, offset.x);
            let elevation = Math.asin(clamp(offset.z / radius, -1, 1));
            azimuth -= dx * 0.002;
            elevation = clamp(elevation + dy * 0.002, -Math.PI / 2 + 0.03, Math.PI / 2 - 0.03);
            const horizontal = radius * Math.cos(elevation);
            offset.set(horizontal * Math.cos(azimuth), horizontal * Math.sin(azimuth), radius * Math.sin(elevation));
            cam.position.copy(target).add(offset);
            cam.up.set(0, 0, 1);
            cam.lookAt(target);
        } else {
            const height = r.domElement.clientHeight || 1;
            const worldPerPixel = Math.max(1e-6, (cam.top - cam.bottom) / Math.max(cam.zoom, 1e-6) / height);
            const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
            const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
            const shift = right.multiplyScalar(-dx * worldPerPixel).add(up.multiplyScalar(dy * worldPerPixel));
            cam.position.add(shift); target.add(shift);
        }
        cam.updateMatrixWorld(true);
    }

    function onUp(event) {
        if (!drag && !navigationGestureActive) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        // MouseEvent.buttons reports the other button still held. Keep the
        // orbit session alive until BOTH left and right buttons are released.
        if (navigationGestureActive && event.buttons !== 0) return;
        const el = renderer()?.domElement;
        // A left+right click without pointer movement is not an orbit and must
        // not change the active view or hide/show any annotations.
        const completedOrbit = !!(navigationGestureActive && drag && drag.kind === 'orbit' && drag.moved);
        drag = null;
        if (navigationGestureActive) {
            navigationGestureActive = false;
            if (completedOrbit) syncStandardViewFromCamera();
            suppressNavigationClick = true;
            global.setTimeout(() => { suppressNavigationClick = false; }, 0);
            cancelCorePointerGesture();
            // Cancellation clears selection/grip/pan state. Restore the actual
            // CAD selection cursor last so no cleanup callback leaves a hand.
            if (global.SafarEdgeCadCursor && typeof global.SafarEdgeCadCursor.restore === 'function') {
                global.SafarEdgeCadCursor.restore();
            } else if (el) {
                el.style.cursor = 'crosshair';
            }
        } else if (el) {
            el.style.cursor = drag && drag.previousCursor ? drag.previousCursor : '';
        }
    }

    function pick3DObject(event) {
        const r = renderer();
        const cam = camera();
        if (!r || !cam) return;
        const rect = r.domElement.getBoundingClientRect();
        const mouse = new THREE.Vector2(
            ((event.clientX - rect.left) / rect.width) * 2 - 1,
            -((event.clientY - rect.top) / rect.height) * 2 + 1
        );
        const ray = new THREE.Raycaster();
        ray.setFromCamera(mouse, cam);
        const objects = context().getObjects().filter(o => o.visible !== false);
        const hit = ray.intersectObjects(objects, true)[0];
        if (!hit) { context().clearSelection(); return; }
        let owner = hit.object;
        while (owner.parent && !objects.includes(owner)) owner = owner.parent;
        if (objects.includes(owner)) context().setSelection([owner]);
    }

    function onClickCapture(event) {
        if (!suppressNavigationClick) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        suppressNavigationClick = false;
    }

    function onWheel(event) {

        event.preventDefault(); event.stopImmediatePropagation();
        const cam = camera();
        cam.zoom = clamp(cam.zoom * Math.exp(-event.deltaY * 0.0005), 0.0001, 100);
        cam.updateProjectionMatrix();
    }

    function bindNavigation() {
        const r = renderer();
        if (!r || r.domElement.dataset.safar3dBound) return;
        const el = r.domElement;
        el.dataset.safar3dBound = '1';
        el.addEventListener('mousedown', onDown, true);
        el.addEventListener('click', onClickCapture, true);
        global.addEventListener('mousemove', onMove, true);
        global.addEventListener('mouseup', onUp, true);
        global.addEventListener('blur', () => {
            if (!drag && !navigationGestureActive) return;
            drag = null; navigationGestureActive = false; suppressNavigationClick = true;
            cancelCorePointerGesture();
            if (global.SafarEdgeCadCursor && typeof global.SafarEdgeCadCursor.restore === 'function') {
                global.SafarEdgeCadCursor.restore();
            } else {
                el.style.cursor = 'crosshair';
            }
        });
        el.addEventListener('wheel', onWheel, { capture: true, passive: false });
        el.addEventListener('contextmenu', event => event.preventDefault(), true);
    }

    function polygonArea(points) {
        let sum = 0;
        for (let i = 0; i < points.length; i++) {
            const a = points[i], b = points[(i + 1) % points.length];
            sum += a.x * b.y - b.x * a.y;
        }
        return Math.abs(sum) / 2;
    }

    function getExtrusionDirection(profile, frame) {
        const mode = extrudeDirectionMode;
        let direction = null;

        if (mode === 'NORMAL') {
            direction = frame.normal.clone();
        } else if (mode === 'X') {
            direction = new THREE.Vector3(1, 0, 0);
        } else if (mode === 'Y') {
            direction = new THREE.Vector3(0, 1, 0);
        } else if (mode === 'Z') {
            direction = new THREE.Vector3(0, 0, 1);
        } else if (mode === 'CUSTOM') {
            direction = new THREE.Vector3(
                Number(extrudeVectorInputs.x && extrudeVectorInputs.x.value),
                Number(extrudeVectorInputs.y && extrudeVectorInputs.y.value),
                Number(extrudeVectorInputs.z && extrudeVectorInputs.z.value)
            );

            if (
                !Number.isFinite(direction.x) ||
                !Number.isFinite(direction.y) ||
                !Number.isFinite(direction.z) ||
                direction.lengthSq() < 1e-12
            ) {
                return null;
            }
        }

        if (!direction || direction.lengthSq() < 1e-12) return null;

        direction.normalize();

        // A direction lying in the profile plane cannot create a
        // non-zero-volume extrusion.
        if (Math.abs(direction.dot(frame.normal)) < 1e-6) {
            return null;
        }

        return direction;
    }

    function profileToShape(object, frame) {
        const data = object.userData || {};
        const shape = new THREE.Shape();

        const toPlanePoint = value => {
            const point = value && value.isVector3
                ? value.clone()
                : new THREE.Vector3(
                    Number(value.x) || 0,
                    Number(value.y) || 0,
                    Number(value.z) || 0
                );

            object.localToWorld(point);

            const relative = point.sub(frame.origin);

            return new THREE.Vector2(
                relative.dot(frame.u),
                relative.dot(frame.v)
            );
        };

        if (
            data.type === 'circle' &&
            data.center &&
            Number(data.radius) > 0
        ) {
            const center = toPlanePoint(data.center);
            const radius = Number(data.radius);

            shape.absarc(
                center.x,
                center.y,
                radius,
                0,
                Math.PI * 2,
                false
            );

            return {
                shape,
                area: Math.PI * radius * radius,
                length: radius * 2,
                width: radius * 2
            };
        }

        const source = Array.isArray(data.points) ? data.points : [];

        if (source.length < 4) return null;

        let points = source.map(toPlanePoint);

        if (
            points.length > 2 &&
            points[0].distanceTo(points[points.length - 1]) < 1e-6
        ) {
            points.pop();
        }

        if (points.length < 3) return null;

        const xs = points.map(point => point.x);
        const ys = points.map(point => point.y);

        const sizeX = Math.max(...xs) - Math.min(...xs);
        const sizeY = Math.max(...ys) - Math.min(...ys);

        if (sizeX <= 1e-8 || sizeY <= 1e-8) return null;

        const length = Math.max(sizeX, sizeY);
        const width = Math.min(sizeX, sizeY);

        shape.moveTo(points[0].x, points[0].y);

        for (let i = 1; i < points.length; i++) {
            shape.lineTo(points[i].x, points[i].y);
        }

        shape.closePath();

        return {
            shape,
            area: polygonArea(points),
            length,
            width
        };
    }

    function isClosedExtrusionProfile(object) {
        if (!object || !object.userData) return false;
        const type = String(object.userData.type || '').toLowerCase();
        if (['rect', 'rectangle', 'square', 'circle'].includes(type)) return true;
        if (type !== 'polyline') return false;
        const data = object.userData;
        if (data.closed === true || data.isClosed === true) return true;
        const points = Array.isArray(data.points) ? data.points : [];
        return points.length > 2 && points[0] && points[points.length - 1] &&
            new THREE.Vector3(points[0].x, points[0].y, points[0].z)
                .distanceTo(new THREE.Vector3(points[points.length - 1].x, points[points.length - 1].y, points[points.length - 1].z)) <= 1e-7;
    }

    function getOpenPolylinePath(object) {
        if (!object || !object.userData || String(object.userData.type || '').toLowerCase() !== 'polyline') return null;
        const data = object.userData;
        if (data.closed === true || data.isClosed === true) return null;
        const source = Array.isArray(data.points) ? data.points : [];
        if (source.length < 2) return null;
        object.updateMatrixWorld(true);
        const points = [];
        for (const value of source) {
            const point = value && value.isVector3
                ? value.clone()
                : new THREE.Vector3(Number(value && value.x) || 0, Number(value && value.y) || 0, Number(value && value.z) || 0);
            object.localToWorld(point);
            if (!points.length || points[points.length - 1].distanceTo(point) > 1e-7) points.push(point);
        }
        if (points.length < 2 || points[0].distanceTo(points[points.length - 1]) <= 1e-7) return null;
        const curve = new THREE.CurvePath();
        curve.autoClose = false;
        for (let i = 1; i < points.length; i++) {
            curve.add(new THREE.LineCurve3(points[i - 1].clone(), points[i].clone()));
        }
        const length = curve.getLength();
        return length > 1e-7 ? { curve, points, length, object } : null;
    }

    // Sweep one closed profile along one open polyline. The first path vertex
    // is treated as the profile centre; the profile's current work-plane
    // orientation is carried into the path's initial Frenet frame.
    function buildPathExtrusionGeometry(profile, pathObject) {
        const frame = getDrawingFrame();
        const result = profileToShape(profile, frame);
        const path = getOpenPolylinePath(pathObject);
        if (!result || !path) return null;

        const steps = Math.max(8, Math.min(128, (path.points.length - 1) * 8));
        const frames = path.curve.computeFrenetFrames(steps, false);
        const n0 = frames.normals[0];
        const b0 = frames.binormals[0];
        const firstTangent = path.curve.getTangentAt(0, new THREE.Vector3()).normalize();
        const alignProfile = new THREE.Quaternion().setFromUnitVectors(frame.normal, firstTangent);
        const profileU = frame.u.clone().applyQuaternion(alignProfile);
        const profileV = frame.v.clone().applyQuaternion(alignProfile);

        // Rebuild the 2D contour around its bounding-box centre and rotate it
        // so the first swept section matches the source profile orientation,
        // rotated into the plane perpendicular to the path's first tangent.
        const contour = result.shape.getPoints(24);
        if (!contour || contour.length < 3) return null;
        const xs = contour.map(point => point.x), ys = contour.map(point => point.y);
        const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
        const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
        const ux = profileU.dot(n0), uy = profileU.dot(b0);
        const vx = profileV.dot(n0), vy = profileV.dot(b0);
        const sweptShape = new THREE.Shape();
        contour.forEach((point, index) => {
            const x = point.x - cx;
            const y = point.y - cy;
            const tx = ux * x + vx * y;
            const ty = uy * x + vy * y;
            if (index === 0) sweptShape.moveTo(tx, ty);
            else sweptShape.lineTo(tx, ty);
        });
        sweptShape.closePath();

        const geometry = new THREE.ExtrudeGeometry(sweptShape, {
            steps,
            bevelEnabled: false,
            extrudePath: path.curve,
            curveSegments: 24
        });
        // The sweep is already baked into the geometry's vertices. Keep the
        // source path in solid.userData (extrusionPathPoints), not in the
        // transient ExtrudeGeometry parameters: Three.js project serialization
        // expects parameters.extrudePath to implement toJSON(), while the
        // CurvePath assembled above does not. Removing this parameter does not
        // change the generated mesh; it makes Object3D.toJSON() save-safe.
        if (geometry.parameters && Object.prototype.hasOwnProperty.call(geometry.parameters, 'extrudePath')) {
            delete geometry.parameters.extrudePath;
        }
        geometry.computeVertexNormals();
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();
        return { geometry, path, frame, result };
    }

    function extrudeAlongPath(ctx, allSelected) {
        const profiles = allSelected.filter(isClosedExtrusionProfile);
        const paths = allSelected.map(getOpenPolylinePath).filter(Boolean);
        if (profiles.length !== 1 || paths.length !== 1) {
            ctx.setPrompt('EXTRUDE PATH — Select exactly one closed profile and one open polyline path, then run EXTRUDE. The path start point is the profile centre.');
            return false;
        }
        if (Math.abs(extrudeTaperAngle) > 1e-8) {
            ctx.setPrompt('EXTRUDE PATH — Taper is not yet supported for path sweeps. Set TAPER ANGLE to 0° and try again.');
            return false;
        }
        const profile = profiles[0];
        const pathObject = paths[0].object;
        const built = buildPathExtrusionGeometry(profile, pathObject);
        if (!built) {
            ctx.setPrompt('EXTRUDE PATH — Could not build the sweep. Check that the path is an open polyline with at least two distinct points.');
            return false;
        }

        const layerName = String((profile.userData && profile.userData.layer) || '0');
        const material = new THREE.MeshStandardMaterial({ color: 0x8aa7bd, metalness: 0.18, roughness: 0.52, side: THREE.DoubleSide });
        material.colorWrite = solidFillEnabled;
        const solid = new THREE.Mesh(built.geometry, material);
        solid.castShadow = true;
        solid.receiveShadow = true;
        // Outlines are generated lazily by applySolidDisplay only when FILL is OFF.
        solid.userData = {
            type: 'solid', closed: true, is3D: true, layer: layerName,
            profileType: String(profile.userData.type || 'polyline').toLowerCase(),
            extrusionMode: 'PATH', extrusionPathEntityId: pathObject.uuid,
            extrusionPathLength: built.path.length,
            extrusionPathPoints: built.path.points.map(point => point.toArray()),
            extrusionMetadataVersion: 1, workPlane: built.frame.name,
            originalColor: 0x8aa7bd, colorMode: 'ByLayer', isCadSolidEdges: true
        };

        attachEngineeringGeometry(solid, {
            type: 'sweep',
            name: 'Path Extrusion',
            operation: 'path-extrusion',
            sourceEntityId: profile.uuid,
            parameters: {
                profileType: solid.userData.profileType,
                pathEntityId: pathObject.uuid,
                pathLength: built.path.length,
                pathPoints: built.path.points.map(point => point.toArray()),
                workPlane: built.frame.name,
                unit: 'mm'
            }
        });

        ctx.removeEntity(profile);
        ctx.addEntity(solid, false);
        ctx.recordReplace([profile], [solid]);
        ctx.clearSelection();
        ctx.setSelection([solid]);
        applySolidDisplay();
        refreshDimensionPanel();
        if (global.SafarEdgeMeasurements && typeof global.SafarEdgeMeasurements.syncFromMenu === 'function') {
            global.SafarEdgeMeasurements.syncFromMenu({ source: 'manual' });
        }
        ctx.setPrompt(`EXTRUDE PATH — Created one swept solid along ${built.path.length.toFixed(2)} mm of open polyline path. The source path was retained.`);
        return true;
    }

    function extrudeSelected(height) {
        const ctx = context();

        const allSelected = Array.from(new Set(ctx.getSelectedObjects())).filter(Boolean);
        const selected = allSelected.filter(isClosedExtrusionProfile);
        const targetSolids = allSelected.filter(o => o.userData && o.userData.type === 'solid' && o.isMesh);

        if (!selected.length) {
            ctx.setPrompt(
                'EXTRUDE — Select closed rectangle, circle or closed polyline profiles first, then run EXTRUDE.'
            );
            return false;
        }

        if (!Number.isFinite(height) || height <= 0) {
            ctx.setPrompt('EXTRUDE — Height must be a positive number in mm.');
            return false;
        }

        if (extrudeTerminationMode === 'PATH') {
            return extrudeAlongPath(ctx, allSelected);
        }

        const frame = getDrawingFrame();
        const created = [];

        for (const profile of selected) {
            let direction = getExtrusionDirection(profile, frame);

            if (!direction) {
                ctx.setPrompt(
                    'EXTRUDE — Invalid direction. Choose a direction with a component normal to the profile plane.'
                );
                return false;
            }

            const result = profileToShape(profile, frame);

            if (!result) continue;

            // One Side: +direction. Reverse: -direction. Two Sides: the
            // entered distance on both sides. Symmetric: entered total split
            // equally around the profile plane.
            let depth = height;
            let startOffset = 0;
            if (extrudeSideMode === 'REVERSE') {
                direction.negate();
            } else if (extrudeSideMode === 'TWO_SIDES') {
                depth = height * 2;
                startOffset = -height;
            } else if (extrudeSideMode === 'SYMMETRIC') {
                depth = height;
                startOffset = -height / 2;
            }

            if (extrudeTerminationMode === 'TO_OBJECT') {
                if (!targetSolids.length) {
                    ctx.setPrompt('EXTRUDE TO OBJECT — Select one or more closed profiles and a target solid.');
                    return false;
                }
                if (targetSolids.includes(profile)) {
                    ctx.setPrompt('EXTRUDE TO OBJECT — A profile cannot also be its target solid.');
                    return false;
                }
                profile.updateMatrixWorld(true);
                const profileBox = new THREE.Box3().setFromObject(profile);
                const rayOrigin = profileBox.getCenter(new THREE.Vector3());
                const ray = new THREE.Raycaster(rayOrigin, direction.clone(), 1e-5, 1e12);
                const hits = ray.intersectObjects(targetSolids, false);
                if (!hits.length || !Number.isFinite(hits[0].distance) || hits[0].distance <= 1e-5) {
                    ctx.setPrompt('EXTRUDE TO OBJECT — No target surface was found along the selected extrusion direction.');
                    return false;
                }
                depth = hits[0].distance;
                startOffset = 0;
            }

            const geometry = new THREE.ExtrudeGeometry(result.shape, {
                depth,
                bevelEnabled: false,
                steps: 1,
                curveSegments: 48
            });

            // Taper is applied to the extrusion cross-section before mapping
            // into the active work plane. Scaling is centred on the profile
            // bounds, and is limited to a range that avoids severe collapse.
            if (Math.abs(extrudeTaperAngle) > 1e-8) {
                const pos = geometry.getAttribute('position');
                const points2d = result.shape.getPoints(48);
                const minX = Math.min(...points2d.map(v => v.x));
                const maxX = Math.max(...points2d.map(v => v.x));
                const minY = Math.min(...points2d.map(v => v.y));
                const maxY = Math.max(...points2d.map(v => v.y));
                const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
                const halfSpan = Math.max((maxX-minX)/2, (maxY-minY)/2, 1e-6);
                const tangent = Math.tan(THREE.MathUtils.degToRad(extrudeTaperAngle));
                for (let vi = 0; vi < pos.count; vi++) {
                    const z = pos.getZ(vi);
                    const scale = 1 - (tangent * z / halfSpan);
                    if (scale <= 0.05) {
                        geometry.dispose();
                        ctx.setPrompt('EXTRUDE TAPER — This angle and height collapse the profile. Reduce the taper angle or height.');
                        return false;
                    }
                    pos.setXY(vi, cx + (pos.getX(vi)-cx)*scale, cy + (pos.getY(vi)-cy)*scale);
                }
                pos.needsUpdate = true;
            }

            // Shift the start cap for reverse-symmetric/two-sided extents.
            const transform = new THREE.Matrix4().makeBasis(frame.u, frame.v, direction);
            transform.setPosition(frame.origin.clone().addScaledVector(direction, startOffset));
            geometry.applyMatrix4(transform);
            geometry.computeVertexNormals();
            geometry.computeBoundingBox();
            geometry.computeBoundingSphere();

            const material = new THREE.MeshStandardMaterial({
                color: 0x8aa7bd,
                metalness: 0.18,
                roughness: 0.52,
                side: THREE.DoubleSide
            });

            material.visible = true;
            material.colorWrite = solidFillEnabled;

            const solid = new THREE.Mesh(geometry, material);
            solid.castShadow = true;
            solid.receiveShadow = true;

            const layerName = String(
                (profile.userData && profile.userData.layer) || '0'
            );

            const layerSettings = CAD.Dimension &&
                typeof CAD.Dimension.getSettings === 'function'
                ? (CAD.Dimension.getSettings() || {})
                : {};

            const layerColor =
                (layerSettings.layers || {})[layerName]?.color || '#ffffff';

            const edgeLines = new THREE.LineSegments(
                new THREE.EdgesGeometry(geometry, 1.5),
                new THREE.LineBasicMaterial({
                    color: layerColor,
                    depthTest: true,
                    depthWrite: false,
                    transparent: false,
                    toneMapped: false
                })
            );

            edgeLines.name = 'SAFAR_EDGE_SOLID_OUTLINES';
            edgeLines.userData.isCadSolidEdges = true;
            edgeLines.userData.sourceGeometryId = geometry.uuid;
            edgeLines.userData.sourcePositionVersion =
                geometry.getAttribute('position')?.version || 0;
            edgeLines.renderOrder = 1000;
            edgeLines.frustumCulled = false;
            edgeLines.visible = !solidFillEnabled;

            solid.add(edgeLines);

            const factor = result.area /
                Math.max(result.length * result.width, 1e-12);

            const profileType = String(
                (profile.userData && profile.userData.type) || 'polyline'
            ).toLowerCase();

            // Preserve the source profile geometry for quantity takeoff.
            // The bounding box alone cannot distinguish L/U-shaped profiles
            // or calculate a curved wall's centre-line length.
            const sourceProfileData = profile.userData || {};
            const sourceProfilePoints = Array.isArray(sourceProfileData.points)
                ? sourceProfileData.points.map(point => ({
                    x: Number(point.x) || 0,
                    y: Number(point.y) || 0,
                    z: Number(point.z) || 0
                }))
                : [];
            // Do not reuse points2d here: it is scoped only inside the
            // optional taper block above. Re-sample the source Shape so
            // extrusion also works when taper is disabled (the normal case).
            const profileBoundaryPoints = result.shape &&
                typeof result.shape.getPoints === 'function'
                ? result.shape.getPoints(48)
                : [];
            const profileBoundary2D = profileBoundaryPoints.map(point => ({
                x: Number(point.x) || 0,
                y: Number(point.y) || 0
            }));
            const sourceCurveData = {
                center: sourceProfileData.center && {
                    x: Number(sourceProfileData.center.x) || 0,
                    y: Number(sourceProfileData.center.y) || 0,
                    z: Number(sourceProfileData.center.z) || 0
                },
                radius: Number(sourceProfileData.radius) || null,
                startAngle: Number(sourceProfileData.startAngle),
                endAngle: Number(sourceProfileData.endAngle),
                clockwise: sourceProfileData.clockwise === true
            };

            solid.userData = {
                type: 'solid',
                closed: true,
                is3D: true,
                layer: layerName,
                height: depth,
                baseArea: result.area,
                baseAreaFactor: factor,
                profileType: profileType,
                radius: profileType === 'circle'
                    ? Number(profile.userData && profile.userData.radius)
                    : null,
                // Versioned takeoff source data, in drawing millimetres.
                measurementProfileVersion: 1,
                measurementProfile: {
                    type: profileType,
                    points: sourceProfilePoints,
                    boundary2D: profileBoundary2D,
                    curve: sourceCurveData,
                    sourceEntityId: profile.uuid,
                    sourceClosed: sourceProfileData.closed === true || sourceProfileData.isClosed === true
                },

                // Phase 2C — Versioned extrusion metadata
                extrusionMetadataVersion: 1,
                workPlane: frame.name,
                extrusionDirection: direction.clone().normalize().toArray(),
                extrusionOrigin: frame.origin.toArray(),
                extrusionHeight: depth,
                extrusionExtentMode: extrudeSideMode,
                extrusionTaperAngle: extrudeTaperAngle,
                extrusionStartOffset: startOffset,

                originalColor: 0x8aa7bd,
                colorMode: 'ByLayer',
                isCadSolidEdges: true
            };

            attachEngineeringGeometry(solid, {
                type: 'extrusion',
                name: 'CAD Extrusion',
                operation: 'profile-extrusion',
                sourceEntityId: profile.uuid,
                parameters: {
                    profileType: profileType,
                    height: depth,
                    baseArea: result.area,
                    baseAreaFactor: factor,
                    workPlane: frame.name,
                    extrusionDirection: direction.clone().normalize().toArray(),
                    extrusionOrigin: frame.origin.toArray(),
                    extentMode: extrudeSideMode,
                    taperAngle: extrudeTaperAngle,
                    startOffset: startOffset,
                    unit: 'mm'
                }
            });

            created.push({ profile, solid });
        }

        if (!created.length) {
            ctx.setPrompt('EXTRUDE — No valid closed profiles were found.');
            return false;
        }

        const replacedProfiles = new Set();

        created.forEach(item => {
            if (replacedProfiles.has(item.profile)) return;

            replacedProfiles.add(item.profile);
            ctx.removeEntity(item.profile);
            ctx.addEntity(item.solid, false);
        });

        ctx.recordReplace(
            created.map(item => item.profile),
            created.map(item => item.solid)
        );

        ctx.clearSelection();
        ctx.setSelection(created.map(item => item.solid));

        applySolidDisplay();
        refreshDimensionPanel();

        if (global.SafarEdgeMeasurements) {
            const syncResult =
                global.SafarEdgeMeasurements.syncFromMenu({ source: 'manual' });

            const audit =
                global.SafarEdgeMeasurements.auditCurrentDrawing &&
                global.SafarEdgeMeasurements.auditCurrentDrawing();

            if (audit && !audit.ok) {
                console.warn('SAFAR EDGE post-extrusion measurement audit:', audit);
            }

            if (syncResult && !syncResult.ok) {
                console.warn(
                    'SAFAR EDGE measurement sync after extrusion failed:',
                    syncResult.message
                );
            }
        }

        ctx.setPrompt(
            `EXTRUDE — Created ${created.length} solid(s). Input: ${height} mm; extent: ${extrudeSideMode}; termination: ${extrudeTerminationMode}; direction: ${extrudeDirectionMode}; taper: ${extrudeTaperAngle}°.`
        );

        return true;
    }

    // Remove only Phase 4 transient objects; never touch CAD entities or core previews.
    function clearExtrusionPreview() {
        const sc = scene();
        [extrusionPreviewGroup, extrusionGizmoGroup].forEach(group => {
            if (!group) return;
            if (sc) sc.remove(group);
            group.traverse(node => {
                if (node.geometry && node.geometry.dispose) node.geometry.dispose();
                if (node.material) {
                    const materials = Array.isArray(node.material) ? node.material : [node.material];
                    materials.forEach(material => material && material.dispose && material.dispose());
                }
            });
        });
        extrusionPreviewGroup = null;
        extrusionGizmoGroup = null;
        extrusionGizmoHandles = [];
        extrusionPreviewActive = false;
    }

    function buildExtrusionPreviewGeometry(profile, height) {
        if (extrudeTerminationMode === 'PATH') {
            const paths = context().getSelectedObjects().map(getOpenPolylinePath).filter(Boolean);
            if (paths.length !== 1 || !isClosedExtrusionProfile(profile) || Math.abs(extrudeTaperAngle) > 1e-8) return null;
            const swept = buildPathExtrusionGeometry(profile, paths[0].object);
            if (!swept) return null;
            const tangent = swept.path.curve.getTangentAt(0, new THREE.Vector3()).normalize();
            return { geometry: swept.geometry, direction: tangent, frame: swept.frame, profile };
        }
        const frame = getDrawingFrame();
        const result = profileToShape(profile, frame);
        if (!result) return null;
        let direction = getExtrusionDirection(profile, frame);
        if (!direction) return null;
        let depth = height;
        let startOffset = 0;
        if (extrudeSideMode === 'REVERSE') direction.negate();
        else if (extrudeSideMode === 'TWO_SIDES') { depth = height * 2; startOffset = -height; }
        else if (extrudeSideMode === 'SYMMETRIC') { startOffset = -height / 2; }
        if (extrudeTerminationMode === 'TO_OBJECT') {
            const targets = context().getSelectedObjects().filter(o => o && o.isMesh && o.userData && o.userData.type === 'solid' && o !== profile);
            if (!targets.length) return null;
            profile.updateMatrixWorld(true);
            const box = new THREE.Box3().setFromObject(profile);
            const ray = new THREE.Raycaster(box.getCenter(new THREE.Vector3()), direction.clone(), 1e-5, 1e12);
            const hit = ray.intersectObjects(targets, false)[0];
            if (!hit) return null;
            depth = hit.distance;
            startOffset = 0;
        }
        const geometry = new THREE.ExtrudeGeometry(result.shape, { depth, bevelEnabled: false, steps: 1, curveSegments: 48 });
        if (Math.abs(extrudeTaperAngle) > 1e-8) {
            const pos = geometry.getAttribute('position');
            const pts = result.shape.getPoints(48);
            const xs = pts.map(v => v.x), ys = pts.map(v => v.y);
            const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
            const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
            const span = Math.max((Math.max(...xs)-Math.min(...xs))/2, (Math.max(...ys)-Math.min(...ys))/2, 1e-6);
            const tangent = Math.tan(THREE.MathUtils.degToRad(extrudeTaperAngle));
            for (let i=0; i<pos.count; i++) {
                const scale = 1 - tangent * pos.getZ(i) / span;
                if (scale <= 0.05) { geometry.dispose(); return null; }
                pos.setXY(i, cx+(pos.getX(i)-cx)*scale, cy+(pos.getY(i)-cy)*scale);
            }
            pos.needsUpdate = true;
        }
        const matrix = new THREE.Matrix4().makeBasis(frame.u, frame.v, direction);
        matrix.setPosition(frame.origin.clone().addScaledVector(direction, startOffset));
        geometry.applyMatrix4(matrix);
        geometry.computeVertexNormals();
        geometry.computeBoundingSphere();
        return { geometry, direction, frame, profile };
    }

    function createExtrusionGizmo(origin, direction, scale) {
        const group = new THREE.Group();
        group.name = 'SAFAR_EDGE_EXTRUSION_DIRECTION_GIZMO';
        const axes = [
            { name: 'X', vector: new THREE.Vector3(1,0,0), color: 0xe45b5b },
            { name: 'Y', vector: new THREE.Vector3(0,1,0), color: 0x55c878 },
            { name: 'Z', vector: new THREE.Vector3(0,0,1), color: 0x5795ed }
        ];
        axes.forEach(axis => {
            const arrow = new THREE.ArrowHelper(axis.vector, origin, scale, axis.color, scale*0.22, scale*0.12);
            arrow.userData.safarExtrudeDirection = axis.name;
            group.add(arrow);
            arrow.children.forEach(child => { child.userData.safarExtrudeDirection = axis.name; });
            extrusionGizmoHandles.push(...arrow.children, arrow);
        });
        const normalArrow = new THREE.ArrowHelper(direction.clone().normalize(), origin, scale*1.25, 0xffd166, scale*0.25, scale*0.14);
        normalArrow.userData.safarExtrudeDirection = 'NORMAL';
        normalArrow.children.forEach(child => { child.userData.safarExtrudeDirection = 'NORMAL'; });
        group.add(normalArrow);
        extrusionGizmoHandles.push(...normalArrow.children, normalArrow);
        scene().add(group);
        return group;
    }

    function updateExtrusionPreview(height) {
        if (!extrusionPreviewActive) return;

        const value = Number(
            height ||
            (extrudeHeightInput && extrudeHeightInput.value) ||
            extrusionPreviewHeight ||
            extrudeHeightMm
        );
        if (!Number.isFinite(value) || value <= 0) return;

        extrusionPreviewHeight = value;
        clearExtrusionPreview();
        extrusionPreviewActive = true;

        const selected = context().getSelectedObjects().filter(isClosedExtrusionProfile);

        if (!selected.length) {
            context().setPrompt('EXTRUDE PREVIEW — Select at least one closed profile.');
            return;
        }

        // Preview every selected profile. The previous implementation previewed
        // only the first profile while the commit operation extruded all of them.
        // That mismatch made the preview unreliable for multi-profile workflows.
        extrusionPreviewGroup = new THREE.Group();
        extrusionPreviewGroup.name = 'SAFAR_EDGE_EXTRUSION_LIVE_PREVIEW';

        let firstDirection = null;
        let builtCount = 0;
        for (const profile of selected) {
            const built = buildExtrusionPreviewGeometry(profile, value);
            if (!built) {
                extrusionPreviewGroup.traverse(node => {
                    if (node.geometry && node.geometry.dispose) node.geometry.dispose();
                    if (node.material) {
                        const materials = Array.isArray(node.material) ? node.material : [node.material];
                        materials.forEach(material => material && material.dispose && material.dispose());
                    }
                });
                extrusionPreviewGroup = null;
                context().setPrompt('EXTRUDE PREVIEW — One or more profiles could not be previewed. Check direction, taper and target solid.');
                return;
            }

            if (!firstDirection) firstDirection = built.direction.clone();

            const ghost = new THREE.Mesh(built.geometry, new THREE.MeshStandardMaterial({
                color: 0x36c5e8,
                transparent: true,
                opacity: 0.32,
                depthWrite: false,
                side: THREE.DoubleSide,
                metalness: 0.05,
                roughness: 0.45
            }));
            ghost.renderOrder = 20;
            extrusionPreviewGroup.add(ghost);

            const edges = new THREE.LineSegments(
                new THREE.EdgesGeometry(built.geometry, 5),
                new THREE.LineBasicMaterial({
                    color: 0x8be9ff,
                    transparent: true,
                    opacity: 0.95,
                    depthTest: false
                })
            );
            edges.renderOrder = 21;
            extrusionPreviewGroup.add(edges);
            builtCount++;
        }

        if (!builtCount) {
            extrusionPreviewGroup = null;
            context().setPrompt('EXTRUDE PREVIEW — No valid profile geometry was generated.');
            return;
        }

        scene().add(extrusionPreviewGroup);
        const previewBox = new THREE.Box3().setFromObject(extrusionPreviewGroup);
        const origin = previewBox.getCenter(new THREE.Vector3());
        const size = previewBox.getSize(new THREE.Vector3()).length();
        if (extrudeTerminationMode !== 'PATH') {
            extrusionGizmoGroup = createExtrusionGizmo(
                origin,
                firstDirection || new THREE.Vector3(0, 0, 1),
                Math.max(size * 0.22, 100)
            );
        }
    }

    function chooseExtrusionGizmoDirection(name) {
        const axes = { X: [1,0,0], Y: [0,1,0], Z: [0,0,1] };
        if (name === 'NORMAL') extrudeDirectionMode = 'NORMAL';
        else if (axes[name]) {
            extrudeDirectionMode = name;
            extrudeCustomVector.set(...axes[name]);
        }
        if (extrudeDirectionSelect) extrudeDirectionSelect.value = extrudeDirectionMode;
        if (extrudeDirectionMode === 'CUSTOM' && extrudeVectorInputs.x) {
            extrudeVectorInputs.x.value = String(extrudeCustomVector.x);
            extrudeVectorInputs.y.value = String(extrudeCustomVector.y);
            extrudeVectorInputs.z.value = String(extrudeCustomVector.z);
        }
        updateExtrusionPreview();
        context().setPrompt('EXTRUDE PREVIEW — Direction set to ' + name + '. Click a gizmo arrow to change direction, Enter to create the solid, or Esc to cancel.');
    }

    function pickExtrusionGizmo(event) {
        if (!extrusionPreviewActive || !extrusionGizmoGroup || event.button !== 0) return false;
        const r = renderer(), cam = camera();
        if (!r || !cam) return false;
        const rect = r.domElement.getBoundingClientRect();
        const pointer = new THREE.Vector2(((event.clientX-rect.left)/rect.width)*2-1, -((event.clientY-rect.top)/rect.height)*2+1);
        const ray = new THREE.Raycaster(); ray.setFromCamera(pointer, cam);
        const hit = ray.intersectObjects(extrusionGizmoGroup.children, true).find(item => {
            let node = item.object;
            while (node && !node.userData.safarExtrudeDirection) node = node.parent;
            return !!(node && node.userData.safarExtrudeDirection);
        });
        if (!hit) return false;
        let node = hit.object;
        while (node && !node.userData.safarExtrudeDirection) node = node.parent;
        if (node) chooseExtrusionGizmoDirection(node.userData.safarExtrudeDirection);
        event.preventDefault(); event.stopImmediatePropagation();
        return true;
    }

    function commitExtrusionPreview(height) {
        const finalHeight = Number(height || (extrudeHeightInput && extrudeHeightInput.value) || extrusionPreviewHeight || extrudeHeightMm);
        if (!Number.isFinite(finalHeight) || finalHeight <= 0) {
            context().setPrompt('EXTRUDE — Enter a positive extrusion height before confirming.');
            return false;
        }
        // Commit the real solid first. Keep the preview alive if solid
        // creation fails or throws, so the user can correct the problem
        // without losing the in-progress extrusion.
        const committed = extrudeSelected(finalHeight);
        if (!committed) {
            return false;
        }

        // Remove temporary preview/gizmo objects only after the real solid
        // has been created successfully. clearExtrusionPreview only removes
        // the preview objects; the committed solid remains in the scene.
        clearExtrusionPreview();
        context().setPendingCommand(null);
        return true;
    }

    function beginExtrude(ctx) {
        const selected = ctx.getSelectedObjects();
        if (!selected.length) {
            ctx.setPrompt('EXTRUDE — Select closed profiles, then run EXTRUDE.');
            return;
        }
        const sharedHeight = getSharedExtrudeHeight();
        const profiles = selected.filter(isClosedExtrusionProfile);
        if (!profiles.length) {
            ctx.setPrompt(extrudeTerminationMode === 'PATH'
                ? 'EXTRUDE PATH — Select one closed profile and one open polyline path.'
                : 'EXTRUDE — Select a closed profile first.');
            return;
        }
        if (extrudeTerminationMode === 'PATH') {
            const paths = selected.map(getOpenPolylinePath).filter(Boolean);
            if (profiles.length !== 1 || paths.length !== 1) {
                ctx.setPrompt('EXTRUDE PATH — Select exactly one closed profile and one open polyline path. The path start point is the profile centre.');
                return;
            }
        }
        // Phase 4 intentionally opens a preview instead of immediately
        // committing the default side-panel height.
        extrusionPreviewActive = true;
        extrusionPreviewHeight = sharedHeight || extrudeHeightMm || 3000;
        if (extrudeHeightInput) extrudeHeightInput.value = String(extrusionPreviewHeight);
        updateExtrusionPreview(extrusionPreviewHeight);
        ctx.setPrompt(extrudeTerminationMode === 'PATH'
            ? 'EXTRUDE PATH PREVIEW — Review the swept profile. Press Enter to create the solid, or Esc to cancel.'
            : 'EXTRUDE PREVIEW — Translucent solid shown. Enter a new height to update it, press Enter to create the solid, or Esc to cancel.');
        ctx.setPendingCommand({
            name: 'EXTRUDE',
            prompt: extrudeTerminationMode === 'PATH'
                ? 'EXTRUDE PATH — Path length controls the sweep. Press Enter to create the solid, or Esc to cancel.'
                : 'EXTRUDE — Enter a height to update preview, then press Enter again to create the solid. Esc cancels.',
            onText: (upper, raw) => {
                if (extrudeTerminationMode === 'PATH') {
                    ctx.setPrompt('EXTRUDE PATH — Sweep length is controlled by the selected open polyline. Press Enter to create the solid, or Esc to cancel.');
                    return true;
                }
                const height = Number(raw);
                if (!Number.isFinite(height) || height <= 0) {
                    ctx.setPrompt('EXTRUDE — Height must be a positive number in millimetres. Enter height:');
                    return true;
                }
                extrusionPreviewHeight = height;
                extrudeHeightMm = height;
                if (extrudeHeightInput) extrudeHeightInput.value = String(height);
                updateExtrusionPreview(height);
                ctx.setPrompt('EXTRUDE PREVIEW — Translucent solid updated. Press Enter again to create the solid, or Esc to cancel.');
                return true;
            },
            onEnter: () => {
                const finalHeight = Number(extrudeHeightInput && extrudeHeightInput.value) || extrusionPreviewHeight;
                commitExtrusionPreview(finalHeight);
                return true;
            }
        });
    }

    function setSelectedSolidHeight(height, anchorMode) {
        const ctx = context();

        const solids = ctx.getSelectedObjects().filter(object =>
            object &&
            object.userData &&
            String(object.userData.type || '').toLowerCase() === 'solid' &&
            object.geometry
        );

        if (!solids.length) {
            ctx.setPrompt('SOLIDHEIGHT — Select one or more extruded solids first.');
            return false;
        }

        if (!Number.isFinite(height) || height <= 0) {
            ctx.setPrompt('SOLIDHEIGHT — Height must be a positive number in millimetres.');
            return false;
        }

        const before = ctx.captureObjects(solids);
        let changed = 0;

        const planeNormals = {
            XY: new THREE.Vector3(0, 0, 1),
            XZ: new THREE.Vector3(0, -1, 0),
            YZ: new THREE.Vector3(1, 0, 0)
        };

        solids.forEach(solid => {
            const geometry = solid.geometry;
            const position = geometry && geometry.getAttribute('position');

            if (!position || !position.count) return;

            normalizeSolidExtrusionMetadata(solid);

            solid.updateMatrixWorld(true);

            // Original extrusion direction, transformed into world coordinates.
            const storedDirection = new THREE.Vector3(
                Number(solid.userData.extrusionDirection[0]),
                Number(solid.userData.extrusionDirection[1]),
                Number(solid.userData.extrusionDirection[2])
            );

            if (!Number.isFinite(storedDirection.lengthSq()) ||
                storedDirection.lengthSq() < 1e-12) {
                return;
            }

            storedDirection.normalize();

            const worldOrigin = solid.localToWorld(
                new THREE.Vector3(0, 0, 0)
            );

            const worldDirection = solid.localToWorld(
                storedDirection.clone()
            ).sub(worldOrigin).normalize();

            if (!Number.isFinite(worldDirection.lengthSq()) ||
                worldDirection.lengthSq() < 1e-12) {
                return;
            }

            // Transform the original work-plane normal correctly.
            const workPlane = String(solid.userData.workPlane || 'XY').toUpperCase();
            const localPlaneNormal = planeNormals[workPlane] || planeNormals.XY;

            const normalMatrix = new THREE.Matrix3()
                .getNormalMatrix(solid.matrixWorld);

            const worldPlaneNormal = localPlaneNormal.clone()
                .applyMatrix3(normalMatrix)
                .normalize();

            if (!Number.isFinite(worldPlaneNormal.lengthSq()) ||
                worldPlaneNormal.lengthSq() < 1e-12) {
                return;
            }

            // The dot product accounts for oblique extrusion directions.
            const directionDot = worldDirection.dot(worldPlaneNormal);

            if (!Number.isFinite(directionDot) ||
                Math.abs(directionDot) < 1e-8) {
                console.warn(
                    'SOLIDHEIGHT: Extrusion direction is nearly parallel to its profile plane.',
                    solid
                );
                return;
            }

            let minProjection = Infinity;
            let maxProjection = -Infinity;

            const worldVertices = [];
            const projections = [];

            for (let i = 0; i < position.count; i++) {
                const localPoint = new THREE.Vector3(
                    position.getX(i),
                    position.getY(i),
                    position.getZ(i)
                );

                const worldPoint = solid.localToWorld(localPoint);

                const projection = worldPoint.dot(worldPlaneNormal);

                worldVertices.push(worldPoint);
                projections.push(projection);

                minProjection = Math.min(minProjection, projection);
                maxProjection = Math.max(maxProjection, projection);
            }

            // Normal separation is the perpendicular component of extrusion.
            // Divide by |dot| to obtain the actual extrusion length.
            const normalSeparation = maxProjection - minProjection;
            const actualHeight = normalSeparation / Math.abs(directionDot);

            if (!Number.isFinite(actualHeight) || actualHeight <= 1e-9) {
                return;
            }

            const delta = height - actualHeight;

            if (Math.abs(delta) <= 1e-9) {
                solid.userData.height = height;
                solid.userData.extrusionHeight = height;
                return;
            }

            // Select the cap opposite the fixed reference level. Lock Bottom
            // moves the extrusion/top cap; Lock Top moves the profile/bottom cap.
            const topProjection = directionDot > 0
                ? maxProjection
                : minProjection;
            const bottomProjection = directionDot > 0
                ? minProjection
                : maxProjection;
            const lockTop = String(anchorMode || 'BOTTOM').toUpperCase() === 'TOP';
            const movingCapProjection = lockTop ? bottomProjection : topProjection;
            const movementSign = lockTop ? -1 : 1;

            const tolerance = Math.max(
                1e-7,
                normalSeparation * 1e-7
            );

            // Move only the vertices belonging to the extrusion cap.
            for (let i = 0; i < position.count; i++) {
                if (Math.abs(projections[i] - movingCapProjection) > tolerance) {
                    continue;
                }

                const movedWorldPoint = worldVertices[i].clone()
                    .addScaledVector(worldDirection, delta * movementSign);

                const movedLocalPoint = solid.worldToLocal(movedWorldPoint);

                position.setXYZ(
                    i,
                    movedLocalPoint.x,
                    movedLocalPoint.y,
                    movedLocalPoint.z
                );
            }

            position.needsUpdate = true;

            geometry.computeVertexNormals();
            geometry.computeBoundingBox();
            geometry.computeBoundingSphere();

            // Keep legacy and versioned metadata synchronized.
            solid.userData.height = height;
            solid.userData.extrusionHeight = height;
            solid.userData.extrusionMetadataVersion = 1;

            // Rebuild the existing solid outline helper.
            const oldEdges = solid.children.find(child =>
                child.userData && child.userData.isCadSolidEdges
            );

            if (oldEdges) {
                if (oldEdges.geometry) {
                    oldEdges.geometry.dispose();
                }

                oldEdges.geometry = new THREE.EdgesGeometry(geometry, 1.5);
                oldEdges.userData.sourceGeometryId = geometry.uuid;
                oldEdges.userData.sourcePositionVersion =
                    position.version || 0;
            }

            changed++;
        });

        if (!changed) {
            ctx.setPrompt('SOLIDHEIGHT — No editable extruded solids were found.');
            return false;
        }

        // Preserve existing Undo/Redo behaviour.
        ctx.recordModify(solids, before);

        applySolidDisplay();
        refreshDimensionPanel();

        if (global.SafarEdgeProjectFiles) {
            global.SafarEdgeProjectFiles.markDirty();
        }

        // Preserve measurement synchronization and audit.
        if (global.SafarEdgeMeasurements) {
            const syncResult =
                global.SafarEdgeMeasurements.syncFromMenu({ source: 'manual' });

            const audit =
                global.SafarEdgeMeasurements.auditCurrentDrawing &&
                global.SafarEdgeMeasurements.auditCurrentDrawing();

            if (audit && !audit.ok) {
                console.warn(
                    'SAFAR EDGE post-height measurement audit:',
                    audit
                );
            }

            if (syncResult && !syncResult.ok) {
                console.warn(
                    'SAFAR EDGE measurement sync after height change failed:',
                    syncResult.message
                );
            }
        }

        ctx.setPrompt(
            `SOLIDHEIGHT — Updated ${changed} solid(s) to ${height} mm.`
        );

        return true;
    }

    function beginSolidHeight(ctx) {
        const solids = ctx.getSelectedObjects().filter(object =>
            object && object.userData && object.userData.type === 'solid'
        );
        if (!solids.length) {
            ctx.setPrompt('SOLIDHEIGHT — Select one or more extruded solids first.');
            return;
        }
        const sharedHeight = getSharedExtrudeHeight();
        if (sharedHeight) {
            setSelectedSolidHeight(sharedHeight);
            return;
        }
        ctx.setPrompt('SOLIDHEIGHT — Enter the new height in millimetres:');
        ctx.setPendingCommand({
            name: 'SOLIDHEIGHT',
            prompt: 'SOLIDHEIGHT — Enter the new height in millimetres:',
            onText: (upper, raw) => {
                const height = Number(raw);
                if (!Number.isFinite(height) || height <= 0) {
                    ctx.setPrompt('SOLIDHEIGHT — Enter a positive height in millimetres:');
                    return true;
                }
                setSelectedSolidHeight(height);
                ctx.setPendingCommand(null);
                return true;
            },
            onEnter: () => {
                ctx.setPendingCommand(null);
                ctx.setPrompt('SOLIDHEIGHT cancelled.');
            }
        });
    }

    function getNavigationState() {
        // Also stamp the project-scoped preference during every project save.
        persistSolidFillPreference();
        return {
            solidDisplayStateVersion: SOLID_DISPLAY_STATE_VERSION,
            solidFillEnabled: solidFillEnabled,
            benchmarkRL: benchmarkRL,
            activeStandardView: activeStandardView,
            activeWorkPlane: activeWorkPlane,
            target: target.toArray(),
            saved2DView: saved2DView ? {
                position: saved2DView.position.toArray(),
                quaternion: saved2DView.quaternion.toArray(),
                up: saved2DView.up.toArray(),
                zoom: saved2DView.zoom,
                near: saved2DView.near,
                far: saved2DView.far,
                target: saved2DView.target.toArray()
            } : null
        };
    }

    function restoreNavigationState(state) {
        if (!state || typeof state !== 'object') state = {};
        // Prefer the synchronously persisted per-project value. It survives a
        // hard refresh even if the asynchronous recovery snapshot was interrupted.
        const storedFillPreference = readSolidFillPreference();
        if (storedFillPreference !== null) {
            solidFillEnabled = storedFillPreference;
        } else if (state.solidDisplayStateVersion >= SOLID_DISPLAY_STATE_VERSION &&
            typeof state.solidFillEnabled === 'boolean') {
            solidFillEnabled = state.solidFillEnabled;
        } else {
            solidFillEnabled = true;
        }
        persistSolidFillPreference();
        if (Number.isFinite(Number(state.benchmarkRL))) benchmarkRL = Number(state.benchmarkRL);
        if (Array.isArray(state.target) && state.target.length === 3) target.fromArray(state.target);
        const savedView = String(state.activeStandardView || '').toLowerCase();
        const validViews = ['top', 'bottom', 'front', 'back', 'left', 'right', 'iso', 'home', 'fit'];
        if (validViews.includes(savedView)) {
            activeStandardView = savedView;
            activeWorkPlane = workPlaneForStandardView(savedView) || String(state.activeWorkPlane || 'XY').toUpperCase();
        } else {
            // Older projects did not store an explicit navigation mode. Do not
            // infer one from camera orientation: orbiting must never reactivate
            // an orthographic button automatically. Start from the neutral
            // default mode; subsequent mode changes require an explicit button click.
            activeStandardView = 'top';
            activeWorkPlane = 'XY';
            orbitEnabled = false;
        }
        updateViewButtonStates();
        if (CAD.Dimension && typeof CAD.Dimension.setActiveWorkPlane === 'function') {
            CAD.Dimension.setActiveWorkPlane(activeWorkPlane);
        }
        const saved = state.saved2DView;
        if (saved && Array.isArray(saved.position) && Array.isArray(saved.quaternion) && Array.isArray(saved.up)) {
            saved2DView = {
                position: new THREE.Vector3().fromArray(saved.position),
                quaternion: new THREE.Quaternion().fromArray(saved.quaternion),
                up: new THREE.Vector3().fromArray(saved.up),
                zoom: Number(saved.zoom) || 1,
                near: Number(saved.near) || 1,
                far: Number(saved.far) || 2000,
                target: new THREE.Vector3().fromArray(Array.isArray(saved.target) ? saved.target : [0, 0, 0])
            };
        }
    }

    function restoreMode(savedMode) {
        // SAFAR EDGE uses one persistent 3D-capable camera for 2D, standard and
        // ISO views. Do not reset camera.up, call fitModel(), or change the camera
        // pose here: the project loader restores the exact saved camera after this
        // setup. The former delayed fitModel() was overwriting the user's saved
        // zoom, pan and ISO orientation after every project restore / hard refresh.
        mode = '3D';
        updateButton();
        setViewVisible(true);
        addLighting();
        createEnvironmentControls();
        createQuickLayerSelector();
        rebuildSolidEdgesAfterRestore();
        applySolidDisplay();

        const restoreToken = ++restoreFitToken;
        global.requestAnimationFrame(() => global.requestAnimationFrame(() => {
            if (restoreToken !== restoreFitToken) return;
            // Refresh visual helpers only; do not refit or reposition the camera.
            rebuildSolidEdgesAfterRestore();
            applySolidDisplay();
            refreshDimensionPanel();
        }));
    }


    // ------------------------------------------------------------
    // Construction material library (client-side procedural textures)
    // ------------------------------------------------------------
    const MATERIAL_PRESETS = {
        'Red brick': { color: '#a94d37', pattern: 'brick', roughness: 0.94 },
        'Concrete': { color: '#aeb2b2', pattern: 'concrete', roughness: 0.92 },
        'TMT / rebar': { color: '#68727b', pattern: 'steel', roughness: 0.48, metalness: 0.72 },
        'Cement plaster': { color: '#d8d4c9', pattern: 'plaster', roughness: 0.9 },
        'Roof sheet': { color: '#647d91', pattern: 'sheet', roughness: 0.55, metalness: 0.62 },
        'Soil': { color: '#79543a', pattern: 'soil', roughness: 1 },
        'Grass': { color: '#64834b', pattern: 'grass', roughness: 1 },
        'Structural steel': { color: '#788795', pattern: 'steel', roughness: 0.42, metalness: 0.78 },
        'Timber': { color: '#98683e', pattern: 'wood', roughness: 0.82 },
        'Glass': { color: '#8fc6d4', pattern: 'plain', roughness: 0.12, metalness: 0.08, transparent: true, opacity: 0.48 },
        'Ceramic tile': { color: '#c8c0b2', pattern: 'tile', roughness: 0.42 },
        'Waterproofing': { color: '#343b45', pattern: 'plain', roughness: 0.78 },
        'Insulation': { color: '#e3c66f', pattern: 'insulation', roughness: 0.95 },
        'Asphalt': { color: '#45494b', pattern: 'concrete', roughness: 0.98 },
        'Sand': { color: '#c8ad78', pattern: 'soil', roughness: 1 },
        'Paint finish': { color: '#e5e2d9', pattern: 'plain', roughness: 0.62 }
    };

    // One lightweight, deterministic texture set per preset. Textures are generated
    // locally in the browser and shared; do not dispose them when changing one object.
    const materialTextureCache = new Map();
    function makeMaterialTextureSet(preset) {
        const key = preset.pattern + ':' + preset.color;
        if (materialTextureCache.has(key)) return materialTextureCache.get(key);
        const size = 512;
        const canvas = global.document.createElement('canvas');
        canvas.width = canvas.height = size;
        const c = canvas.getContext('2d', { willReadFrequently: true });
        const base = preset.color || '#aaa';
        c.fillStyle = base;
        c.fillRect(0, 0, size, size);
        const pattern = preset.pattern;
        let seed = (pattern.length * 7919 + parseInt(base.slice(1), 16)) >>> 0;
        const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
        const rgba = (r,g,b,a) => `rgba(${r},${g},${b},${a})`;
        const line = (x1,y1,x2,y2,color,width=1) => { c.strokeStyle=color; c.lineWidth=width; c.beginPath(); c.moveTo(x1,y1); c.lineTo(x2,y2); c.stroke(); };

        if (pattern === 'brick') {
            const bh=64, bw=128;
            for(let row=0;row<8;row++){
                const y=row*bh, offset=(row%2)*bw/2;
                for(let col=-1;col<5;col++){
                    const x=col*bw+offset;
                    c.fillStyle=rgba(70,35,25,.34); c.fillRect(x+2,y+2,bw-3,bh-3);
                    c.fillStyle=rgba(255,190,150,.10); c.fillRect(x+4,y+4,bw-8,4);
                    c.fillStyle=rgba(40,25,20,.16); c.fillRect(x+4,y+bh-7,bw-8,3);
                    for(let n=0;n<22;n++){const px=x+6+rand()*(bw-12),py=y+8+rand()*(bh-16);c.fillStyle=rand()>.5?'rgba(255,220,190,.13)':'rgba(45,25,20,.12)';c.fillRect(px,py,2+rand()*7,1+rand()*3);}
                    c.strokeStyle='rgba(48,38,32,.55)';c.lineWidth=3;c.strokeRect(x+1,y+1,bw-2,bh-2);
                }
            }
        } else if (pattern === 'concrete' || pattern === 'plaster') {
            for(let i=0;i<(pattern==='concrete'?1800:1100);i++){
                const x=rand()*size,y=rand()*size,r=pattern==='concrete'?1+rand()*4:1+rand()*2;
                c.fillStyle=rand()>.5?rgba(35,42,45,pattern==='concrete'?.12:.07):rgba(255,255,255,.16);
                c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill();
            }
            if(pattern==='concrete') for(let i=0;i<95;i++){const x=rand()*size,y=rand()*size,r=2+rand()*8;c.fillStyle='rgba(75,80,78,.12)';c.beginPath();c.ellipse(x,y,r,r*.55,rand()*3,0,Math.PI*2);c.fill();}
            else { for(let i=0;i<90;i++){const x=rand()*size,y=rand()*size;line(x,y,x+(rand()-.5)*35,y+(rand()-.5)*35,'rgba(90,85,75,.07)',1);} }
        } else if (pattern === 'steel') {
            for(let x=-size;x<size*2;x+=28){
                line(x,0,x+size,size,'rgba(255,255,255,.22)',5);
                line(x+5,0,x+size+5,size,'rgba(15,22,28,.22)',3);
            }
            for(let i=0;i<250;i++){const x=rand()*size,y=rand()*size;c.fillStyle='rgba(255,255,255,.10)';c.fillRect(x,y,1+rand()*3,1);}
        } else if (pattern === 'sheet') {
            for(let x=0;x<size;x+=32){
                c.fillStyle='rgba(10,20,30,.20)';c.fillRect(x,0,5,size);
                c.fillStyle='rgba(255,255,255,.22)';c.fillRect(x+6,0,4,size);
                c.fillStyle='rgba(0,0,0,.08)';c.fillRect(x+15,0,3,size);
            }
            for(let y=0;y<size;y+=96) line(0,y,size,y,'rgba(255,255,255,.08)',1);
        } else if (pattern === 'wood') {
            for(let y=-20;y<size+30;y+=12+rand()*12){
                c.beginPath();c.moveTo(0,y);
                c.bezierCurveTo(size*.25,y-12+rand()*24,size*.65,y+12-rand()*24,size,y-8+rand()*16);
                c.strokeStyle=rand()>.5?'rgba(45,24,10,.22)':'rgba(255,220,170,.17)';c.lineWidth=1+rand()*3;c.stroke();
            }
            for(let i=0;i<9;i++){const x=rand()*size,y=rand()*size;c.strokeStyle='rgba(45,25,12,.25)';c.beginPath();c.ellipse(x,y,8+rand()*20,3+rand()*7,0,0,Math.PI*2);c.stroke();}
        } else if (pattern === 'soil' || pattern === 'grass' || pattern === 'sand') {
            for(let i=0;i<4200;i++){
                const x=rand()*size,y=rand()*size,r=pattern==='sand'?1+rand()*2:1+rand()*4;
                c.fillStyle=pattern==='grass'?(rand()>.5?'rgba(25,65,20,.55)':'rgba(175,190,90,.32)'):(rand()>.5?'rgba(35,24,14,.24)':'rgba(235,205,150,.25)');
                if(pattern==='grass'){c.save();c.translate(x,y);c.rotate((rand()-.5)*.7);c.fillRect(0,0,1+rand()*2,4+rand()*11);c.restore();}
                else {c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill();}
            }
        } else if (pattern === 'tile') {
            for(let y=0;y<size;y+=128)for(let x=0;x<size;x+=128){
                c.fillStyle='rgba(255,255,255,.12)';c.fillRect(x+4,y+4,120,120);
                c.strokeStyle='rgba(65,60,55,.55)';c.lineWidth=5;c.strokeRect(x+2,y+2,124,124);
                c.strokeStyle='rgba(255,255,255,.28)';c.lineWidth=2;c.strokeRect(x+8,y+8,112,112);
            }
        } else if (pattern === 'insulation') {
            for(let x=-size;x<size*2;x+=18)line(x,0,x+size,size,'rgba(255,255,255,.35)',5);
            for(let x=-size;x<size*2;x+=18)line(x+7,0,x+size+7,size,'rgba(120,90,35,.25)',2);
        } else {
            // Subtle fine-grain finish for paint and waterproofing.
            for(let i=0;i<1800;i++){const x=rand()*size,y=rand()*size;c.fillStyle=rand()>.5?'rgba(255,255,255,.07)':'rgba(0,0,0,.045)';c.fillRect(x,y,1+rand()*2,1+rand()*2);}
        }

        const colorTexture = new THREE.CanvasTexture(canvas);
        colorTexture.wrapS = colorTexture.wrapT = THREE.RepeatWrapping;
        colorTexture.colorSpace = THREE.SRGBColorSpace || colorTexture.colorSpace;
        colorTexture.anisotropy = 4;
        colorTexture.repeat.set(pattern==='brick'?2:3, pattern==='sheet'?2:3);
        colorTexture.needsUpdate = true;

        // Derive a grayscale bump map from the diffuse image. This gives concrete,
        // brick, soil and timber visible surface relief under directional lighting.
        const pixels = c.getImageData(0,0,size,size);
        const bumpCanvas = global.document.createElement('canvas');
        bumpCanvas.width = bumpCanvas.height = size;
        const bc = bumpCanvas.getContext('2d');
        const bumpPixels = bc.createImageData(size,size);
        for(let i=0;i<pixels.data.length;i+=4){
            const lum=Math.round(pixels.data[i]*.299+pixels.data[i+1]*.587+pixels.data[i+2]*.114);
            bumpPixels.data[i]=bumpPixels.data[i+1]=bumpPixels.data[i+2]=lum;
            bumpPixels.data[i+3]=255;
        }
        bc.putImageData(bumpPixels,0,0);
        const bumpTexture = new THREE.CanvasTexture(bumpCanvas);
        bumpTexture.wrapS = bumpTexture.wrapT = THREE.RepeatWrapping;
        bumpTexture.repeat.copy(colorTexture.repeat);
        bumpTexture.anisotropy = 4;
        bumpTexture.needsUpdate = true;
        // Generate tangent-space normal and roughness maps from the procedural
        // height/luminance field. These add real lighting response rather than
        // relying on colour alone. All maps are created on-device and cached.
        const normalCanvas = global.document.createElement('canvas');
        normalCanvas.width = normalCanvas.height = size;
        const nc = normalCanvas.getContext('2d');
        const normalPixels = nc.createImageData(size, size);
        const sample = (x, y) => {
            x = (x + size) % size; y = (y + size) % size;
            const i = (y * size + x) * 4;
            return (pixels.data[i] * 0.299 + pixels.data[i + 1] * 0.587 + pixels.data[i + 2] * 0.114) / 255;
        };
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
            const dx = (sample(x + 1, y) - sample(x - 1, y)) * 2.2;
            const dy = (sample(x, y + 1) - sample(x, y - 1)) * 2.2;
            const nx = -dx, ny = -dy, nz = 1;
            const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
            const i = (y * size + x) * 4;
            normalPixels.data[i] = Math.round((nx / len * 0.5 + 0.5) * 255);
            normalPixels.data[i + 1] = Math.round((ny / len * 0.5 + 0.5) * 255);
            normalPixels.data[i + 2] = Math.round((nz / len * 0.5 + 0.5) * 255);
            normalPixels.data[i + 3] = 255;
        }
        nc.putImageData(normalPixels, 0, 0);
        const normalMap = new THREE.CanvasTexture(normalCanvas);
        normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
        normalMap.repeat.copy(colorTexture.repeat);
        normalMap.anisotropy = 4;

        const roughCanvas = global.document.createElement('canvas');
        roughCanvas.width = roughCanvas.height = size;
        const rc = roughCanvas.getContext('2d');
        const roughPixels = rc.createImageData(size, size);
        for (let i = 0; i < pixels.data.length; i += 4) {
            const lum = Math.round(pixels.data[i] * .299 + pixels.data[i + 1] * .587 + pixels.data[i + 2] * .114);
            const v = Math.max(90, Math.min(245, 210 - Math.abs(lum - 128) * .45));
            roughPixels.data[i] = roughPixels.data[i + 1] = roughPixels.data[i + 2] = v;
            roughPixels.data[i + 3] = 255;
        }
        rc.putImageData(roughPixels, 0, 0);
        const roughnessMap = new THREE.CanvasTexture(roughCanvas);
        roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
        roughnessMap.repeat.copy(colorTexture.repeat);
        roughnessMap.anisotropy = 4;

        const result={map:colorTexture,bumpMap:bumpTexture,normalMap,roughnessMap};
        materialTextureCache.set(key,result);
        return result;
    }

    function applyPresetToObject(object, name) {
        const preset = MATERIAL_PRESETS[name];
        if (!object || !preset || !object.isMesh) return false;
        if (object.geometry && !object.geometry.boundingBox && object.geometry.computeBoundingBox) object.geometry.computeBoundingBox();
        const textures = makeMaterialTextureSet(preset);
        const layerName = String(object.userData && object.userData.layer || '').trim().toLowerCase();
        const memberType = String(object.userData && (object.userData.memberType || object.userData.structuralMemberType || '')).trim().toLowerCase();
        const isRccSlab = layerName.includes('slab') || memberType === 'slab';
        const isRccColumn = layerName.includes('column') || memberType === 'column';

        if (isRccSlab) {
            // Slabs participate in the normal depth buffer in FILL ON mode.
            // This lets a nearer slab correctly occlude a column behind it,
            // while a nearer column still remains visible at the junction.
            // FILL OFF outline clipping is handled separately by the derived
            // slab edge geometry and does not alter solid depth behaviour.
            object.material = new THREE.MeshBasicMaterial({
                color: preset.color,
                transparent: !!preset.transparent,
                opacity: preset.opacity || 1,
                side: THREE.DoubleSide,
                depthTest: true,
                depthWrite: false,
                colorWrite: false,
                toneMapped: false
            });
            object.renderOrder = 0;
            object.userData = object.userData || {};
            object.userData.safarEdgeDisplayPriority = 'slab';
        } else {
            // Keep normal depth testing for every non-slab member, including
            // RCC columns. This prevents columns from showing through slabs,
            // beams and walls when FILL is ON.
            object.material = new THREE.MeshStandardMaterial({
                color: preset.color, map: textures.map, bumpMap: textures.bumpMap,
                normalMap: textures.normalMap, roughnessMap: textures.roughnessMap,
                bumpScale: preset.bumpScale !== undefined ? preset.bumpScale : 0.075,
                normalScale: new THREE.Vector2(0.65, 0.65),
                roughness: preset.roughness, metalness: preset.metalness || 0,
                transparent: !!preset.transparent, opacity: preset.opacity || 1,
                side: THREE.DoubleSide,
                depthTest: true,
                depthWrite: true
            });
            object.renderOrder = 0;
            if (object.userData) delete object.userData.safarEdgeDisplayPriority;
        }
        object.material.visible = solidFillEnabled;
        object.userData = object.userData || {};
        object.userData.materialPreset = name;
        object.userData.originalColor = new THREE.Color(preset.color).getHex();
        return true;
    }

        function applySavedMaterialPresets() {
        context().getObjects().forEach(object => {
            const name = object && object.userData && object.userData.materialPreset;
            if (name && MATERIAL_PRESETS[name] && object.isMesh) applyPresetToObject(object, name);
        });
    }

    // Phase 2F — reliable 3D solid transforms.
    // Rotation and scale are applied about each solid's local geometric centre,
    // so the solid does not unexpectedly orbit around the world origin.
    function getSolidLocalCenter(object) {
        const bounds = localGeometryBounds(object);
        if (!bounds) return null;
        return bounds.getCenter(new THREE.Vector3());
    }

    function moveObjectByWorldOffset(object, offset) {
        const worldOffset = offset.clone();
        if (object.parent) {
            object.parent.updateMatrixWorld(true);
            const origin = object.position.clone();
            const worldOrigin = object.parent.localToWorld(origin.clone());
            const worldTarget = worldOrigin.add(worldOffset);
            object.position.copy(object.parent.worldToLocal(worldTarget));
        } else {
            object.position.add(worldOffset);
        }
        object.updateMatrix();
        object.updateMatrixWorld(true);
    }

    function rotateSolidAroundCenter(object, anglesDegrees) {
        const center = getSolidLocalCenter(object);
        if (!center) return false;

        const delta = new THREE.Quaternion().setFromEuler(new THREE.Euler(
            THREE.MathUtils.degToRad(anglesDegrees[0]),
            THREE.MathUtils.degToRad(anglesDegrees[1]),
            THREE.MathUtils.degToRad(anglesDegrees[2]),
            object.rotation.order || 'XYZ'
        ));

        // The centre's offset from the object's origin after scale and current
        // orientation. Compensate position after changing the orientation.
        const oldCenterOffset = center.clone().multiply(object.scale)
            .applyQuaternion(object.quaternion);
        const nextQuaternion = object.quaternion.clone().multiply(delta);
        const newCenterOffset = center.clone().multiply(object.scale)
            .applyQuaternion(nextQuaternion);

        object.position.add(oldCenterOffset.sub(newCenterOffset));
        object.quaternion.copy(nextQuaternion);
        object.updateMatrix();
        object.updateMatrixWorld(true);
        return true;
    }

    function scaleSolidAroundCenter(object, factor) {
        const center = getSolidLocalCenter(object);
        if (!center) return false;

        const oldCenterOffset = center.clone().multiply(object.scale)
            .applyQuaternion(object.quaternion);
        const nextScale = object.scale.clone().multiplyScalar(factor);
        const newCenterOffset = center.clone().multiply(nextScale)
            .applyQuaternion(object.quaternion);

        object.position.add(oldCenterOffset.sub(newCenterOffset));
        object.scale.copy(nextScale);
        object.updateMatrix();
        object.updateMatrixWorld(true);

        // Synchronize legacy/versioned height fields with actual transformed
        // extrusion length; geometry remains authoritative for later edits.
        const capInfo = getSolidExtrusionCapInfo(object);
        if (capInfo && Number.isFinite(capInfo.currentHeight)) {
            object.userData.height = capInfo.currentHeight;
            object.userData.extrusionHeight = capInfo.currentHeight;
        }
        return true;
    }

    function register3DEditCommands() {
        const register = (name, aliases, desc, prompt, parser, apply) => {
            if (CAD.getCommand(name)) return;
            CAD.registerCommand({
                name,
                aliases,
                desc,
                category: '3d',
                execute: ctx => {
                    const selected = Array.from(new Set(ctx.getSelectedObjects() || []))
                        .filter(object => object && object.userData &&
                            String(object.userData.type || '').toLowerCase() === 'solid');
                    if (!selected.length) {
                        ctx.setPrompt(`${name} — Select one or more 3D solids first.`);
                        return;
                    }

                    ctx.setPrompt(prompt);
                    ctx.setPendingCommand({
                        name,
                        prompt,
                        onText: (upper, raw) => {
                            const values = parser(raw);
                            if (!values) {
                                ctx.setPrompt(`${name} — Invalid input. ${prompt}`);
                                return true;
                            }

                            const before = ctx.captureObjects(selected);
                            let changed = 0;
                            selected.forEach(object => {
                                if (apply(object, values)) changed++;
                                if (object.updateMatrix) object.updateMatrix();
                                if (object.updateMatrixWorld) object.updateMatrixWorld(true);
                            });

                            if (!changed) {
                                ctx.setPrompt(`${name} — No selected solid could be transformed.`);
                                ctx.setPendingCommand(null);
                                return true;
                            }

                            // Keep the standard CAD history path and all existing
                            // project/measurement refresh hooks.
                            ctx.recordModify(selected, before);
                            applySolidDisplay();
                            refreshDimensionPanel();
                            if (global.SafarEdgeMeasurements) {
                                const result = global.SafarEdgeMeasurements.syncFromMenu({ source: 'manual' });
                                const audit = global.SafarEdgeMeasurements.auditCurrentDrawing &&
                                    global.SafarEdgeMeasurements.auditCurrentDrawing();
                                if (audit && !audit.ok) {
                                    console.warn(`SAFAR EDGE ${name} measurement audit:`, audit);
                                }
                                if (result && !result.ok) {
                                    console.warn(`SAFAR EDGE ${name} measurement sync failed:`, result.message);
                                }
                            }
                            if (global.SafarEdgeProjectFiles) {
                                global.SafarEdgeProjectFiles.markDirty();
                            }

                            ctx.setPendingCommand(null);
                            ctx.setPrompt(`${name} — Updated ${changed} of ${selected.length} selected solid(s).`);
                            return true;
                        },
                        onEnter: () => {
                            ctx.setPendingCommand(null);
                            ctx.setPrompt(`${name} cancelled.`);
                        }
                    });
                }
            });
        };

        register(
            '3DMOVE', ['3MV'],
            'Move selected 3D solids by world X,Y,Z offsets (mm).',
            '3DMOVE — Enter X,Y,Z offsets in mm (e.g. 100,0,50):',
            raw => {
                const values = raw.split(/[,\s]+/).filter(Boolean).map(Number);
                return values.length === 3 && values.every(Number.isFinite) ? values : null;
            },
            (object, values) => {
                moveObjectByWorldOffset(object, new THREE.Vector3(values[0], values[1], values[2]));
                return true;
            }
        );

        register(
            '3DROTATE', ['3RO'],
            'Rotate selected 3D solids about their geometric centres (degrees).',
            '3DROTATE — Enter X,Y,Z rotation angles in degrees (e.g. 0,0,90):',
            raw => {
                const values = raw.split(/[,\s]+/).filter(Boolean).map(Number);
                return values.length === 3 && values.every(Number.isFinite) ? values : null;
            },
            (object, values) => rotateSolidAroundCenter(object, values)
        );

        register(
            '3DSCALE', ['3SC'],
            'Scale selected 3D solids uniformly about their geometric centres.',
            '3DSCALE — Enter a positive scale factor (e.g. 1.25):',
            raw => {
                const factor = Number(raw);
                return Number.isFinite(factor) && factor > 0 ? [factor] : null;
            },
            (object, values) => scaleSolidAroundCenter(object, values[0])
        );
    }

    function registerCutoutCommand() {
        if (CAD.getCommand('CUTOUT')) return;

        let cutoutSession = null;

        function createSurfaceDrawingFrame(solid) {
            if (!solid || !global.CADPicking ||
                typeof global.CADPicking.getIntersections !== 'function') {
                return null;
            }

            solid.updateMatrixWorld(true);
            const hits = global.CADPicking.getIntersections([solid]);
            const hit = (hits || []).find(item =>
                item && item.point && item.face && item.object
            );
            if (!hit) return null;

            const normal = hit.face.normal.clone()
                .applyMatrix3(
                    new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld)
                )
                .normalize();
            if (!Number.isFinite(normal.x) || normal.lengthSq() < 1e-10) {
                return null;
            }

            const baseFrame = getDrawingFrame();
            let u = baseFrame.u.clone()
                .addScaledVector(normal, -baseFrame.u.dot(normal));

            if (u.lengthSq() < 1e-10) {
                u = baseFrame.v.clone()
                    .addScaledVector(normal, -baseFrame.v.dot(normal));
            }
            if (u.lengthSq() < 1e-10) {
                const fallback = Math.abs(normal.x) < 0.8
                    ? new THREE.Vector3(1, 0, 0)
                    : new THREE.Vector3(0, 0, 1);
                u = fallback.addScaledVector(normal, -fallback.dot(normal));
            }
            u.normalize();

            // Ensure u × v = normal, while retaining the base work-plane
            // orientation wherever possible.
            let v = new THREE.Vector3().crossVectors(normal, u).normalize();
            if (v.dot(baseFrame.v) < 0) {
                u.negate();
                v.negate();
            }

            const origin = hit.point.clone();
            const plane = new THREE.Plane()
                .setFromNormalAndCoplanarPoint(normal, origin);

            return {
                name: baseFrame.name,
                origin,
                u,
                v,
                normal,
                plane,
                hitObject: hit.object,
                faceIndex: hit.faceIndex,
                distance: hit.distance
            };
        }

        function finishProfile(profile) {
            if (!cutoutSession || !profile) return;

            // Disable interception before registering the completed profile.
            window.__SAFAR_CUTOUT_PROFILE_CAPTURE = null;

            const ctx = cutoutSession.ctx;

            // Prevent the captured profile from being added permanently.
            window.__SAFAR_CUTOUT_PROFILE_CAPTURE = null;

            cutoutSession.profile = profile;

            // Do not interpret its return value as a success flag.
            ctx.addEntity(profile, false);
            // The profile geometry is now committed in world coordinates.
            // Restore the ordinary work plane before the next CAD operation.
            cutoutDrawingFrame = null;

            // Verify registration using the authoritative entity collection.
            const registeredObjects = ctx.getObjects();
            const isRegistered = registeredObjects.some(
                object => object === profile || object.uuid === profile.uuid
            );

            console.log('CUTOUT ENTITY REGISTRATION:', {
                uuid: profile.uuid,
                isRegistered,
                entityCount: registeredObjects.length,
                captureHook: Boolean(window.__SAFAR_CUTOUT_PROFILE_CAPTURE)
            });

            if (!isRegistered) {
                console.error(
                    'CUTOUT profile was not found in the CAD entity collection.',
                    profile
                );

                ctx.setPrompt(
                    'CUTOUT — Profile registration failed. Check Console.'
                );

                return;
            }

            profile.visible = true;
            profile.renderOrder = 2000;

            profile.userData = Object.assign({}, profile.userData, {
                isTemporaryCutoutProfile: true,
                cutoutSessionProfile: true
            });

            console.log(
                'SAFAR EDGE CUTOUT profile registered:',
                profile.uuid,
                'Entities:',
                ctx.getObjects().length
            );

            profile.visible = true;
            profile.renderOrder = 2000;

            if (profile.material) {
                const materials = Array.isArray(profile.material)
                    ? profile.material
                    : [profile.material];

                materials.forEach(material => {
                    if (!material) return;

                    material.color.setHex(0xff00ff);
                    material.depthTest = false;
                    material.depthWrite = false;
                    material.toneMapped = false;
                    material.needsUpdate = true;
                });
            }

            profile.userData = Object.assign({}, profile.userData, {
                isTemporaryCutoutProfile: true
            });

            console.log(
                'SAFAR EDGE CUTOUT temporary profile displayed:',
                profile.uuid
            );

            const data = profile.userData || {};

            const profileType =
                data.arcData || String(data.curveType || '').toLowerCase() === 'arc'
                    ? 'arc'
                    : String(data.type || data.profileType || 'unknown').toLowerCase();

            cutoutSession.profileType = profileType;

            // Persist a feature definition on the target solid as well as the
            // registered sketch entity. This is the first persistence layer
            // for an editable, Revit-style CUTOUT feature.
            const session = cutoutSession;
            const target = session.target;
            const frame = session.surfaceFrame;
            const featureApi = global.SafarEdgeOCCTGeometry &&
                global.SafarEdgeOCCTGeometry.cutoutFeatures;
            if (!featureApi || typeof featureApi.create !== 'function') {
                ctx.setPrompt('CUTOUT — Common feature manager is unavailable. Profile retained; check Console.');
                console.error('SAFAR EDGE CUTOUT feature manager is unavailable.');
                return;
            }
            const featureDefinition = featureApi.create({
                profile,
                target,
                workPlane: frame
            });

            profile.userData = Object.assign({}, profile.userData, {
                isPersistentCutoutProfile: true,
                cutoutFeatureId: featureDefinition.id,
                cutoutFeature: featureDefinition
            });

            if (target) {
                target.userData = Object.assign({}, target.userData);
                const existingFeatures = Array.isArray(target.userData.cutoutFeatures)
                    ? target.userData.cutoutFeatures.filter(
                        item => item && item.id !== featureDefinition.id
                    )
                    : [];
                existingFeatures.push(featureDefinition);
                target.userData.cutoutFeatures = existingFeatures;
            }

            // addEntity() marked the drawing dirty before the feature metadata
            // was attached. Mark it dirty again so the feature definition is
            // included in the next project/recovery save.
            if (global.SafarEdgeProjectFiles &&
                typeof global.SafarEdgeProjectFiles.markDirty === 'function') {
                global.SafarEdgeProjectFiles.markDirty();
            }

            session.featureDefinition = featureDefinition;

            console.log('SAFAR EDGE CUTOUT feature definition stored:', {
                featureId: featureDefinition.id,
                targetSolidId: featureDefinition.targetSolidId,
                profileId: featureDefinition.profileId,
                profileType: featureDefinition.profileType,
                targetFeatureCount: target && target.userData.cutoutFeatures.length
            });

            console.log('SAFAR EDGE CUTOUT profile captured:', {
                type: profileType,
                uuid: profile.uuid,
                userData: data,
                position: profile.position?.toArray(),
                rotation: profile.rotation?.toArray(),
                geometryType: profile.geometry?.type
            });

            // CIRCLE, RECTANGLE, ARC and closed PLINE profiles continue to the depth stage.
            // ARC additionally asks for the width of the rounded slot.
            if (!['circle', 'rect', 'rectangle', 'arc', 'polyline', 'pline'].includes(profileType)) {
                ctx.setPendingCommand(null);
                cutoutDrawingFrame = null;
                cutoutSession = null;
                ctx.setPrompt(
                    'CUTOUT — Supported profiles are CIRCLE, RECTANGLE, ARC and closed PLINE. ' +
                    'Your sketch has been retained.'
                );
                return;
            }

            if (profileType === 'arc') {
                ctx.setPrompt('CUTOUT — ARC mode [SLOT/CHORD]:');
                ctx.setPendingCommand({
                    name: 'CUTOUT_ARC_MODE',
                    onText(upper, raw) {
                        const mode = String(raw || '').trim().toUpperCase();
                        if (mode !== 'SLOT' && mode !== 'S' && mode !== 'CHORD' && mode !== 'C') {
                            ctx.setPrompt('CUTOUT — Choose SLOT or CHORD:');
                            return true;
                        }
                        cutoutSession.arcCutoutMode = (mode === 'SLOT' || mode === 'S') ? 'SLOT' : 'CHORD';
                        const feature = cutoutSession.featureDefinition;
                        if (feature) {
                            const changes = { arcCutoutMode: cutoutSession.arcCutoutMode,
                                parameters: Object.assign({}, feature.parameters || {}, { arcCutoutMode: cutoutSession.arcCutoutMode }) };
                            const api = global.SafarEdgeOCCTGeometry && global.SafarEdgeOCCTGeometry.cutoutFeatures;
                            Object.assign(feature, api && api.update ? api.update(feature, changes) : Object.assign({}, feature, changes));
                            profile.userData = Object.assign({}, profile.userData, { arcCutoutMode: cutoutSession.arcCutoutMode, cutoutFeature: feature });
                            const list = target && target.userData && target.userData.cutoutFeatures;
                            const index = Array.isArray(list) ? list.findIndex(item => item && item.id === feature.id) : -1;
                            if (index >= 0) list[index] = feature;
                        }
                        if (cutoutSession.arcCutoutMode === 'CHORD') {
                            promptForCutoutDepth(ctx);
                            return true;
                        }
                        promptForArcSlotWidth(ctx);
                        return true;
                    },
                    onEnter() {
                        ctx.setPendingCommand(null); cutoutDrawingFrame = null; cutoutSession = null;
                        ctx.setPrompt('CUTOUT cancelled. The persistent ARC sketch has been retained.');
                    }
                });
                return;
            }

            promptForCutoutDepth(ctx);
        }

        function promptForArcSlotWidth(ctx) {
            ctx.setPrompt('CUTOUT — Specify ARC slot width:');
            ctx.setPendingCommand({
                name: 'CUTOUT_SLOT_WIDTH',
                onText(upper, raw) {
                    const width = Number(String(raw || '').trim());
                    if (!Number.isFinite(width) || width <= 0) {
                        ctx.setPrompt('CUTOUT — Enter a positive ARC slot width:'); return true;
                    }
                    const arcData = cutoutSession.profile.userData && cutoutSession.profile.userData.arcData;
                    const radius = Number(arcData && arcData.radius);
                    if (Number.isFinite(radius) && width >= radius * 2) {
                        ctx.setPrompt('CUTOUT — Slot width must be smaller than twice the ARC radius. Enter width again:'); return true;
                    }
                    cutoutSession.slotWidth = width;
                    const feature = cutoutSession.featureDefinition;
                    if (feature) {
                        const changes = { slotWidth: width, profileData: Object.assign({}, feature.profileData, { slotWidth: width }) };
                        const api = global.SafarEdgeOCCTGeometry && global.SafarEdgeOCCTGeometry.cutoutFeatures;
                        Object.assign(feature, api && api.update ? api.update(feature, changes) : Object.assign({}, feature, changes));
                        cutoutSession.profile.userData = Object.assign({}, cutoutSession.profile.userData, { cutoutSlotWidth: width, cutoutFeature: feature });
                        const list = cutoutSession.target && cutoutSession.target.userData && cutoutSession.target.userData.cutoutFeatures;
                        const index = Array.isArray(list) ? list.findIndex(item => item && item.id === feature.id) : -1;
                        if (index >= 0) list[index] = feature;
                        if (global.SafarEdgeProjectFiles && global.SafarEdgeProjectFiles.markDirty) global.SafarEdgeProjectFiles.markDirty();
                    }
                    promptForCutoutDepth(ctx); return true;
                },
                onEnter() { ctx.setPendingCommand(null); cutoutDrawingFrame = null; cutoutSession = null; ctx.setPrompt('CUTOUT cancelled. The persistent ARC sketch has been retained.'); }
            });
        }

        function promptForCutoutDepth(ctx) {
            ctx.setPrompt(
                'CUTOUT — Enter depth, THROUGH (selected solid), or ALL (all intersected solids):'
            );

            ctx.setPendingCommand({
                name: 'CUTOUT_DEPTH',

                onText(upper, raw) {
                    const value = String(raw || '').trim().toUpperCase();
                    let options;

                    if (value === 'ALL' || value === 'A') {
                        options = { mode: 'ALL' };
                    } else if (value === 'THROUGH' || value === 'THROUGH ALL' || value === 'T') {
                        options = { mode: 'THROUGH_ALL' };
                    } else {
                        const depth = Number(value);
                        if (!Number.isFinite(depth) || depth <= 0) {
                            ctx.setPrompt(
                                'CUTOUT — Enter a positive depth, THROUGH/T, or ALL/A.'
                            );
                            return true;
                        }
                        options = { mode: 'DEPTH', depth: depth };
                    }

                    if (cutoutSession && cutoutSession.slotWidth) options.slotWidth = cutoutSession.slotWidth;
                    if (cutoutSession && cutoutSession.arcCutoutMode) options.arcCutoutMode = cutoutSession.arcCutoutMode;

                    ctx.setPendingCommand(null);
                    executeCutoutBoolean(options);
                    return true;
                },

                onEnter() {
                    ctx.setPendingCommand(null);
                    cutoutDrawingFrame = null;
                    cutoutSession = null;
                    ctx.setPrompt(
                        'CUTOUT cancelled. The persistent profile sketch has been retained.'
                    );
                }
            });
        }

        async function executeCutoutBoolean(options) {
            const session = cutoutSession;
            if (!session || !session.target || !session.profile) {
                ctxFallbackPrompt('CUTOUT — Session data is missing. The profile was retained.');
                return;
            }

            const ctx = session.ctx;
            const target = session.target;
            const profile = session.profile;
            const frame = session.surfaceFrame;

            // ALL is a multi-solid operation. Reuse the OCCT profile adapters
            // so CIRCLE, RECTANGLE, ARC and closed PLINE share one projection
            // direction and one depth across every candidate solid.
            if (String(options && options.mode || '').toUpperCase() === 'ALL') {
                const geometryApi = global.SafarEdgeOCCTGeometry;
                const featureApi = geometryApi && geometryApi.cutoutFeatures;
                // ARC sketches may also carry a generic drawing type (for example
                // 'polyline') for their display geometry. The analytic arcData is
                // authoritative for CUTOUT and must win over that display type.
                const profileType = String(profile.userData &&
                    (profile.userData.arcData || String(profile.userData.curveType || '').toLowerCase() === 'arc'
                        ? 'ARC'
                        : (profile.userData.type || profile.userData.profileType || '')) || '').toUpperCase();
                const supportedAllProfiles = ['CIRCLE', 'RECT', 'RECTANGLE', 'ARC', 'POLYLINE', 'PLINE'];
                if (supportedAllProfiles.indexOf(profileType) < 0) {
                    ctx.setPrompt('CUTOUT ALL — Unsupported profile type: ' + (profileType || 'unknown') + '. Use CIRCLE, RECTANGLE, ARC or closed PLINE.');
                    return;
                }
                if (!featureApi || typeof featureApi.create !== 'function' ||
                    typeof featureApi.apply !== 'function' ||
                    typeof geometryApi.validateSolid !== 'function') {
                    ctx.setPrompt('CUTOUT ALL — Required OCCT feature APIs are unavailable.');
                    return;
                }
                const candidates = (ctx.getObjects ? ctx.getObjects() : [])
                    .filter(object => object && object !== profile && object.isMesh &&
                        object.geometry && object.userData && object.userData.is3D === true &&
                        (object === target || object.userData.type === 'solid'));
                const normal = frame && frame.normal ? frame.normal.clone().normalize() : null;
                if (!normal) { ctx.setPrompt('CUTOUT ALL — Selected face direction is unavailable.'); return; }
                const direction = normal.clone().negate();
                const origin = frame.origin && frame.origin.isVector3
                    ? frame.origin.clone()
                    : (profile.userData.points || []).reduce((sum, point) =>
                        sum.add(new global.THREE.Vector3(point.x, point.y, point.z)), new global.THREE.Vector3())
                        .multiplyScalar(1 / Math.max(1, (profile.userData.points || []).length));
                let maxDistance = 0;
                const candidateBounds = [];
                candidates.forEach(object => {
                    object.updateMatrixWorld(true);
                    const box = new global.THREE.Box3().setFromObject(object);
                    if (box.isEmpty()) return;
                    const corners = [];
                    for (let x = 0; x < 2; x++) for (let y = 0; y < 2; y++) for (let z = 0; z < 2; z++) {
                        corners.push(new global.THREE.Vector3(
                            x ? box.max.x : box.min.x, y ? box.max.y : box.min.y, z ? box.max.z : box.min.z));
                    }
                    const projections = corners.map(point => point.sub(origin).dot(direction));
                    const min = Math.min.apply(null, projections);
                    const max = Math.max.apply(null, projections);
                    if (max > 0) maxDistance = Math.max(maxDistance, max);
                    candidateBounds.push({ object, min, max });
                });
                const epsilon = Math.max(0.05, Math.min(1, maxDistance * 1e-5));
                const sharedDepth = maxDistance + epsilon * 4;
                if (!Number.isFinite(sharedDepth) || sharedDepth <= epsilon) {
                    ctx.setPrompt('CUTOUT ALL — No solids were found along the cutting direction.');
                    return;
                }
                ctx.setPrompt('CUTOUT ALL — Testing ' + candidateBounds.length + ' candidate solids…');
                const prepared = [];
                try {
                    for (const entry of candidateBounds) {
                        if (entry.max <= epsilon || entry.min >= sharedDepth) continue;
                        const candidate = entry.object;
                        const definition = featureApi.create({ target: candidate, profile: profile, workPlane: frame });
                        const result = await featureApi.apply(candidate, profile, definition, {
                            mode: 'DEPTH', depth: sharedDepth,
                            faceNormal: { x: normal.x, y: normal.y, z: normal.z },
                            slotWidth: options.slotWidth || (cutoutSession && cutoutSession.slotWidth),
                            arcCutoutMode: options.arcCutoutMode || (cutoutSession && cutoutSession.arcCutoutMode) || 'SLOT',
                            allSolids: true
                        });
                        if (!result || result.ok !== true || !result.mesh) {
                            throw new Error('OCCT failed while testing solid ' + (candidate.name || candidate.uuid));
                        }
                        const before = await geometryApi.validateSolid(candidate);
                        const after = await geometryApi.validateSolid(result.mesh);
                        const volumeTolerance = Math.max(1e-7, Math.abs(before.volume || 0) * 1e-8);
                        if (!before.valid || !after.valid) {
                            if (result.mesh.geometry && result.mesh.geometry.dispose) result.mesh.geometry.dispose();
                            throw new Error('CUTOUT ALL produced invalid geometry for ' + (candidate.name || candidate.uuid));
                        }
                        if (Number.isFinite(before.volume) && Number.isFinite(after.volume) &&
                            before.volume - after.volume > volumeTolerance) {
                            const replacement = result.mesh;
                            replacement.position.set(0, 0, 0);
                            replacement.rotation.set(0, 0, 0);
                            replacement.scale.set(1, 1, 1);
                            replacement.updateMatrixWorld(true);
                            replacement.uuid = candidate.uuid;
                            replacement.name = candidate.name || 'CUTOUT Solid';
                            replacement.userData = Object.assign({}, candidate.userData, replacement.userData || {}, {
                                type: 'solid', is3D: true, closed: true,
                                geometryEngine: 'occt-wasm', booleanOperation: 'cutout-all',
                                occtOriginalVolume: Number(candidate.userData.occtOriginalVolume) || Number(before.volume) || 0,
                                occtVolume: Number(after.volume) || Number(result.volume) || 0,
                                cutoutFeatures: Array.isArray(candidate.userData.cutoutFeatures)
                                    ? candidate.userData.cutoutFeatures.slice() : []
                            });
                            const featureId = profile.userData.cutoutFeatureId || profile.uuid;
                            const featureRecord = Object.assign({}, definition, {
                                status: 'APPLIED', depthMode: 'ALL', depth: sharedDepth,
                                resultVolume: after.volume, appliedAt: new Date().toISOString()
                            });
                            replacement.userData.cutoutFeatures.push(featureRecord);
                            prepared.push({ before: candidate, after: replacement, result });
                        } else if (result.mesh.geometry && result.mesh.geometry.dispose) {
                            result.mesh.geometry.dispose();
                        }
                    }
                    if (!prepared.length) throw new Error('The ' + profileType + ' cutter did not intersect any candidate solid. Check its position, size and projection direction.');
                    if (typeof ctx.recordReplace !== 'function') throw new Error('CAD history does not expose recordReplace().');
                    const beforeObjects = prepared.map(item => item.before).concat([profile]);
                    const afterObjects = prepared.map(item => item.after);
                    beforeObjects.forEach(object => ctx.removeEntity(object));
                    afterObjects.forEach(object => ctx.addEntity(object, false));
                    ctx.recordReplace(beforeObjects, afterObjects);
                    if (typeof ctx.setSelection === 'function') ctx.setSelection(afterObjects);
                    if (global.SafarEdgeProjectFiles && global.SafarEdgeProjectFiles.markDirty) global.SafarEdgeProjectFiles.markDirty();
                    console.log('SAFAR EDGE CUTOUT ALL APPLIED:', {
                        profileId: profile.uuid, profileType: profileType,
                        candidateCount: candidateBounds.length, affectedCount: prepared.length,
                        sharedDepth, affectedIds: prepared.map(item => item.before.uuid),
                        nativeProfileType: profileType,
                        booleanAdapterProfileTypes: prepared.map(item => item.result && item.result.profileType)
                    });
                    cutoutDrawingFrame = null;
                    cutoutSession = null;
                    ctx.setPrompt('CUTOUT ALL complete (' + profileType + ') — ' + prepared.length + ' intersected solid(s) cut.');
                } catch (allError) {
                    prepared.forEach(item => {
                        if (item.after && item.after.geometry && item.after.geometry.dispose) item.after.geometry.dispose();
                    });
                    throw allError;
                }
                return;
            }

            if (!global.SafarEdgeOCCTGeometry ||
                typeof global.SafarEdgeOCCTGeometry.cutoutFromProfile !== 'function') {
                ctx.setPrompt(
                    'CUTOUT — OCCT profile Boolean engine is unavailable. Check Console.'
                );
                return;
            }

            ctx.setPrompt('CUTOUT — Building exact OCCT cutter and calculating Boolean…');

            try {
                // Preserve the pre-first-CUTOUT source mesh once. The snapshot is
                // world-space because OCCT result meshes are stored at identity.
                // Every later CUTOUT keeps this same baseline for ordered rebuilds.
                const originalUserData = JSON.parse(
                    JSON.stringify(target.userData || {})
                );
                let cutoutSourceSnapshot = originalUserData.cutoutSourceSnapshot || null;
                if (!cutoutSourceSnapshot) {
                    target.updateMatrixWorld(true);
                    const sourceGeometry = target.geometry;
                    const sourcePosition = sourceGeometry && sourceGeometry.getAttribute
                        ? sourceGeometry.getAttribute('position')
                        : null;
                    if (!sourcePosition || sourcePosition.count < 4) {
                        throw new Error(
                            'CUTOUT cannot preserve its source solid: the target has no usable position geometry.'
                        );
                    }
                    const sourceIndex = sourceGeometry.index;
                    const sourceTriangleCount = sourceIndex
                        ? Math.floor(sourceIndex.count / 3)
                        : Math.floor(sourcePosition.count / 3);
                    if (!sourceTriangleCount || sourceTriangleCount > 20000) {
                        throw new Error(
                            'CUTOUT source preservation requires 1–20,000 triangles; this solid has ' +
                            sourceTriangleCount + '.'
                        );
                    }
                    const worldVertex = new global.THREE.Vector3();
                    const sourcePositions = [];
                    for (let i = 0; i < sourcePosition.count; i++) {
                        worldVertex.fromBufferAttribute(sourcePosition, i)
                            .applyMatrix4(target.matrixWorld);
                        sourcePositions.push(worldVertex.x, worldVertex.y, worldVertex.z);
                    }
                    const sourceUserData = Object.assign({}, originalUserData);
                    delete sourceUserData.cutoutFeatures;
                    delete sourceUserData.cutoutSourceSnapshot;
                    delete sourceUserData.booleanOperation;
                    delete sourceUserData.occtVolume;
                    delete sourceUserData.occtSolidCount;
                    cutoutSourceSnapshot = {
                        schemaVersion: 1,
                        coordinateSpace: 'WORLD',
                        position: sourcePositions,
                        index: sourceIndex ? Array.from(sourceIndex.array) : null,
                        vertexCount: sourcePosition.count,
                        triangleCount: sourceTriangleCount,
                        sourceVolume: calculateClosedMeshVolume(
                            sourcePositions,
                            sourceIndex ? Array.from(sourceIndex.array) : null
                        ),
                        sourceSolidId: target.uuid,
                        sourceName: target.name || 'CUTOUT Source Solid',
                        sourceUserData: sourceUserData,
                        createdAt: new Date().toISOString()
                    };
                    originalUserData.cutoutSourceSnapshot = cutoutSourceSnapshot;
                }

                const featureApi = global.SafarEdgeOCCTGeometry.cutoutFeatures;
                if (!featureApi || typeof featureApi.apply !== 'function') {
                    throw new Error('Common CUTOUT feature manager is unavailable.');
                }
                const result = await featureApi.apply(
                    target,
                    profile,
                    session.featureDefinition,
                    Object.assign({}, options, {
                        faceNormal: frame && frame.normal
                            ? { x: frame.normal.x, y: frame.normal.y, z: frame.normal.z }
                            : undefined
                    })
                );

                if (!result || result.ok !== true || !result.mesh) {
                    throw new Error('OCCT did not return a valid CUTOUT result mesh.');
                }

                const replacement = result.mesh;

                // The OCCT tessellation is already expressed in world coordinates.
                // Keep the replacement at identity transform to avoid applying the
                // source solid's transform a second time.
                replacement.position.set(0, 0, 0);
                replacement.rotation.set(0, 0, 0);
                replacement.scale.set(1, 1, 1);
                replacement.updateMatrix();
                replacement.updateMatrixWorld(true);

                replacement.uuid = target.uuid;
                replacement.name = target.name || 'CUTOUT Solid';
                replacement.userData = Object.assign(
                    {},
                    originalUserData,
                    replacement.userData || {},
                    {
                        type: 'solid',
                        closed: true,
                        is3D: true,
                        geometryEngine: 'occt-wasm',
                        booleanOperation: 'cutout',
                        occtVolume: result.volume,
                        occtOriginalVolume: Number(cutoutSourceSnapshot && cutoutSourceSnapshot.sourceVolume) || 0,
                        occtSolidCount: result.solidCount,
                        cutoutFeatures: Array.isArray(originalUserData.cutoutFeatures)
                            ? originalUserData.cutoutFeatures
                            : []
                    }
                );

                const featureId = profile.userData.cutoutFeatureId;
                const features = replacement.userData.cutoutFeatures || [];
                const featureIndex = features.findIndex(item => item && item.id === featureId);
                if (featureIndex >= 0) {
                    const featureApi = global.SafarEdgeOCCTGeometry &&
                        global.SafarEdgeOCCTGeometry.cutoutFeatures;
                    const appliedChanges = {
                        status: 'APPLIED',
                        sourceSnapshotVersion: 1,
                        sourceSnapshotRef: 'cutoutSourceSnapshot',
                        depthMode: result.mode,
                        depth: result.depth,
                        resultVolume: result.volume,
                        solidCount: result.solidCount,
                        result: {
                            volume: result.volume,
                            solidCount: result.solidCount,
                            profileType: result.profileType,
                            exactAnalyticProfile: result.exactAnalyticProfile === true
                        },
                        appliedAt: new Date().toISOString(),
                        lastError: null
                    };
                    features[featureIndex] = featureApi && typeof featureApi.update === 'function'
                        ? featureApi.update(features[featureIndex], appliedChanges)
                        : Object.assign({}, features[featureIndex], appliedChanges);
                }
                replacement.userData.cutoutFeatures = features;

                // Replace the source solid and consume the temporary profile in
                // one history operation. Undo restores both original objects;
                // Redo removes both and restores the cut solid. The editable
                // feature definition remains on replacement.userData.cutoutFeatures.
                if (typeof ctx.recordReplace !== 'function') {
                    throw new Error(
                        'CAD history does not expose recordReplace(); refusing to remove the source solid or profile without Undo/Redo tracking.'
                    );
                }

                ctx.removeEntity(target);
                ctx.removeEntity(profile);
                ctx.addEntity(replacement, false);
                ctx.recordReplace([target, profile], [replacement]);

                if (typeof ctx.setSelection === 'function') {
                    ctx.setSelection([replacement]);
                }

                if (global.SafarEdgeProjectFiles &&
                    typeof global.SafarEdgeProjectFiles.markDirty === 'function') {
                    global.SafarEdgeProjectFiles.markDirty();
                }

                console.log('SAFAR EDGE CUTOUT BOOLEAN APPLIED:', {
                    targetId: target.uuid,
                    profileId: profile.uuid,
                    profileRemoved: !ctx.getObjects().some(object =>
                        object === profile || object.uuid === profile.uuid
                    ),
                    featureId: featureId,
                    profileType: result.profileType,
                    mode: result.mode,
                    depth: result.depth,
                    resultVolume: result.volume,
                    solidCount: result.solidCount,
                    exactAnalyticProfile: result.exactAnalyticProfile,
                    replacement
                });

                cutoutDrawingFrame = null;
                cutoutSession = null;
                ctx.setPrompt(
                    'CUTOUT complete — OCCT Boolean applied. ' +
                    'The temporary profile was removed; its feature definition is retained.'
                );
            } catch (error) {
                const feature = session.featureDefinition;
                if (feature) {
                    feature.status = 'PROFILE_DEFINED';
                    feature.lastError = String(error && error.message || error);
                    const targetFeatures = target.userData &&
                        Array.isArray(target.userData.cutoutFeatures)
                        ? target.userData.cutoutFeatures
                        : [];
                    const index = targetFeatures.findIndex(item => item && item.id === feature.id);
                    if (index >= 0) targetFeatures[index] = feature;
                }

                if (global.SafarEdgeProjectFiles &&
                    typeof global.SafarEdgeProjectFiles.markDirty === 'function') {
                    global.SafarEdgeProjectFiles.markDirty();
                }

                console.error('SAFAR EDGE CUTOUT Boolean failed:', error);
                ctx.setPrompt(
                    'CUTOUT failed — ' + (error && error.message ? error.message : String(error)) +
                    '. The original solid and persistent profile are retained.'
                );
            }
        }

        function ctxFallbackPrompt(message) {
            const activeContext = cutoutSession && cutoutSession.ctx;
            if (activeContext) activeContext.setPrompt(message);
            else console.error(message);
        }

        CAD.registerCommand({
            name: 'CUTOUT',
            aliases: ['COU'],
            desc: 'Create a cutout using a native drawing profile.',
            category: '3d',

            execute(ctx) {
                const selected = Array.from(
                    new Set(ctx.getSelectedObjects() || [])
                ).filter(object =>
                    object &&
                    object.geometry &&
                    object.userData &&
                    String(object.userData.type || '').toLowerCase() === 'solid'
                );

                if (selected.length !== 1) {
                    ctx.setPrompt(
                        'CUTOUT — Select exactly one 3D solid, then run CUTOUT.'
                    );
                    return;
                }

                // Start from the ordinary work plane so a previous interrupted
                // CUTOUT session cannot become the basis for this new frame.
                cutoutDrawingFrame = null;

                // Anchor the native drawing commands to the actual face under
                // the pointer at CUTOUT start. CADPicking uses the live viewport
                // pointer, so keep the target restricted to the selected solid.
                const surfaceFrame = createSurfaceDrawingFrame(selected[0]);
                if (!surfaceFrame) {
                    cutoutDrawingFrame = null;
                    ctx.setPrompt(
                        'CUTOUT — Move the pointer over the selected solid face and run CUTOUT again.'
                    );
                    return;
                }
                cutoutDrawingFrame = surfaceFrame;

                console.log('SAFAR EDGE CUTOUT surface frame:', {
                    origin: surfaceFrame.origin.toArray(),
                    u: surfaceFrame.u.toArray(),
                    v: surfaceFrame.v.toArray(),
                    normal: surfaceFrame.normal.toArray(),
                    faceIndex: surfaceFrame.faceIndex,
                    hitDistance: surfaceFrame.distance
                });

                cutoutSession = {
                    ctx: ctx,
                    target: selected[0],
                    profile: null,
                    profileType: null,
                    slotWidth: null,
                    surfaceFrame: surfaceFrame
                };

                ctx.setPrompt(
                    'CUTOUT — Enter profile command [CIRCLE/RECTANGLE/ARC/PLINE]:'
                );

                ctx.setPendingCommand({
                    name: 'CUTOUT_PROFILE_COMMAND',

                    onText(upper, raw) {
                        const commandName = String(raw || '')
                            .trim()
                            .toUpperCase();

                        const allowed = [
                            'CIRCLE',
                            'RECTANG',
                            'RECTANGLE',
                            'ARC',
                            'PLINE',
                            'POLYLINE'
                        ];

                        const command = CAD.getCommand(commandName);

                        if (!command || !allowed.includes(command.name)) {
                            const matches = CAD.getCommands()
                                .filter(item =>
                                    allowed.includes(item.name) &&
                                    item.name.startsWith(commandName)
                                )
                                .map(item => item.name);

                            ctx.setPrompt(
                                'CUTOUT — Choose CIRCLE, RECTANGLE, ARC or PLINE.' +
                                (matches.length
                                    ? ' Suggestions: ' + matches.join(', ')
                                    : '')
                            );

                            return true;
                        }

                        ctx.setPendingCommand(null);

                        window.__SAFAR_CUTOUT_PROFILE_CAPTURE = {
                            onProfile: finishProfile
                        };

                        ctx.setPrompt(
                            'CUTOUT — Draw the profile using the normal drawing prompts.'
                        );

                        try {
                            CAD.executeCommand(command.name, ctx);
                        } catch (error) {
                            window.__SAFAR_CUTOUT_PROFILE_CAPTURE = null;
                            cutoutDrawingFrame = null;
                            cutoutSession = null;

                            console.error(
                                'SAFAR EDGE CUTOUT profile command failed:',
                                error
                            );

                            ctx.setPrompt(
                                'CUTOUT — Could not start drawing command: ' +
                                error.message
                            );
                        }

                        return true;
                    },

                    onEnter() {
                        window.__SAFAR_CUTOUT_PROFILE_CAPTURE = null;
                        cutoutDrawingFrame = null;
                        cutoutSession = null;
                        ctx.setPendingCommand(null);
                        ctx.setPrompt('CUTOUT cancelled.');
                    }
                });
            }
        });
    }

    function initialize() {
        bindNavigation();
        if (!global.document.documentElement.dataset.safarExtrudePreviewEscapeBound) {
            global.document.documentElement.dataset.safarExtrudePreviewEscapeBound = '1';
            global.document.addEventListener('keydown', event => {
                if (event.key !== 'Escape' || !extrusionPreviewActive) return;
                clearExtrusionPreview();
                context().setPendingCommand(null);
                context().setPrompt('EXTRUDE cancelled.');
            }, true);
        }
        createFillButton();
        createEnvironmentControls();
        createQuickLayerSelector();
        if (!environmentReady) { environmentReady = true; loadEnvironment('Studio softbox'); }
        setViewVisible(true);
        register3DEditCommands();
        registerCutoutCommand();
        applySavedMaterialPresets();
        rebuildSolidEdgesAfterRestore();
        applySolidDisplay();
        updateButton();
        if (CAD.Dimension && typeof CAD.Dimension.setActiveWorkPlane === 'function') {
            CAD.Dimension.setActiveWorkPlane(activeWorkPlane);
        }
    }

    if (typeof CAD.registerCommand === 'function' && !CAD.getCommand('EXTRUDE')) {
        CAD.registerCommand({ name: 'EXTRUDE', aliases: ['EXTD'], desc: 'Create a 3D solid by extruding selected closed profiles', category: '3d', execute: beginExtrude });
    }
    if (typeof CAD.registerCommand === 'function' && !CAD.getCommand('SOLIDHEIGHT')) {
        CAD.registerCommand({ name: 'SOLIDHEIGHT', aliases: ['SHEIGHT'], desc: 'Edit the height of selected extruded solids', category: '3d', execute: beginSolidHeight });
    }

    global.SafarEdge3D = {
        toggleMode,
        getMode: () => mode,
        restoreMode,
        getNavigationState,
        restoreNavigationState,
        syncStandardViewFromCamera,
        initialize,
        fitModel,
        setStandardView,
        getDrawingFrame,
        setDrawingSurfaceFrame: data => {
            if (!data || !data.origin || !data.normal) return false;
            const normal = data.normal.clone().normalize();
            let u = data.u ? data.u.clone() : new THREE.Vector3(1, 0, 0);
            u.addScaledVector(normal, -u.dot(normal));
            if (u.lengthSq() < 1e-10) {
                u = new THREE.Vector3(0, 1, 0);
                u.addScaledVector(normal, -u.dot(normal));
            }
            u.normalize();
            const v = new THREE.Vector3().crossVectors(normal, u).normalize();
            drawingSurfaceFrame = {
                name: 'SURFACE', origin: data.origin.clone(), u, v, normal,
                tool: currentTool
            };
            return true;
        },
        clearDrawingSurfaceFrame: () => { drawingSurfaceFrame = null; },

        setWorkPlane: name => {
            const views = {
                XY: 'top',
                XZ: 'front',
                YZ: 'left'
            };

            const planeName = String(name || '').toUpperCase();
            const view = views[planeName];

            if (!view) return false;

            setStandardView(view);
            return true;
        },

        getWorkPlane: () => activeWorkPlane,

        extrudeSelected,
        cancelExtrusionPreview: clearExtrusionPreview,
        refreshExtrusionPreview: updateExtrusionPreview,
        setSelectedSolidHeight,
        setSolidFillEnabled: enabled => { solidFillEnabled = !!enabled; persistSolidFillPreference(); applySolidDisplay(); },
        isSolidFillEnabled: () => solidFillEnabled,
        isNavigationGestureActive: () => navigationGestureActive,
        getMaterialPresets: () => Object.keys(MATERIAL_PRESETS).map(name => ({ name, color: MATERIAL_PRESETS[name].color })),
        applyLayerMaterial: (object, name) => !!(MATERIAL_PRESETS[name] && object && object.isMesh && applyPresetToObject(object, name))
    };

    // CAD canvas is initialized by the workspace after this script loads.
    global.addEventListener('load', initialize, { once: true });
})(window);
