/*
 * SAFAR EDGE — Geometry Input Validator
 * Day 8: Geometry validation foundation.
 *
 * Validates primitive dimensions and straight-sided 2D profiles before
 * Three.js geometry is constructed. This is input validation, not a
 * substitute for OCCT B-Rep validity checks.
 */
(function (global) {
    'use strict';

    function finitePositive(value, name) {
        const number = Number(value);
        if (!Number.isFinite(number) || number <= 0) {
            return { valid: false, errors: [name + ' must be a positive finite number.'] };
        }
        return { valid: true, value: number, errors: [] };
    }

    function pointXY(point, index) {
        const x = Number(Array.isArray(point) ? point[0] : point && point.x);
        const y = Number(Array.isArray(point) ? point[1] : point && point.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            return { valid: false, errors: ['Profile point ' + index + ' must contain finite x and y coordinates.'] };
        }
        return { valid: true, point: { x: x, y: y }, errors: [] };
    }

    function cross(a, b, c) {
        return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    }

    function onSegment(a, b, p, eps) {
        return Math.abs(cross(a, b, p)) <= eps &&
            p.x >= Math.min(a.x, b.x) - eps &&
            p.x <= Math.max(a.x, b.x) + eps &&
            p.y >= Math.min(a.y, b.y) - eps &&
            p.y <= Math.max(a.y, b.y) + eps;
    }

    function segmentsIntersect(a, b, c, d, eps) {
        const abC = cross(a, b, c);
        const abD = cross(a, b, d);
        const cdA = cross(c, d, a);
        const cdB = cross(c, d, b);

        if (((abC > eps && abD < -eps) || (abC < -eps && abD > eps)) &&
            ((cdA > eps && cdB < -eps) || (cdA < -eps && cdB > eps))) {
            return true;
        }

        return onSegment(a, b, c, eps) ||
            onSegment(a, b, d, eps) ||
            onSegment(c, d, a, eps) ||
            onSegment(c, d, b, eps);
    }

    function validateProfile2D(points, options) {
        options = options || {};
        const errors = [];
        const warnings = [];

        if (!Array.isArray(points) || points.length < 3) {
            return { valid: false, errors: ['A closed profile requires at least three points.'], warnings: [], points: [] };
        }

        const parsed = points.map(pointXY);
        parsed.forEach(function (item) {
            if (!item.valid) errors.push.apply(errors, item.errors);
        });
        if (errors.length) return { valid: false, errors: errors, warnings: warnings, points: [] };

        const vertices = parsed.map(function (item) { return item.point; });
        const scale = Math.max(1, ...vertices.map(function (p) {
            return Math.max(Math.abs(p.x), Math.abs(p.y));
        }));
        const eps = Math.max(1e-10, scale * 1e-10);

        // Remove a repeated closing vertex for edge analysis.
        if (vertices.length > 3) {
            const first = vertices[0];
            const last = vertices[vertices.length - 1];
            if (Math.hypot(first.x - last.x, first.y - last.y) <= eps) {
                vertices.pop();
                warnings.push('Repeated closing point was ignored.');
            }
        }

        if (vertices.length < 3) {
            errors.push('A profile requires at least three distinct vertices.');
            return { valid: false, errors: errors, warnings: warnings, points: vertices };
        }

        for (let i = 0; i < vertices.length; i++) {
            const next = vertices[(i + 1) % vertices.length];
            if (Math.hypot(vertices[i].x - next.x, vertices[i].y - next.y) <= eps) {
                errors.push('Profile contains a zero-length edge at vertex ' + i + '.');
            }
        }

        let twiceArea = 0;
        for (let i = 0; i < vertices.length; i++) {
            const a = vertices[i];
            const b = vertices[(i + 1) % vertices.length];
            twiceArea += a.x * b.y - b.x * a.y;
        }
        if (Math.abs(twiceArea) <= eps * eps) {
            errors.push('Profile area is zero or too small.');
        }

        // Non-adjacent edge intersections include touching/overlapping edges.
        const count = vertices.length;
        for (let i = 0; i < count; i++) {
            const a = vertices[i];
            const b = vertices[(i + 1) % count];
            for (let j = i + 1; j < count; j++) {
                const adjacent = j === i || j === i + 1 || (i === 0 && j === count - 1);
                if (adjacent) continue;
                const c = vertices[j];
                const d = vertices[(j + 1) % count];
                if (segmentsIntersect(a, b, c, d, eps)) {
                    errors.push('Profile self-intersection detected between edges ' + i + ' and ' + j + '.');
                }
            }
        }

        return {
            valid: errors.length === 0,
            errors: errors,
            warnings: warnings,
            points: vertices.map(function (p) { return [p.x, p.y]; }),
            area: Math.abs(twiceArea) / 2,
            clockwise: twiceArea < 0
        };
    }

    function validateExtrusion(payload) {
        payload = payload || {};
        const errors = [];
        const depth = finitePositive(payload.depth, 'Extrusion depth');
        if (!depth.valid) errors.push.apply(errors, depth.errors);

        const profile = validateProfile2D(payload.points);
        if (!profile.valid) errors.push.apply(errors, profile.errors);

        return {
            valid: errors.length === 0,
            errors: errors,
            warnings: profile.warnings || [],
            profile: profile
        };
    }

    global.SafarEdgeGeometryValidator = Object.freeze({
        validatePositive: finitePositive,
        validateProfile2D: validateProfile2D,
        validateExtrusion: validateExtrusion
    });
})(window);
