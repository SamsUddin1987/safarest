/**
 * SAFAR EDGE — DETAILED SHUTTERING TAKEOFF
 * Builds grouped face measurements from the actual extruded profile boundary.
 * Separate from concrete volume takeoff. No CAD geometry is modified.
 */
(function (global) {
    'use strict';

    const VERSION = '20261213-shuttering-detailed-4-contact-audit-1';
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
        return Number.isFinite(n) ? Math.round((n + Number.EPSILON) / step) * step : 0;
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
            edges.forEach(edge => {
                const length = round(edge.lengthMm / mmPerUnit, 0.001);
                const faceHeight = round(height / mmPerUnit, 0.001);
                const key = [member.type, layer, length.toFixed(3), faceHeight.toFixed(3)].join('|');
                if (!perMember.has(key)) perMember.set(key, {
                    memberType: member.type, layer, length, height: faceHeight,
                    faceCount: 0, rawAreaMm2: 0, edgeIndices: []
                });
                const item = perMember.get(key);
                item.faceCount += 1;
                item.rawAreaMm2 += edge.areaMm2;
                item.edgeIndices.push({ object: objectKey, edge: edge.edgeIndex });
            });

            perMember.forEach(item => {
                const key = [item.memberType, item.layer, item.length.toFixed(3),
                    item.height.toFixed(3), item.faceCount].join('|');
                if (!groups.has(key)) groups.set(key, {
                    memberType: item.memberType, layer: item.layer, nos: 0,
                    nosFactor: item.faceCount, length: item.length, height: item.height,
                    rawAreaMm2: 0, cutoutReview: false, edgeIndices: []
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
                description: `${group.layer} — ${group.memberType.replace(/_/g, ' ')} side shuttering`,
                nos: group.nos,
                nosFactor: group.nosFactor,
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

        // Keep gross faces first, then explicit negative opening deductions
        // and positive reveal rows. This makes every adjustment auditable.
        openingRows.forEach(row => rows.push({
            slNo: 0,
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
        try {
            const result = calculate();
            const written = writeSheet(result.rows);
            if (!written.ok) return written;
            return Object.assign({}, result, written);
        } catch (error) {
            console.error('SAFAR EDGE shuttering takeoff failed:', error);
            return { ok: false, message: error.message };
        }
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
