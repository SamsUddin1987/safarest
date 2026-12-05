/**
 * SAFAR EDGE Wide-Line Display Engine V1.1
 *
 * SAFE MODE: source CAD lines and their materials are NEVER hidden or mutated.
 * A non-pickable ribbon is drawn as an optional visual enhancement only.
 * The original line remains authoritative for picking, OSNAP, selection,
 * grips, history, transforms, and export.
 *
 * Three.js r128 compatible. 2D XY linework only; unsupported/transparent
 * sources remain visible through their original native line material.
 */
(function (global) {
    'use strict';

    const VERSION = '20261204-wide-lines-1.1';
    const DEFAULT_SCREEN_WIDTH = 0.25;
    const MIN_SCREEN_WIDTH = 0.25;
    const MAX_SCREEN_WIDTH = 4;
    const OVERLAY_KEY = '__safarEdgeWideLineOverlay';

    let enabled = true;
    let attachedCount = 0;
    let disposedCount = 0;
    let skippedCount = 0;
    const attachedSources = new Set();

    function getThree() { return global.THREE || null; }

    function sourceMaterial(source) {
        const material = source && source.material;
        return Array.isArray(material) ? material[0] : material;
    }

    function getLineWidthPx(source) {
        const data = source.userData || {};
        const overrides = data.propertyOverrides || {};
        const explicitPx = Number(data.lineweightScreenPx || overrides.lineweightScreenPx);
        if (Number.isFinite(explicitPx) && explicitPx > 0) {
            return Math.max(MIN_SCREEN_WIDTH, Math.min(MAX_SCREEN_WIDTH, explicitPx));
        }
        let mm = Number(overrides.lineweight != null ? overrides.lineweight : data.lineweight);
        if (!Number.isFinite(mm) || mm <= 0) mm = 0.25;
        return Math.max(MIN_SCREEN_WIDTH, Math.min(MAX_SCREEN_WIDTH, mm * 0.1));
    }

    function getPattern(source) {
        const data = source.userData || {};
        const overrides = data.propertyOverrides || {};
        const name = String(overrides.linetype || data.linetype || 'Continuous').toLowerCase();
        const factorRaw = Number(overrides.linetypeFactor != null ? overrides.linetypeFactor : data.linetypeFactor);
        const factor = Number.isFinite(factorRaw) && factorRaw > 0 ? factorRaw : 1;
        if (name.includes('center') || name.includes('centre')) return [12, 3, 3, 3].map(v => v * factor);
        if (name.includes('hidden')) return [3, 3].map(v => v * factor);
        if (name.includes('dot')) return [0.5, 2.5].map(v => v * factor);
        if (name.includes('dash')) return [6, 3].map(v => v * factor);
        return null;
    }

    function readPaths(source) {
        const geometry = source.geometry;
        const attr = geometry && geometry.getAttribute && geometry.getAttribute('position');
        if (!attr || attr.count < 2) return [];
        const index = geometry.index;
        const ids = index ? Array.from(index.array) : Array.from({ length: attr.count }, (_, i) => i);
        const paths = [];
        if (source.isLineSegments) {
            for (let i = 0; i + 1 < ids.length; i += 2) paths.push([ids[i], ids[i + 1]]);
        } else {
            const path = ids.slice();
            if (source.isLineLoop && path.length > 2) path.push(path[0]);
            paths.push(path);
        }
        return paths;
    }

    function getPoint(attr, id) {
        return [attr.getX(id), attr.getY(id), attr.getZ ? attr.getZ(id) : 0];
    }

    function appendQuad(out, a, b, halfWidth) {
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        if (len < 1e-10) return;
        const ux = dx / len, uy = dy / len;
        const nx = -uy * halfWidth, ny = ux * halfWidth;
        const aa = [a[0] - ux * halfWidth, a[1] - uy * halfWidth, a[2] + 0.002];
        const bb = [b[0] + ux * halfWidth, b[1] + uy * halfWidth, b[2] + 0.002];
        const p1 = [aa[0] + nx, aa[1] + ny, aa[2]];
        const p2 = [aa[0] - nx, aa[1] - ny, aa[2]];
        const p3 = [bb[0] + nx, bb[1] + ny, bb[2]];
        const p4 = [bb[0] - nx, bb[1] - ny, bb[2]];
        out.push(...p1, ...p2, ...p3, ...p3, ...p2, ...p4);
    }

    function appendDashedPath(out, points, pattern, halfWidth, initialState) {
        if (!pattern || !pattern.length) {
            for (let i = 0; i + 1 < points.length; i++) appendQuad(out, points[i], points[i + 1], halfWidth);
            return initialState;
        }
        let patternIndex = initialState ? initialState.index : 0;
        let remaining = initialState ? initialState.remaining : pattern[0];
        let draw = patternIndex % 2 === 0;
        for (let i = 0; i + 1 < points.length; i++) {
            const a = points[i], b = points[i + 1];
            const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
            const length = Math.hypot(dx, dy, dz);
            if (length < 1e-10) continue;
            let offset = 0;
            while (offset < length - 1e-9) {
                const take = Math.min(remaining, length - offset);
                if (draw && take > 1e-8) {
                    const t0 = offset / length, t1 = (offset + take) / length;
                    appendQuad(out,
                        [a[0] + dx * t0, a[1] + dy * t0, a[2] + dz * t0],
                        [a[0] + dx * t1, a[1] + dy * t1, a[2] + dz * t1],
                        halfWidth);
                }
                offset += take;
                remaining -= take;
                if (remaining <= 1e-8) {
                    patternIndex = (patternIndex + 1) % pattern.length;
                    remaining = pattern[patternIndex];
                    draw = patternIndex % 2 === 0;
                }
            }
        }
        return { index: patternIndex, remaining };
    }

    function makeRibbonGeometry(source, localWidth) {
        const THREE = getThree();
        const attr = source.geometry && source.geometry.getAttribute('position');
        if (!THREE || !attr) return null;
        const paths = readPaths(source);
        if (!paths.length) return null;
        const out = [];
        const pattern = getPattern(source);
        const half = localWidth / 2;
        let dashState = null;
        for (const ids of paths) {
            const points = ids.map(id => getPoint(attr, id));
            // Ribbon geometry is deliberately limited to planar XY paths.
            // Non-XY source paths remain visible using their original material.
            if (points.some((p, i) => i > 0 && Math.abs(p[2] - points[0][2]) > 1e-7)) return null;
            dashState = appendDashedPath(out, points, pattern, half, dashState);
        }
        if (!out.length) return null;
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
        geometry.computeBoundingSphere();
        return geometry;
    }

    function getWorldPerPixel(source, renderer, camera) {
        const THREE = getThree();
        const height = Math.max(1, renderer.domElement ? renderer.domElement.clientHeight : 1);
        let worldPerPixel;
        if (camera.isOrthographicCamera) {
            const zoom = Math.max(1e-6, Number(camera.zoom) || 1);
            worldPerPixel = Math.abs(camera.top - camera.bottom) / (zoom * height);
        } else {
            const distance = source.getWorldPosition(new THREE.Vector3()).distanceTo(camera.position);
            const zoom = Math.max(1e-6, Number(camera.zoom) || 1);
            worldPerPixel = 2 * Math.max(0.001, distance) *
                Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / (height * zoom);
        }
        const scale = source.getWorldScale(new THREE.Vector3());
        const localScale = Math.max(1e-6, Math.max(Math.abs(scale.x), Math.abs(scale.y)));
        return worldPerPixel / localScale;
    }

    function syncOverlay(source, overlay, renderer, camera) {
        const THREE = getThree();
        if (!THREE || !overlay || !renderer || !camera) return;

        const sourceMat = sourceMaterial(source);
        // Never hide or alter the source material. Shared materials may also
        // be used by PDF-imported or unrelated CAD entities.
        const sourceVisible = source.visible !== false && (!sourceMat || sourceMat.visible !== false);
        overlay.visible = enabled && sourceVisible;
        if (!overlay.visible) return;

        // Transparent source lines are left to their native renderer to avoid
        // double-compositing the original line with its visual ribbon.
        const opacity = sourceMat && Number.isFinite(sourceMat.opacity) ? sourceMat.opacity : 1;
        if (opacity < 0.98 || (sourceMat && sourceMat.transparent)) {
            overlay.visible = false;
            return;
        }

        if (sourceMat && sourceMat.color) overlay.material.color.copy(sourceMat.color);
        overlay.material.opacity = 1;

        const widthLocal = Math.max(1e-8, getWorldPerPixel(source, renderer, camera) * getLineWidthPx(source));
        const attr = source.geometry && source.geometry.getAttribute('position');
        const geometryVersion = attr ? attr.version : -1;
        const signature = [
            source.geometry ? source.geometry.uuid : '',
            geometryVersion,
            attr ? attr.count : 0,
            widthLocal.toPrecision(9),
            getPattern(source)?.join(',') || 'continuous'
        ].join('|');

        if (overlay.userData.signature !== signature) {
            const next = makeRibbonGeometry(source, widthLocal);
            if (next) {
                const old = overlay.geometry;
                overlay.geometry = next;
                if (old) old.dispose();
                overlay.userData.signature = signature;
            } else {
                overlay.visible = false;
            }
        }
    }

    function isEligible(source) {
        if (!source || !(source.isLine || source.isLineSegments || source.isLineLoop)) return false;
        const data = source.userData || {};
        if (data.importedPDF || data.importedDXF || data.isPreview || data.isSelectionGrip ||
            data.__safarWideLineExcluded || data.safarWideLineVisual) return false;
        const mat = sourceMaterial(source);
        if (mat && (mat.transparent || (Number.isFinite(mat.opacity) && mat.opacity < 0.98))) return false;
        return true;
    }

    function attach(source) {
        const THREE = getThree();
        if (!enabled || !THREE || !isEligible(source)) return false;
        source.userData = source.userData || {};
        if (source[OVERLAY_KEY]) return true;

        const sourceMat = sourceMaterial(source);
        const color = sourceMat && sourceMat.color ? sourceMat.color.clone() : new THREE.Color(0xffffff);
        const material = new THREE.MeshBasicMaterial({
            color,
            side: THREE.DoubleSide,
            transparent: false,
            opacity: 1,
            depthTest: sourceMat ? sourceMat.depthTest : true,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1,
            toneMapped: false
        });
        const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
        mesh.name = 'SAFAR_EDGE_WIDE_LINE_VISUAL';
        mesh.frustumCulled = false;
        mesh.renderOrder = (Number(source.renderOrder) || 0) + 0.01;
        mesh.raycast = function () {};
        mesh.userData.safarWideLineVisual = true;
        mesh.onBeforeRender = function (renderer, scene, camera) {
            syncOverlay(source, mesh, renderer, camera);
        };
        source.add(mesh);
        source[OVERLAY_KEY] = mesh;
        attachedSources.add(source);
        attachedCount++;
        return true;
    }

    function attachTree(root) {
        if (!root) return 0;
        const rootData = root.userData || {};
        if (rootData.importedPDF || rootData.importedDXF || rootData.isPreview ||
            rootData.isSelectionGrip || rootData.__safarWideLineExcluded) return 0;
        let count = 0;
        if (root.traverse) root.traverse(node => { if (attach(node)) count++; });
        else if (attach(root)) count++;
        return count;
    }

    function dispose(root) {
        if (!root) return 0;
        let count = 0;
        const disposeNode = node => {
            const overlay = node && node[OVERLAY_KEY];
            if (!overlay) return;
            node.remove(overlay);
            if (overlay.geometry) overlay.geometry.dispose();
            if (overlay.material) overlay.material.dispose();
            delete node[OVERLAY_KEY];
            attachedSources.delete(node);
            count++;
            disposedCount++;
        };
        if (root.traverse) root.traverse(disposeNode);
        else disposeNode(root);
        return count;
    }

    function setEnabled(value) {
        enabled = !!value;
        attachedSources.forEach(source => {
            const overlay = source && source[OVERLAY_KEY];
            if (overlay) overlay.visible = enabled && source.visible !== false;
        });
        return enabled;
    }

    function diagnostics() {
        return {
            ready: !!getThree(),
            version: VERSION,
            enabled,
            attachedCount,
            liveAttachedCount: attachedSources.size,
            disposedCount,
            skippedCount,
            defaultScreenWidth: DEFAULT_SCREEN_WIDTH,
            minScreenWidth: MIN_SCREEN_WIDTH,
            maxScreenWidth: MAX_SCREEN_WIDTH,
            sourceMaterialsHidden: 0,
            sharedMaterialMutation: false,
            implementation: 'optional visual ribbon; original CAD line and material remain visible and authoritative',
            pdfGpuEntitiesExcluded: true,
            transparentSourcesUseNativeLines: true,
            orthographicZoomCompensated: true
        };
    }

    global.SafarEdgeWideLines = Object.freeze({
        version: VERSION,
        attach,
        attachTree,
        dispose,
        diagnostics,
        setEnabled,
        getLineWidthPx,
        refresh(root) { return attachTree(root); }
    });
})(window);
