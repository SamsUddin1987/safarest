/**
 * SAFAR EDGE — DETAILED SHUTTERING TAKEOFF
 * Builds grouped face measurements from the actual extruded profile boundary.
 * Separate from concrete volume takeoff. No CAD geometry is modified.
 */
(function (global) {
    'use strict';

    const VERSION = '20261221-rcc-slab-beam-wall-contact-worldbounds-5';
    const HEADERS = [
        'Sl No', 'Description', 'Nos', 'Nos (Factor)', 'Length', 'Width',
        'Height', 'Quantity', 'Unit', 'Remarks'
    ];
    const UNIT_FACTORS = { mm: 1, cm: 10, m: 1000, inch: 25.4, ft: 304.8 };
    const AREA_UNITS = { mm: 'mm²', cm: 'cm²', m: 'm²', inch: 'in²', ft: 'ft²' };
    const STORAGE_UNIT = 'safaredge.cad.measurements.outputUnit';
    const TOLERANCE_MM = 0.01;

    function objects() {
        if (!global.CAD || typeof global.CAD.createContext !== 'function') {
            throw new Error('CAD context is unavailable.');
        }
        const ctx = global.CAD.createContext();
        return ctx && typeof ctx.getObjects === 'function' ? (ctx.getObjects() || []) : [];
    }

    function normalize(value) {
        return String(value || '').toLowerCase().replace(/[_-]+/g, ' ')
            .replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
    }

    function classify(object) {
        if (global.SafarEdgeShuttering &&
            typeof global.SafarEdgeShuttering.classifyMember === 'function') {
            return global.SafarEdgeShuttering.classifyMember(object);
        }
        const data = object && object.userData || {};
        const value = normalize(data.shutteringMemberType || data.structuralMemberType ||
            data.memberType || data.layer || object && object.name);
        const known = ['column','beam','slab','footing','pile cap','pile_cap','wall',
            'shear wall','shear_wall','retaining wall','retaining_wall','parapet',
            'pedestal','raft','chajja','canopy','staircase','landing','ramp',
            'tie beam','tie_beam','plinth beam','plinth_beam','lintel'];
        const found = known.find(item => value === item || value.includes(item.replace('_',' ')));
        return { type: found ? found.replace(/ /g, '_') : 'unknown', source: 'fallback', confidence: found ? 0.6 : 0 };
    }

    function outputUnit() {
        let unit = 'm';
        try {
            const saved = String(global.localStorage.getItem(STORAGE_UNIT) || '').toLowerCase();
            if (UNIT_FACTORS[saved]) unit = saved;
        } catch (_) {}
        return unit;
    }

    function round(value, step) {
        const n = Number(value);
        if (!Number.isFinite(n)) return 0;
        const rounded = Math.round((n + Number.EPSILON) / step) * step;
        const decimals = Math.max(0, Math.min(8, String(step).split('.')[1]?.length || 0));
        return Number(rounded.toFixed(decimals));
    }

    function getProfilePlanDimensions(data) {
        const boundary = getBoundary(data);
        if (!boundary || boundary.length < 3) return null;

        // Use the authoritative 2D extrusion profile, not the tessellated
        // mesh's triangle vertices. Mesh tessellation can include bevels,
        // duplicated vertices and triangulation noise that inflate PCA bounds.
        const meanX = boundary.reduce((sum, p) => sum + p.x, 0) / boundary.length;
        const meanY = boundary.reduce((sum, p) => sum + p.y, 0) / boundary.length;
        let xx = 0, xy = 0, yy = 0;
        boundary.forEach(p => {
            const dx = p.x - meanX, dy = p.y - meanY;
            xx += dx * dx; xy += dx * dy; yy += dy * dy;
        });
        const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
        const ux = Math.cos(angle), uy = Math.sin(angle);
        const vx = -uy, vy = ux;
        let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
        boundary.forEach(p => {
            const dx = p.x - meanX, dy = p.y - meanY;
            const u = dx * ux + dy * uy;
            const v = dx * vx + dy * vy;
            minU = Math.min(minU, u); maxU = Math.max(maxU, u);
            minV = Math.min(minV, v); maxV = Math.max(maxV, v);
        });
        const dimensions = [maxU - minU, maxV - minV]
            .filter(value => Number.isFinite(value) && value > TOLERANCE_MM)
            .sort((a, b) => b - a);
        return dimensions.length >= 2
            ? { lengthMm: dimensions[0], widthMm: dimensions[1] }
            : null;
    }

    function getBeamPlanDimensionsFromEdges(data) {
        const boundary = getBoundary(data);
        if (!boundary || boundary.length < 4) return null;
        const lengths = [];
        for (let i = 0; i < boundary.length; i++) {
            const a = boundary[i], b = boundary[(i + 1) % boundary.length];
            const length = Math.hypot(b.x - a.x, b.y - a.y);
            if (length > TOLERANCE_MM) lengths.push(length);
        }
        if (lengths.length < 4) return null;
        // The detailed side-face schedule already uses these same profile
        // edge lengths. For a rectangular beam profile the two distinct
        // dimensions are the most frequent long and short edge lengths.
        const buckets = new Map();
        lengths.forEach(value => {
            const key = (Math.round(value * 100) / 100).toFixed(2);
            buckets.set(key, (buckets.get(key) || 0) + 1);
        });
        const dims = Array.from(buckets.keys()).map(Number).sort((a, b) => b - a);
        return dims.length >= 2 ? { lengthMm: dims[0], widthMm: dims[1] } : null;
    }

    function getBoundary(data) {
        const profile = data && data.measurementProfile;
        const points = profile && (Array.isArray(profile.boundary2D) ? profile.boundary2D :
            Array.isArray(profile.points) ? profile.points : null);
        if (!points || points.length < 4) return null;
        const result = points.map(p => ({
            x: Number(Array.isArray(p) ? p[0] : p && p.x),
            y: Number(Array.isArray(p) ? p[1] : p && p.y)
        }));
        if (result.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return null;
        if (Math.hypot(result[0].x - result[result.length - 1].x,
            result[0].y - result[result.length - 1].y) < TOLERANCE_MM) result.pop();
        return result.length >= 3 ? result : null;
    }


    function getCutoutBoundary(data) {
        const profile = data && data.measurementProfile;
        // Cutout work-plane origins are stored in drawing/world coordinates.
        // measurementProfile.points are the original profile coordinates;
        // boundary2D may be translated into a local measurement frame.
        const points = profile && (Array.isArray(profile.points) ? profile.points :
            Array.isArray(profile.boundary2D) ? profile.boundary2D : null);
        if (!points || points.length < 4) return null;
        const result = points.map(p => ({
            x: Number(Array.isArray(p) ? p[0] : p && p.x),
            y: Number(Array.isArray(p) ? p[1] : p && p.y)
        }));
        if (result.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return null;
        if (Math.hypot(result[0].x - result[result.length - 1].x,
            result[0].y - result[result.length - 1].y) < TOLERANCE_MM) result.pop();
        return result.length >= 3 ? result : null;
    }

    function getExtrusionHeight(data, object) {
        const candidates = [data.extrusionHeight, data.height,
            data.measurementProfile && data.measurementProfile.height];
        for (const value of candidates) {
            const n = Math.abs(Number(value));
            if (Number.isFinite(n) && n > TOLERANCE_MM) return n;
        }
        if (object && object.geometry && global.THREE && global.THREE.Box3) {
            object.updateWorldMatrix && object.updateWorldMatrix(true, false);
            const box = new global.THREE.Box3().setFromObject(object);
            const size = new global.THREE.Vector3();
            box.getSize(size);
            const n = Math.max(size.x, size.y, size.z);
            if (Number.isFinite(n) && n > TOLERANCE_MM) return n;
        }
        return 0;
    }

    function edgeRecords(boundary, height) {
        const edges = [];
        for (let i = 0; i < boundary.length; i++) {
            const a = boundary[i], b = boundary[(i + 1) % boundary.length];
            const length = Math.hypot(b.x - a.x, b.y - a.y);
            if (!(length > TOLERANCE_MM)) continue;
            edges.push({
                edgeIndex: i + 1,
                a: { x: a.x, y: a.y },
                b: { x: b.x, y: b.y },
                lengthMm: length,
                heightMm: height,
                areaMm2: length * height
            });
        }
        return edges;
    }


    const PI_3_142 = 3.142;

    function vector3(value) {
        if (Array.isArray(value) && value.length >= 3) {
            return { x: Number(value[0]), y: Number(value[1]), z: Number(value[2]) };
        }
        if (value && typeof value === 'object') {
            return { x: Number(value.x), y: Number(value.y), z: Number(value.z) };
        }
        return null;
    }

    function normalize2(x, y) {
        const length = Math.hypot(x, y);
        return length > 1e-9 ? { x: x / length, y: y / length } : null;
    }

    function findCutoutHostEdge(boundary, feature) {
        const plane = feature && feature.workPlane || {};
        const origin = vector3(plane.origin);
        const normal = vector3(plane.normal);
        if (!origin || !normal || !Number.isFinite(origin.x) ||
            !Number.isFinite(origin.y) || !Number.isFinite(normal.x) ||
            !Number.isFinite(normal.y)) return null;

        const n = normalize2(normal.x, normal.y);
        if (!n) return null;

        let best = null;
        boundary.forEach((a, index) => {
            const b = boundary[(index + 1) % boundary.length];
            const tangent = normalize2(b.x - a.x, b.y - a.y);
            if (!tangent) return;
            // A side-face normal must be perpendicular to its profile edge.
            if (Math.abs(tangent.x * n.x + tangent.y * n.y) > 0.02) return;

            const distance = Math.abs((origin.x - a.x) * n.x + (origin.y - a.y) * n.y);
            if (distance > 2.0) return;

            const along = (origin.x - a.x) * tangent.x + (origin.y - a.y) * tangent.y;
            const edgeLength = Math.hypot(b.x - a.x, b.y - a.y);
            const clampedAlong = Math.max(0, Math.min(edgeLength, along));
            const nearestX = a.x + tangent.x * clampedAlong;
            const nearestY = a.y + tangent.y * clampedAlong;
            const endpointDistance = Math.hypot(origin.x - nearestX, origin.y - nearestY);
            // Plane origin may be anywhere along the face; reject only if far outside.
            if (endpointDistance > edgeLength + 2.0) return;

            if (!best || distance < best.distance) {
                best = { edgeIndex: index, a, b, tangent, normal: n, distance,
                    lengthMm: edgeLength, edgeStart: a, edgeEnd: b };
            }
        });
        return best;
    }

    function estimateWallThickness(boundary, host) {
        const a = host.a, b = host.b, t = host.tangent, n = host.normal;
        const hostLength = host.lengthMm;
        let best = Infinity;
        for (let i = 0; i < boundary.length; i++) {
            const c = boundary[i], d = boundary[(i + 1) % boundary.length];
            const otherTangent = normalize2(d.x - c.x, d.y - c.y);
            if (!otherTangent) continue;
            if (Math.abs(Math.abs(otherTangent.x * t.x + otherTangent.y * t.y) - 1) > 0.02) continue;
            const separation = Math.abs((c.x - a.x) * n.x + (c.y - a.y) * n.y);
            if (separation <= TOLERANCE_MM || separation >= best) continue;

            const c0 = (c.x - a.x) * t.x + (c.y - a.y) * t.y;
            const d0 = (d.x - a.x) * t.x + (d.y - a.y) * t.y;
            const overlap = Math.min(hostLength, Math.max(c0, d0)) -
                Math.max(0, Math.min(c0, d0));
            if (overlap > 1) best = separation;
        }
        return Number.isFinite(best) ? best : null;
    }

    // Find the opposing profile edge that bounds the same wall/leg thickness.
    // For an extrusion profile, this is the second exposed side face reached
    // when a cut travels through the member thickness.
    function findOppositeProfileEdge(boundary, host) {
        const a = host.a, t = host.tangent, n = host.normal;
        const hostLength = host.lengthMm;
        let best = null;
        for (let i = 0; i < boundary.length; i++) {
            const c = boundary[i], d = boundary[(i + 1) % boundary.length];
            const otherTangent = normalize2(d.x - c.x, d.y - c.y);
            if (!otherTangent) continue;
            if (Math.abs(Math.abs(otherTangent.x * t.x + otherTangent.y * t.y) - 1) > 0.02) continue;

            const signedSeparation = (c.x - a.x) * n.x + (c.y - a.y) * n.y;
            const separation = Math.abs(signedSeparation);
            if (separation <= TOLERANCE_MM) continue;

            const c0 = (c.x - a.x) * t.x + (c.y - a.y) * t.y;
            const d0 = (d.x - a.x) * t.x + (d.y - a.y) * t.y;
            const overlapStart = Math.max(0, Math.min(c0, d0));
            const overlapEnd = Math.min(hostLength, Math.max(c0, d0));
            const overlap = overlapEnd - overlapStart;
            if (overlap <= 1) continue;

            if (!best || separation < best.separation) {
                best = { edgeIndex: i, separation, overlap, signedSeparation,
                    a: c, b: d };
            }
        }
        return best;
    }

    function cutoutShapeMetrics(feature) {
        const profile = feature && feature.profileData || {};
        const shape = String(feature && feature.profileType || profile.type || '').toUpperCase();
        if (shape === 'RECTANGLE' || shape === 'RECT' || shape === 'POLYGON') {
            const width = Math.abs(Number(profile.rectangleWidth));
            const height = Math.abs(Number(profile.rectangleHeight));
            if (width > 0 && height > 0) {
                return { shape: 'rectangle', areaMm2: width * height,
                    perimeterMm: 2 * (width + height), widthMm: width, heightMm: height };
            }
            const pts = Array.isArray(profile.points) ? profile.points : [];
            if (pts.length >= 4) {
                const clean = pts.slice();
                if (clean.length > 1) {
                    const first = vector3(clean[0]), last = vector3(clean[clean.length - 1]);
                    if (first && last && Math.hypot(first.x-last.x, first.y-last.y, first.z-last.z) < 0.01) clean.pop();
                }
                let area = 0, perimeter = 0;
                for (let i = 0; i < clean.length; i++) {
                    const a = vector3(clean[i]), b = vector3(clean[(i + 1) % clean.length]);
                    if (!a || !b) continue;
                    perimeter += Math.hypot(b.x-a.x, b.y-a.y, b.z-a.z);
                    area += a.y*b.z - b.y*a.z;
                }
                area = Math.abs(area) / 2;
                if (area > 0 && perimeter > 0) return {
                    shape: 'polygon', areaMm2: area, perimeterMm: perimeter
                };
            }
        }
        if (shape === 'CIRCLE') {
            const radius = Math.abs(Number(profile.radius));
            if (radius > 0) return {
                shape: 'circle', radiusMm: radius,
                diameterMm: 2 * radius,
                areaMm2: PI_3_142 * radius * radius,
                perimeterMm: 2 * PI_3_142 * radius
            };
        }
        if (shape === 'ARC') {
            const radius = Math.abs(Number(profile.radius));
            const start = Number(profile.startAngle);
            const end = Number(profile.endAngle);
            if (radius > 0 && Number.isFinite(start) && Number.isFinite(end)) {
                let sweep = Math.abs(end - start) % 360;
                if (sweep === 0 && end !== start) sweep = 360;
                const arcLength = PI_3_142 * radius * sweep / 180;
                return { shape: 'arc', radiusMm: radius, sweepDegrees: sweep,
                    arcLengthMm: arcLength, perimeterMm: arcLength,
                    areaMm2: null, arcOnly: true };
            }
        }
        return null;
    }

    function cutoutRecordsForObject(object, boundary, height, unit) {
        const data = object.userData || {};
        const features = Array.isArray(data.cutoutFeatures) ? data.cutoutFeatures : [];
        const records = [];
        const skipped = [];
        features.forEach((feature, index) => {
            const status = String(feature && feature.status || '').toUpperCase();
            if (status !== 'APPLIED') {
                skipped.push({ uuid: object.uuid || '', cutoutId: feature && (feature.id || feature.featureId) || '',
                    cutoutNo: index + 1, status: status || 'UNKNOWN',
                    reason: 'Opening profile is not applied to the solid; no deduction made.' });
                return;
            }
            const metrics = cutoutShapeMetrics(feature);
            if (!metrics) {
                skipped.push({ uuid: object.uuid || '', cutoutNo: index + 1,
                    shape: feature && feature.profileType || '',
                    reason: 'Applied profile shape could not be safely measured.' });
                return;
            }
            const host = findCutoutHostEdge(boundary, feature);
            if (!host) {
                skipped.push({ uuid: object.uuid || '', cutoutNo: index + 1,
                    reason: 'Could not match the opening work plane to a profile side face.' });
                return;
            }
            const thickness = estimateWallThickness(boundary, host);
            const oppositeEdge = findOppositeProfileEdge(boundary, host);
            const requestedDepth = Number(feature.depth != null ? feature.depth : (feature.parameters && feature.parameters.depth));
            const depthMode = String(feature.depthMode || feature.parameters && feature.parameters.depthMode || '').toUpperCase();
            const effectiveDepth = thickness != null
                ? (Number.isFinite(requestedDepth) && requestedDepth > 0
                    ? Math.min(thickness, requestedDepth) : thickness)
                : (Number.isFinite(requestedDepth) && requestedDepth > 0 ? requestedDepth : null);
            const reachesOppositeFace = !!oppositeEdge && (
                depthMode === 'THROUGH_ALL' ||
                (Number.isFinite(requestedDepth) && requestedDepth >= oppositeEdge.separation - 0.5)
            );
            // A cut removes the opening from both exposed profile faces only
            // when the cut reaches the opposing boundary. The reveal remains
            // one continuous perimeter × actual intersected thickness.
            const deductedFaceCount = reachesOppositeFace ? 2 : 1;
            if (!(effectiveDepth > 0)) {
                skipped.push({ uuid: object.uuid || '', cutoutNo: index + 1,
                    reason: 'Opening reveal depth could not be determined from profile topology or cutout depth.' });
                return;
            }

            const mmPerUnit = UNIT_FACTORS[unit] || 1000;
            const area = metrics.areaMm2 / (mmPerUnit * mmPerUnit);
            const reveal = metrics.perimeterMm * effectiveDepth / (mmPerUnit * mmPerUnit);
            const name = String(data.layer || data.layerName || object.name || 'Member');
            const prefix = `${name} — ${metrics.shape} opening`;
            const record = {
                objectKey: String(object.uuid || ''),
                cutoutNo: index + 1,
                cutoutId: feature.id || feature.featureId || '',
                shape: metrics.shape,
                edgeIndex: host.edgeIndex + 1,
                effectiveDepthMm: effectiveDepth,
                reveal: {
                    description: `${prefix} reveal formwork`,
                    nos: 1, nosFactor: 1,
                    length: metrics.perimeterMm / mmPerUnit,
                    width: '',
                    height: effectiveDepth / mmPerUnit,
                    quantity: round(reveal, 0.001),
                    unit: AREA_UNITS[unit] || 'm²',
                    remarks: metrics.shape === 'arc'
                        ? 'Arc-length reveal only: 3.142 × radius × sweep ÷ 180. Closing profile edges are not included because they are not present in the arc record.'
                        : 'Opening perimeter × effective wall thickness. Include only where opening reveals require formwork.'
                }
            };
            if (Number.isFinite(metrics.areaMm2) && metrics.areaMm2 > 0) {
                record.deduction = {
                    description: `${prefix} deduction`,
                    nos: 1, nosFactor: 1,
                    length: metrics.widthMm ? metrics.widthMm / mmPerUnit :
                        metrics.diameterMm ? metrics.diameterMm / mmPerUnit : '',
                    width: metrics.heightMm ? metrics.heightMm / mmPerUnit : '',
                    height: '',
                    nosFactor: deductedFaceCount,
                    quantity: -round(area * deductedFaceCount, 0.001),
                    unit: AREA_UNITS[unit] || 'm²',
                    remarks: reachesOppositeFace
                        ? `Through-opening deducted from both exposed profile faces (edges ${host.edgeIndex + 1} and ${oppositeEdge.edgeIndex + 1}); reveal measured once through ${round(effectiveDepth, 0.1)} mm actual intersected thickness. Area uses ${metrics.shape === 'circle' ? '3.142 × r²' : 'actual profile area'}.`
                        : `Opening deducted from one exposed profile face (edge ${host.edgeIndex + 1}); reveal measured once through ${round(effectiveDepth, 0.1)} mm. Opposite face not reached or not identified. Area uses ${metrics.shape === 'circle' ? '3.142 × r²' : 'actual profile area'}.`
                };
            } else {
                skipped.push({ uuid: object.uuid || '', cutoutNo: index + 1,
                    shape: metrics.shape,
                    reason: 'Arc length was calculated using 3.142, but no closed profile area was available for a safe face deduction.' });
            }
            record.deductedFaceCount = deductedFaceCount;
            record.oppositeEdgeIndex = reachesOppositeFace ? oppositeEdge.edgeIndex + 1 : null;
            records.push(record);
        });
        return { records, skipped };
    }

    function getObjectWorldBounds(object) {
        if (!object || !global.THREE || !global.THREE.Box3) return null;
        if (object.updateWorldMatrix) object.updateWorldMatrix(true, false);
        else if (object.updateMatrixWorld) object.updateMatrixWorld(true);
        const box = new global.THREE.Box3().setFromObject(object);
        return box.isEmpty() ? null : box;
    }


    function isRccLayer(object, member) {
        const data = object && object.userData || {};
        // Shuttering eligibility is controlled by the assigned CAD layer.
        // A member type or object display name alone must never make a
        // non-RCC layer eligible.
        const layerName = String(data.layer || data.layerName || data.layerId ||
            data.structuralLayer || '');
        return /\brcc\b/i.test(layerName);
    }

    function getProfileAreaMm2(boundary) {
        if (!Array.isArray(boundary) || boundary.length < 3) return 0;
        let twiceArea = 0;
        for (let i = 0; i < boundary.length; i++) {
            const a = boundary[i], b = boundary[(i + 1) % boundary.length];
            twiceArea += a.x * b.y - b.x * a.y;
        }
        return Math.abs(twiceArea) / 2;
    }

    // A slab edge is supported by a beam when the beam reaches that plan
    // edge and its top meets the slab underside. Columns are deliberately
    // excluded: slab/column plan overlap is not treated as side support.
    function slabEdgeHasBeamSupport(slab, edge, sourceObjects) {
        if (!slab || !edge) return false;
        try {
            const slabBox = getObjectWorldBounds(slab);
            if (!slabBox) return false;
            const tolerance = 150; // mm: allow normal CAD placement/modelling tolerance.
            const boundary = getBoundary(slab.userData || {});
            if (!boundary || boundary.length < 3) return false;

            const edgeDx = Math.abs(edge.b.x - edge.a.x);
            const edgeDy = Math.abs(edge.b.y - edge.a.y);
            const edgeMidX = (edge.a.x + edge.b.x) / 2;
            const edgeMidY = (edge.a.y + edge.b.y) / 2;
            const minLocalX = Math.min(...boundary.map(p => p.x));
            const maxLocalX = Math.max(...boundary.map(p => p.x));
            const minLocalY = Math.min(...boundary.map(p => p.y));
            const maxLocalY = Math.max(...boundary.map(p => p.y));

            // For the common XY slab case, use the actual world AABBs of the
            // slab and beam. This avoids relying on profile points that may
            // be stored in a translated measurement coordinate frame.
            const horizontalEdge = edgeDx >= edgeDy;
            const localSide = horizontalEdge
                ? (Math.abs(edgeMidY - minLocalY) <= Math.abs(edgeMidY - maxLocalY) ? 'minY' : 'maxY')
                : (Math.abs(edgeMidX - minLocalX) <= Math.abs(edgeMidX - maxLocalX) ? 'minX' : 'maxX');

            const slabSpanX = slabBox.max.x - slabBox.min.x;
            const slabSpanY = slabBox.max.y - slabBox.min.y;
            const candidates = Array.isArray(sourceObjects) ? sourceObjects : [];

            return candidates.some(candidate => {
                if (!candidate || candidate === slab || !candidate.isMesh ||
                    String(candidate.userData && candidate.userData.type || '').toLowerCase() !== 'solid') return false;

                const member = classify(candidate);
                // Any continuous RCC edge support suppresses slab-side
                // shuttering: beams and walls. Columns are deliberately
                // excluded because slab/column corner overlap is measured
                // independently, as requested.
                const edgeSupportTypes = [
                    'beam', 'tie_beam', 'plinth_beam', 'lintel',
                    'wall', 'shear_wall', 'retaining_wall'
                ];
                if (!member || !edgeSupportTypes.includes(member.type) ||
                    !isRccLayer(candidate, member)) return false;

                const supportBox = getObjectWorldBounds(candidate);
                if (!supportBox) return false;

                // Support must be vertically adjacent to or overlap the slab.
                const verticalGap = Math.max(
                    0,
                    slabBox.min.z - supportBox.max.z,
                    supportBox.min.z - slabBox.max.z
                );
                if (verticalGap > tolerance) return false;

                let planContact = false;
                if (horizontalEdge) {
                    const overlap = Math.min(slabBox.max.x, supportBox.max.x) -
                        Math.max(slabBox.min.x, supportBox.min.x);
                    const edgeY = localSide === 'minY' ? slabBox.min.y : slabBox.max.y;
                    const reachesEdge = supportBox.min.y <= edgeY + tolerance &&
                        supportBox.max.y >= edgeY - tolerance;
                    planContact = overlap > Math.max(100, slabSpanX * 0.15) && reachesEdge;
                } else {
                    const overlap = Math.min(slabBox.max.y, supportBox.max.y) -
                        Math.max(slabBox.min.y, supportBox.min.y);
                    const edgeX = localSide === 'minX' ? slabBox.min.x : slabBox.max.x;
                    const reachesEdge = supportBox.min.x <= edgeX + tolerance &&
                        supportBox.max.x >= edgeX - tolerance;
                    planContact = overlap > Math.max(100, slabSpanY * 0.15) && reachesEdge;
                }

                if (planContact) return true;

                // Fallback for rotated/non-axis-aligned geometry: project the
                // beam's world AABB onto the transformed profile edge.
                if (!global.THREE || !global.THREE.Vector3 ||
                    typeof slab.localToWorld !== 'function') return false;
                slab.updateWorldMatrix && slab.updateWorldMatrix(true, false);
                const p0 = slab.localToWorld(new global.THREE.Vector3(edge.a.x, edge.a.y, 0));
                const p1 = slab.localToWorld(new global.THREE.Vector3(edge.b.x, edge.b.y, 0));
                const dx = p1.x - p0.x, dy = p1.y - p0.y;
                const length = Math.hypot(dx, dy);
                if (!(length > TOLERANCE_MM)) return false;
                const tx = dx / length, ty = dy / length;
                const nx = -ty, ny = tx;
                const corners = [];
                for (const x of [supportBox.min.x, supportBox.max.x])
                    for (const y of [supportBox.min.y, supportBox.max.y])
                        corners.push({ x, y });
                const along = corners.map(p => (p.x - p0.x) * tx + (p.y - p0.y) * ty);
                const across = corners.map(p => (p.x - p0.x) * nx + (p.y - p0.y) * ny);
                const alongOverlap = Math.min(length, Math.max(...along)) -
                    Math.max(0, Math.min(...along));
                return alongOverlap > Math.max(100, length * 0.15) &&
                    Math.min(...across) <= tolerance && Math.max(...across) >= -tolerance;
            });
        } catch (error) {
            console.warn('Slab/beam edge support check skipped:', error);
            return false;
        }
    }

    function mergeIntervals(intervals, limit) {
        const sorted = (intervals || []).map(item => [
            Math.max(0, Math.min(limit, Math.min(item[0], item[1]))),
            Math.max(0, Math.min(limit, Math.max(item[0], item[1])))
        ]).filter(item => item[1] - item[0] > TOLERANCE_MM)
            .sort((a, b) => a[0] - b[0]);
        const merged = [];
        sorted.forEach(item => {
            const last = merged[merged.length - 1];
            if (last && item[0] <= last[1] + TOLERANCE_MM) last[1] = Math.max(last[1], item[1]);
            else merged.push(item.slice());
        });
        return merged;
    }

    function complementIntervals(covered, limit) {
        const merged = mergeIntervals(covered, limit);
        const result = [];
        let cursor = 0;
        merged.forEach(item => {
            if (item[0] - cursor > TOLERANCE_MM) result.push([cursor, item[0]]);
            cursor = Math.max(cursor, item[1]);
        });
        if (limit - cursor > TOLERANCE_MM) result.push([cursor, limit]);
        return result;
    }

    // Determine the RCC contact patches on one extruded profile side face.
    // The face coordinates are profile-edge distance × extrusion height.
    // Candidate AABBs are projected into that face's coordinate system.
    function rccFaceCoverage(object, edge, height, allObjects) {
        const empty = { edge: [], height: [] };
        if (!object || !global.THREE || !global.THREE.Vector3 ||
            typeof object.localToWorld !== 'function') return empty;
        try {
            object.updateWorldMatrix && object.updateWorldMatrix(true, false);
            const origin = object.localToWorld(new global.THREE.Vector3(edge.a.x, edge.a.y, 0).clone());
            const end = object.localToWorld(new global.THREE.Vector3(edge.b.x, edge.b.y, 0).clone());
            const top = object.localToWorld(new global.THREE.Vector3(edge.a.x, edge.a.y, height).clone());
            const tx = end.clone().sub(origin);
            const hz = top.clone().sub(origin);
            const edgeLength = tx.length(), heightLength = hz.length();
            if (!(edgeLength > TOLERANCE_MM) || !(heightLength > TOLERANCE_MM)) return empty;
            tx.normalize(); hz.normalize();
            const normal = new global.THREE.Vector3().crossVectors(tx, hz).normalize();
            const plane = origin.dot(normal);
            const edgeCovered = [], heightCovered = [];
            (Array.isArray(allObjects) ? allObjects : []).forEach(candidate => {
                if (!candidate || candidate === object || !candidate.isMesh ||
                    String(candidate.userData && candidate.userData.type || '').toLowerCase() !== 'solid') return;
                const member = classify(candidate);
                if (!member || member.type === 'unknown' || !isRccLayer(candidate, member)) return;
                const columnTypes = ['wall', 'shear_wall', 'retaining_wall', 'slab', 'raft'];
                const beamTypes = ['beam', 'tie_beam', 'plinth_beam', 'lintel'];
                const currentType = classify(object).type;
                if (currentType === 'column' && !columnTypes.includes(member.type)) return;
                if (beamTypes.includes(currentType) && member.type !== 'slab') return;
                // Slab side faces are suppressed by beams only. Column overlap
                // at slab corners is intentionally ignored as a contact.
                if (currentType === 'slab' && !beamTypes.includes(member.type)) return;
                const box = getObjectWorldBounds(candidate);
                if (!box) return;
                const corners = [];
                for (const x of [box.min.x, box.max.x])
                    for (const y of [box.min.y, box.max.y])
                        for (const z of [box.min.z, box.max.z])
                            corners.push(new global.THREE.Vector3(x, y, z));
                const normalValues = corners.map(p => p.dot(normal));
                if (plane < Math.min(...normalValues) - 2 || plane > Math.max(...normalValues) + 2) return;
                const eValues = corners.map(p => p.clone().sub(origin).dot(tx));
                const hValues = corners.map(p => p.clone().sub(origin).dot(hz));
                const e0 = Math.max(0, Math.min(edgeLength, Math.min(...eValues)));
                const e1 = Math.max(0, Math.min(edgeLength, Math.max(...eValues)));
                const h0 = Math.max(0, Math.min(heightLength, Math.min(...hValues)));
                const h1 = Math.max(0, Math.min(heightLength, Math.max(...hValues)));
                if (e1 - e0 <= 2 || h1 - h0 <= 2) return;
                edgeCovered.push([e0, e1]);
                heightCovered.push([h0, h1]);
            });
            return {
                edge: mergeIntervals(edgeCovered, edgeLength),
                height: mergeIntervals(heightCovered, heightLength)
            };
        } catch (error) {
            console.warn('RCC face-contact deduction skipped:', error);
            return empty;
        }
    }

    function memberColumnEndSupport(memberObject, allObjects) {
        const memberBox = getObjectWorldBounds(memberObject);
        if (!memberBox) return { min: false, max: false, axis: 'x' };
        const sizeX = memberBox.max.x - memberBox.min.x;
        const sizeY = memberBox.max.y - memberBox.min.y;
        const longAxis = sizeX >= sizeY ? 'x' : 'y';
        const thinAxis = longAxis === 'x' ? 'y' : 'x';
        const run = memberBox.max[longAxis] - memberBox.min[longAxis];
        if (!(run > 0)) return { min: false, max: false, axis: longAxis };

        const endTolerance = Math.max(150, Math.min(350, run * 0.08));
        const thinTolerance = 100, zTolerance = 100;
        let drawingObjects = Array.isArray(allObjects) ? allObjects : [];
        try {
            const ctx = global.CAD && global.CAD.createContext && global.CAD.createContext();
            if (ctx && typeof ctx.getObjects === 'function') drawingObjects = ctx.getObjects() || drawingObjects;
        } catch (_) {}

        const support = { min: false, max: false, axis: longAxis };
        drawingObjects.forEach(candidate => {
            if (support.min && support.max) return;
            if (!candidate || candidate === memberObject || !candidate.isMesh) return;
            const candidateType = classify(candidate);
            if (!candidateType || candidateType.type !== 'column' ||
                !isRccLayer(candidate, candidateType)) return;
            const columnBox = getObjectWorldBounds(candidate);
            if (!columnBox) return;
            const thinOverlap = Math.min(columnBox.max[thinAxis], memberBox.max[thinAxis]) -
                Math.max(columnBox.min[thinAxis], memberBox.min[thinAxis]);
            const zOverlap = Math.min(columnBox.max.z, memberBox.max.z) -
                Math.max(columnBox.min.z, memberBox.min.z);
            if (thinOverlap < -thinTolerance || zOverlap < -zTolerance) return;
            if (columnBox.min[longAxis] <= memberBox.min[longAxis] + endTolerance &&
                columnBox.max[longAxis] >= memberBox.min[longAxis] - endTolerance) support.min = true;
            if (columnBox.min[longAxis] <= memberBox.max[longAxis] + endTolerance &&
                columnBox.max[longAxis] >= memberBox.max[longAxis] - endTolerance) support.max = true;
        });
        return support;
    }

    function edgeAtSupportedEnd(edge, boundary, support) {
        if (!support || (!support.min && !support.max) || !boundary || !boundary.length) return false;
        const axis = Math.abs(
            Math.max(...boundary.map(p => p.x)) - Math.min(...boundary.map(p => p.x))
        ) >= Math.abs(
            Math.max(...boundary.map(p => p.y)) - Math.min(...boundary.map(p => p.y))
        ) ? 'x' : 'y';
        const min = Math.min(...boundary.map(p => p[axis]));
        const max = Math.max(...boundary.map(p => p[axis]));
        const midpoint = (edge.a[axis] + edge.b[axis]) / 2;
        const span = max - min;
        if (!(span > TOLERANCE_MM)) return false;
        const nearMin = Math.abs(midpoint - min) <= Math.max(TOLERANCE_MM * 5, span * 0.08);
        const nearMax = Math.abs(midpoint - max) <= Math.max(TOLERANCE_MM * 5, span * 0.08);
        // Profile min/max maps to world min/max for the member's local axis.
        return (nearMin && support.min) || (nearMax && support.max);
    }

    function buildRows(sourceObjects, unit) {
        const mmPerUnit = UNIT_FACTORS[unit] || 1000;
        const groups = new Map();
        const skipped = [];
        const details = [];
        const openingRows = [];
        const seen = new Set();

        (Array.isArray(sourceObjects) ? sourceObjects : []).forEach(object => {
            if (!object || seen.has(object)) return;
            seen.add(object);
            const data = object.userData || {};
            if (!(object.isMesh && String(data.type || '').toLowerCase() === 'solid')) return;

            const member = classify(object);
            if (!member || member.type === 'unknown') {
                skipped.push({ uuid: object.uuid, name: object.name || '', reason: 'Member type is unclassified.' });
                return;
            }

            const boundary = getBoundary(data);
            const height = getExtrusionHeight(data, object);
            if (!boundary || !height) {
                skipped.push({ uuid: object.uuid, name: object.name || '', memberType: member.type,
                    reason: 'No usable extrusion profile boundary or extrusion height; no bounding-box estimate was substituted.' });
                return;
            }

            const edges = edgeRecords(boundary, height);
            if (!edges.length) {
                skipped.push({ uuid: object.uuid, name: object.name || '', reason: 'No measurable profile edges.' });
                return;
            }

            const layer = String(data.layer || data.layerName || object.name || member.type);
            // Shuttering is generated only for explicitly RCC-labelled members.
            if (!isRccLayer(object, member)) return;
            const hasCutouts = Array.isArray(data.cutoutFeatures) && data.cutoutFeatures.length > 0;
            const objectKey = object.uuid || object.id || object.name || 'solid';
            const objectDetail = { uuid: objectKey, name: object.name || '', memberType: member.type,
                layer, heightMm: height, perimeterMm: edges.reduce((sum, edge) => sum + edge.lengthMm, 0),
                edgeCount: edges.length, cutoutCount: hasCutouts ? data.cutoutFeatures.length : 0,
                edges: edges };

            details.push(objectDetail);

            // Applied Boolean openings are measured separately. Unapplied
            // profile records are reported but never deducted.
            const cutoutBoundary = getCutoutBoundary(data) || boundary;
            const openingResult = cutoutRecordsForObject(object, cutoutBoundary, height, unit);
            openingResult.records.forEach(record => {
                if (record.deduction) openingRows.push(record.deduction);
                if (record.reveal) openingRows.push(record.reveal);
            });
            skipped.push(...openingResult.skipped);

            // These are the side faces generated by the profile's extrusion.
            // Top/bottom are deliberately excluded. Boolean opening reveals and
            // support/contact deductions are not guessed in this first pass.
            // First group repeated edges within this one member. Nos(Factor)
            // is the number of identical faces on one member; Nos is the
            // number of members having that same face pattern.
            const perMember = new Map();
            const isWall = member.type === 'wall' || member.type === 'shear_wall' ||
                member.type === 'retaining_wall';
            const isBeam = ['beam', 'tie_beam', 'plinth_beam', 'lintel'].includes(member.type);
            const sortedEdgeLengths = edges.map(edge => edge.lengthMm).sort((a, b) => b - a);
            const memberLongEdge = (isWall || isBeam) ? sortedEdgeLengths[0] : null;
            const endSupport = (isWall || isBeam)
                ? memberColumnEndSupport(object, sourceObjects)
                : null;
            edges.forEach(edge => {
                if (member.type === 'slab' && slabEdgeHasBeamSupport(object, edge, sourceObjects)) return;
                const coverage = rccFaceCoverage(object, edge, height, sourceObjects);
                const edgeLengthMm = edge.lengthMm;
                const faceHeightMm = height;
                const edgeCoverageLength = coverage.edge.reduce((sum, item) => sum + item[1] - item[0], 0);
                const heightCoverageLength = coverage.height.reduce((sum, item) => sum + item[1] - item[0], 0);
                const edgeFullyCoveredHeight = coverage.height.length > 0 &&
                    heightCoverageLength >= faceHeightMm * 0.92;
                const edgeFullyCoveredWidth = coverage.edge.length > 0 &&
                    edgeCoverageLength >= edgeLengthMm * 0.92;

                // If another RCC member covers the full extrusion height, remove
                // only the covered portion of this profile edge (e.g. a wall
                // occupying 300 mm of a 500 mm column face leaves 200 mm).
                const exposedEdge = edgeFullyCoveredHeight
                    ? complementIntervals(coverage.edge, edgeLengthMm)
                    : [[0, edgeLengthMm]];

                // If another RCC member covers the full profile edge, remove
                // its covered extrusion-height interval (e.g. a 150 mm slab
                // bearing on a 500 mm beam leaves 350 mm side shuttering).
                const exposedHeight = edgeFullyCoveredWidth
                    ? complementIntervals(coverage.height, faceHeightMm)
                    : [[0, faceHeightMm]];

                exposedEdge.forEach(edgePart => exposedHeight.forEach(heightPart => {
                    const exposedLengthMm = edgePart[1] - edgePart[0];
                    const exposedHeightMm = heightPart[1] - heightPart[0];
                    if (exposedLengthMm <= TOLERANCE_MM || exposedHeightMm <= TOLERANCE_MM) return;

                    const isShortEndFace = Number.isFinite(memberLongEdge) &&
                        edge.lengthMm < memberLongEdge * 0.75;
                    // Suppress an end face only when an RCC member actually
                    // occupies that end. A free end remains measurable.
                    if (isShortEndFace && edgeAtSupportedEnd(edge, boundary, endSupport)) return;

                    const length = round(exposedLengthMm / mmPerUnit, 0.01);
                    const faceHeight = round(exposedHeightMm / mmPerUnit, 0.01);
                    const key = [objectKey, member.type, layer, length.toFixed(3), faceHeight.toFixed(3)].join('|');
                    if (!perMember.has(key)) perMember.set(key, {
                        objectKey, memberType: member.type, layer, length, height: faceHeight,
                        faceCount: 0, rawAreaMm2: 0, edgeIndices: []
                    });
                    const item = perMember.get(key);
                    item.faceCount += 1;
                    item.rawAreaMm2 += exposedLengthMm * exposedHeightMm;
                    item.edgeIndices.push({ object: objectKey, edge: edge.edgeIndex });
                }));
            });

            perMember.forEach(item => {
                const key = [item.objectKey, item.memberType, item.layer, item.length.toFixed(3),
                    item.height.toFixed(3), item.faceCount].join('|');
                if (!groups.has(key)) groups.set(key, {
                    objectKey: item.objectKey, memberType: item.memberType, layer: item.layer, nos: 0,
                    nosFactor: item.faceCount, length: item.length, height: item.height,
                    rawAreaMm2: 0, cutoutReview: false, edgeIndices: [],
                    wallLongEdgeLength: isWall && memberLongEdge ? memberLongEdge / mmPerUnit : null
                });
                const group = groups.get(key);
                group.nos += 1;
                group.rawAreaMm2 += item.rawAreaMm2;
                group.cutoutReview = group.cutoutReview || hasCutouts;
                group.edgeIndices.push(...item.edgeIndices);
            });
        });

        const rows = Array.from(groups.values()).map(group => {
            const quantity = round(group.nos * group.nosFactor * group.length * group.height, 0.001);
            return {
                slNo: 0,
                objectKey: group.objectKey,
                layer: group.layer,
                measurementType: 'Shuttering',
                description: (group.memberType === 'wall' || group.memberType === 'shear_wall' ||
                    group.memberType === 'retaining_wall')
                    ? (group.length >= (group.wallLongEdgeLength || group.length) * 0.75 ? 'Long side' : 'Edges')
                    : `${group.memberType.replace(/_/g, ' ')} side shuttering`,
                nos: group.nos,
                // A factor of one is implicit; display only non-unit factors.
                nosFactor: group.nosFactor === 1 ? '' : group.nosFactor,
                length: group.length,
                width: '',
                height: group.height,
                quantity,
                unit: AREA_UNITS[unit] || 'm²',
                remarks: group.cutoutReview
                    ? 'Gross profile faces. Boolean openings/reveals and support contacts require face-level reconciliation.'
                    : 'Profile-derived gross side faces; support/contact check pending.',
                edgeIndices: group.edgeIndices
            };
        });

        // Slab bottom shuttering: the underside remains fully formed.
        // Do not deduct column overlaps or beam contacts from this plan area.
        sourceObjects.forEach(object => {
            if (!object || !object.isMesh ||
                String(object.userData && object.userData.type || '').toLowerCase() !== 'solid') return;
            const member = classify(object);
            if (!member || member.type !== 'slab' || !isRccLayer(object, member)) return;
            const boundary = getBoundary(object.userData || {});
            const areaMm2 = getProfileAreaMm2(boundary);
            const dimensions = getProfilePlanDimensions(object.userData || {});
            if (!(areaMm2 > TOLERANCE_MM) || !dimensions) return;
            const length = round(dimensions.lengthMm / mmPerUnit, 0.01);
            const width = round(dimensions.widthMm / mmPerUnit, 0.01);
            const quantity = round(areaMm2 / (mmPerUnit * mmPerUnit), 0.001);
            if (!(length > 0) || !(width > 0) || !(quantity > 0)) return;
            const data = object.userData || {};
            rows.push({
                slNo: 0,
                objectKey: String(object.uuid || object.id || ''),
                layer: String(data.layer || data.layerName || 'RCC Slab'),
                measurementType: 'Shuttering',
                description: 'Bottom',
                nos: 1,
                nosFactor: '',
                length,
                width,
                height: '',
                quantity,
                unit: AREA_UNITS[unit] || 'm²',
                remarks: 'Full slab underside area from the profile boundary; column overlaps and beam contacts are not deducted.'
            });
        });

        // Beam soffit/bottom shuttering with auditable dimensions.
        const faceAudit = global.SafarEdgeShuttering &&
            typeof global.SafarEdgeShuttering.auditShutteringFaces === 'function'
            ? global.SafarEdgeShuttering.auditShutteringFaces()
            : null;
        if (faceAudit && Array.isArray(faceAudit.results)) {
            const sourceList = Array.isArray(sourceObjects) ? sourceObjects : [];
            const objectByKey = new Map(sourceList.filter(Boolean).map(object =>
                [String(object.uuid || object.id || ''), object]
            ));
            faceAudit.results.forEach(face => {
                const key = String(face.uuid || '');
                const object = objectByKey.get(key);
                if (!object || !(Number(face.bottomM2) > 0)) return;
                const member = classify(object);
                if (!member || !['beam', 'tie_beam', 'plinth_beam', 'lintel'].includes(member.type) ||
                    !isRccLayer(object, member)) return;
                const profileDimensions = getBeamPlanDimensionsFromEdges(object.userData || {});
                if (!profileDimensions) {
                    console.warn('Beam bottom shuttering skipped: rectangular profile edge dimensions are unavailable.', key);
                    return;
                }
                const length = round(profileDimensions.lengthMm / mmPerUnit, 0.01);
                const width = round(profileDimensions.widthMm / mmPerUnit, 0.01);
                // For a beam soffit, the measured rectangle is profile length
                // multiplied by profile width. Do not use triangle-vertex PCA
                // bounds or raw mesh face area as those can include tessellation
                // artefacts/bevels and disagree with the CAD dimension panel.
                const quantity = length * width;
                if (!(length > 0) || !(width > 0) || !(quantity > 0)) return;
                const layer = String(face.layer || (object.userData &&
                    (object.userData.layer || object.userData.layerName)) || 'Beam');
                rows.push({
                    slNo: 0,
                    objectKey: key,
                    layer,
                    measurementType: 'Shuttering',
                    description: 'Bottom',
                    nos: 1,
                    nosFactor: '',
                    length: round(length, 0.01),
                    width: round(width, 0.01),
                    height: '',
                    quantity: round(quantity, 0.001),
                    unit: AREA_UNITS[unit] || 'm²',
                    remarks: 'Beam bottom/soffit dimensions derived from the same profile edge lengths used by side shuttering.'
                });
            });
        }

        // Keep gross faces first, then explicit negative opening deductions
        // and positive reveal rows. This makes every adjustment auditable.
        openingRows.forEach(row => rows.push({
            slNo: 0,
            objectKey: row.objectKey || '',
            layer: String(row.description || '').split(/\s+[—–-]\s+/)[0].trim(),
            measurementType: Number(row.quantity) < 0 ? 'Shuttering Deduction' : 'Shuttering',
            description: row.description,
            nos: row.nos,
            nosFactor: row.nosFactor,
            length: row.length,
            width: row.width,
            height: row.height,
            quantity: row.quantity,
            unit: row.unit,
            remarks: row.remarks
        }));

        rows.forEach((row, index) => { row.slNo = index + 1; });
        return { rows, skipped, details, unit };
    }

    function sheetList() {
        return global.luckysheet && typeof global.luckysheet.getAllSheets === 'function'
            ? (global.luckysheet.getAllSheets() || []) : [];
    }

    function cellValue(sheet, row, col) {
        const sparse = Array.isArray(sheet && sheet.celldata) ? sheet.celldata : [];
        const item = sparse.find(cell => Number(cell.r) === row && Number(cell.c) === col);
        if (item) {
            const v = item.v;
            return v && typeof v === 'object' ? (v.v ?? v.m ?? '') : (v ?? '');
        }
        const data = Array.isArray(sheet && sheet.data) ? sheet.data : [];
        const v = data[row] && data[row][col];
        return v && typeof v === 'object' ? (v.v ?? v.m ?? '') : (v ?? '');
    }

    function isTargetSheet(sheet) {
        return HEADERS.every((header, col) =>
            String(cellValue(sheet, 0, col)).trim().toLowerCase() === header.toLowerCase());
    }

    function isBlank(sheet) {
        const sparse = Array.isArray(sheet && sheet.celldata) ? sheet.celldata : [];
        if (sparse.some(c => c && c.v != null && String(cellValue(sheet, c.r, c.c)) !== '')) return false;
        const data = Array.isArray(sheet && sheet.data) ? sheet.data : [];
        return !data.some(row => Array.isArray(row) && row.some(v => String(v && typeof v === 'object' ? (v.v ?? '') : (v ?? '')) !== ''));
    }

    function writeSheet(rows) {
        const luckysheet = global.luckysheet;
        if (!luckysheet || typeof luckysheet.setCellValue !== 'function' ||
            typeof luckysheet.getAllSheets !== 'function') {
            return { ok: false, message: 'Spreadsheet is not ready. Open the Spreadsheet tab and retry.' };
        }
        let sheets = sheetList();
        let sheet = sheets.find(s => s && s.name === 'Shuttering Takeoff' && (isTargetSheet(s) || isBlank(s)));
        if (!sheet) sheet = sheets.find(s => isTargetSheet(s));
        if (!sheet) sheet = sheets.find(isBlank);

        if (!sheet) {
            if (typeof luckysheet.setSheetAdd !== 'function') {
                return { ok: false, message: 'No blank worksheet is available. Add a blank sheet and retry.' };
            }
            try { luckysheet.setSheetAdd({ name: 'Shuttering Takeoff' }); }
            catch (error) { return { ok: false, message: 'Could not create worksheet: ' + error.message }; }
            sheets = sheetList();
            sheet = sheets.find(s => s && s.name === 'Shuttering Takeoff' && isBlank(s)) ||
                sheets.find(isBlank);
        }
        if (!sheet) return { ok: false, message: 'Could not identify a safe blank shuttering worksheet.' };

        const order = sheet.order != null ? Number(sheet.order) : Math.max(0, sheets.indexOf(sheet));
        if (!isTargetSheet(sheet) && !isBlank(sheet)) {
            return { ok: false, message: 'Refusing to overwrite a worksheet containing unrelated data.' };
        }
        if (typeof luckysheet.setCellValue !== 'function') {
            return { ok: false, message: 'Spreadsheet cell-writing API is unavailable.' };
        }

        const write = (r, c, value) => luckysheet.setCellValue(r, c, value, { order });
        HEADERS.forEach((header, col) => write(0, col, header));

        const existingRows = Math.max(
            Array.isArray(sheet.data) ? sheet.data.length : 0,
            Array.isArray(sheet.celldata) ? sheet.celldata.reduce((max, c) => Math.max(max, Number(c.r) + 1), 0) : 0
        );
        for (let r = 1; r < existingRows; r++) {
            for (let c = 0; c < HEADERS.length; c++) write(r, c, '');
        }

        rows.forEach((row, index) => {
            const values = [index + 1, row.description, row.nos, row.nosFactor,
                row.length, row.width, row.height, row.quantity, row.unit, row.remarks];
            values.forEach((value, col) => write(index + 1, col, value));
        });

        if (typeof luckysheet.setSheetName === 'function' && sheet.name !== 'Shuttering Takeoff') {
            try { luckysheet.setSheetName('Shuttering Takeoff', { order }); } catch (_) {}
        }
        if (typeof luckysheet.setSheetActive === 'function') {
            const active = typeof luckysheet.getSheet === 'function' ? luckysheet.getSheet() : null;
            if (!active || Number(active.index) !== order) luckysheet.setSheetActive(order);
        }
        if (typeof luckysheet.refresh === 'function') {
            try { luckysheet.refresh(); } catch (_) {}
        }
        if (global.SafarEdgeProjectFiles && typeof global.SafarEdgeProjectFiles.markDirty === 'function') {
            global.SafarEdgeProjectFiles.markDirty();
        }
        return { ok: true, sheetName: 'Shuttering Takeoff', rowCount: rows.length, order };
    }


    function bboxGap(a, b) {
        if (!global.THREE || !global.THREE.Box3 || !global.THREE.Vector3) return null;
        a.updateWorldMatrix && a.updateWorldMatrix(true, false);
        b.updateWorldMatrix && b.updateWorldMatrix(true, false);
        const ba = new global.THREE.Box3().setFromObject(a);
        const bb = new global.THREE.Box3().setFromObject(b);
        const dx = Math.max(0, ba.min.x - bb.max.x, bb.min.x - ba.max.x);
        const dy = Math.max(0, ba.min.y - bb.max.y, bb.min.y - ba.max.y);
        const dz = Math.max(0, ba.min.z - bb.max.z, bb.min.z - ba.max.z);
        return Math.hypot(dx, dy, dz);
    }

    /**
     * Phase 4A: audit pairs of structural solids with OCCT.
     * This reports contacts and overlaps but does not alter takeoff quantities.
     */
    async function auditContacts(options) {
        options = options || {};
        const toleranceMm = Number.isFinite(Number(options.toleranceMm))
            ? Math.max(0, Number(options.toleranceMm)) : 0.5;
        const maxPairs = Number.isFinite(Number(options.maxPairs))
            ? Math.max(1, Math.floor(Number(options.maxPairs))) : 100;
        const engine = global.SafarEdgeOCCTGeometry;

        if (!engine || typeof engine.measureContact !== 'function') {
            return {
                ok: false,
                version: VERSION,
                message: 'OCCT contact measurement is unavailable. Check that the updated OCCT geometry engine is loaded.'
            };
        }

        const solids = objects().filter(object => {
            const data = object && object.userData || {};
            return !!(object && object.isMesh && object.geometry &&
                String(data.type || '').toLowerCase() === 'solid' &&
                object.visible !== false);
        });

        const results = [];
        const skipped = [];
        let testedPairs = 0;

        for (let i = 0; i < solids.length; i++) {
            for (let j = i + 1; j < solids.length; j++) {
                const a = solids[i], b = solids[j];
                const ca = classify(a), cb = classify(b);
                if (!ca || !cb || ca.type === 'unknown' || cb.type === 'unknown') {
                    skipped.push({
                        objectA: a.uuid || a.name || '',
                        objectB: b.uuid || b.name || '',
                        reason: 'Both solids must have a recognised structural member type.'
                    });
                    continue;
                }

                const gap = bboxGap(a, b);
                if (gap != null && gap > toleranceMm) continue;

                if (testedPairs >= maxPairs) {
                    skipped.push({
                        reason: `Pair limit (${maxPairs}) reached; remaining candidate pairs were not tested.`
                    });
                    return {
                        ok: true, version: VERSION, toleranceMm, solidCount: solids.length,
                        testedPairs, resultCount: results.length, results, skipped,
                        complete: false
                    };
                }

                testedPairs++;
                try {
                    const contact = await engine.measureContact(a, b, toleranceMm);
                    if (contact.status !== 'SEPARATE') {
                        results.push({
                            objectA: a.uuid || '',
                            nameA: a.name || '',
                            memberTypeA: ca.type,
                            objectB: b.uuid || '',
                            nameB: b.name || '',
                            memberTypeB: cb.type,
                            status: contact.status,
                            distanceMm: round(contact.distanceMm, 0.001),
                            commonAreaM2: round(contact.commonAreaMm2 / 1000000, 0.001),
                            commonVolumeM3: round(contact.commonVolumeMm3 / 1000000000, 0.000001),
                            toleranceMm
                        });
                    }
                } catch (error) {
                    skipped.push({
                        objectA: a.uuid || a.name || '',
                        objectB: b.uuid || b.name || '',
                        reason: error && error.message ? error.message : String(error)
                    });
                }
            }
        }

        return {
            ok: true,
            version: VERSION,
            toleranceMm,
            solidCount: solids.length,
            testedPairs,
            resultCount: results.length,
            results,
            skipped,
            complete: true,
            note: 'Diagnostic only. Contact areas are not deducted from shuttering quantities until face-to-row mapping is verified.'
        };
    }

    function calculate() {
        const unit = outputUnit();
        const result = buildRows(objects(), unit);
        return Object.assign({ ok: true, version: VERSION }, result);
    }

    function sync() {
        if (global.SafarEdgeMeasurements &&
            typeof global.SafarEdgeMeasurements.syncFromMenu === 'function') {
            const result = global.SafarEdgeMeasurements.syncFromMenu({ source: 'manual' });
            return Object.assign({ source: 'combined-measurement-sheet' }, result);
        }
        return { ok: false, message: 'Combined CAD measurement worksheet is not ready.' };
    }

    global.SafarEdgeShutteringTakeoff = {
        version: VERSION,
        headers: HEADERS.slice(),
        calculate,
        sync,
        buildRows,
        classify,
        auditContacts
    };

    console.info('SAFAR EDGE detailed shuttering takeoff ready:', VERSION,
        '(circle calculations use 3.142; through-openings deduct both exposed faces when opposing profile edge is verified)');
})(window);
