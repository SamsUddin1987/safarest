
/*
 * SAFAR EDGE
 * STRUCTURAL COMPONENT LIBRARY
 *
 * Stage 1: Central data engine
 *
 * Features:
 * - User-defined category IDs
 * - User-defined component type IDs
 * - Multiple floors / levels
 * - Different dimensions for the same type on different floors
 * - Existing CAD layer linking
 * - Manual and CAD-imported floor records
 *
 * No drawing engine or project recovery modifications.
 */

(function (global) {
    'use strict';

    const LIBRARY_ID = 'LIB-STR-001';

    const state = {
        libraryId: LIBRARY_ID,
        libraryName: 'Structural Component Library',

        categories: [],

        levels: [],

        levelSource: 'both',

        activeCategoryId: null,
        activeLevelId: null,

        revision: 1
    };

    function cleanText(value) {
        return String(value ?? '').trim();
    }

    function normalizeId(value) {
        return cleanText(value).toUpperCase();
    }

    function requireText(value, fieldName) {
        const result = cleanText(value);

        if (!result) {
            throw new Error(fieldName + ' is required.');
        }

        return result;
    }

    function requirePositiveNumber(value, fieldName) {
        const number = Number(value);

        if (!Number.isFinite(number) || number <= 0) {
            throw new Error(
                fieldName + ' must be a positive number.'
            );
        }

        return number;
    }

    function findCategory(categoryId) {
        const id = normalizeId(categoryId);

        return state.categories.find(
            category => category.categoryId === id
        ) || null;
    }

    function findLevel(levelId) {
        const id = normalizeId(levelId);

        return state.levels.find(
            level => level.levelId === id
        ) || null;
    }

    function findType(category, typeId) {
        const id = normalizeId(typeId);

        return category.types.find(
            type => type.typeId === id
        ) || null;
    }

    function notifyChanged(reason) {
        state.revision += 1;

        global.dispatchEvent(
            new CustomEvent('safar:component-library-changed', {
                detail: {
                    libraryId: state.libraryId,
                    revision: state.revision,
                    reason: reason || 'data-change'
                }
            })
        );
    }

    // -------------------------------------------------
    // CATEGORY MANAGEMENT
    // -------------------------------------------------

    function addCategory(options = {}) {
        const categoryId = normalizeId(
            requireText(options.categoryId, 'Category ID')
        );

        const name = requireText(options.name, 'Category name');

        if (findCategory(categoryId)) {
            throw new Error(
                'Category ID already exists: ' + categoryId
            );
        }

        const category = {
            categoryId,
            name,

            linkedLayer: {
                layerId: null,
                layerName: ''
            },

            types: []
        };

        state.categories.push(category);

        if (!state.activeCategoryId) {
            state.activeCategoryId = categoryId;
        }

        notifyChanged('category-added');

        return structuredClone(category);
    }

    function renameCategory(categoryId, newName) {
        const category = findCategory(categoryId);

        if (!category) {
            throw new Error('Category not found.');
        }

        category.name = requireText(newName, 'Category name');

        notifyChanged('category-renamed');

        return structuredClone(category);
    }

    function setCategoryLayer(categoryId, layerReference) {
        const category = findCategory(categoryId);

        if (!category) {
            throw new Error('Category not found.');
        }

        if (!layerReference ||
            !cleanText(layerReference.name)) {
            throw new Error('A valid existing CAD layer is required.');
        }

        category.linkedLayer = {
            layerId: layerReference.id
                ? cleanText(layerReference.id)
                : null,

            layerName: cleanText(layerReference.name)
        };

        notifyChanged('category-layer-changed');

        return structuredClone(category.linkedLayer);
    }

    // -------------------------------------------------
    // FLOOR / LEVEL MANAGEMENT
    // -------------------------------------------------

    function addLevel(options = {}) {
        const levelId = normalizeId(
            requireText(options.levelId, 'Level ID')
        );

        const name = requireText(options.name, 'Level name');

        if (findLevel(levelId)) {
            throw new Error('Level ID already exists: ' + levelId);
        }

        const elevation = options.elevation === null ||
            options.elevation === undefined ||
            options.elevation === ''
            ? null
            : Number(options.elevation);

        if (elevation !== null && !Number.isFinite(elevation)) {
            throw new Error('Level elevation must be numeric.');
        }

        const source = options.source === 'cad'
            ? 'cad'
            : 'manual';

        const level = {
            levelId,
            name,
            elevation,
            source,
            cadReference: options.cadReference
                ? cleanText(options.cadReference)
                : null
        };

        state.levels.push(level);

        if (!state.activeLevelId) {
            state.activeLevelId = levelId;
        }

        notifyChanged('level-added');

        return structuredClone(level);
    }

    function importCadLevels(levels) {
        if (!Array.isArray(levels)) {
            throw new Error('CAD levels must be an array.');
        }

        const imported = [];

        levels.forEach((item, index) => {
            const name = requireText(
                item.name,
                'CAD level name at index ' + index
            );

            const reference = cleanText(
                item.id || item.reference || name
            );

            const existing = state.levels.find(
                level =>
                    level.source === 'cad' &&
                    level.cadReference === reference
            );

            if (existing) {
                existing.name = name;

                if (item.elevation !== undefined) {
                    existing.elevation = Number(item.elevation);
                }

                imported.push(structuredClone(existing));
                return;
            }

            let levelId = normalizeId(
                item.levelId || ('CAD-' + reference)
            );

            let suffix = 1;
            const originalId = levelId;

            while (findLevel(levelId)) {
                levelId = originalId + '-' + suffix++;
            }

            const level = {
                levelId,
                name,
                elevation: item.elevation === undefined
                    ? null
                    : Number(item.elevation),
                source: 'cad',
                cadReference: reference
            };

            state.levels.push(level);
            imported.push(structuredClone(level));
        });

        notifyChanged('cad-levels-imported');

        return imported;
    }

    function setLevelSource(source) {
        if (!['manual', 'cad', 'both'].includes(source)) {
            throw new Error('Invalid level source.');
        }

        state.levelSource = source;

        notifyChanged('level-source-changed');
    }

    // -------------------------------------------------
    // COMPONENT TYPE MANAGEMENT
    // -------------------------------------------------

    function addType(categoryId, options = {}) {
        const category = findCategory(categoryId);

        if (!category) {
            throw new Error('Category not found.');
        }

        const typeId = normalizeId(
            requireText(options.typeId, 'Component type ID')
        );

        if (findType(category, typeId)) {
            throw new Error(
                'This type ID already exists in this category.'
            );
        }

        const type = {
            typeId,

            displayName: cleanText(options.displayName) || typeId,

            dimensions: {},

            properties: {}
        };

        category.types.push(type);

        notifyChanged('component-type-added');

        return structuredClone(type);
    }

    function renameType(categoryId, typeId, newDisplayName) {
        const category = findCategory(categoryId);

        if (!category) {
            throw new Error('Category not found.');
        }

        const type = findType(category, typeId);

        if (!type) {
            throw new Error('Component type not found.');
        }

        // The permanent user-defined typeId remains unchanged.
        type.displayName = requireText(
            newDisplayName,
            'Component display name'
        );

        notifyChanged('component-type-renamed');

        return structuredClone(type);
    }

    function setTypeDimensions(
        categoryId,
        typeId,
        levelId,
        dimensions
    ) {
        const category = findCategory(categoryId);

        if (!category) {
            throw new Error('Category not found.');
        }

        const type = findType(category, typeId);

        if (!type) {
            throw new Error('Component type not found.');
        }

        const level = findLevel(levelId);

        if (!level) {
            throw new Error('Floor / level not found.');
        }

        const cleanDimensions = {};

        Object.entries(dimensions || {}).forEach(([key, value]) => {
            cleanDimensions[key] = requirePositiveNumber(
                value,
                key
            );
        });

        if (!Object.keys(cleanDimensions).length) {
            throw new Error('At least one dimension is required.');
        }

        type.dimensions[level.levelId] = cleanDimensions;

        notifyChanged('component-dimensions-changed');

        return structuredClone(cleanDimensions);
    }

    function getTypeDimensions(categoryId, typeId, levelId) {
        const category = findCategory(categoryId);

        if (!category) return null;

        const type = findType(category, typeId);

        if (!type) return null;

        return type.dimensions[normalizeId(levelId)]
            ? structuredClone(
                type.dimensions[normalizeId(levelId)]
            )
            : null;
    }

    function getType(categoryId, typeId) {
        const category = findCategory(categoryId);

        if (!category) return null;

        const type = findType(category, typeId);

        return type ? structuredClone(type) : null;
    }

    // -------------------------------------------------
    // CATEGORY AND LEVEL SELECTION
    // -------------------------------------------------

    function setActiveCategory(categoryId) {
        const category = findCategory(categoryId);

        if (!category) {
            throw new Error('Category not found.');
        }

        state.activeCategoryId = category.categoryId;

        notifyChanged('active-category-changed');
    }

    function setActiveLevel(levelId) {
        const level = findLevel(levelId);

        if (!level) {
            throw new Error('Level not found.');
        }

        state.activeLevelId = level.levelId;

        notifyChanged('active-level-changed');
    }

    // -------------------------------------------------
    // DATA ACCESS AND PROJECT PERSISTENCE
    // -------------------------------------------------

    function getData() {
        return structuredClone(state);
    }

    function setData(data, options = {}) {
        if (!data || !Array.isArray(data.categories) ||
            !Array.isArray(data.levels)) {
            throw new Error(
                'Invalid Structural Component Library data.'
            );
        }

        // Validate the complete incoming data before replacing state.
        const categoryIds = new Set();

        data.categories.forEach(category => {
            const id = normalizeId(category.categoryId);

            if (!id || categoryIds.has(id)) {
                throw new Error('Invalid or duplicate category ID.');
            }

            categoryIds.add(id);

            if (!Array.isArray(category.types)) {
                throw new Error(
                    'Invalid component types in ' + id
                );
            }

            const typeIds = new Set();

            category.types.forEach(type => {
                const typeId = normalizeId(type.typeId);

                if (!typeId || typeIds.has(typeId)) {
                    throw new Error(
                        'Invalid or duplicate type ID in ' + id
                    );
                }

                typeIds.add(typeId);
            });
        });

        const levelIds = new Set();

        data.levels.forEach(level => {
            const id = normalizeId(level.levelId);

            if (!id || levelIds.has(id)) {
                throw new Error('Invalid or duplicate level ID.');
            }

            levelIds.add(id);
        });

        state.libraryId = data.libraryId || LIBRARY_ID;
        state.libraryName = data.libraryName ||
            'Structural Component Library';

        state.categories = structuredClone(data.categories);
        state.levels = structuredClone(data.levels);

        state.levelSource = data.levelSource || 'both';

        state.activeCategoryId = data.activeCategoryId || null;
        state.activeLevelId = data.activeLevelId || null;

        state.revision = Number(data.revision) || 1;

        if (!options.silent) {
            notifyChanged('library-data-restored');
        }

        return true;
    }

    function reset(options = {}) {
        state.categories = [];
        state.levels = [];

        state.activeCategoryId = null;
        state.activeLevelId = null;

        state.levelSource = 'both';

        if (!options.silent) {
            notifyChanged('library-reset');
        }
    }

    // -------------------------------------------------
    // PUBLIC API
    // -------------------------------------------------

    global.SafarEdgeComponentLibrary = {
        libraryId: LIBRARY_ID,

        addCategory,
        renameCategory,
        setCategoryLayer,

        addLevel,
        importCadLevels,
        setLevelSource,

        addType,
        renameType,
        setTypeDimensions,
        getTypeDimensions,
        getType,

        setActiveCategory,
        setActiveLevel,

        getData,
        setData,
        reset
    };

})(window);
