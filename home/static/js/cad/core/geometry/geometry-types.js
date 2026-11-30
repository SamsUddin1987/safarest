
/*
 * SAFAR EDGE — Geometry Types
 * Day 3: Geometry Engine Foundation
 *
 * Purpose:
 *   - Define standard geometry types.
 *   - Define a consistent engineering geometry data structure.
 *   - Keep geometry definitions independent of Three.js rendering.
 *
 * This file does not create CAD entities or modify the existing CAD engine.
 */

(function (global) {
    'use strict';

    const TYPES = Object.freeze({
        BOX: 'box',
        CYLINDER: 'cylinder',
        SPHERE: 'sphere',
        CONE: 'cone',
        TORUS: 'torus',
        ELLIPSOID: 'ellipsoid',
        EXTRUSION: 'extrusion',
        REVOLUTION: 'revolution',
        SWEEP: 'sweep',
        IMPORTED: 'imported',
        CUSTOM: 'custom'
    });

    const REPRESENTATIONS = Object.freeze({
        MESH: 'mesh',
        BREP: 'brep',
        PARAMETRIC: 'parametric',
        IMPORTED: 'imported'
    });

    const UNITS = Object.freeze({
        LENGTH: 'mm',
        AREA: 'm2',
        VOLUME: 'm3',
        ANGLE: 'degree'
    });

    function createId() {
        if (
            global.crypto &&
            typeof global.crypto.randomUUID === 'function'
        ) {
            return global.crypto.randomUUID();
        }

        return 'geo-' + Date.now().toString(36) +
            '-' + Math.random().toString(36).slice(2);
    }

    function isFiniteNumber(value) {
        return typeof value === 'number' && Number.isFinite(value);
    }

    function cloneJSON(value) {
        return JSON.parse(JSON.stringify(value));
    }

    function createDefinition(options) {
        options = options || {};

        const now = new Date().toISOString();
        const suppliedTransform = options.transform || {};
        const suppliedEngineering = options.engineering || {};
        const suppliedSource = options.source || {};

        return {
            schema: 'safaredge.geometry',
            schemaVersion: 1,

            id: options.id || createId(),
            type: options.type || TYPES.CUSTOM,
            representation:
                options.representation || REPRESENTATIONS.MESH,
            name: options.name || 'Geometry',

            parameters: options.parameters || {},

            transform: {
                position: {
                    x: 0, y: 0, z: 0,
                    ...(suppliedTransform.position || {})
                },
                rotation: {
                    x: 0, y: 0, z: 0,
                    ...(suppliedTransform.rotation || {})
                },
                scale: {
                    x: 1, y: 1, z: 1,
                    ...(suppliedTransform.scale || {})
                }
            },

            engineering: {
                category: suppliedEngineering.category ||
                    options.category || 'generic',
                materialId: suppliedEngineering.materialId ||
                    options.materialId || null,
                levelId: suppliedEngineering.levelId ||
                    options.levelId || null,
                phaseId: suppliedEngineering.phaseId ||
                    options.phaseId || null,
                properties: suppliedEngineering.properties || {}
            },

            source: {
                engine: suppliedSource.engine ||
                    options.engine || 'three',
                operation: suppliedSource.operation ||
                    options.operation || 'created',
                sourceEntityId: suppliedSource.sourceEntityId ||
                    options.sourceEntityId || null
            },

            metadata: {
                createdAt: options.createdAt || now,
                updatedAt: now
            }
        };
    }

    function validateDefinition(definition) {
        const errors = [];

        if (!definition || typeof definition !== 'object') {
            return {
                valid: false,
                errors: ['Geometry definition must be an object.']
            };
        }

        if (definition.schema !== 'safaredge.geometry') {
            errors.push('Invalid geometry schema.');
        }

        if (!definition.id || typeof definition.id !== 'string') {
            errors.push('Geometry ID is required.');
        }

        if (!Object.values(TYPES).includes(definition.type)) {
            errors.push('Unsupported geometry type.');
        }

        if (
            !Object.values(REPRESENTATIONS).includes(
                definition.representation
            )
        ) {
            errors.push('Unsupported geometry representation.');
        }

        if (
            !definition.parameters ||
            typeof definition.parameters !== 'object' ||
            Array.isArray(definition.parameters)
        ) {
            errors.push('Geometry parameters must be an object.');
        }

        const transform = definition.transform || {};

        ['position', 'rotation', 'scale'].forEach(function (key) {
            const value = transform[key];

            if (!value || typeof value !== 'object') {
                errors.push('Transform.' + key + ' is required.');
                return;
            }

            ['x', 'y', 'z'].forEach(function (axis) {
                if (!isFiniteNumber(value[axis])) {
                    errors.push(
                        'Transform.' + key + '.' + axis +
                        ' must be a finite number.'
                    );
                }
            });
        });

        return {
            valid: errors.length === 0,
            errors: errors
        };
    }

    global.SafarEdgeGeometryTypes = Object.freeze({
        TYPES: TYPES,
        REPRESENTATIONS: REPRESENTATIONS,
        UNITS: UNITS,
        createId: createId,
        createDefinition: createDefinition,
        validateDefinition: validateDefinition,
        cloneJSON: cloneJSON
    });

})(window);
