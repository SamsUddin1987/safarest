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

        return sourceObjects.map(source => {
            const copy = context.cloneObject(source);
            const materials = Array.isArray(copy.material)
                ? copy.material
                : [copy.material];

            materials.forEach(material => {
                if (!material) return;
                material.transparent = true;
                material.opacity = 0.68;
                material.depthWrite = false;
                material.depthTest = true;
                if (material.color) material.color.setHex(0x00e5ff);
            });

            scene.add(copy);
            return copy;
        });
    }

    function disposePreview(context, objects) {
        const scene = context.getScene();

        (objects || []).forEach(object => {
            scene.remove(object);
            object.traverse(child => {
                if (child.geometry) child.geometry.dispose();
                if (child.material) {
                    if (Array.isArray(child.material)) child.material.forEach(material => { if (material.map) material.map.dispose(); material.dispose(); });
                    else { if (child.material.map) child.material.map.dispose(); child.material.dispose(); }
                }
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

        object.geometry.dispose();
        object.geometry = new THREE.BufferGeometry().setFromPoints(points);
        object.geometry.computeBoundingSphere();

        if (object.userData) {
            object.userData.points = points.map(point => ({
                x: point.x,
                y: point.y,
                z: point.z
            }));
            // Trimming a closed primitive produces an open polyline fragment.
            // Do not leave stale circle/rectangle/closed flags on the result.
            object.userData.type = 'polyline';
            object.userData.entityKind = 'polyline';
            object.userData.closed = false;
            object.userData.isClosed = false;
            delete object.userData.center;
            delete object.userData.radius;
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
        const geometry = new THREE.BufferGeometry().setFromPoints(points);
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

    function buildArcPoints(center, radius, startAngle, sweep, direction) {
        const count = Math.max(1, Math.ceil(
            Math.abs(sweep) / (TWO_PI / ARC_SEGMENTS_PER_TURN)
        ));
        const points = [];
        for (let i = 0; i <= count; i += 1) {
            const angle = startAngle + direction * sweep * (i / count);
            points.push(new THREE.Vector3(
                center.x + Math.cos(angle) * radius,
                center.y + Math.sin(angle) * radius,
                center.z || 0
            ));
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
            arcData.direction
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
            workPlane: data.workPlane || 'XY'
        };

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
        const clickProgress = Math.max(0, Math.min(
            arcData.sweep,
            (nearest.along / metrics.total) * arcData.sweep
        ));

        const hits = [];
        boundarySegments.forEach(segment => {
            if (segment.object === target) return;
            circleSegmentIntersections(
                arcData.center, arcData.radius, segment.a, segment.b
            ).forEach(point => {
                const angle = Math.atan2(
                    point.y - arcData.center.y,
                    point.x - arcData.center.x
                );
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

        // AutoCAD TRIM acts on the exact segment picked by the user. An
        // intersection elsewhere on the same rectangle/polyline must not
        // influence trimming of this segment. Filter to the picked segment.
        const pickedSegmentStart = cumulative[nearestProjection.index];
        const pickedSegmentEnd = cumulative[nearestProjection.index + 1];
        const pickedSegmentHits = hits.filter(hit =>
            hit.pathDistance >= pickedSegmentStart - 1e-8 &&
            hit.pathDistance <= pickedSegmentEnd + 1e-8
        );

        if (!pickedSegmentHits.length) {
            // No cutting boundary intersects the clicked segment: remove that
            // segment itself, regardless of intersections on other sides.
            return removeClickedSegment(
                context, target, points, nearestProjection.index, isClosed
            );
        }

        if (isClosed) {
            // AutoCAD-style TRIM removes only the perimeter portion containing
            // the pick point. With two or more intersections, trim between the
            // adjacent intersections. With a single intersection on a polygon
            // (RECTANGLE/closed polyline), trim from that intersection to the
            // adjacent vertex on the side where the user clicked.
            const clickDistance = nearestProjection.pathDistance;
            let keepStart;
            let keepEnd;

            if (pickedSegmentHits.length >= 2) {
                let previous = null;
                let next = null;

                for (const hit of pickedSegmentHits) {
                    if (hit.pathDistance <= clickDistance + 1e-8) previous = hit;
                    if (hit.pathDistance > clickDistance + 1e-8) {
                        next = hit;
                        break;
                    }
                }
                if (!previous) previous = pickedSegmentHits[pickedSegmentHits.length - 1];
                if (!next) next = pickedSegmentHits[0];

                // Keep the complementary path: start at the intersection
                // after the clicked interval and finish at the one before it.
                keepStart = next.pathDistance;
                keepEnd = previous.pathDistance;
                if (keepEnd <= keepStart + 1e-8) keepEnd += total;
            } else if (
                pickedSegmentHits.length === 1 &&
                target.userData &&
                target.userData.type !== 'circle'
            ) {
                const hitDistance = pickedSegmentHits[0].pathDistance;
                const segmentStart = cumulative[nearestProjection.index];
                const segmentEnd = cumulative[nearestProjection.index + 1];

                // If the pick is before the crossing, remove vertex -> crossing.
                // If it is after the crossing, remove crossing -> next vertex.
                // The remaining closed path is kept as one open polyline.
                let cutStart;
                let cutEnd;
                if (clickDistance < hitDistance - 1e-8) {
                    cutStart = segmentStart;
                    cutEnd = hitDistance;
                } else if (clickDistance > hitDistance + 1e-8) {
                    cutStart = hitDistance;
                    cutEnd = segmentEnd;
                } else {
                    const distanceToStart = Math.abs(hitDistance - segmentStart);
                    const distanceToEnd = Math.abs(segmentEnd - hitDistance);
                    if (distanceToStart <= distanceToEnd) {
                        cutStart = segmentStart;
                        cutEnd = hitDistance;
                    } else {
                        cutStart = hitDistance;
                        cutEnd = segmentEnd;
                    }
                }

                keepStart = cutEnd;
                keepEnd = cutStart + total;
            } else {
                // A single hit on a sampled circle has no meaningful user
                // vertex adjacent to it; do not guess and remove an arbitrary arc.
                return false;
            }

            const remaining = [pointAtPathDistance(
                points, cumulative, keepStart, total, true
            )];

            // Rectangle/circle geometry is an ordered closed path whose final
            // vertex duplicates its first. Include every original corner/sample
            // between the two cut points, unwrapping once across the seam.
            const uniqueVertexCount = points.length - 1;
            const vertexEvents = [];
            for (let cycle = 0; cycle <= 1; cycle += 1) {
                const seamDistance = cycle * total;
                if (seamDistance > keepStart + 1e-8 &&
                    seamDistance < keepEnd - 1e-8) {
                    vertexEvents.push({ distance: seamDistance, point: points[0] });
                }
                for (let i = 1; i < uniqueVertexCount; i += 1) {
                    const distance = cumulative[i] + cycle * total;
                    if (distance > keepStart + 1e-8 &&
                        distance < keepEnd - 1e-8) {
                        vertexEvents.push({ distance, point: points[i] });
                    }
                }
            }

            vertexEvents.sort((a, b) => a.distance - b.distance);
            vertexEvents.forEach(event => remaining.push(event.point.clone()));
            remaining.push(pointAtPathDistance(
                points, cumulative, keepEnd, total, true
            ));

            const cleanRemaining = [];
            remaining.forEach(point => {
                if (!cleanRemaining.length ||
                    cleanRemaining[cleanRemaining.length - 1].distanceTo(point) > 1e-7) {
                    cleanRemaining.push(point);
                }
            });

            if (cleanRemaining.length < 2) return false;
            return setGeometryPoints(target, cleanRemaining);
        }

        // Open LINE/POLYLINE: retain the established endpoint-trimming
        // behaviour, but select the closest intersection on the clicked
        // segment. This avoids changing the behaviour of ordinary line trims.
        const clickedSegmentIndex = nearestProjection.index;
        const segmentStart = cumulative[clickedSegmentIndex];
        const segmentEnd = cumulative[clickedSegmentIndex + 1];
        const segmentHits = pickedSegmentHits.filter(hit =>
            hit.pathDistance >= segmentStart - 1e-8 &&
            hit.pathDistance <= segmentEnd + 1e-8
        );
        if (!segmentHits.length) return false;

        const nearestHit = segmentHits.reduce((best, hit) => {
            const distance = hit.point.distanceTo(clickPoint);
            return !best || distance < best.distance
                ? { ...hit, distance }
                : best;
        }, null);

        const a = points[clickedSegmentIndex];
        const b = points[clickedSegmentIndex + 1];
        // TRIM removes the side of the cutting boundary where the user
        // clicked. Determine the side from the cursor's projected path
        // position relative to the actual intersection, not from the segment
        // midpoint or the relative distances to its endpoints.
        const clickIsBeforeBoundary =
            nearestProjection.pathDistance < nearestHit.pathDistance;

        const remainingPoints = clickIsBeforeBoundary
            ? [nearestHit.point, ...points.slice(clickedSegmentIndex + 1)]
            : [...points.slice(0, clickedSegmentIndex + 1), nearestHit.point];

        return setGeometryPoints(target, remainingPoints);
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

        if (!candidates.length) return false;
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

        const boundarySegments = segments(validBoundaries);
        if (!boundarySegments.length) return false;

        const cross2 = (ax, ay, bx, by) => ax * by - ay * bx;
        const hits = [];

        // Cast a ray from the actual terminal endpoint, outward along its
        // terminal tangent. For the start endpoint, p0-p1 is outward; for the
        // end endpoint, pn-p(n-1) is outward.
        boundarySegments.forEach(segment => {
            if (segment.object === target) return;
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

        const updated = points.map(point => point.clone());
        updated[endpointIndex] = hits[0].point;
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
