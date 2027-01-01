/**
 * SAFAR EDGE CAD - MODIFY UTILITIES
 * Shared geometry helpers for independent MODIFY command modules.
 */
(function (global) {
    'use strict';

    const CAD = global.CAD;
    if (!CAD) throw new Error('CAD registry must load before modify utilities.');

    function selected(context, commandName) {
        return context.getSelectedObjects();
    }

    function distanceToSegment(point, a, b) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const lengthSq = dx * dx + dy * dy;
        if (lengthSq < 1e-12) return point.distanceTo(a);
        const t = Math.max(0, Math.min(1,
            ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSq
        ));
        const nearest = new THREE.Vector3(a.x + t * dx, a.y + t * dy, 0);
        return nearest.distanceTo(point);
    }

    function findObjectAtPoint(context, point, excluded = []) {
        const tolerance = context.getPickTolerance ? context.getPickTolerance(18) : 1;
        let bestObject = null;
        let bestDistance = Infinity;
        context.getObjects().forEach(object => {
            if (excluded.includes(object)) return;
            const points = pointFromGeometry(object);
            for (let i = 1; i < points.length; i++) {
                const distance = distanceToSegment(point, points[i - 1], points[i]);
                if (distance < bestDistance) {
                    bestDistance = distance;
                    bestObject = object;
                }
            }
        });
        return bestDistance <= tolerance ? bestObject : null;
    }

    function cloneForPreview(context, sourceObjects) {
        const scene = context.getScene();

        function preparePreview(object) {
            if (object.material) {
                const materials = Array.isArray(object.material)
                    ? object.material
                    : [object.material];

                materials.forEach(material => {
                    if (!material) return;

                    const isMSDFText =
                        object.userData?.msdfTextPilot === true;

                    material.transparent = true;
                    material.depthWrite = false;

                    if (isMSDFText) {
                        // Preserve the MSDF renderer's original depth behaviour.
                        material.depthTest = false;

                        // Change the preview colour using the actual shader uniform.
                        if (material.uniforms?.uColor?.value) {
                            material.uniforms.uColor.value.setHex(0x00e5ff);
                        }

                        return;
                    }

                    material.depthTest = true;
                    material.opacity = 0.68;

                    if (material.color) {
                        material.color.setHex(0x00e5ff);
                    }
                });
            }

            object.children.forEach(preparePreview);
        }

        return sourceObjects.map(source => {
            const copy = context.cloneObject(source);

            preparePreview(copy);

            scene.add(copy);

            return copy;
        });
    }

    function disposePreview(context, objects) {
        const scene = context.getScene();

        (objects || []).forEach(object => {
            scene.remove(object);

            object.traverse(child => {
                if (child.geometry) {
                    child.geometry.dispose();
                }

                if (!child.material) return;

                const materials = Array.isArray(child.material)
                    ? child.material
                    : [child.material];

                materials.forEach(material => {
                    if (!material) return;

                    // Dispose only textures specifically cloned for this preview.
                    // Original TEXT textures and shared MSDF atlases are preserved.
                    if (
                        material.userData?.safarEdgePreviewOwnsMap === true &&
                        material.map
                    ) {
                        material.map.dispose();
                        material.map = null;
                        delete material.userData.safarEdgePreviewOwnsMap;
                    }

                    material.dispose();
                });
            });
        });
    }

    function applyAndRecord(context, objects, matrix) {
        const before = context.captureObjects(objects);
        context.applyMatrix(objects, matrix);
        context.recordModify(objects, before);
    }

    function pointFromGeometry(object) {
        const position = object.geometry && object.geometry.attributes
            ? object.geometry.attributes.position
            : null;
        if (!position) return [];

        const points = [];
        for (let i = 0; i < position.count; i++) {
            points.push(new THREE.Vector3(
                position.getX(i),
                position.getY(i),
                position.getZ(i)
            ));
        }
        return points;
    }

    function setGeometryPoints(object, points) {
        if (!object.geometry || !points || points.length < 2) return false;

        // Create the replacement geometry before disposing the old geometry.
        const nextGeometry = new THREE.BufferGeometry().setFromPoints(points);

        nextGeometry.computeBoundingBox();
        nextGeometry.computeBoundingSphere();

        // Replace the original geometry.
        const oldGeometry = object.geometry;
        object.geometry = nextGeometry;

        if (oldGeometry) {
            oldGeometry.dispose();
        }

        if (object.userData) {
            object.userData.points = points.map(point => ({
                x: point.x,
                y: point.y,
                z: point.z
            }));

            // Trimming a closed primitive produces an open polyline fragment.
            object.userData.type = 'polyline';
            object.userData.entityKind = 'polyline';
            object.userData.closed = false;
            object.userData.isClosed = false;

            delete object.userData.center;
            delete object.userData.radius;
        }

        // Rebuild the wide-line overlay against the new geometry.
        // The previous overlay may still reference the old geometry.
        const wideLines = window.SafarEdgeWideLines;

        if (wideLines) {
            if (typeof wideLines.dispose === 'function') {
                wideLines.dispose(object);
            }

            if (typeof wideLines.attachTree === 'function') {
                wideLines.attachTree(object);
            }
        }

        return true;
    }

    // Returns the intersection of two finite 2D line segments.
    function intersect(a, b, c, d) {
        const rx = b.x - a.x;
        const ry = b.y - a.y;
        const sx = d.x - c.x;
        const sy = d.y - c.y;
        const denominator = rx * sy - ry * sx;

        if (Math.abs(denominator) < 1e-10) return null;

        const qx = c.x - a.x;
        const qy = c.y - a.y;
        const t = (qx * sy - qy * sx) / denominator;
        const u = (qx * ry - qy * rx) / denominator;

        if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) {
            return null;
        }

        return {
            point: new THREE.Vector3(a.x + t * rx, a.y + t * ry, 0),
            t,
            u
        };
    }

    function segments(objects) {
        const result = [];

        objects.forEach(object => {
            const points = pointFromGeometry(object);
            for (let i = 1; i < points.length; i++) {
                result.push({
                    object,
                    a: points[i - 1],
                    b: points[i]
                });
            }
        });

        return result;
    }

    function projectPointToSegment(point, a, b) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const lengthSq = dx * dx + dy * dy;
        const t = lengthSq < 1e-14 ? 0 : Math.max(0, Math.min(1,
            ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSq
        ));
        const projected = new THREE.Vector3(
            a.x + dx * t,
            a.y + dy * t,
            (a.z || 0) + ((b.z || 0) - (a.z || 0)) * t
        );
        return { t, point: projected, distance: projected.distanceTo(point) };
    }

    function pathMetrics(points) {
        const cumulative = [0];
        for (let i = 1; i < points.length; i += 1) {
            cumulative.push(cumulative[i - 1] + points[i - 1].distanceTo(points[i]));
        }
        return { cumulative, total: cumulative[cumulative.length - 1] || 0 };
    }

    function pointAtPathDistance(points, cumulative, distance, total, closed) {
        let value = distance;
        if (closed && total > 0) {
            value = ((value % total) + total) % total;
        } else {
            value = Math.max(0, Math.min(total, value));
        }

        for (let i = 0; i < points.length - 1; i += 1) {
            const start = cumulative[i];
            const end = cumulative[i + 1];
            if (value <= end + 1e-9 || i === points.length - 2) {
                const segmentLength = end - start;
                const t = segmentLength < 1e-12 ? 0 :
                    Math.max(0, Math.min(1, (value - start) / segmentLength));
                return points[i].clone().lerp(points[i + 1], t);
            }
        }
        return points[points.length - 1].clone();
    }

    function extractPathInterval(points, cumulative, startDistance, endDistance, total, closed) {
        if (!(endDistance > startDistance) || total <= 1e-12) return [];
        const result = [
            pointAtPathDistance(points, cumulative, startDistance, total, closed)
        ];

        // Include all original vertices encountered while walking the retained
        // interval. For closed paths, unwrap distances across the seam.
        const firstCycle = closed ? Math.floor(startDistance / total) : 0;
        const lastCycle = closed ? Math.floor(endDistance / total) : 0;

        for (let cycle = firstCycle; cycle <= lastCycle; cycle += 1) {
            const offset = closed ? cycle * total : 0;

            // A closed path's final point duplicates its first point. When a
            // retained interval crosses the path-distance seam, explicitly
            // insert that first vertex; omitting it connects distant corners
            // with a false diagonal and corrupts the remaining rectangle.
            if (closed && offset > startDistance + 1e-8 &&
                offset < endDistance - 1e-8) {
                result.push(points[0].clone());
            }

            for (let i = 1; i < points.length - 1; i += 1) {
                const vertexDistance = cumulative[i] + offset;
                if (vertexDistance > startDistance + 1e-8 &&
                    vertexDistance < endDistance - 1e-8) {
                    result.push(points[i].clone());
                }
            }
        }

        result.push(pointAtPathDistance(points, cumulative, endDistance, total, closed));

        const clean = [];
        result.forEach(point => {
            if (!clean.length || clean[clean.length - 1].distanceTo(point) > 1e-7) {
                clean.push(point);
            }
        });
        return clean;
    }

    function makeTrimPolylineLike(source, points) {
        if (!source || !Array.isArray(points) || points.length < 2) return null;

        // Restore the original source material before cloning it.
        // The wide-line renderer may have temporarily suppressed it.
        const wideLines = window.SafarEdgeWideLines;

        if (wideLines && typeof wideLines.dispose === 'function') {
            wideLines.dispose(source);
        }

        const geometry = new THREE.BufferGeometry().setFromPoints(points);
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();

        const sourceMaterial = Array.isArray(source.material)
            ? source.material[0]
            : source.material;
        const material = sourceMaterial && typeof sourceMaterial.clone === 'function'
            ? sourceMaterial.clone()
            : new THREE.LineBasicMaterial({
                color: source.userData && source.userData.originalColor
                    ? source.userData.originalColor
                    : 0xffffff
            });
        const entity = new THREE.Line(geometry, material);
        entity.userData = JSON.parse(JSON.stringify(source.userData || {}));
        entity.userData.type = 'polyline';
        entity.userData.entityKind = 'polyline';
        entity.userData.closed = false;
        entity.userData.isClosed = false;
        entity.userData.points = points.map(point => ({
            x: point.x, y: point.y, z: point.z || 0
        }));
        delete entity.userData.center;
        delete entity.userData.radius;
        entity.position.copy(source.position);
        entity.rotation.copy(source.rotation);
        entity.scale.copy(source.scale);
        entity.name = source.name || '';
        entity.visible = source.visible;
        entity.renderOrder = source.renderOrder;
        return entity;
    }

    function removeClickedSegment(context, target, points, segmentIndex, isClosed) {
        if (isClosed) {
            // Removing one edge of a closed rectangle/polyline opens the loop
            // at the two endpoints of that edge and preserves every other edge.
            const startIndex = segmentIndex + 1;
            const remaining = [];
            for (let offset = 0; offset < points.length - 1; offset += 1) {
                const index = (startIndex + offset) % (points.length - 1);
                remaining.push(points[index].clone());
            }
            if (remaining.length < 2) return false;
            return setGeometryPoints(target, remaining);
        }

        // A two-vertex open polyline is a single standalone segment. There
        // is no valid one-vertex remainder, so remove the entity itself when
        // that segment is clicked anywhere along its length.
        if (points.length === 2) {
            context.removeEntity(target);
            return { replacements: [] };
        }

        // Open polyline: removing an end segment simply shortens the entity.
        if (segmentIndex === 0) {
            return setGeometryPoints(target, points.slice(1));
        }
        if (segmentIndex === points.length - 2) {
            return setGeometryPoints(target, points.slice(0, -1));
        }

        // Removing an interior segment disconnects the path into two entities.
        // Replace the original with both remaining runs so no false connector
        // is drawn across the deleted segment.
        const left = points.slice(0, segmentIndex + 1);
        const right = points.slice(segmentIndex + 1);
        const replacements = [
            makeTrimPolylineLike(target, left),
            makeTrimPolylineLike(target, right)
        ].filter(Boolean);
        if (replacements.length !== 2) return false;

        context.removeEntity(target);
        replacements.forEach(entity => context.addEntity(entity, false));
        return { replacements };
    }


    const ARC_SEGMENTS_PER_TURN = 64;
    const TWO_PI = Math.PI * 2;

    function normalizeAngle(angle) {
        return ((angle % TWO_PI) + TWO_PI) % TWO_PI;
    }

    function circleSegmentIntersections(center, radius, a, b) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const fx = a.x - center.x;
        const fy = a.y - center.y;
        const aa = dx * dx + dy * dy;
        if (aa <= 1e-14) return [];

        const bb = 2 * (fx * dx + fy * dy);
        const cc = fx * fx + fy * fy - radius * radius;
        const discriminant = bb * bb - 4 * aa * cc;
        if (discriminant < -1e-8) return [];

        const root = Math.sqrt(Math.max(0, discriminant));
        const roots = discriminant <= 1e-8
            ? [-bb / (2 * aa)]
            : [(-bb - root) / (2 * aa), (-bb + root) / (2 * aa)];

        return roots.filter(t => t >= -1e-9 && t <= 1 + 1e-9).map(t => {
            const clamped = Math.max(0, Math.min(1, t));
            return new THREE.Vector3(
                a.x + dx * clamped,
                a.y + dy * clamped,
                center.z || 0
            );
        });
    }


    function normalizedAxis(value, fallback) {
        const axis = value
            ? new THREE.Vector3(Number(value.x), Number(value.y), Number(value.z || 0))
            : fallback.clone();
        if (axis.lengthSq() < 1e-16) return fallback.clone();
        return axis.normalize();
    }

    function deriveCircleAxes(points, center, radius, storedU, storedV) {
        const defaultU = new THREE.Vector3(1, 0, 0);
        const defaultV = new THREE.Vector3(0, 1, 0);
        if (storedU && storedV) {
            return {
                u: normalizedAxis(storedU, defaultU),
                v: normalizedAxis(storedV, defaultV)
            };
        }

        // CIRCLE creates point 0 at +U and point 16 at +V (64 segments).
        // Deriving axes from the actual source geometry preserves its plane
        // and avoids rebuilding a TOP/XY circle from assumed world X/Y axes.
        if (Array.isArray(points) && points.length >= 17 && radius > 1e-12) {
            const u = points[0].clone().sub(center).normalize();
            const v = points[16].clone().sub(center).normalize();
            if (u.lengthSq() > 0.9 && v.lengthSq() > 0.9 &&
                Math.abs(u.dot(v)) < 1e-3) {
                return { u, v };
            }
        }
        return { u: defaultU, v: defaultV };
    }

    function axisRecord(axis) {
        return { x: axis.x, y: axis.y, z: axis.z };
    }


    function circleSegmentIntersectionsInPlane(center, radius, a, b, axesU, axesV) {
        const u = normalizedAxis(axesU, new THREE.Vector3(1, 0, 0));
        const v = normalizedAxis(axesV, new THREE.Vector3(0, 1, 0));
        const da = a.clone().sub(center);
        const db = b.clone().sub(center);
        const pa = new THREE.Vector3(da.dot(u), da.dot(v), 0);
        const pb = new THREE.Vector3(db.dot(u), db.dot(v), 0);
        const origin = new THREE.Vector3(0, 0, 0);
        return circleSegmentIntersections(origin, radius, pa, pb).map(point =>
            center.clone()
                .addScaledVector(u, point.x)
                .addScaledVector(v, point.y)
        );
    }

    function buildArcPoints(center, radius, startAngle, sweep, direction, axesU, axesV) {
        // arcData.center is serialized as a plain {x,y,z} object on CAD
        // entities. Convert it here because trim reconstruction also calls
        // this helper with metadata read from userData (not a Vector3).
        const centerVector = center && center.isVector3
            ? center.clone()
            : new THREE.Vector3(
                Number(center && center.x),
                Number(center && center.y),
                Number(center && center.z || 0)
            );
        if (![centerVector.x, centerVector.y, centerVector.z].every(Number.isFinite)) {
            throw new TypeError('Invalid arc centre supplied to buildArcPoints');
        }
        const count = Math.max(1, Math.ceil(
            Math.abs(sweep) / (TWO_PI / ARC_SEGMENTS_PER_TURN)
        ));
        const u = normalizedAxis(axesU, new THREE.Vector3(1, 0, 0));
        const v = normalizedAxis(axesV, new THREE.Vector3(0, 1, 0));
        const points = [];
        for (let i = 0; i <= count; i += 1) {
            const angle = startAngle + direction * sweep * (i / count);
            points.push(
                centerVector.clone()
                    .addScaledVector(u, Math.cos(angle) * radius)
                    .addScaledVector(v, Math.sin(angle) * radius)
            );
        }
        return points;
    }

    function cloneArcUserData(source, arcData) {
        let data = {};
        try {
            data = JSON.parse(JSON.stringify(source.userData || {}));
        } catch (_) {
            data = { ...(source.userData || {}) };
        }
        data.type = 'polyline';       // Keep compatibility with existing CAD tools.
        data.entityKind = 'polyline';
        data.curveType = 'arc';       // Explicitly identify the analytic curve.
        data.closed = false;
        data.isClosed = false;
        data.arcData = {
            center: {
                x: arcData.center.x,
                y: arcData.center.y,
                z: arcData.center.z || 0
            },
            radius: arcData.radius,
            startAngle: arcData.startAngle,
            sweep: arcData.sweep,
            direction: arcData.direction,
            axesU: arcData.axesU || { x: 1, y: 0, z: 0 },
            axesV: arcData.axesV || { x: 0, y: 1, z: 0 },
            workPlane: arcData.workPlane || 'XY',
            sourceType: 'circle'
        };
        data.points = undefined;
        delete data.center;
        delete data.radius;
        return data;
    }

    function createArcPiece(source, arcData, startProgress, endProgress) {
        const sweep = endProgress - startProgress;
        if (!(sweep > 1e-7)) return null;

        const startAngle = arcData.startAngle +
            arcData.direction * startProgress;
        const points = buildArcPoints(
            arcData.center,
            arcData.radius,
            startAngle,
            sweep,
            arcData.direction,
            arcData.axesU,
            arcData.axesV
        );
        const geometry = new THREE.BufferGeometry().setFromPoints(points);
        geometry.computeBoundingSphere();

        let material;
        if (Array.isArray(source.material)) {
            material = source.material.map(item =>
                item && typeof item.clone === 'function' ? item.clone() : item
            );
        } else {
            material = source.material && typeof source.material.clone === 'function'
                ? source.material.clone()
                : new THREE.LineBasicMaterial({
                    color: source.userData && source.userData.originalColor
                        ? source.userData.originalColor : 0xffffff
                });
        }

        const entity = new THREE.Line(geometry, material);
        entity.userData = cloneArcUserData(source, {
            ...arcData,
            startAngle,
            sweep
        });
        entity.userData.points = points.map(point => ({
            x: point.x, y: point.y, z: point.z || 0
        }));
        entity.position.copy(source.position);
        entity.rotation.copy(source.rotation);
        entity.scale.copy(source.scale);
        entity.name = source.name || '';
        entity.visible = source.visible;
        entity.renderOrder = source.renderOrder;
        return entity;
    }

    function trimCircularCurve(context, target, points, clickPoint, boundarySegments) {
        const data = target.userData || {};
        const isOriginalCircle = data.type === 'circle' &&
            data.center && Number.isFinite(Number(data.radius));
        const isArc = data.arcData && data.arcData.center &&
            Number.isFinite(Number(data.arcData.radius));

        if (!isOriginalCircle && !isArc) return null;
        if (!boundarySegments || !boundarySegments.length) return false;

        const arcData = isArc ? {
            center: {
                x: Number(data.arcData.center.x),
                y: Number(data.arcData.center.y),
                z: Number(data.arcData.center.z || 0)
            },
            radius: Number(data.arcData.radius),
            startAngle: Number(data.arcData.startAngle),
            sweep: Number(data.arcData.sweep),
            direction: data.arcData.direction === -1 ? -1 : 1,
            axesU: data.arcData.axesU || data.circleAxesU || null,
            axesV: data.arcData.axesV || data.circleAxesV || null,
            workPlane: data.arcData.workPlane || data.workPlane || 'XY'
        } : {
            center: {
                x: Number(data.center.x),
                y: Number(data.center.y),
                z: Number(data.center.z || 0)
            },
            radius: Number(data.radius),
            startAngle: 0,
            sweep: TWO_PI,
            direction: 1,
            axesU: data.circleAxesU || null,
            axesV: data.circleAxesV || null,
            workPlane: data.workPlane || 'XY'
        };

        const derivedAxes = deriveCircleAxes(
            points,
            new THREE.Vector3(
                arcData.center.x, arcData.center.y, arcData.center.z || 0
            ),
            arcData.radius,
            arcData.axesU,
            arcData.axesV
        );
        arcData.axesU = axisRecord(derivedAxes.u);
        arcData.axesV = axisRecord(derivedAxes.v);

        if (!Number.isFinite(arcData.radius) || arcData.radius <= 0 ||
            !Number.isFinite(arcData.startAngle) ||
            !Number.isFinite(arcData.sweep) ||
            arcData.sweep <= 1e-8) return false;

        // Project the pick onto the displayed curve to obtain a stable
        // parameter along the true circle, not an arbitrary chord index.
        const metrics = pathMetrics(points);
        let nearest = null;
        for (let i = 0; i < points.length - 1; i += 1) {
            const projection = projectPointToSegment(clickPoint, points[i], points[i + 1]);
            const along = metrics.cumulative[i] +
                (metrics.cumulative[i + 1] - metrics.cumulative[i]) * projection.t;
            if (!nearest || projection.distance < nearest.distance) {
                nearest = { distance: projection.distance, along };
            }
        }
        if (!nearest || metrics.total <= 1e-10) return false;
        // Use the cursor's closest projection on the actual displayed path
        // to select the interval. Raw cursor-angle conversion can jump to a
        // different interval when the cursor is offset from the arc or the
        // arc crosses the angular 0/2π seam.
        const clickProgress = Math.max(0, Math.min(
            arcData.sweep,
            (nearest.along / metrics.total) * arcData.sweep
        ));

        const hits = [];
        boundarySegments.forEach(segment => {
            if (segment.object === target) return;
            circleSegmentIntersectionsInPlane(
                new THREE.Vector3(
                    arcData.center.x,
                    arcData.center.y,
                    arcData.center.z || 0
                ),
                arcData.radius,
                segment.a,
                segment.b,
                arcData.axesU,
                arcData.axesV
            ).forEach(point => {
                const delta = point.clone().sub(new THREE.Vector3(
                    arcData.center.x,
                    arcData.center.y,
                    arcData.center.z || 0
                ));
                const axisU = normalizedAxis(
                    arcData.axesU, new THREE.Vector3(1, 0, 0)
                );
                const axisV = normalizedAxis(
                    arcData.axesV, new THREE.Vector3(0, 1, 0)
                );
                const angle = Math.atan2(delta.dot(axisV), delta.dot(axisU));
                const progress = normalizeAngle(
                    arcData.direction * (angle - arcData.startAngle)
                );
                if (progress < -1e-7 || progress > arcData.sweep + 1e-7) return;
                if (hits.some(hit => Math.abs(hit.progress - progress) < 1e-7 ||
                    hit.point.distanceTo(point) < 1e-6)) return;
                hits.push({
                    progress: Math.max(0, Math.min(arcData.sweep, progress)),
                    point
                });
            });
        });

        hits.sort((a, b) => a.progress - b.progress);
        if (!hits.length) return false;

        const fullCircle = isOriginalCircle;
        const eps = 1e-7;
        let pieces = [];

        if (fullCircle) {
            if (hits.length < 2) return false;

            let previous = null;
            let next = null;
            for (const hit of hits) {
                if (hit.progress <= clickProgress + eps) previous = hit;
                if (hit.progress > clickProgress + eps) {
                    next = hit;
                    break;
                }
            }
            if (!previous) previous = hits[hits.length - 1];
            if (!next) next = hits[0];

            let keepStart = next.progress;
            let keepEnd = previous.progress;
            if (keepEnd <= keepStart + eps) keepEnd += TWO_PI;

            // One continuous remaining arc, regenerated from the analytic
            // circle definition to eliminate accumulated chord gaps.
            const wrappedStart = keepStart % TWO_PI;
            const remainingSweep = keepEnd - keepStart;
            pieces.push(createArcPiece(
                target, arcData, wrappedStart, wrappedStart + remainingSweep
            ));
        } else {
            // For an already-open arc, TRIM may leave one or two disconnected
            // retained portions. Each retained portion becomes its own single
            // continuous ARC-backed entity, never a broken multi-run polyline.
            const interiorHits = hits.filter(hit =>
                hit.progress > eps && hit.progress < arcData.sweep - eps
            );

            let previous = null;
            let next = null;
            for (const hit of interiorHits) {
                if (hit.progress <= clickProgress + eps) previous = hit;
                if (hit.progress > clickProgress + eps) {
                    next = hit;
                    break;
                }
            }

            if (previous && next) {
                // The clicked interval between two crossings is removed;
                // retain the left and right continuous arc portions.
                if (previous.progress > eps) {
                    pieces.push(createArcPiece(target, arcData, 0, previous.progress));
                }
                if (next.progress < arcData.sweep - eps) {
                    pieces.push(createArcPiece(
                        target, arcData, next.progress, arcData.sweep
                    ));
                }
            } else if (next) {
                // Clicked portion is before the first crossing.
                pieces.push(createArcPiece(
                    target, arcData, next.progress, arcData.sweep
                ));
            } else if (previous) {
                // Clicked portion is after the last crossing.
                pieces.push(createArcPiece(target, arcData, 0, previous.progress));
            } else {
                return false;
            }
        }

        pieces = pieces.filter(Boolean);
        if (!pieces.length) return false;

        context.removeEntity(target);
        pieces.forEach(entity => context.addEntity(entity, false));
        return { replacements: pieces };
    }


    function trimAt(context, target, clickPoint, boundaries) {
        if (!target || !clickPoint) return false;

        const points = pointFromGeometry(target);
        if (points.length < 2) return false;

        const { cumulative, total } = pathMetrics(points);
        if (total <= 1e-10) return false;

        const first = points[0];
        const last = points[points.length - 1];
        const isClosed = (
            target.userData &&
            (target.userData.type === 'circle' ||
                target.userData.type === 'rect' ||
                target.userData.closed === true ||
                target.userData.isClosed === true)
        ) || first.distanceTo(last) <= 1e-7;

        // Project the cursor onto the closest part of the complete target path.
        // This identifies the clicked segment reliably for both coarse and
        // sampled geometry (including circles).
        let nearestProjection = null;
        for (let i = 0; i < points.length - 1; i += 1) {
            const projection = projectPointToSegment(clickPoint, points[i], points[i + 1]);
            if (!nearestProjection || projection.distance < nearestProjection.distance) {
                nearestProjection = {
                    index: i,
                    t: projection.t,
                    point: projection.point,
                    distance: projection.distance,
                    pathDistance: cumulative[i] +
                        (cumulative[i + 1] - cumulative[i]) * projection.t
                };
            }
        }
        if (!nearestProjection) return false;

        const boundarySegments = segments((boundaries || []).filter(object =>
            object && object !== target
        ));

        // Circles and previously trimmed circular arcs are handled as
        // analytic circular curves. This avoids treating each sampled chord
        // as a separate editable segment and makes repeated TRIM reliable.
        const circularResult = trimCircularCurve(
            context, target, points, clickPoint, boundarySegments
        );
        if (circularResult !== null) return circularResult;

        // AutoCAD-style segment erase: if no cutting boundary is available,
        // or the clicked segment has no intersection with any boundary, remove
        // the clicked segment itself. A closed rectangle becomes an open
        // polyline; an interior segment of an open polyline splits it into two
        // separate polylines rather than drawing an unwanted bridge.
        if (!boundarySegments.length) {
            return removeClickedSegment(
                context, target, points, nearestProjection.index, isClosed
            );
        }

        // Gather intersections along the ENTIRE target path, not only the
        // sampled segment closest to the cursor. This is essential for circles
        // and closed polylines, where the two intersections are far apart.
        const hits = [];
        const dedupeTolerance = Math.max(1e-7, total * 1e-9);

        for (let i = 0; i < points.length - 1; i += 1) {
            const a = points[i];
            const b = points[i + 1];
            const segmentLength = cumulative[i + 1] - cumulative[i];
            if (segmentLength <= 1e-12) continue;

            boundarySegments.forEach(boundary => {
                const hit = intersect(a, b, boundary.a, boundary.b);
                if (!hit) return;

                const pathDistance = cumulative[i] + hit.t * segmentLength;
                const duplicate = hits.some(existing => {
                    const direct = Math.abs(existing.pathDistance - pathDistance);
                    const wrapped = isClosed
                        ? Math.min(direct, Math.abs(total - direct))
                        : direct;
                    return wrapped <= dedupeTolerance ||
                        existing.point.distanceTo(hit.point) <= 1e-7;
                });
                if (!duplicate) {
                    hits.push({
                        pathDistance,
                        point: hit.point.clone()
                    });
                }
            });
        }

        hits.sort((a, b) => a.pathDistance - b.pathDistance);



        // Segment-local TRIM:
        // The user picks ONE constituent segment of a LINE/POLYLINE/RECT.
        // Its two endpoints (including polyline junctions) are always trim
        // boundaries. Only intersections lying on this picked segment are
        // added as further boundaries. Never use intersections on neighbouring
        // segments to decide which portion of this segment to remove.
        const pickedIndex = nearestProjection.index;
        const segmentStart = cumulative[pickedIndex];
        const segmentEnd = cumulative[pickedIndex + 1];
        const segmentLength = segmentEnd - segmentStart;
        if (segmentLength <= 1e-12) return false;

        const localHits = hits
            .filter(hit =>
                hit.pathDistance >= segmentStart - dedupeTolerance &&
                hit.pathDistance <= segmentEnd + dedupeTolerance
            )
            .map(hit => ({
                distance: Math.max(
                    segmentStart,
                    Math.min(segmentEnd, hit.pathDistance)
                ),
                point: hit.point.clone()
            }))
            .sort((a, b) => a.distance - b.distance);

        // Merge duplicate hits at the same point (often reported by both
        // segments of a cutting polyline or at a shared vertex).
        const localEvents = [{ distance: segmentStart, endpoint: true }];
        localHits.forEach(hit => {
            const previous = localEvents[localEvents.length - 1];
            if (Math.abs(hit.distance - previous.distance) > dedupeTolerance) {
                localEvents.push(hit);
            }
        });
        if (Math.abs(localEvents[localEvents.length - 1].distance - segmentEnd) >
            dedupeTolerance) {
            localEvents.push({ distance: segmentEnd, endpoint: true });
        } else {
            localEvents[localEvents.length - 1].distance = segmentEnd;
            localEvents[localEvents.length - 1].endpoint = true;
        }

        // If the picked segment has no interior crossing, its endpoints/
        // adjacent-segment junctions form the only interval. Clicking that
        // segment removes only that segment; all neighbouring segments remain.
        const hasInteriorCrossing = localEvents.some(event =>
            !event.endpoint &&
            event.distance > segmentStart + dedupeTolerance &&
            event.distance < segmentEnd - dedupeTolerance
        );
        if (!hasInteriorCrossing) {
            return removeClickedSegment(
                context, target, points, pickedIndex, isClosed
            );
        }

        const clickDistance = Math.max(
            segmentStart,
            Math.min(segmentEnd, nearestProjection.pathDistance)
        );

        // Pick exactly one interval between adjacent boundaries on this
        // segment. If the click lands numerically on a boundary, choose the
        // shorter neighbouring interval to avoid deleting both.
        let eventIndex = -1;
        for (let i = 0; i < localEvents.length - 1; i += 1) {
            const left = localEvents[i].distance;
            const right = localEvents[i + 1].distance;
            if (clickDistance >= left - dedupeTolerance &&
                clickDistance <= right + dedupeTolerance) {
                eventIndex = i;
                break;
            }
        }
        if (eventIndex < 0) return false;

        let cutStart = localEvents[eventIndex].distance;
        let cutEnd = localEvents[eventIndex + 1].distance;
        if (eventIndex > 0 &&
            Math.abs(clickDistance - cutStart) <= dedupeTolerance) {
            const previousLength =
                cutStart - localEvents[eventIndex - 1].distance;
            const nextLength = cutEnd - cutStart;
            if (previousLength < nextLength) {
                cutEnd = cutStart;
                cutStart = localEvents[eventIndex - 1].distance;
            }
        }
        if (cutEnd - cutStart <= dedupeTolerance) return false;

        if (isClosed) {
            // Remove the selected interval from this one edge. The rest of
            // the closed perimeter, including every neighbouring edge, stays
            // connected as one open polyline.
            const remaining = extractPathInterval(
                points,
                cumulative,
                cutEnd,
                cutStart + total,
                total,
                true
            );
            if (remaining.length < 2) return false;
            return setGeometryPoints(target, remaining);
        }

        // Open polyline: keep the prefix and suffix as separate entities when
        // removing an interval from an interior segment. The other source
        // segments are included unchanged in their respective runs.
        const leftRun = cutStart > dedupeTolerance
            ? extractPathInterval(
                points, cumulative, 0, cutStart, total, false
            )
            : [];
        const rightRun = cutEnd < total - dedupeTolerance
            ? extractPathInterval(
                points, cumulative, cutEnd, total, total, false
            )
            : [];
        const keptRuns = [leftRun, rightRun].filter(run => run.length >= 2);

        if (!keptRuns.length) {
            context.removeEntity(target);
            return { replacements: [] };
        }
        if (keptRuns.length === 1) {
            return setGeometryPoints(target, keptRuns[0]);
        }

        const replacements = keptRuns
            .map(run => makeTrimPolylineLike(target, run))
            .filter(Boolean);
        if (replacements.length !== keptRuns.length) return false;

        context.removeEntity(target);
        replacements.forEach(entity => context.addEntity(entity, false));
        return { replacements };

    }

    function setExtendedGeometry(target, points) {
        if (!target || !target.geometry || !Array.isArray(points) || points.length < 2) {
            return false;
        }

        const originalType = target.userData && target.userData.type;
        const nextGeometry = new THREE.BufferGeometry().setFromPoints(points);
        nextGeometry.computeBoundingSphere();

        target.geometry.dispose();
        target.geometry = nextGeometry;

        if (!target.userData) target.userData = {};
        target.userData.type = originalType === 'line' ? 'line' : 'polyline';
        target.userData.entityKind = target.userData.type;
        if (target.userData.arcData) target.userData.curveType = 'arc';
        target.userData.closed = false;
        target.userData.isClosed = false;
        target.userData.points = points.map(point => ({
            x: point.x,
            y: point.y,
            z: point.z || 0
        }));
        delete target.userData.center;
        delete target.userData.radius;
        return true;
    }

    function normalizeAngle(angle) {
        const full = Math.PI * 2;
        return ((angle % full) + full) % full;
    }

    function intersectCircleWithSegment(center, radius, a, b) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const fx = a.x - center.x;
        const fy = a.y - center.y;
        const aa = dx * dx + dy * dy;
        if (aa < 1e-14) return [];

        const bb = 2 * (fx * dx + fy * dy);
        const cc = fx * fx + fy * fy - radius * radius;
        const discriminant = bb * bb - 4 * aa * cc;
        if (discriminant < -1e-9) return [];

        const root = Math.sqrt(Math.max(0, discriminant));
        const roots = discriminant <= 1e-9
            ? [-bb / (2 * aa)]
            : [(-bb - root) / (2 * aa), (-bb + root) / (2 * aa)];

        return roots
            .filter(t => t >= -1e-9 && t <= 1 + 1e-9)
            .map(t => {
                const clamped = Math.max(0, Math.min(1, t));
                return new THREE.Vector3(
                    a.x + dx * clamped,
                    a.y + dy * clamped,
                    center.z || 0
                );
            });
    }

    function extendTrimmedArc(context, target, points, clickPoint, boundaries) {
        const arc = target.userData && target.userData.arcData;
        if (!arc || !arc.center || !Number.isFinite(arc.radius) || arc.radius <= 0) {
            return null;
        }

        const center = new THREE.Vector3(arc.center.x, arc.center.y, arc.center.z || 0);
        const radius = arc.radius;
        const direction = arc.direction === -1 ? -1 : 1;
        const full = Math.PI * 2;
        const startAngle = arc.startAngle;
        const sweep = Math.max(0, Math.min(full, arc.sweep));
        const endAngle = startAngle + direction * sweep;

        const metrics = pathMetrics(points);
        let nearest = null;
        for (let i = 0; i < points.length - 1; i += 1) {
            const projection = projectPointToSegment(clickPoint, points[i], points[i + 1]);
            const along = metrics.cumulative[i] +
                (metrics.cumulative[i + 1] - metrics.cumulative[i]) * projection.t;
            if (!nearest || projection.distance < nearest.distance) {
                nearest = { distance: projection.distance, along };
            }
        }
        if (!nearest) return false;

        const extendStart = nearest.along <= metrics.total - nearest.along;
        const referenceAngle = extendStart ? startAngle : endAngle;
        const candidates = [];

        segments(boundaries || []).forEach(segment => {
            intersectCircleWithSegment(center, radius, segment.a, segment.b)
                .forEach(point => {
                    const angle = Math.atan2(point.y - center.y, point.x - center.x);
                    const travel = extendStart
                        ? normalizeAngle(direction * (referenceAngle - angle))
                        : normalizeAngle(direction * (angle - referenceAngle));
                    if (travel <= 1e-6 || travel >= full - sweep + 1e-6) return;
                    if (candidates.some(item => item.point.distanceTo(point) < 1e-6)) return;
                    candidates.push({ point, angle, travel });
                });
        });

        if (!candidates.length) {
            // No external cutting edge: EXTEND may close a trimmed circle by
            // continuing the analytic arc through its remaining gap until
            // its two ends meet. This is a true circle restoration, not a
            // straight chord between sampled points.
            if (sweep >= full - 1e-6 || arc.sourceType !== 'circle') {
                return false;
            }

            // Match draw/circle.js exactly: 64 equal segments, starting at
            // angle zero in the original drawing-plane U/V basis. Starting
            // at the trimmed arc's endpoint would rotate the inscribed
            // 64-gon and create a visible chord-to-chord gap against a
            // geometrically identical original circle.
            const sampleCount = 64;
            const axes = deriveCircleAxes(
                points, center, radius, arc.axesU, arc.axesV
            );
            const closedPoints = [];
            for (let i = 0; i <= sampleCount; i += 1) {
                const angle = (i / sampleCount) * full;
                closedPoints.push(
                    center.clone()
                        .addScaledVector(axes.u, Math.cos(angle) * radius)
                        .addScaledVector(axes.v, Math.sin(angle) * radius)
                );
            }

            const changed = setExtendedGeometry(target, closedPoints);
            if (!changed) return false;

            // Restore the native circle entity contract so circle grips,
            // selection, save/load and downstream circle tools recognise it.
            target.userData.type = 'circle';
            target.userData.entityKind = 'circle';
            target.userData.center = {
                x: center.x, y: center.y, z: center.z
            };
            target.userData.radius = radius;
            const circleAxes = deriveCircleAxes(
                closedPoints, center, radius, arc.axesU, arc.axesV
            );
            target.userData.circleAxesU = axisRecord(circleAxes.u);
            target.userData.circleAxesV = axisRecord(circleAxes.v);
            target.userData.closed = true;
            target.userData.isClosed = true;
            delete target.userData.arcData;
            delete target.userData.curveType;
            return true;
        }
        candidates.sort((a, b) => a.travel - b.travel);
        const hit = candidates[0];
        const sampleCount = Math.max(1, Math.ceil(hit.travel / (full / 64)));
        const updated = [];

        if (extendStart) {
            for (let i = sampleCount; i >= 1; i -= 1) {
                const angle = startAngle - direction * hit.travel * (i / sampleCount);
                updated.push(new THREE.Vector3(
                    center.x + Math.cos(angle) * radius,
                    center.y + Math.sin(angle) * radius,
                    center.z
                ));
            }
            points.forEach(point => updated.push(point.clone()));
        } else {
            points.forEach(point => updated.push(point.clone()));
            for (let i = 1; i <= sampleCount; i += 1) {
                const angle = endAngle + direction * hit.travel * (i / sampleCount);
                updated.push(new THREE.Vector3(
                    center.x + Math.cos(angle) * radius,
                    center.y + Math.sin(angle) * radius,
                    center.z
                ));
            }
        }

        const changed = setExtendedGeometry(target, updated);
        if (!changed) return false;
        target.userData.arcData = {
            ...arc,
            startAngle: extendStart ? startAngle - direction * hit.travel : startAngle,
            sweep: sweep + hit.travel
        };
        return true;
    }

    function extendAt(context, target, clickPoint, boundaries, pickTolerance, options = {}) {
        const points = pointFromGeometry(target);
        if (points.length < 2 || !clickPoint) return false;

        if (target.userData && target.userData.arcData) {
            const arcResult = extendTrimmedArc(context, target, points, clickPoint, boundaries);
            if (arcResult !== null) return arcResult;
        }

        const liveObjects = context.getObjects();
        const validBoundaries = (boundaries || []).filter(object =>
            object && object !== target && liveObjects.includes(object)
        );
        if (!validBoundaries.length) return false;

        // EXTEND operates on an open curve's terminal ends. A closed rectangle
        // must first be opened by TRIM; a trimmed circle is an open polyline arc.
        const closureTolerance = Math.max(1e-7,
            (context.getPickTolerance ? context.getPickTolerance(0.01) : 0.01) * 1e-4
        );
        if (points[0].distanceTo(points[points.length - 1]) <= closureTolerance) {
            return false;
        }

        const metrics = pathMetrics(points);
        if (metrics.total <= 1e-10) return false;

        // Find the cursor's closest location along the entire source curve.
        // The nearer path end is the only endpoint eligible for extension.
        let nearest = null;
        for (let i = 0; i < points.length - 1; i += 1) {
            const projected = projectPointToSegment(clickPoint, points[i], points[i + 1]);
            const along = metrics.cumulative[i] +
                (metrics.cumulative[i + 1] - metrics.cumulative[i]) * projected.t;
            if (!nearest || projected.distance < nearest.distance) {
                nearest = { index: i, t: projected.t, distance: projected.distance, along };
            }
        }
        if (!nearest) return false;

        const distanceToStart = nearest.along;
        const distanceToEnd = metrics.total - nearest.along;
        const extendStart = distanceToStart <= distanceToEnd;

        // Tangent at the selected terminal endpoint defines the extension ray.
        // This is critical for polylines and trimmed circles: never extend an
        // arbitrary interior segment or move an unrelated vertex.
        const endpointIndex = extendStart ? 0 : points.length - 1;
        const adjacentIndex = extendStart ? 1 : points.length - 2;
        const endpoint = points[endpointIndex];
        const adjacent = points[adjacentIndex];
        let dx = extendStart
            ? endpoint.x - adjacent.x
            : endpoint.x - adjacent.x;
        let dy = extendStart
            ? endpoint.y - adjacent.y
            : endpoint.y - adjacent.y;
        const tangentLength = Math.hypot(dx, dy);
        if (tangentLength < 1e-10) return false;
        dx /= tangentLength;
        dy /= tangentLength;

        // Use analytic circle intersections for CIRCLE boundaries. Their
        // rendered geometry is tessellated into short chords; intersecting
        // those chords can stop EXTEND at the near-side approximation instead
        // of the exact far-side circle intersection.
        const circleBoundaries = validBoundaries.filter(object =>
            object.userData && object.userData.type === 'circle' &&
            object.userData.center && Number.isFinite(Number(object.userData.radius))
        );
        const nonCircleBoundaries = validBoundaries.filter(object =>
            !circleBoundaries.includes(object)
        );
        const boundarySegments = segments(nonCircleBoundaries);

        // AutoCAD-style self-boundary support:
        // include all segments of this same open shape EXCEPT the one
        // directly attached to the endpoint being extended. The opposite
        // terminal segment is a valid boundary (essential for U-shaped
        // trimmed rectangles); excluding both terminal segments prevents
        // those shapes from ever closing.
        const ownSegments = segments([target]);
        ownSegments.forEach((segment, index) => {
            const isSourceSegment = extendStart
                ? index === 0
                : index === ownSegments.length - 1;
            if (isSourceSegment) return;
            boundarySegments.push({
                ...segment,
                selfBoundary: true,
                segmentIndex: index
            });
        });

        if (!boundarySegments.length && !circleBoundaries.length) return false;

        const cross2 = (ax, ay, bx, by) => ax * by - ay * bx;
        const hits = [];

        // Exact ray/circle intersections. Both positive roots are retained:
        // in explicit boundary-pick mode the user may request the far side of
        // a circle, while quick mode still takes the first boundary ahead.
        circleBoundaries.forEach(circle => {
            const centerData = circle.userData.center;
            const center = centerData.isVector3
                ? centerData
                : new THREE.Vector3(
                    Number(centerData.x),
                    Number(centerData.y),
                    Number(centerData.z || 0)
                );
            const radius = Number(circle.userData.radius);
            if (![center.x, center.y, center.z, radius].every(Number.isFinite) || radius <= 0) {
                return;
            }

            const mx = endpoint.x - center.x;
            const my = endpoint.y - center.y;
            const b = mx * dx + my * dy;
            const c = mx * mx + my * my - radius * radius;
            const discriminant = b * b - c;
            if (discriminant < -1e-9) return;

            const root = Math.sqrt(Math.max(0, discriminant));
            const distances = [-b - root, -b + root];
            distances.forEach(rayDistance => {
                if (rayDistance <= 1e-7) return;
                const hit = new THREE.Vector3(
                    endpoint.x + dx * rayDistance,
                    endpoint.y + dy * rayDistance,
                    endpoint.z
                );
                if (!hits.some(existing => existing.point.distanceTo(hit) <= 1e-7)) {
                    hits.push({ point: hit, distance: rayDistance, boundary: circle, analytic: true });
                }
            });
        });

        // Cast a ray from the actual terminal endpoint, outward along its
        // terminal tangent. For the start endpoint, p0-p1 is outward; for the
        // end endpoint, pn-p(n-1) is outward.
        boundarySegments.forEach(segment => {
            if (segment.object === target && !segment.selfBoundary) return;
            const sx = segment.b.x - segment.a.x;
            const sy = segment.b.y - segment.a.y;
            const qx = segment.a.x - endpoint.x;
            const qy = segment.a.y - endpoint.y;
            const denominator = cross2(dx, dy, sx, sy);
            if (Math.abs(denominator) < 1e-12) return;

            const rayDistance = cross2(qx, qy, sx, sy) / denominator;
            const segmentT = cross2(qx, qy, dx, dy) / denominator;
            if (rayDistance <= 1e-7) return;
            if (segmentT < -1e-9 || segmentT > 1 + 1e-9) return;

            const hit = new THREE.Vector3(
                endpoint.x + dx * rayDistance,
                endpoint.y + dy * rayDistance,
                endpoint.z
            );
            if (hits.some(existing => existing.point.distanceTo(hit) <= 1e-7)) return;
            hits.push({ point: hit, distance: rayDistance });
        });

        if (!hits.length) return false;
        hits.sort((a, b) => a.distance - b.distance);

        // Explicit boundary-pick EXTEND honours preferFarthest so a ray
        // passing through a circle can reach its opposite intersection.
        // Quick mode (preferFarthest=false) continues to use the first hit.
        const selectedHit = options.preferFarthest
            ? hits[hits.length - 1]
            : hits[0];

        const updated = points.map(point => point.clone());
        updated[endpointIndex] = selectedHit.point;
        return setExtendedGeometry(target, updated);
    }

    global.CADModifyUtils = {
        selected,
        cloneForPreview,
        disposePreview,
        applyAndRecord,
        pointFromGeometry,
        setGeometryPoints,
        segments,
        distanceToSegment,
        findObjectAtPoint,
        trimAt,
        extendAt
    };
})(window);
