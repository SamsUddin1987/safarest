
/*
 * SAFAR EDGE - MODEL SPACE COMPONENT TABLE
 *
 * Tables are created from individual CAD line and text entities.
 * No floating HTML table and no THREE.Group table entity.
 */

(function (global) {
    'use strict';

    const CAD = global.CAD;
    const THREE = global.THREE;
    const Library = global.SafarEdgeComponentLibrary;

    if (!CAD || !THREE) {
        console.error('Component Table: CAD or THREE is unavailable.');
        return;
    }

    const DEFINITIONS = {
        COLUMN: {
            id: 'CAT-COL-001',
            name: 'COLUMN SCHEDULE',
            columns: ['Component ID', 'Length', 'Width', 'Height'],
            widths: [1000, 1200, 1200, 1200]
        },
        BEAM: {
            id: 'CAT-BEAM-001',
            name: 'BEAM SCHEDULE',
            columns: ['Component ID', 'Width', 'Depth', 'Length'],
            widths: [1000, 1200, 1200, 1200]
        },
        WALL: {
            id: 'CAT-WALL-001',
            name: 'WALL SCHEDULE',
            columns: ['Component ID', 'Length', 'Thickness', 'Height'],
            widths: [1000, 1200, 1200, 1200]
        },
        FOOTING: {
            id: 'CAT-FOOT-001',
            name: 'FOOTING SCHEDULE',
            columns: ['Component ID', 'Length', 'Width', 'Depth'],
            widths: [1000, 1200, 1200, 1200]
        },
        SLAB: {
            id: 'CAT-SLAB-001',
            name: 'SLAB SCHEDULE',
            columns: ['Component ID', 'Length', 'Width', 'Thickness'],
            widths: [1000, 1200, 1200, 1200]
        },
        LINTEL: {
            id: 'CAT-LINTEL-001',
            name: 'LINTEL SCHEDULE',
            columns: ['Component ID', 'Length', 'Width', 'Depth'],
            widths: [1000, 1200, 1200, 1200]
        }
    };

    let pendingSettings = null;

    function getCurrentLayer() {
        try {
            return CAD.Dimension &&
                typeof CAD.Dimension.getCurrentLayer === 'function'
                ? CAD.Dimension.getCurrentLayer()
                : '0';
        } catch (_) {
            return '0';
        }
    }

    function getLevels() {
        if (!Library) return [];
        try {
            return Library.getData().levels || [];
        } catch (_) {
            return [];
        }
    }

    function getCategoryTypes(categoryId) {
        if (!Library) return [];

        try {
            const data = Library.getData();
            const category = data.categories.find(
                item => item.categoryId === categoryId
            );
            return category ? category.types || [] : [];
        } catch (_) {
            return [];
        }
    }

    function getDimensions(categoryId, typeId, levelId) {
        if (!Library) return {};

        try {
            return Library.getTypeDimensions(
                categoryId,
                typeId,
                levelId
            ) || {};
        } catch (_) {
            return {};
        }
    }

    function readNumber(message, defaultValue) {
        const value = global.prompt(message, String(defaultValue));

        if (value === null) return null;

        const number = Number(value);

        if (!Number.isFinite(number) || number <= 0) {
            global.alert('Please enter a positive number.');
            return null;
        }

        return number;
    }

    function openSettings(categoryKey) {
        const libraryData = Library ? Library.getData() : null;

        if (!libraryData) {
            global.alert('Component Library data engine is not available.');
            return;
        }

        const category = libraryData.categories.find(item =>
            item.categoryId === categoryKey ||
            Object.keys(DEFINITIONS).some(key =>
                DEFINITIONS[key].id === item.categoryId &&
                key === String(categoryKey).toUpperCase()
            )
        );

        if (!category) {
            global.alert('Component category not found in the Component Library.');
            return;
        }

        const legacyKey = Object.keys(DEFINITIONS).find(
            key => DEFINITIONS[key].id === category.categoryId
        );

        let definition = legacyKey
            ? { ...DEFINITIONS[legacyKey] }
            : null;

        if (!definition) {
            const types = category.types || [];

            if (!types.length) {
                global.alert(
                    'No components found in ' + category.name +
                    '. Please add components first.'
                );
                return;
            }

            const firstDimensions = Library.getTypeDimensions(
                category.categoryId,
                types[0].typeId,
                libraryData.activeLevelId || libraryData.levels[0]?.levelId
            ) || {};

            const dimensionKeys = Object.keys(firstDimensions);

            if (!dimensionKeys.length) {
                global.alert(
                    'No component dimensions are available for ' +
                    category.name + '.'
                );
                return;
            }

            const title = category.name.toUpperCase();

            definition = {
                id: category.categoryId,
                name: title + ' SCHEDULE',
                columns: [
                    'Component ID',
                    ...dimensionKeys.map(key =>
                        key.charAt(0).toUpperCase() + key.slice(1)
                    )
                ],
                widths: [
                    1200,
                    ...dimensionKeys.map(() => 1200)
                ]
            };
        }

        definition.id = category.categoryId;
        definition.name = legacyKey
            ? definition.name
            : category.name.toUpperCase() + ' SCHEDULE';

        const levels = getLevels();

        let levelId = '';

        if (levels.length) {
            const options = levels.map(
                (level, index) =>
                    `${index + 1}. ${level.name} (${level.levelId})`
            ).join('\n');

            const answer = global.prompt(
                'Select floor level by number:\n' + options,
                '1'
            );

            if (answer === null) return;

            const index = Number(answer) - 1;

            if (!Number.isInteger(index) ||
                index < 0 || index >= levels.length) {
                global.alert('Invalid floor selection.');
                return;
            }

            levelId = levels[index].levelId;
        } else {
            levelId = global.prompt(
                'Enter floor level ID:',
                'GF'
            );

            if (levelId === null || !levelId.trim()) return;
            levelId = levelId.trim();
        }

        const layer = global.prompt(
            'Enter CAD layer name:',
            getCurrentLayer()
        );

        if (layer === null || !layer.trim()) return;

        const rowHeight = readNumber(
            'Enter body row height (drawing units):',
            400
        );
        if (rowHeight === null) return;

        const titleHeight = readNumber(
            'Enter title row height:',
            500
        );
        if (titleHeight === null) return;

        const headerHeight = readNumber(
            'Enter column heading row height:',
            400
        );
        if (headerHeight === null) return;

        const textHeight = readNumber(
            'Enter text height:',
            180
        );
        if (textHeight === null) return;

        const widths = [];

        for (let i = 0; i < definition.columns.length; i++) {
            const width = readNumber(
                'Enter width for "' +
                definition.columns[i] + '" column:',
                definition.widths[i]
            );

            if (width === null) return;
            widths.push(width);
        }

        const types = getCategoryTypes(definition.id);

        if (!types.length) {
            global.alert(
                'No components found in the Component Library for ' +
                definition.name + '. Please add components first.'
            );
            return;
        }

        const rowCount = types.length;

        pendingSettings = {
            categoryKey,
            definition,
            levelId,
            layer: layer.trim(),
            rowHeight,
            titleHeight,
            headerHeight,
            textHeight,
            widths,
            rowCount
        };

        const context = CAD.createContext();

        if (!context || typeof context.setTool !== 'function') {
            global.alert('CAD drawing context is not ready.');
            return;
        }

        context.setTool('component-table');

        context.setPrompt(
            'TABLE — Click the insertion point.'
        );
    }

    function createLine(p1, p2, context, metadata, layer) {
        const geometry = new THREE.BufferGeometry()
            .setFromPoints([
                new THREE.Vector3(p1.x, p1.y, 0),
                new THREE.Vector3(p2.x, p2.y, 0)
            ]);

        const material = new THREE.LineBasicMaterial({
            color: 0xffffff,
            transparent: false,
            depthTest: true,
            depthWrite: false,
            toneMapped: false
        });

        const line = new THREE.Line(geometry, material);

        line.userData = {
            type: 'line',
            layer,
            workPlane: 'XY',
            colorMode: 'ByLayer',
            originalColor: 0xffffff,
            isComponentTablePart: true,
            ...metadata
        };

        context.addEntity(line);

        if (CAD.Dimension &&
            typeof CAD.Dimension.applyLayerState === 'function') {
            CAD.Dimension.applyLayerState(line);
        }

        return line;
    }

    function createText(point, value, height, context, metadata, layer) {
        const textValue = String(value ?? '');

        const canvas = document.createElement('canvas');
        canvas.width = 1024;
        canvas.height = 128;

        const ctx = canvas.getContext('2d');

        if (!ctx) {
            throw new Error('Cannot create table text canvas.');
        }

        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 64px Arial';
        ctx.textBaseline = 'middle';
        ctx.fillText(textValue, 12, 64, 990);

        const texture = new THREE.CanvasTexture(canvas);
        texture.needsUpdate = true;

        const material = new THREE.SpriteMaterial({
            map: texture,
            transparent: true,
            depthTest: true,
            depthWrite: false,
            toneMapped: false
        });

        const sprite = new THREE.Sprite(material);

        const aspect = canvas.width / canvas.height;

        const worldHeight = height;
        const worldWidth = worldHeight * aspect;

        sprite.position.set(point.x + worldWidth / 2, point.y, 1);
        sprite.scale.set(worldWidth, worldHeight, 1);

        sprite.userData = {
            type: 'text',
            text: textValue,
            layer,
            originalColor: 0xffffff,
            colorMode: 'ByLayer',
            isComponentTablePart: true,
            ...metadata
        };

        context.addEntity(sprite);

        if (CAD.Dimension &&
            typeof CAD.Dimension.applyLayerState === 'function') {
            CAD.Dimension.applyLayerState(sprite);
        }

        return sprite;
    }

    function buildRows(settings) {
        const definition = settings.definition;
        const types = getCategoryTypes(definition.id);

        const rows = [];

        for (let i = 0; i < settings.rowCount; i++) {
            const type = types[i] || null;

            if (!type) {
                rows.push(['', '', '', '']);
                continue;
            }

            const dimensions = getDimensions(
                definition.id,
                type.typeId,
                settings.levelId
            );

            const values = [
                type.typeId
            ];

            definition.columns.slice(1).forEach(column => {
                const key = column.toLowerCase();

                values.push(
                    dimensions[key] !== undefined
                        ? dimensions[key]
                        : ''
                );
            });

            rows.push(values);
        }

        return rows;
    }

    function drawTable(point, context) {
        const settings = pendingSettings;

        if (!settings) {
            context.setPrompt('TABLE — No table settings found.');
            return;
        }

        const {
            definition,
            categoryKey,
            levelId,
            layer,
            rowHeight,
            titleHeight,
            headerHeight,
            textHeight,
            widths,
            rowCount
        } = settings;

        const tableId =
            'TABLE-' + categoryKey + '-' +
            Date.now().toString(36).toUpperCase();

        const totalWidth = widths.reduce(
            (sum, width) => sum + width,
            0
        );

        const totalHeight =
            titleHeight + headerHeight + rowHeight * rowCount;

        // Table is drawn downwards from the clicked point.
        const left = point.x;
        const top = point.y;
        const right = left + totalWidth;
        const bottom = top - totalHeight;

        const metadata = {
            tableId,
            category: categoryKey,
            categoryId: definition.id,
            floorLevel: levelId
        };

        const xs = [left];

        widths.forEach(width => {
            xs.push(xs[xs.length - 1] + width);
        });

        const ys = [
            top,
            top - titleHeight,
            top - titleHeight - headerHeight
        ];

        for (let i = 1; i <= rowCount; i++) {
            ys.push(
                top - titleHeight - headerHeight - rowHeight * i
            );
        }

        // Draw all vertical table lines.
        xs.forEach((x, columnIndex) => {
            createLine(
                { x, y: top },
                { x, y: bottom },
                context,
                { ...metadata, tablePart: 'vertical', columnIndex },
                layer
            );
        });

        // Draw all horizontal table lines.
        ys.forEach((y, rowIndex) => {
            createLine(
                { x: left, y },
                { x: right, y },
                context,
                { ...metadata, tablePart: 'horizontal', rowIndex },
                layer
            );
        });

        // Title text.
        createText(
            { x: left + textHeight * 0.35, y: top - titleHeight / 2 },
            definition.name + ' - ' + levelId,
            textHeight,
            context,
            { ...metadata, tablePart: 'title' },
            layer
        );

        // Column headings.
        let x = left;

        definition.columns.forEach((heading, columnIndex) => {
            createText(
                {
                    x: x + textHeight * 0.35,
                    y: top - titleHeight - headerHeight / 2
                },
                heading,
                textHeight,
                context,
                {
                    ...metadata,
                    tablePart: 'heading',
                    columnIndex
                },
                layer
            );

            x += widths[columnIndex];
        });

        // Component rows.
        // Component rows.
        const rows = buildRows(settings);
        const componentTypes = getCategoryTypes(definition.id);

        rows.forEach((row, rowIndex) => {
            const componentType = componentTypes[rowIndex];
            let cellX = left;

            row.forEach((value, columnIndex) => {
                createText(
                    {
                        x: cellX + textHeight * 0.35,
                        y: top - titleHeight - headerHeight -
                            rowHeight * rowIndex - rowHeight / 2
                    },
                    value,
                    textHeight,
                    context,
                    {
                        ...metadata,
                        tablePart: 'cell',
                        rowIndex,
                        columnIndex,
                        componentTypeId: componentType
                            ? componentType.typeId
                            : null
                    },
                    layer
                );

                cellX += widths[columnIndex];
            });
        });

        context.clearPreview();
        context.setPrompt(
            'TABLE inserted. Press ESC to finish.'
        );

        pendingSettings = null;

        if (global.SafarEdgeProjectFiles) {
            global.SafarEdgeProjectFiles.markDirty();
        }
    }

    CAD.registerTool('component-table', {
        onClick(point, context) {
            drawTable(point, context);
            context.setTool(null);
        },

        onFinish() {
            pendingSettings = null;
        }
    });

    global.SafarEdgeComponentTable = {
        openSettings,
        getDefinitions() {
            return DEFINITIONS;
        }
    };

})(window);
