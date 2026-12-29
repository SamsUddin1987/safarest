/**
 * SAFAR EDGE Wide-Line Display Engine V1.1
 *
 * Source CAD lines remain authoritative for picking, OSNAP, selection,
 * grips, history, transforms, and export. A non-pickable ribbon provides
 * screen-consistent linetype rendering for planar and vertical 3D linework.
 * Three.js r128 compatible.
 */
(function (global) {
    'use strict';

    const VERSION = '20261220-wide-lines-1.6';
    // 0.25 mm at the standard 96 CSS-pixels-per-inch display scale.
    // This is a visible drafting hairline, not a sub-pixel 0.25 px stroke.
    const DEFAULT_SCREEN_WIDTH = 0.25 * (96 / 25.4);
    const MIN_SCREEN_WIDTH = 0.25;
    const MAX_SCREEN_WIDTH = 4;
    const OVERLAY_KEY = '__safarEdgeWideLineOverlay';
    const SOURCE_MATERIAL_STATE = '__safarEdgeWideLineSourceMaterialState';
    const SOURCE_BEFORE_RENDER = '__safarEdgeWideLineBeforeRender';

    let enabled = true;
    let attachedCount = 0;
    let disposedCount = 0;
    let skippedCount = 0;
    const attachedSources = new Set();

    function getThree() { return global.THREE || null; }

    // A source line must own exactly one visual ribbon. Older renderer builds
    // could leave orphaned ribbons attached after refresh/reinitialization.
    function isWideLineOverlay(node) {
        return !!(node && (node.name === 'SAFAR_EDGE_WIDE_LINE_VISUAL' ||
            (node.userData && node.userData.safarWideLineVisual === true)));
    }

    function disposeOverlayObject(overlay) {
        if (!overlay) return;
        if (overlay.geometry && typeof overlay.geometry.dispose === 'function') overlay.geometry.dispose();
        if (overlay.material) {
            const materials = Array.isArray(overlay.material) ? overlay.material : [overlay.material];
            materials.forEach(material => {
                if (material && typeof material.dispose === 'function') material.dispose();
            });
        }
        if (overlay.parent) overlay.parent.remove(overlay);
    }

    function removeOrphanOverlays(source, keep) {
        if (!source || !source.children) return 0;
        let removed = 0;
        // Iterate over a snapshot because removal mutates source.children.
        source.children.slice().forEach(child => {
            if (child !== keep && isWideLineOverlay(child)) {
                disposeOverlayObject(child);
                removed++;
            }
        });
        return removed;
    }

    function sourceMaterial(source) {
        const state = source && source[SOURCE_MATERIAL_STATE];
        const material = state ? state.original : (source && source.material);
        return Array.isArray(material) ? material[0] : material;
    }

    // Layer/property updates may replace source.material after this renderer
    // has attached. Adopt that replacement instead of retaining a stale
    // material reference from the previous linetype.
    function reconcileSourceMaterial(source) {
        const state = source && source[SOURCE_MATERIAL_STATE];
        if (!state || !source.material || source.material === state.suppressed) return false;
        const replacement = source.material;
        state.original = replacement;
        const cloneOne = material => {
            if (!material || typeof material.clone !== 'function') return material;
            const clone = material.clone();
            clone.colorWrite = false;
            clone.visible = false;
            clone.needsUpdate = true;
            return clone;
        };
        state.suppressed = Array.isArray(replacement)
            ? replacement.map(cloneOne)
            : cloneOne(replacement);
        // Keep the newly assigned material visible until a valid replacement
        // ribbon has been generated. syncOverlay() suppresses it only after
        // that geometry is ready.
        source.material = replacement;
        return true;
    }

    function canUseRibbon(source) {
        const attr = source && source.geometry && source.geometry.getAttribute && source.geometry.getAttribute('position');
        return !!(attr && attr.count >= 2);
    }

    function restoreSourceMaterial(source) {
        const state = source && source[SOURCE_MATERIAL_STATE];
        if (!state) return;
        source.material = state.original;
        delete source[SOURCE_MATERIAL_STATE];
    }

    function suppressNativeSource(source) {
        if (!source) return;
        const existingState = source[SOURCE_MATERIAL_STATE];
        if (existingState) {
            // reconcileSourceMaterial() may already have prepared a fresh
            // suppressed clone for a replacement material. Reinstall it here;
            // returning early would leave the replacement native stroke visible.
            if (source.material !== existingState.suppressed) {
                source.material = existingState.suppressed;
            }
            return;
        }
        const original = source.material;
        if (!original) return;
        const cloneOne = material => {
            if (!material || typeof material.clone !== 'function') return material;
            const clone = material.clone();
            // colorWrite=false suppresses only raster output; the CAD source
            // object remains visible and raycastable for selection and OSNAP.
            clone.colorWrite = false;
            // Exclude the native stroke from the renderer's render list as well.
            // colorWrite alone can still leave a depth-only native stroke in
            // some render paths, which can visually interfere with dash gaps.
            clone.visible = false;
            clone.needsUpdate = true;
            return clone;
        };
        const suppressed = Array.isArray(original) ? original.map(cloneOne) : cloneOne(original);
        source[SOURCE_MATERIAL_STATE] = { original, suppressed };
        source.material = suppressed;
    }

    function syncNativeSourceMaterial(source, suppressWhenReady) {
        reconcileSourceMaterial(source);
        const pattern = getPattern(source);
        if (!pattern || !canUseRibbon(source)) {
            restoreSourceMaterial(source);
            return false;
        }
        if (suppressWhenReady) {
            suppressNativeSource(source);
            return !!source[SOURCE_MATERIAL_STATE];
        }
        return false;
    }

    function getLayerStyle(source) {
        try {
            const dimension = global.CAD && global.CAD.Dimension;
            if (dimension && typeof dimension.getLayer === 'function') {
                return dimension.getLayer((source && source.userData && source.userData.layer) || '0') || null;
            }
        } catch (_) {}
        return null;
    }

    function getLineWidthPx(source) {
        const data = source.userData || {};
        const overrides = data.propertyOverrides || {};
        const layerStyle = getLayerStyle(source);

        const override = overrides.lineweight;

        const hasExplicitOverride =
            override !== undefined &&
            override !== null &&
            String(override).toLowerCase() !== 'bylayer' &&
            String(override).toLowerCase() !== 'byblock' &&
            Number.isFinite(Number(override));

        let raw;

        // Explicit object lineweight takes priority.
        if (hasExplicitOverride) {
            raw = Number(override);
        }
        // Otherwise always read the current layer setting.
        else if (layerStyle && layerStyle.lineweight != null) {
            raw = layerStyle.lineweight;
        }
        // Fallback for objects without a registered layer.
        else if (data.effectiveLineweight != null) {
            raw = data.effectiveLineweight;
        }
        else if (data.layerLineweight != null) {
            raw = data.layerLineweight;
        }
        else {
            raw = data.lineweight;
        }

        let mm = Number(raw);

        // Zero is a valid CAD hairline setting.
        // Only invalid or negative values use the default.
        if (!Number.isFinite(mm) || mm < 0) {
            mm = 0.25;
        }

        const pixels = mm * (96 / 25.4);

        return Math.max(
            MIN_SCREEN_WIDTH,
            Math.min(MAX_SCREEN_WIDTH, pixels)
        );
    }

    function getPattern(source) {
        const data = source.userData || {};
        const overrides = data.propertyOverrides || {};
        let layerStyle = null;
        try {
            const dimension = global.CAD && global.CAD.Dimension;
            if (dimension && typeof dimension.getLayer === 'function') {
                layerStyle = dimension.getLayer(data.layer || '0');
            }
        } catch (_) {}

        // Resolve ByLayer explicitly so it uses the current Layer Properties value.
        const isByLayer = value => !value || /^bylayer$/i.test(String(value).trim()) || /^byblock$/i.test(String(value).trim());
        const overrideName = String(overrides.linetype || '').trim();
        const effectiveName = String(data.effectiveLinetype || '').trim();
        const storedLayerName = String(data.layerLinetype || '').trim();
        const name = String(
            !isByLayer(overrideName) ? overrideName :
            !isByLayer(effectiveName) ? effectiveName :
            !isByLayer(storedLayerName) ? storedLayerName :
            (layerStyle && layerStyle.linetype) || data.linetype || 'Continuous'
        ).toLowerCase();

        // Resolve linetype scale using the same ByLayer/ByObject rule as
        // Dimension.applyLayerState(). The object-properties UI initializes
        // propertyOverrides.linetypeFactor to 1 even for ByLayer entities;
        // treating that default as an explicit override silently prevents
        // Layer Properties scale changes from reaching the rendered dashes.
        const overrideFactor = Number(overrides.linetypeFactor);
        const storedFactor = Number(data.layerLinetypeFactor);
        const entityFactor = Number(data.linetypeFactor);
        const layerFactor = Number(layerStyle && layerStyle.linetypeFactor);
        const hasExplicitLinetype = !isByLayer(overrideName) || !isByLayer(effectiveName) || !isByLayer(storedLayerName);
        let factorRaw;
        if (overrides.linetypeFactor != null && Number.isFinite(overrideFactor) && overrideFactor > 0 && hasExplicitLinetype) {
            factorRaw = overrideFactor;
        } else if (!isByLayer(overrideName) && Number.isFinite(overrideFactor) && overrideFactor > 0) {
            factorRaw = overrideFactor;
        } else if (Number.isFinite(layerFactor) && layerFactor > 0) {
            // For ByLayer entities, always use the live layer setting rather
            // than a stale factor copied onto the entity at creation time.
            factorRaw = layerFactor;
        } else if (Number.isFinite(storedFactor) && storedFactor > 0) {
            factorRaw = storedFactor;
        } else if (Number.isFinite(entityFactor) && entityFactor > 0) {
            factorRaw = entityFactor;
        } else {
            factorRaw = 1;
        }
        const factor = Number.isFinite(factorRaw) && factorRaw > 0 ? factorRaw : 1;
        // Keep the overlay's model-space pattern identical to the native CAD
        // layer renderer. Dash and gap lengths are drawing units and must not
        // be divided by camera.zoom or recomputed in screen pixels.
        const patterns = {
            dashed: [8, 4], dashed2: [16, 8], hidden: [4, 3],
            center: [12, 3, 3, 3], center2: [24, 6, 6, 6],
            dotted: [1, 3], 'dash-dot': [8, 3, 1, 3],
            phantom: [16, 3, 3, 3, 3, 3]
        };
        const key = name.replace(/\s+/g, '-');
        const pattern = patterns[key] || (key.includes('center') || key.includes('centre') ? patterns.center :
            key.includes('hidden') ? patterns.hidden : key.includes('dot') ? patterns.dotted :
            key.includes('dash') ? patterns.dashed : null);
        // Continuous lines also require the wide-line ribbon.
        // An empty pattern means draw the complete line without gaps.
        return pattern ? pattern.map(v => v * factor) : [];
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

    function appendQuad(out, a, b, halfWidth, capExtension, viewDirection) {
        const THREE = getThree();
        const tangent = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
        const len = tangent.length();
        if (len < 1e-10) return;
        tangent.multiplyScalar(1 / len);
        const view = viewDirection && viewDirection.lengthSq()
            ? viewDirection.clone().normalize() : new THREE.Vector3(0, 0, 1);
        let side = new THREE.Vector3().crossVectors(tangent, view);
        // A line viewed exactly edge-on to the chosen direction still needs
        // a stable width vector. Pick the world axis least parallel to it.
        if (side.lengthSq() < 1e-12) {
            const fallback = Math.abs(tangent.z) < 0.9
                ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
            side.crossVectors(tangent, fallback);
        }
        if (side.lengthSq() < 1e-12) return;
        side.normalize().multiplyScalar(halfWidth);
        const cap = Math.max(0, Number(capExtension) || 0);
        const aa = [a[0] - tangent.x * cap, a[1] - tangent.y * cap, a[2] - tangent.z * cap + 0.002];
        const bb = [b[0] + tangent.x * cap, b[1] + tangent.y * cap, b[2] + tangent.z * cap + 0.002];
        const p1 = [aa[0] + side.x, aa[1] + side.y, aa[2] + side.z];
        const p2 = [aa[0] - side.x, aa[1] - side.y, aa[2] - side.z];
        const p3 = [bb[0] + side.x, bb[1] + side.y, bb[2] + side.z];
        const p4 = [bb[0] - side.x, bb[1] - side.y, bb[2] - side.z];
        out.push(...p1, ...p2, ...p3, ...p3, ...p2, ...p4);
    }

    function appendDashedPath(out, points, pattern, halfWidth, initialState, viewDirection) {
        if (!pattern || !pattern.length) {
            for (let i = 0; i + 1 < points.length; i++) appendQuad(out, points[i], points[i + 1], halfWidth, 0, viewDirection);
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
                        halfWidth, 0, viewDirection);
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

    function makeRibbonGeometry(source, localWidth, camera) {
        const THREE = getThree();
        const attr = source.geometry && source.geometry.getAttribute('position');
        if (!THREE || !attr) return null;
        const paths = readPaths(source);
        if (!paths.length) return null;
        const out = [];
        const pattern = getPattern(source);
        const half = localWidth / 2;
        let dashState = null;
        // Build the ribbon perpendicular to both the 3D line direction and
        // the camera direction. This is essential for elevation grid lines
        // whose endpoints differ along world Z rather than XY.
        const viewDirection = camera && camera.getWorldDirection
            ? camera.getWorldDirection(new THREE.Vector3()) : new THREE.Vector3(0, 0, 1);
        if (source.getWorldQuaternion && THREE.Quaternion) {
            const worldQuaternion = source.getWorldQuaternion(new THREE.Quaternion());
            viewDirection.applyQuaternion(worldQuaternion.invert());
        }
        for (const ids of paths) {
            const points = ids.map(id => getPoint(attr, id));
            dashState = appendDashedPath(out, points, pattern, half, dashState, viewDirection);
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
        const localScale = Math.max(1e-6, Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z));
        return worldPerPixel / localScale;
    }

    function syncOverlay(source, overlay, renderer, camera) {
        const THREE = getThree();
        if (!THREE || !overlay || !renderer || !camera) return;

        const sourceMat = sourceMaterial(source);
        const pattern = getPattern(source);
        // A continuous/unknown linetype must use only the native CAD line.
        // Never generate a continuous ribbon over that native fallback.
        if (!pattern) {
            overlay.visible = false;
            restoreSourceMaterial(source);
            return;
        }
        // Never mutate the shared original material.
        const sourceVisible = source.visible !== false && (!sourceMat || sourceMat.visible !== false);
        overlay.visible = enabled && sourceVisible;
        if (!overlay.visible) return;

        // Transparent source lines are left to their native renderer to avoid
        // double-compositing the original line with its visual ribbon.
        const opacity = sourceMat && Number.isFinite(sourceMat.opacity) ? sourceMat.opacity : 1;
        if (opacity < 0.98 || (sourceMat && sourceMat.transparent)) {
            overlay.visible = false;
            // Transparent native lines are deliberately handled by Three.js.
            // Never leave a previously suppressed source hidden on this path.
            restoreSourceMaterial(source);
            return;
        }

        // Resolve the display colour for the wide-line visual.
        const layerStyle = getLayerStyle(source);
        const overrides = (source.userData && source.userData.propertyOverrides) || {};
        const colourMode = String(
            (source.userData && source.userData.colorMode) || 'ByLayer'
        ).toLowerCase();

        const explicitColour = overrides.color;
        const hasExplicitColour =
            explicitColour !== undefined &&
            explicitColour !== null &&
            String(explicitColour).trim() !== '' &&
            !['bylayer', 'byblock'].includes(
                String(explicitColour).trim().toLowerCase()
            );

        if (hasExplicitColour) {
            overlay.material.color.set(explicitColour);
        } else if (colourMode === 'bylayer' && layerStyle && layerStyle.color) {
            overlay.material.color.set(layerStyle.color);
        } else if (sourceMat && sourceMat.color) {
            overlay.material.color.copy(sourceMat.color);
        }

        // Apply selection highlight only when no explicit object colour exists.
        const selectionHex = source.userData &&
            source.userData.__cadSelectionHighlightHex;

        if (selectionHex && !hasExplicitColour) {
            overlay.material.color.set(selectionHex);
        }

        overlay.material.opacity = 1;

        const widthLocal = Math.max(1e-8, getWorldPerPixel(source, renderer, camera) * getLineWidthPx(source));
        const attr = source.geometry && source.geometry.getAttribute('position');
        const geometryVersion = attr ? attr.version : -1;
        const localView = camera.getWorldDirection(new THREE.Vector3());
        if (source.getWorldQuaternion && THREE.Quaternion) {
            localView.applyQuaternion(source.getWorldQuaternion(new THREE.Quaternion()).invert());
        }
        // Camera direction is part of the signature because a 3D ribbon must
        // rotate its width vector when the user changes orthographic views.
        const viewSignature = [localView.x, localView.y, localView.z]
            .map(v => Number(v).toFixed(4)).join(',');
        const signature = [
            source.geometry ? source.geometry.uuid : '',
            geometryVersion,
            attr ? attr.count : 0,
            widthLocal.toPrecision(9),
            viewSignature,
            pattern.join(',')
        ].join('|');

        if (overlay.userData.signature !== signature) {
            const next = makeRibbonGeometry(source, widthLocal, camera);
            if (next) {
                const old = overlay.geometry;
                overlay.geometry = next;
                if (old) old.dispose();
                overlay.userData.signature = signature;
                // Handover only after a valid patterned replacement exists.
                // This prevents an entity disappearing during linetype edits.
                syncNativeSourceMaterial(source, true);
            } else {
                overlay.visible = false;
                restoreSourceMaterial(source);
            }
        }
        // Also complete the handover when only material/color changed and
        // the dash geometry signature stayed the same.
        if (overlay.geometry && overlay.visible) {
            syncNativeSourceMaterial(source, true);
        }
    }

    function isEligible(source) {
        if (!source || !(source.isLine || source.isLineSegments || source.isLineLoop)) return false;
        const data = source.userData || {};
        if (data.importedPDF || data.importedDXF || data.isPreview || data.isSelectionGrip ||
            data.isGridAnnotationGraphic || data.__safarWideLineExcluded || data.safarWideLineVisual) return false;
        const mat = sourceMaterial(source);
        if (mat && (mat.transparent || (Number.isFinite(mat.opacity) && mat.opacity < 0.98))) return false;
        return true;
    }

    function attach(source) {
        const THREE = getThree();
        if (!enabled || !THREE || !isEligible(source)) return false;
        source.userData = source.userData || {};

        let existing = source[OVERLAY_KEY];
        if (existing && existing.parent === source && isWideLineOverlay(existing)) {
            // Keep the live ribbon, but purge any duplicate/stale siblings.
            removeOrphanOverlays(source, existing);
            return true;
        }

        // Recover cleanly from a previous renderer instance or a stale key.
        // Do not leave old child ribbons rendering alongside the new one.
        removeOrphanOverlays(source, null);
        if (existing && existing.parent) existing.parent.remove(existing);
        delete source[OVERLAY_KEY];
        restoreSourceMaterial(source);
        if (source[SOURCE_BEFORE_RENDER] !== undefined) {
            source.onBeforeRender = source[SOURCE_BEFORE_RENDER];
            delete source[SOURCE_BEFORE_RENDER];
        }

        // The parent hook runs before the source stroke is submitted. Once a
        // valid ribbon exists, suppress the current native material here so
        // it cannot paint through the ribbon's dash gaps. If no valid ribbon
        // exists yet, leave the native source visible as a safe fallback.
        const previousBeforeRender = source.onBeforeRender;
        source[SOURCE_BEFORE_RENDER] = previousBeforeRender;
        source.onBeforeRender = function (renderer, scene, camera) {
            // Run any existing CAD hook first because it may update material,
            // visibility, or geometry. Then build/update the ribbon BEFORE the
            // source line is submitted to Three.js. This is the only safe point
            // to suppress the native stroke without a one-frame gap or a hidden
            // source whose child ribbon has not yet been generated.
            if (typeof previousBeforeRender === 'function') {
                previousBeforeRender.apply(this, arguments);
            }
            const liveOverlay = source[OVERLAY_KEY];
            if (liveOverlay) {
                syncOverlay(source, liveOverlay, renderer, camera);
            } else {
                restoreSourceMaterial(source);
            }
        };
        // Apply once immediately so the very first frame cannot show the
        // continuous native line beneath the first dashed overlay.
        syncNativeSourceMaterial(source);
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
            if (!node) return;
            const knownOverlay = node[OVERLAY_KEY];
            const overlays = (node.children || []).filter(isWideLineOverlay);
            if (!knownOverlay && !overlays.length && !node[SOURCE_MATERIAL_STATE] &&
                node[SOURCE_BEFORE_RENDER] === undefined) return;

            // Remove every overlay owned by this source, including orphaned
            // children left by earlier versions, not only the latest key.
            const unique = new Set(overlays);
            if (knownOverlay) unique.add(knownOverlay);
            unique.forEach(overlay => disposeOverlayObject(overlay));
            restoreSourceMaterial(node);
            if (node[SOURCE_BEFORE_RENDER] !== undefined) {
                node.onBeforeRender = node[SOURCE_BEFORE_RENDER];
                delete node[SOURCE_BEFORE_RENDER];
            }
            delete node[OVERLAY_KEY];
            attachedSources.delete(node);
            if (unique.size) {
                count++;
                disposedCount += unique.size;
            }
        };
        if (root.traverse) root.traverse(disposeNode);
        else disposeNode(root);
        return count;
    }

    function setEnabled(value) {
        enabled = !!value;
        attachedSources.forEach(source => {
            const overlay = source && source[OVERLAY_KEY];
            if (!enabled) restoreSourceMaterial(source);
            if (overlay) overlay.visible = enabled && source.visible !== false;
        });
        return enabled;
    }

    // Project serialization must never persist renderer implementation state.
    // Temporarily expose each source's authoritative material and detach derived
    // ribbons while Object3D.toJSON() runs. The live scene is restored immediately
    // afterwards, so the display renderer can continue normally.
    function beginSerialization(root) {
        if (!root) return null;
        const token = { materials: [], overlays: [] };
        const visit = node => {
            if (!node) return;
            reconcileSourceMaterial(node);
            const state = node[SOURCE_MATERIAL_STATE];
            if (state) {
                token.materials.push({ node, original: state.original, suppressed: state.suppressed });
                node.material = state.original;
            }
            (node.children || []).slice().forEach((child, index) => {
                if (isWideLineOverlay(child)) {
                    token.overlays.push({ parent: node, child, index });
                    node.remove(child);
                } else {
                    visit(child);
                }
            });
        };
        visit(root);
        return token;
    }

    function endSerialization(token) {
        if (!token) return;
        token.materials.forEach(item => {
            if (!item.node || !item.node[SOURCE_MATERIAL_STATE]) return;
            item.node.material = item.suppressed;
        });
        // Restore in ascending sibling order so overlay placement is stable.
        token.overlays.sort((a, b) => a.parent === b.parent ? a.index - b.index : 0);
        token.overlays.forEach(item => {
            if (!item.parent || !item.child) return;
            item.parent.add(item.child);
            const children = item.parent.children;
            const current = children.indexOf(item.child);
            if (current >= 0) {
                children.splice(current, 1);
                children.splice(Math.min(item.index, children.length), 0, item.child);
            }
        });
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
            defaultLineweightMm: 0.25,
            cssPixelsPerInch: 96,
            minScreenWidth: MIN_SCREEN_WIDTH,
            maxScreenWidth: MAX_SCREEN_WIDTH,
            sourceMaterialsHidden: attachedSources.size,
            sharedMaterialMutation: false,
            implementation: 'single camera-facing 3D patterned ribbon per source; supports vertical elevation lines, rebuilds on view changes, removes orphan overlays, adopts replaced CAD materials, uses live ByLayer colour and CAD mm-to-screen lineweight conversion, and suppresses native rendering only after valid geometry exists',
            pdfGpuEntitiesExcluded: true,
            transparentSourcesUseNativeLines: true,
            orthographicZoomCompensated: true,
            dashPatternUnits: 'model-space',
            layerLinetypeScaleResolvedLive: true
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
        beginSerialization,
        endSerialization,
        refresh(root) { return attachTree(root); }
    });
})(window);
