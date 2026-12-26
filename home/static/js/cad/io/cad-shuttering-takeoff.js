
/**
 * SAFAR EDGE — SHUTTERING TAKEOFF ENGINE
 * Phase 1: Structural member recognition and drawing audit.
 *
 * This module is deliberately independent of the existing concrete
 * measurement engine. It does not modify geometry or spreadsheet data.
 */
(function (global) {
    'use strict';

    const VERSION = '20261213-shuttering-phase-1';

    const MEMBER_TYPES = {
        footing: ['footing', 'isolated footing', 'combined footing', 'strip footing'],
        pile_cap: ['pile cap', 'pilecap'],
        raft: ['raft', 'raft foundation', 'raft slab'],
        column: ['column', 'rcc column'],
        pedestal: ['pedestal'],
        beam: ['beam', 'rcc beam'],
        tie_beam: ['tie beam'],
        plinth_beam: ['plinth beam'],
        lintel: ['lintel'],
        slab: ['slab', 'roof slab', 'floor slab'],
        chajja: ['chajja', 'sunshade'],
        canopy: ['canopy'],
        wall: ['wall', 'rcc wall'],
        shear_wall: ['shear wall', 'lift wall', 'core wall'],
        retaining_wall: ['retaining wall'],
        parapet: ['parapet'],
        staircase: ['staircase', 'stair'],
        landing: ['landing', 'stair landing'],
        ramp: ['ramp'],
        corbel: ['corbel'],
        counterfort: ['counterfort']
    };

    const NORMALIZED_NAMES = [];

    Object.entries(MEMBER_TYPES).forEach(([type, names]) => {
        names.forEach(name => {
            NORMALIZED_NAMES.push({
                type,
                name: normalize(name)
            });
        });
    });

    function normalize(value) {
        return String(value || '')
            .toLowerCase()
            .replace(/[_-]+/g, ' ')
            .replace(/[^\w\s]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function classifyMember(object) {
        if (!object || !object.userData) {
            return {
                type: 'unknown',
                source: 'none',
                confidence: 0
            };
        }

        const data = object.userData;

        // Explicit user-defined structural classification always wins.
        const explicit = normalize(
            data.shutteringMemberType ||
            data.structuralMemberType ||
            data.memberType
        );

        if (explicit) {
            const match = NORMALIZED_NAMES.find(item =>
                item.type === explicit ||
                item.name === explicit
            );

            if (match) {
                return {
                    type: match.type,
                    source: 'explicit',
                    confidence: 1
                };
            }
        }

        // Use CAD layer and entity name as automatic hints.
        const layer = normalize(data.layer || data.layerName);
        const name = normalize(object.name);

        const candidates = [
            { value: layer, source: 'layer' },
            { value: name, source: 'object-name' }
        ];

        for (const candidate of candidates) {
            if (!candidate.value) continue;

            const match = NORMALIZED_NAMES
                .slice()
                .sort((a, b) => b.name.length - a.name.length)
                .find(item =>
                    candidate.value === item.name ||
                    candidate.value.startsWith(item.name + ' ') ||
                    candidate.value.endsWith(' ' + item.name) ||
                    candidate.value.includes(' ' + item.name + ' ')
                );

            if (match) {
                return {
                    type: match.type,
                    source: candidate.source,
                    confidence: candidate.source === 'layer' ? 0.9 : 0.75
                };
            }
        }

        return {
            type: 'unknown',
            source: 'unclassified',
            confidence: 0
        };
    }

    function getDrawingObjects() {
        if (!global.CAD ||
            typeof global.CAD.createContext !== 'function') {
            throw new Error('CAD context is unavailable.');
        }

        const context = global.CAD.createContext();

        if (!context || typeof context.getObjects !== 'function') {
            throw new Error('CAD object collection is unavailable.');
        }

        return context.getObjects() || [];
    }

    function auditDrawing() {
        const objects = getDrawingObjects();

        const recognized = [];
        const unclassified = [];
        const ignored = [];

        objects.forEach((object, index) => {
            const data = object && object.userData || {};

            // Only inspect actual 3D solids in this phase.
            if (!(object && object.isMesh &&
                (data.type === 'solid' || data.is3D === true))) {
                ignored.push({
                    index,
                    name: object && object.name || '',
                    entityType: data.type || 'unknown'
                });
                return;
            }

            const result = classifyMember(object);

            const record = {
                index,
                uuid: object.uuid || '',
                name: object.name || '',
                layer: data.layer || data.layerName || '0',
                memberType: result.type,
                classificationSource: result.source,
                confidence: result.confidence,
                geometryEngine: data.geometryEngine || 'unknown',
                extrusionMode: data.extrusionMode || 'STANDARD',
                hasMeasurementProfile: !!data.measurementProfile,
                hasCutoutFeatures:
                    Array.isArray(data.cutoutFeatures) &&
                    data.cutoutFeatures.length > 0
            };

            if (result.type === 'unknown') {
                unclassified.push(record);
            } else {
                recognized.push(record);
            }
        });

        return {
            ok: true,
            version: VERSION,
            totalObjects: objects.length,
            recognizedCount: recognized.length,
            unclassifiedCount: unclassified.length,
            ignoredCount: ignored.length,
            recognized,
            unclassified,
            ignored
        };
    }

    function setMemberType(objectId, memberType) {
        const type = normalize(memberType);
        const valid = NORMALIZED_NAMES.some(item =>
            item.type === type || item.name === type
        );

        if (!valid) {
            return {
                ok: false,
                message: 'Unknown structural member type: ' + memberType
            };
        }

        const object = getDrawingObjects().find(item =>
            item && item.uuid === objectId
        );

        if (!object) {
            return {
                ok: false,
                message: 'CAD object was not found.'
            };
        }

        object.userData = object.userData || {};
        object.userData.shutteringMemberType = type;
        object.userData.shutteringClassificationSource = 'manual';

        if (global.SafarEdgeProjectFiles &&
            typeof global.SafarEdgeProjectFiles.markDirty === 'function') {
            global.SafarEdgeProjectFiles.markDirty();
        }

        return {
            ok: true,
            uuid: object.uuid,
            memberType: type
        };
    }

    /**
     * Phase 2 — Actual mesh face audit.
     *
     * Uses the current solid boundary, including OCCT Boolean results.
     * Coordinates are expected to be in drawing millimetres.
     * This is diagnostic only: it does not change geometry or quantities.
     */
    function auditShutteringFaces() {
        const objects = getDrawingObjects();
        const results = [];
        const skipped = [];

        const SIDE_LIMIT = 0.85;
        const HORIZONTAL_LIMIT = 0.85;
        const MM2_TO_M2 = 1 / 1000000;

        const bottomRequired = new Set([
            'beam', 'tie_beam', 'plinth_beam', 'lintel',
            'slab', 'raft', 'landing', 'chajja', 'canopy',
            'staircase', 'ramp', 'corbel', 'counterfort'
        ]);

        const sideOnly = new Set([
            'footing', 'pile_cap', 'column', 'pedestal',
            'wall', 'shear_wall', 'retaining_wall', 'parapet'
        ]);

        objects.forEach(object => {
            if (!object || !object.isMesh || !object.geometry) return;

            const data = object.userData || {};
            if (String(data.type || '').toLowerCase() !== 'solid') return;

            const classification = classifyMember(object);
            const memberType = classification.type;

            if (memberType === 'unknown') {
                skipped.push({
                    uuid: object.uuid,
                    name: object.name || '',
                    reason: 'Structural member type is unknown.'
                });
                return;
            }

            if (!bottomRequired.has(memberType) &&
                !sideOnly.has(memberType)) {
                skipped.push({
                    uuid: object.uuid,
                    name: object.name || '',
                    memberType,
                    reason: 'Face rules are not yet configured for this member.'
                });
                return;
            }

            const geometry = object.geometry;
            const position = geometry.getAttribute('position');

            if (!position || position.count < 3) {
                skipped.push({
                    uuid: object.uuid,
                    name: object.name || '',
                    reason: 'Mesh has no usable position attribute.'
                });
                return;
            }

            object.updateWorldMatrix(true, false);

            const matrix = object.matrixWorld;
            const index = geometry.index;
            const triangleCount = index
                ? Math.floor(index.count / 3)
                : Math.floor(position.count / 3);

            const a = new THREE.Vector3();
            const b = new THREE.Vector3();
            const c = new THREE.Vector3();
            const ab = new THREE.Vector3();
            const ac = new THREE.Vector3();
            const normal = new THREE.Vector3();

            const area = {
                sideM2: 0,
                bottomM2: 0,
                excludedTopM2: 0,
                otherM2: 0
            };

            const faces = {
                side: 0,
                bottom: 0,
                excludedTop: 0,
                other: 0
            };

            let invalidTriangles = 0;
            const bottomFacePoints = [];

            for (let i = 0; i < triangleCount; i++) {
                const ia = index ? index.getX(i * 3) : i * 3;
                const ib = index ? index.getX(i * 3 + 1) : i * 3 + 1;
                const ic = index ? index.getX(i * 3 + 2) : i * 3 + 2;

                a.fromBufferAttribute(position, ia).applyMatrix4(matrix);
                b.fromBufferAttribute(position, ib).applyMatrix4(matrix);
                c.fromBufferAttribute(position, ic).applyMatrix4(matrix);

                ab.subVectors(b, a);
                ac.subVectors(c, a);
                normal.crossVectors(ab, ac);

                const doubleArea = normal.length();

                if (!Number.isFinite(doubleArea) || doubleArea < 1e-9) {
                    invalidTriangles++;
                    continue;
                }

                const triangleAreaM2 =
                    doubleArea * 0.5 * MM2_TO_M2;

                normal.multiplyScalar(1 / doubleArea);

                // World Z is the vertical direction.
                // Up-facing horizontal surfaces are never shuttered.
                const verticalComponent = normal.z;

                if (Math.abs(verticalComponent) < SIDE_LIMIT) {
                    area.sideM2 += triangleAreaM2;
                    faces.side++;
                    continue;
                }

                if (verticalComponent <= -HORIZONTAL_LIMIT) {
                    if (bottomRequired.has(memberType)) {
                        area.bottomM2 += triangleAreaM2;
                        faces.bottom++;
                        bottomFacePoints.push(a.clone(), b.clone(), c.clone());
                    } else {
                        area.otherM2 += triangleAreaM2;
                        faces.other++;
                    }
                    continue;
                }

                if (verticalComponent >= HORIZONTAL_LIMIT) {
                    area.excludedTopM2 += triangleAreaM2;
                    faces.excludedTop++;
                    continue;
                }

                area.otherM2 += triangleAreaM2;
                faces.other++;
            }

            const candidateM2 =
                area.sideM2 + area.bottomM2;

            // Principal-axis dimensions of the actual downward-facing bottom
            // mesh in world XY. This supports beams rotated in plan.
            let bottomLengthM = 0;
            let bottomWidthM = 0;
            if (bottomFacePoints.length >= 3) {
                const meanX = bottomFacePoints.reduce((sum, p) => sum + p.x, 0) / bottomFacePoints.length;
                const meanY = bottomFacePoints.reduce((sum, p) => sum + p.y, 0) / bottomFacePoints.length;
                let xx = 0, xy = 0, yy = 0;
                bottomFacePoints.forEach(p => {
                    const dx = p.x - meanX, dy = p.y - meanY;
                    xx += dx * dx; xy += dx * dy; yy += dy * dy;
                });
                const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
                const ux = Math.cos(angle), uy = Math.sin(angle);
                const vx = -uy, vy = ux;
                let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
                bottomFacePoints.forEach(p => {
                    const dx = p.x - meanX, dy = p.y - meanY;
                    const u = dx * ux + dy * uy, v = dx * vx + dy * vy;
                    minU = Math.min(minU, u); maxU = Math.max(maxU, u);
                    minV = Math.min(minV, v); maxV = Math.max(maxV, v);
                });
                bottomLengthM = (maxU - minU) / 1000;
                bottomWidthM = (maxV - minV) / 1000;
                if (bottomWidthM > bottomLengthM) {
                    [bottomLengthM, bottomWidthM] = [bottomWidthM, bottomLengthM];
                }
            }

            results.push({
                uuid: object.uuid,
                name: object.name || '',
                layer: data.layer || data.layerName || '0',
                memberType,
                classificationSource: classification.source,
                geometryEngine: data.geometryEngine || 'unknown',
                booleanOperation: data.booleanOperation || '',
                cutoutCount: Array.isArray(data.cutoutFeatures)
                    ? data.cutoutFeatures.length : 0,
                triangleCount,
                invalidTriangles,
                sideM2: area.sideM2,
                bottomM2: area.bottomM2,
                bottomLengthM,
                bottomWidthM,
                excludedTopM2: area.excludedTopM2,
                otherM2: area.otherM2,
                candidateM2,
                faceCounts: faces
            });
        });

        return {
            ok: true,
            version: VERSION,
            verticalAxis: 'WORLD Z',
            unit: 'm²',
            resultCount: results.length,
            skippedCount: skipped.length,
            results,
            skipped
        };
    }

    global.SafarEdgeShuttering = {
        version: VERSION,
        memberTypes: Object.keys(MEMBER_TYPES),
        classifyMember,
        auditDrawing,
        auditShutteringFaces,
        setMemberType
    };

    console.info('SAFAR EDGE Shuttering Takeoff Phase 1 ready:', VERSION);

})(window);
