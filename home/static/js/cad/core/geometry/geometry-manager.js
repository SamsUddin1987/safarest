
/*
 * SAFAR EDGE — Geometry Manager
 * Day 3: Geometry Engine Foundation
 *
 * Responsibilities:
 *   - Manage engineering geometry definitions.
 *   - Attach definitions to existing CAD objects.
 *   - Retrieve geometry definitions.
 *   - Register geometry engines.
 *   - Route geometry operations to the selected engine.
 *
 * Important:
 *   This module does not replace CAD.addEntity().
 *   It does not replace Three.js rendering.
 *   It does not change the existing Undo/Redo system.
 */

(function (global) {
    'use strict';

    const Types = global.SafarEdgeGeometryTypes;

    if (!Types) {
        throw new Error(
            'SafarEdgeGeometryTypes must load before geometry-manager.js.'
        );
    }

    const STORAGE_KEY = 'safarGeometry';

    const engines = new Map();

    function getCADContext() {
        if (
            !global.CAD ||
            typeof global.CAD.createContext !== 'function'
        ) {
            throw new Error('SAFAR EDGE CAD context is unavailable.');
        }

        return global.CAD.createContext();
    }

    function getUserData(object) {
        if (!object || typeof object !== 'object') {
            throw new Error('A valid CAD object is required.');
        }

        object.userData = object.userData || {};

        return object.userData;
    }

    function cloneDefinition(definition) {
        return Types.cloneJSON(definition);
    }

    function markProjectDirty() {
        if (
            global.SafarEdgeProjectFiles &&
            typeof global.SafarEdgeProjectFiles.markDirty === 'function'
        ) {
            global.SafarEdgeProjectFiles.markDirty();
        }
    }

    function registerEngine(name, engine) {
        const engineName = String(name || '').trim().toLowerCase();

        if (!engineName) {
            throw new Error('Geometry engine name is required.');
        }

        if (!engine || typeof engine !== 'object') {
            throw new Error('A valid geometry engine is required.');
        }

        engines.set(engineName, engine);

        return true;
    }

    function unregisterEngine(name) {
        return engines.delete(
            String(name || '').trim().toLowerCase()
        );
    }

    function getEngine(name) {
        const engineName = String(name || 'three').toLowerCase();
        return engines.get(engineName) || null;
    }

    function createDefinition(options) {
        return Types.createDefinition(options);
    }

    function attach(object, definition) {
        if (!object) {
            throw new Error('Cannot attach geometry to an empty object.');
        }

        const validation = Types.validateDefinition(definition);

        if (!validation.valid) {
            throw new Error(
                'Invalid geometry definition: ' +
                validation.errors.join(' ')
            );
        }

        const userData = getUserData(object);

        userData[STORAGE_KEY] = cloneDefinition(definition);

        markProjectDirty();

        return userData[STORAGE_KEY];
    }

    function attachNew(object, options) {
        const definition = createDefinition(options);

        attach(object, definition);

        return definition;
    }

    function getDefinition(object) {
        if (!object || !object.userData) {
            return null;
        }

        const definition = object.userData[STORAGE_KEY];

        if (!definition) {
            return null;
        }

        const validation = Types.validateDefinition(definition);

        if (!validation.valid) {
            console.warn(
                'SAFAR EDGE: Invalid geometry metadata on object.',
                validation.errors
            );

            return null;
        }

        return cloneDefinition(definition);
    }

    function updateDefinition(object, updates) {
        const existing = getDefinition(object);

        if (!existing) {
            throw new Error(
                'This CAD object does not have an engineering geometry definition.'
            );
        }

        updates = updates || {};

        const updated = {
            ...existing,
            ...updates,

            parameters: {
                ...existing.parameters,
                ...(updates.parameters || {})
            },

            transform: {
                ...existing.transform,
                ...(updates.transform || {})
            },

            engineering: {
                ...existing.engineering,
                ...(updates.engineering || {})
            },

            source: {
                ...existing.source,
                ...(updates.source || {})
            },

            metadata: {
                ...existing.metadata,
                updatedAt: new Date().toISOString()
            }
        };

        attach(object, updated);

        return cloneDefinition(updated);
    }

    function removeDefinition(object) {
        if (!object || !object.userData) {
            return false;
        }

        if (!Object.prototype.hasOwnProperty.call(
            object.userData,
            STORAGE_KEY
        )) {
            return false;
        }

        delete object.userData[STORAGE_KEY];

        markProjectDirty();

        return true;
    }

    function findObjectByGeometryId(geometryId) {
        const context = getCADContext();
        const objects = context.getObjects() || [];

        for (const object of objects) {
            const definition = getDefinition(object);

            if (definition && definition.id === geometryId) {
                return object;
            }
        }

        return null;
    }

    function getAllDefinitions() {
        const context = getCADContext();
        const objects = context.getObjects() || [];

        return objects
            .map(function (object) {
                return {
                    object: object,
                    definition: getDefinition(object)
                };
            })
            .filter(function (entry) {
                return !!entry.definition;
            });
    }

    function execute(engineName, operationName, payload) {
        const engine = getEngine(engineName);

        if (!engine) {
            throw new Error(
                'Geometry engine "' + engineName + '" is not registered.'
            );
        }

        const operation = engine[operationName];

        if (typeof operation !== 'function') {
            throw new Error(
                'Operation "' + operationName +
                '" is not supported by engine "' + engineName + '".'
            );
        }

        return operation.call(engine, payload || {});
    }

    function getMeshMetrics(object) {
        if (
            !object ||
            !object.geometry ||
            !global.THREE ||
            !global.THREE.Box3
        ) {
            return null;
        }

        const geometry = object.geometry;

        if (typeof geometry.computeBoundingBox === 'function') {
            geometry.computeBoundingBox();
        }

        object.updateMatrixWorld(true);

        const bounds = new global.THREE.Box3().setFromObject(object);

        if (bounds.isEmpty()) {
            return null;
        }

        const size = new global.THREE.Vector3();
        bounds.getSize(size);

        return {
            source: 'three-mesh-bounding-box',
            dimensions: {
                x: size.x,
                y: size.y,
                z: size.z
            },
            units: 'drawing-units',
            note: 'Bounding-box dimensions only; not an exact solid volume.'
        };
    }

    function getStatus() {
        return {
            initialized: true,
            schema: 'safaredge.geometry',
            schemaVersion: 1,
            registeredEngines: Array.from(engines.keys()),
            cadAvailable: !!global.CAD,
            threeAvailable: !!global.THREE
        };
    }

    global.SafarEdgeGeometry = Object.freeze({
        createDefinition: createDefinition,
        attach: attach,
        attachNew: attachNew,
        getDefinition: getDefinition,
        updateDefinition: updateDefinition,
        removeDefinition: removeDefinition,
        findObjectByGeometryId: findObjectByGeometryId,
        getAllDefinitions: getAllDefinitions,

        registerEngine: registerEngine,
        unregisterEngine: unregisterEngine,
        getEngine: getEngine,
        execute: execute,

        getMeshMetrics: getMeshMetrics,
        getStatus: getStatus
    });

})(window);
