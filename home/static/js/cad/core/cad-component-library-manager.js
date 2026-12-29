
/*
 * SAFAR EDGE - GRAPHICAL COMPONENT LIBRARY MANAGER
 * Uses the existing cad-component-library.js data engine.
 * Does not modify CAD entities or table insertion.
 */

(function (global) {
    'use strict';

    const Library = global.SafarEdgeComponentLibrary;

    if (!Library) {
        console.error('Component Library data engine is not loaded.');
        return;
    }

    const CATEGORIES = [
        ['CAT-COL-001', 'COLUMN'],
        ['CAT-BEAM-001', 'BEAM'],
        ['CAT-WALL-001', 'WALL'],
        ['CAT-FOOT-001', 'FOOTING'],
        ['CAT-SLAB-001', 'SLAB'],
        ['CAT-LINTEL-001', 'LINTEL']
    ];

    const DIMENSIONS = {
        COLUMN: ['Length', 'Width', 'Height'],
        BEAM: ['Width', 'Depth', 'Length'],
        WALL: ['Length', 'Thickness', 'Height'],
        FOOTING: ['Length', 'Width', 'Depth'],
        SLAB: ['Length', 'Width', 'Thickness'],
        LINTEL: ['Length', 'Width', 'Depth']
    };

    let selectedCategoryId = null;
    let selectedLevelId = null;
    let activeTab = 'components';
    let root = null;

    function el(tag, props = {}, children = []) {
        const node = document.createElement(tag);

        Object.entries(props).forEach(([key, value]) => {
            if (key === 'className') node.className = value;
            else if (key === 'text') node.textContent = value;
            else if (key === 'html') node.innerHTML = value;
            else if (key.startsWith('on')) {
                node.addEventListener(key.substring(2).toLowerCase(), value);
            } else if (value !== undefined && value !== null) {
                node.setAttribute(key, value);
            }
        });

        (Array.isArray(children) ? children : [children]).forEach(child => {
            if (child instanceof Node) node.appendChild(child);
            else if (child !== null && child !== undefined) {
                node.appendChild(document.createTextNode(String(child)));
            }
        });

        return node;
    }

    function ensureCategories() {
        const data = Library.getData();

        CATEGORIES.forEach(([id, name]) => {
            if (!data.categories.some(c => c.categoryId === id)) {
                Library.addCategory({ categoryId: id, name });
            }
        });
    }

    function getSelectedCategory() {
        return Library.getData().categories.find(
            c => c.categoryId === selectedCategoryId
        ) || null;
    }

    function getSelectedLevel() {
        return Library.getData().levels.find(
            l => l.levelId === selectedLevelId
        ) || null;
    }

    function notify(message) {
        const area = root && root.querySelector('.scl-message');
        if (area) area.textContent = message;
    }

    function close() {
        if (root) root.remove();
        root = null;
    }

    function minimize() {
        if (!root) return;
        root.classList.toggle('scl-minimized');
    }

    function toggleMaximize() {
        if (!root) return;

        root.classList.remove('scl-minimized');
        root.classList.toggle('scl-maximized');
    }

    function addStyles() {
        if (document.getElementById('scl-manager-styles')) return;

        const style = el('style', {
            id: 'scl-manager-styles',
            text: `
                #scl-manager {
                    position: fixed;
                    inset: 5vh 5vw;
                    z-index: 100000;
                    background: var(--cad-panel-bg, #20252b);
                    color: var(--cad-text, #eee);
                    border: 1px solid #59616b;
                    border-radius: 9px;
                    box-shadow: 0 12px 45px #0008;
                    display: flex;
                    flex-direction: column;
                    font: 13px Arial, sans-serif;
                    overflow: hidden;
                }
                #scl-manager * { box-sizing: border-box; }
                #scl-manager .scl-head {
                    display:flex; align-items:center;
                    justify-content:space-between;
                    padding:13px 17px;
                    background:#303943;
                    border-bottom:1px solid #59616b;
                }
                #scl-manager .scl-head strong { font-size:16px; }
                #scl-manager button {
                    cursor:pointer; padding:7px 11px;
                    border:1px solid #69737d; border-radius:4px;
                    background:#35414c; color:inherit;
                }

                /* Component Library window controls */
                #scl-manager .scl-window-controls {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                }

                #scl-manager .scl-window-controls button {
                    min-width: 34px;
                    height: 32px;
                    padding: 4px 10px;
                    font-size: 16px;
                }

                #scl-manager.scl-maximized {
                    inset: 0 !important;
                    width: 100vw;
                    height: 100vh;
                    border-radius: 0;
                }

                #scl-manager.scl-minimized {
                    inset: auto 16px 16px auto !important;
                    width: 340px;
                    height: auto;
                    min-height: 0;
                    border-radius: 7px;
                }

                #scl-manager.scl-minimized .scl-body,
                #scl-manager.scl-minimized .scl-footer {
                    display: none !important;
                }

                #scl-manager button:hover { background:#465563; }
                #scl-manager button.primary {
                    background:#1769aa; border-color:#348bd0;
                }
                #scl-manager button.danger { background:#743d3d; }
                #scl-manager .scl-body {
                    display:grid; grid-template-columns:190px 1fr;
                    min-height:0; flex:1;
                }
                #scl-manager .scl-sidebar {
                    padding:12px; border-right:1px solid #59616b;
                    overflow:auto; background:#252c33;
                }
                #scl-manager .scl-sidebar h4 {
                    margin:10px 0 7px; color:#aebbc7;
                }
                #scl-manager .scl-category {
                    width:100%; text-align:left; margin:3px 0;
                }
                #scl-manager .scl-category.active {
                    background:#1769aa; border-color:#58a8e7;
                }
                #scl-manager .scl-main {
                    padding: 10px 12px;
                    overflow: hidden;
                    min-width: 0;
                    min-height: 0;
                    display: flex;
                    flex-direction: column;
                }
                #scl-manager .scl-tabs {
                    display:flex; gap:7px; margin-bottom:15px;
                    flex-wrap:wrap;
                }
                #scl-manager .scl-tabs button.active {
                    background:#1769aa;
                }
                #scl-manager .scl-field {
                    display:flex; flex-direction:column;
                    gap:5px; margin-bottom:12px;
                }
                #scl-manager input, #scl-manager select {
                    width:100%; min-width:0; padding:8px;
                    color:inherit; background:#171c21;
                    border:1px solid #59616b; border-radius:4px;
                }
                #scl-manager .scl-grid {
                    display:grid;
                    grid-template-columns:repeat(2,minmax(160px,1fr));
                    gap:12px;
                }
                #scl-manager table {
                    width:100%; border-collapse:collapse;
                    margin-top:12px;
                }
                #scl-manager th, #scl-manager td {
                    border:1px solid #515b65;
                    padding:8px; text-align:left;
                }
                #scl-manager th { background:#303943; }
                #scl-manager .scl-sheet-wrap {
                    width:100%;
                    overflow:auto;
                    border:1px solid #59616b;
                    border-radius:5px;
                    margin-top:12px;
                }

                #scl-manager .scl-luckysheet-wrap {
                    width: 100%;
                    flex: 1 1 0;
                    height: auto;
                    min-height: 0;
                    margin-top: 6px;
                    border: 1px solid #59616b;
                    border-radius: 5px;
                    overflow: hidden;
                    background: #fff;
                }

                #scl-manager .scl-luckysheet-frame {
                    display: block;
                    width: 100%;
                    height: 100%;
                    border: 0;
                    background: #fff;
                }

                /* Keep manager sections fixed; spreadsheet gets remaining height */
                #scl-manager .scl-head,
                #scl-manager .scl-footer {
                    flex: 0 0 auto;
                }

                #scl-manager .scl-body {
                    overflow: hidden;
                    min-height: 0;
                }

                #scl-manager .scl-main > .scl-tabs {
                    flex: 0 0 auto;
                    margin-bottom: 7px;
                }

                #scl-manager .scl-main > h3 {
                    flex: 0 0 auto;
                    margin: 3px 0 5px;
                    font-size: 21px;
                }

                #scl-manager .scl-main > p {
                    flex: 0 0 auto;
                    margin: 3px 0 6px;
                }

                #scl-manager .scl-main > .scl-actions {
                    flex: 0 0 auto;
                    display: flex;
                    flex-direction: row;
                    align-items: flex-end;
                    gap: 8px;
                    margin: 2px 0 0;
                }

                #scl-manager .scl-main > .scl-actions .scl-field {
                    margin: 0;
                    min-width: 180px;
                    max-width: 260px;
                }

                #scl-manager .scl-main > .scl-actions button {
                    flex: 0 0 auto;
                    min-height: 34px;
                }

                #scl-manager .scl-luckysheet-wrap {
                    flex: 1 1 0;
                }

                #scl-manager .scl-luckysheet-frame {
                    min-height: 0;
                }

                #scl-manager table.scl-sheet {
                    min-width:900px;
                    margin:0;
                    border-collapse:separate;
                    border-spacing:0;
                    background:#f4f6f8;
                    color:#17202a;
                }

                #scl-manager .scl-sheet th {
                    position:sticky;
                    top:0;
                    z-index:2;
                    white-space:nowrap;
                    background:#dce5ed;
                    color:#203247;
                }

                #scl-manager .scl-sheet td {
                    padding:3px;
                }

                #scl-manager .scl-sheet input {
                    min-width:90px;
                    width:100%;
                    height:32px;
                    padding:5px 7px;
                    border:1px solid #bdc8d2;
                    border-radius:2px;
                    background:#fff;
                    color:#17202a;
                }

                #scl-manager .scl-sheet input[readonly] {
                    background:#e9eef2;
                    font-weight:600;
                }

                #scl-manager .scl-sheet input:disabled {
                    background:#dfe4e8;
                    color:#78838d;
                }

                #scl-manager .scl-sheet tr:nth-child(even) td {
                    background:#edf1f4;
                }

                #scl-manager .scl-sheet td:first-child {
                    text-align:center;
                    min-width:45px;
                }
                #scl-manager .scl-actions {
                    display:flex; gap:8px; flex-wrap:wrap;
                    margin:12px 0;
                }
                #scl-manager .scl-message {
                    color:#8fd2a0; min-height:20px;
                    margin-top:10px;
                }
                #scl-manager .scl-footer {
                    padding:9px 15px; border-top:1px solid #59616b;
                    color:#aebbc7;
                }
                @media(max-width:650px) {
                    #scl-manager { inset:2vh 2vw; }
                    #scl-manager .scl-body {
                        grid-template-columns:125px 1fr;
                    }
                    #scl-manager .scl-grid {
                        grid-template-columns:1fr;
                    }
                }
                
                /* ==========================================
                COMPONENT LIBRARY — FINAL FULL WORKSPACE
                ========================================== */

                /* Full-screen manager by default */
                #scl-manager {
                    position: fixed;
                    inset: 0 !important;
                    width: 100vw;
                    height: 100vh;
                    overflow: hidden;
                    border-radius: 0;
                    display: flex;
                    flex-direction: column;
                }

                /* Thin title ribbon */
                #scl-manager .scl-head {
                    flex: 0 0 34px;
                    height: 34px;
                    min-height: 34px;
                    padding: 2px 8px;
                }

                #scl-manager .scl-head strong {
                    font-size: 13px;
                }

                #scl-manager .scl-window-controls {
                    display: flex;
                    align-items: center;
                    gap: 4px;
                }

                #scl-manager .scl-window-controls button {
                    min-width: 29px;
                    height: 27px;
                    padding: 1px 7px;
                    font-size: 13px;
                }

                /* Left navigation and main workspace */
                #scl-manager .scl-body {
                    display: grid;
                    grid-template-columns: 185px minmax(0, 1fr);
                    flex: 1 1 0;
                    min-height: 0;
                    overflow: hidden;
                }

                /* Ensure the main workspace fills the available manager height */
                #scl-manager .scl-body {
                    flex: 1 1 0;
                    height: 0;
                    min-height: 0;
                }

                #scl-manager .scl-main {
                    height: 100%;
                    min-height: 0;
                }

                #scl-manager .scl-luckysheet-wrap {
                    min-height: 0;
                    height: 100%;
                }

                #scl-manager .scl-sidebar {
                    padding: 7px;
                    overflow-y: auto;
                    overflow-x: hidden;
                }

                #scl-manager .scl-sidebar h4 {
                    margin: 5px 0;
                    font-size: 15px;
                }

                #scl-manager .scl-category {
                    margin: 2px 0;
                    padding: 6px 8px;
                }

                /* Main workspace uses a compact two-row grid */
                #scl-manager .scl-main {
                    display: grid;
                    grid-template-columns: auto minmax(0, 1fr);
                    grid-template-rows: 34px minmax(0, 1fr);
                    column-gap: 8px;
                    row-gap: 4px;
                    padding: 5px 8px;
                    min-width: 0;
                    min-height: 0;
                    overflow: hidden;
                }
                
                /* Remove unused bottom space below the spreadsheet */
                #scl-manager .scl-main > .scl-message {
                    grid-column: 1 / -1;
                    grid-row: 1;
                    align-self: end;
                    justify-self: end;
                    z-index: 5;
                    margin: 0;
                    min-height: 0;
                    padding: 0 8px;
                    pointer-events: none;
                }

                /* Hide redundant headings and descriptions */
                #scl-manager .scl-main > h3,
                #scl-manager .scl-main > p {
                    display: none !important;
                }

                /* Components / Floors / Table Defaults */
                #scl-manager .scl-main > .scl-tabs {
                    grid-column: 1;
                    grid-row: 1;
                    display: flex;
                    align-items: center;
                    gap: 5px;
                    margin: 0;
                    flex-wrap: nowrap;
                }

                #scl-manager .scl-tabs button {
                    height: 29px;
                    padding: 4px 9px;
                    font-size: 12px;
                    white-space: nowrap;
                }

                /* Linked CAD layer on the same horizontal line */
                #scl-manager .scl-main > .scl-actions {
                    grid-column: 2;
                    grid-row: 1;
                    display: flex;
                    flex-direction: row;
                    align-items: center;
                    gap: 6px;
                    margin: 0;
                    min-width: 0;
                }

                #scl-manager .scl-main > .scl-actions .scl-field {
                    display: flex;
                    flex-direction: row;
                    align-items: center;
                    gap: 5px;
                    margin: 0;
                    min-width: 0;
                    max-width: 420px;
                }

                #scl-manager .scl-main > .scl-actions label {
                    white-space: nowrap;
                    font-size: 11px;
                }

                #scl-manager .scl-main > .scl-actions input {
                    width: 170px;
                    height: 28px;
                    padding: 3px 6px;
                }

                #scl-manager .scl-main > .scl-actions button {
                    height: 28px;
                    padding: 3px 9px;
                    white-space: nowrap;
                }

                /* Spreadsheet occupies all remaining space */
                #scl-manager .scl-luckysheet-wrap {
                    grid-column: 1 / -1;
                    grid-row: 2;
                    width: 100%;
                    height: 100%;
                    min-height: 0;
                    margin: 0;
                    overflow: hidden;
                }

                #scl-manager .scl-luckysheet-frame {
                    display: block;
                    width: 100%;
                    height: 100%;
                    min-height: 0;
                    border: 0;
                }

                /* Remove redundant bottom status/footer */
                #scl-manager .scl-footer {
                    display: none !important;
                }

                /* Minimize */
                #scl-manager.scl-minimized {
                    inset: auto 12px 12px auto !important;
                    width: 340px;
                    height: auto;
                }

                #scl-manager.scl-minimized .scl-body {
                    display: none !important;
                }

                /* Maximize */
                #scl-manager.scl-maximized {
                    inset: 0 !important;
                    width: 100vw;
                    height: 100vh;
                    border-radius: 0;
                }
            `
        });

        document.head.appendChild(style);
    }

    function field(label, name, value = '', type = 'text') {
        const input = el('input', {
            type,
            name,
            value: String(value ?? '')
        });

        return el('label', { className: 'scl-field' }, [
            el('span', { text: label }),
            input
        ]);
    }

    function selectField(label, name, options, selected) {
        const select = el('select', { name });

        options.forEach(item => {
            const option = el('option', {
                value: item.value,
                text: item.label
            });

            if (String(item.value) === String(selected ?? '')) {
                option.selected = true;
            }

            select.appendChild(option);
        });

        return el('label', { className: 'scl-field' }, [
            el('span', { text: label }),
            select
        ]);
    }

    function button(label, callback, className = '') {
        return el('button', {
            type: 'button',
            className,
            text: label,
            onClick: callback
        });
    }

    function render() {
        if (!root) return;

        const data = Library.getData();
        const category = getSelectedCategory();
        const level = getSelectedLevel();

        root.innerHTML = '';

        const windowControls = el(
            'div',
            { className: 'scl-window-controls' },
            [
                button('—', minimize),
                button('□', toggleMaximize),
                button('✕ Close', close)
            ]
        );

        const header = el('div', { className: 'scl-head' }, [
            el('strong', { text: 'SAFAR EDGE — Component Library' }),
            windowControls
        ]);

        const sidebar = el('aside', { className: 'scl-sidebar' });

        sidebar.appendChild(el('h4', { text: 'COMPONENT CATEGORY' }));

        data.categories.forEach(c => {
            sidebar.appendChild(button(
                c.name,
                () => {
                    selectedCategoryId = c.categoryId;
                    try { Library.setActiveCategory(c.categoryId); } catch (_) {}
                    activeTab = 'components';
                    render();
                },
                'scl-category' +
                    (c.categoryId === selectedCategoryId ? ' active' : '')
            ));
        });

        // Add new component category
        sidebar.appendChild(button('+ Add Category', () => {
            const name = prompt('Enter new component category name:');

            if (name === null) return;

            const cleanName = name.trim();

            if (!cleanName) {
                alert('Category name cannot be empty.');
                return;
            }

            const existing = Library.getData().categories;

            if (existing.some(c =>
                c.name.trim().toLowerCase() === cleanName.toLowerCase()
            )) {
                alert('This category already exists.');
                return;
            }

            // Generate a unique permanent category ID.
            const slug = cleanName
                .toUpperCase()
                .replace(/[^A-Z0-9]+/g, '-')
                .replace(/^-|-$/g, '');

            let categoryId = 'CAT-' + slug;
            let counter = 1;

            while (existing.some(c => c.categoryId === categoryId)) {
                counter++;
                categoryId = 'CAT-' + slug + '-' + counter;
            }

            try {
                Library.addCategory({
                    categoryId,
                    name: cleanName
                });

                selectedCategoryId = categoryId;
                Library.setActiveCategory(categoryId);
                activeTab = 'components';
                render();

            } catch (error) {
                alert('Could not add category: ' + error.message);
            }
        }));

        // Rename selected component category
        sidebar.appendChild(button('Edit Category Name', () => {
            const category = getSelectedCategory();

            if (!category) {
                alert('Please select a category first.');
                return;
            }

            const name = prompt(
                'Enter new category name:',
                category.name
            );

            if (name === null) return;

            const cleanName = name.trim();

            if (!cleanName) {
                alert('Category name cannot be empty.');
                return;
            }

            const duplicate = Library.getData().categories.some(c =>
                c.categoryId !== category.categoryId &&
                c.name.trim().toLowerCase() === cleanName.toLowerCase()
            );

            if (duplicate) {
                alert('Another category already uses this name.');
                return;
            }

            try {
                Library.renameCategory(category.categoryId, cleanName);
                render();

            } catch (error) {
                alert('Could not rename category: ' + error.message);
            }
        }));

        sidebar.appendChild(el('h4', { text: 'FLOOR / LEVEL' }));

        sidebar.appendChild(button(
            '+ Add Floor',
            () => {
                activeTab = 'levels';
                render();
            }
        ));

        const levelSelect = el('select', {
            name: 'active-level',
            onChange: event => {
                selectedLevelId = event.target.value || null;

                if (selectedLevelId) {
                    try { Library.setActiveLevel(selectedLevelId); } catch (_) {}
                }

                render();
            }
        });

        levelSelect.appendChild(el('option', {
            value: '',
            text: 'Select Floor'
        }));

        data.levels.forEach(l => {
            const option = el('option', {
                value: l.levelId,
                text: `${l.levelId} — ${l.name}`
            });
            option.selected = l.levelId === selectedLevelId;
            levelSelect.appendChild(option);
        });

        sidebar.appendChild(levelSelect);

        const main = el('main', { className: 'scl-main' });

        const tabs = el('div', { className: 'scl-tabs' }, [
            button('Components', () => {
                activeTab = 'components';
                render();
            }, activeTab === 'components' ? 'active' : ''),
            button('Floors', () => {
                activeTab = 'levels';
                render();
            }, activeTab === 'levels' ? 'active' : ''),
            button('Table Defaults', () => {
                activeTab = 'defaults';
                render();
            }, activeTab === 'defaults' ? 'active' : '')
        ]);

        main.appendChild(tabs);

        if (activeTab === 'levels') {
            renderLevels(main, data);
        } else if (activeTab === 'defaults') {
            renderDefaults(main);
        } else {
            renderComponents(main, category, level);
        }

        const messageArea = el('div', {
            className: 'scl-message'
        });

        main.appendChild(messageArea);

        root.appendChild(header);
        root.appendChild(el('div', {
            className: 'scl-body'
        }, [sidebar, main]));

        root.appendChild(el('div', {
            className: 'scl-footer',
            text: 'Changes are saved with the active .est project and local recovery snapshots.'
        }));
    }

    function renderLevels(main, data) {
        main.appendChild(el('h3', { text: 'Floor / Level Manager' }));

        const form = el('div', { className: 'scl-grid' });

        form.appendChild(field('Floor ID', 'levelId', 'GF'));
        form.appendChild(field('Floor Name', 'name', 'Ground Floor'));
        form.appendChild(field('Elevation (mm)', 'elevation', '0', 'number'));

        const source = selectField('Level Source', 'source', [
            { value: 'manual', label: 'Manual' },
            { value: 'cad', label: 'CAD' }
        ], 'manual');

        form.appendChild(source);

        main.appendChild(form);

        main.appendChild(button('Add Floor', () => {
            const id = form.querySelector('[name=levelId]').value.trim();
            const name = form.querySelector('[name=name]').value.trim();
            const elevationText = form.querySelector('[name=elevation]').value;
            const sourceValue = form.querySelector('[name=source]').value;

            try {
                Library.addLevel({
                    levelId: id,
                    name,
                    elevation: elevationText === ''
                        ? null : Number(elevationText),
                    source: sourceValue
                });

                selectedLevelId = id.toUpperCase();
                render();
            } catch (error) {
                notify(error.message);
            }
        }, 'primary'));

        const sourceSelect = selectField('Use Levels From', 'levelSource', [
            { value: 'manual', label: 'Manual only' },
            { value: 'cad', label: 'CAD only' },
            { value: 'both', label: 'Both' }
        ], data.levelSource);

        main.appendChild(sourceSelect);

        main.appendChild(button('Update Level Source', () => {
            try {
                Library.setLevelSource(
                    sourceSelect.querySelector('select').value
                );
                notify('Level source updated.');
            } catch (error) {
                notify(error.message);
            }
        }));

        const table = el('table');
        table.appendChild(el('tr', {}, [
            el('th', { text: 'ID' }),
            el('th', { text: 'Floor Name' }),
            el('th', { text: 'Elevation (mm)' }),
            el('th', { text: 'Source' })
        ]));

        data.levels.forEach(l => {
            table.appendChild(el('tr', {}, [
                el('td', { text: l.levelId }),
                el('td', { text: l.name }),
                el('td', { text: l.elevation ?? 'Not set' }),
                el('td', { text: l.source })
            ]));
        });

        main.appendChild(table);
    }

    
    function renderComponents(main, category, level) {
        if (!category) {
            main.appendChild(el('p', {
                text: 'Select a component category.'
            }));
            return;
        }

        const dimensionNames = DIMENSIONS[category.name.toUpperCase()] ||
            ['Length', 'Width', 'Height'];

        const dimensionKeys = dimensionNames.map(name =>
            name.toLowerCase()
        );

        main.appendChild(el('h3', {
            text: category.name + ' — Component Spreadsheet'
        }));

        main.appendChild(el('p', {
            text: level
                ? 'Edit spreadsheet cells and click Save to Component Library. Dimensions are in mm.'
                : 'Select a floor / level before entering component dimensions.'
        }));

        const toolbar = el('div', {
            className: 'scl-actions'
        });

        const layerSettings =
            window.CAD?.Dimension?.getLayerSettings?.() || {};

        const layerNames = Object.keys(layerSettings);

        // Find an existing CAD layer matching this category.
        const categoryName = String(category.name || '')
            .trim()
            .toLowerCase();

        const matchingLayer = layerNames.find(name =>
            name.trim().toLowerCase() === categoryName
        );

        // Use the matching category layer by default.
        // Do not retain an incorrect previous link to layer "0".
        const savedLayer =
            category.linkedLayer?.name ||
            category.linkedLayer?.layerName ||
            '';

        const selectedLayer =
            matchingLayer ||
            (savedLayer !== '0' && layerSettings[savedLayer]
                ? savedLayer
                : '');

        const layerOptions = [
            { value: '', label: '-- Select CAD Layer --' },
            ...layerNames.map(name => ({
                value: name,
                label: name
            }))
        ];

        const layerSelect = selectField(
            'Linked CAD Layer Name',
            'layerName',
            layerOptions,
            selectedLayer
        );

        const layerDropdown = layerSelect.querySelector('select');

        layerDropdown.addEventListener('change', () => {
            const name = layerDropdown.value.trim();

            if (!name) return;

            try {
                Library.setCategoryLayer(category.categoryId, {
                    name
                });

                notify('CAD layer linked: ' + name);
            } catch (error) {
                notify('Layer linking failed: ' + error.message);
            }
        });

        toolbar.appendChild(layerSelect);

        main.appendChild(toolbar);

        // Create isolated Luckysheet spreadsheet.
        const frameWrap = el('div', {
            className: 'scl-luckysheet-wrap'
        });

        const frame = el('iframe', {
            className: 'scl-luckysheet-frame',
            title: 'Component Library Spreadsheet'
        });

        frameWrap.appendChild(frame);
        main.appendChild(frameWrap);

        // Prepare spreadsheet headings.
        const initialRows = [
            ['No.', 'Component ID', 'Description']
                .concat(dimensionNames.map(name => name + ' (mm)'))
        ];

        // Load existing component records.
        (category.types || []).forEach((type, index) => {

            const dimensions = level
                ? (
                    Library.getTypeDimensions(
                        category.categoryId,
                        type.typeId,
                        level.levelId
                    ) || {}
                )
                : {};

            initialRows.push([
                index + 1,
                type.typeId,
                type.displayName || type.typeId,
                ...dimensionKeys.map(key => dimensions[key] ?? '')
            ]);
        });

        // Keep one empty row when no components exist.
        if (initialRows.length === 1) {
            initialRows.push([
                1,
                '',
                '',
                ...dimensionKeys.map(() => '')
            ]);
        }

        // Build the isolated spreadsheet document.
        const iframeDocument = `<!doctype html>
<html>
<head>
<meta charset="utf-8">

<link rel="stylesheet"
 href="https://cdn.jsdelivr.net/npm/luckysheet/dist/plugins/css/pluginsCss.css">

<link rel="stylesheet"
 href="https://cdn.jsdelivr.net/npm/luckysheet/dist/plugins/plugins.css">

<link rel="stylesheet"
 href="https://cdn.jsdelivr.net/npm/luckysheet/dist/css/luckysheet.css">

<link rel="stylesheet"
 href="https://cdn.jsdelivr.net/npm/luckysheet/dist/assets/iconfont/iconfont.css">

<style>
html, body {
    margin: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    font: 13px Arial;
}

#bar {
    height: 38px;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 9px;
    background: #e8edf2;
    border-bottom: 1px solid #b9c4ce;
    box-sizing: border-box;
}

#bar button {
    padding: 5px 10px;
    border: 1px solid #8795a3;
    border-radius: 3px;
    background: #fff;
    cursor: pointer;
}

#sheet {
    position: absolute;
    left: 0;
    right: 0;
    top: 39px;
    bottom: 0;
}
</style>
</head>

<body>

<div id="bar">
    <button id="add">Add blank row</button>
    <button id="save">Save to Component Library</button>
    <span>Enter positive dimensions in mm.</span>
</div>

<div id="sheet"></div>

<script src="https://cdn.jsdelivr.net/npm/luckysheet/dist/plugins/js/plugin.js"><\/script>

<script src="https://cdn.jsdelivr.net/npm/luckysheet/dist/luckysheet.umd.js"><\/script>

<script>

const rows = ${JSON.stringify(initialRows)};

function toSheetData(matrix) {
    const cells = [];

    matrix.forEach((row, r) => {
        row.forEach((value, c) => {
            cells.push({
                r: r,
                c: c,
                v: {
                    v: value,
                    m: value === null || value === undefined
                        ? ''
                        : String(value)
                }
            });
        });
    });

    return cells;
}

luckysheet.create({
    container: 'sheet',
    lang: 'en',
    showinfobar: false,
    showsheetbar: false,
    showstatisticBar: true,
    showtoolbar: true,
    enableAddRow: true,
    enableAddCol: false,
    allowCopy: true,

    data: [{
        name: '${category.name.replace(/'/g, "\\'")}',
        index: 'component_sheet',
        order: 0,
        status: 1,
        celldata: toSheetData(rows),
        config: {}
    }],

    row: 100,
    column: 100,
    defaultColWidth: 150,
    defaultRowHeight: 26
});

// Add blank rows.
document.getElementById('add').addEventListener('click', () => {

    const current = luckysheet.getAllSheets()[0];
    const count = (current.data || []).length;

    luckysheet.insertRow(
        count,
        count + 19,
        'bottom'
    );
});


// Send spreadsheet data to parent CAD workspace.
document.getElementById('save').addEventListener('click', () => {

    try {
        const sheet = luckysheet.getAllSheets()[0];

        if (!sheet || !Array.isArray(sheet.data)) {
            throw new Error('Could not read spreadsheet data.');
        }

        const matrix = sheet.data;

        // Read both nested Luckysheet values and direct cell values.
        const values = matrix.map(row => {

            if (!Array.isArray(row)) return [];

            return Array.from(
                { length: Math.max(row.length, 3 + ${dimensionKeys.length}) },
                (_, columnIndex) => {

                    const cell = row[columnIndex];

                    if (!cell) return '';

                    let value = cell.v;

                    // Standard nested Luckysheet cell format.
                    if (
                        value &&
                        typeof value === 'object' &&
                        Object.prototype.hasOwnProperty.call(value, 'v')
                    ) {
                        value = value.v;
                    }

                    // Fallback for cells storing displayed text.
                    if (value === undefined || value === null) {
                        value = cell.m ?? '';
                    }

                    return value;
                }
            );
        });

        console.log(
            'SAFAR EDGE Component Library: spreadsheet data prepared',
            values
        );

        parent.postMessage({
            type: 'SAFAR_COMPONENT_SHEET_SAVE',
            categoryId: ${JSON.stringify(category.categoryId)},
            levelId: ${JSON.stringify(level ? level.levelId : null)},
            values
        }, '*');

    } catch (error) {

        console.error(
            'Component Library spreadsheet read error:',
            error
        );

        alert('Unable to read spreadsheet: ' + error.message);
    }

});

<\/script>

</body>
</html>`;

        frame.srcdoc = iframeDocument;

        main.appendChild(el('p', {
            text: level
                ? 'Save writes spreadsheet rows into the master Component Library.'
                : 'Floor selection is required before saving.'
        }));

        if (!level) {
            frame.style.pointerEvents = 'none';
            frame.style.opacity = '0.55';

            notify(
                'Select a floor / level to enable component spreadsheet editing.'
            );
        }

        // Bind save listener only once.
        if (!global.__sclLuckysheetMessageBound) {

            global.__sclLuckysheetMessageBound = true;

            global.addEventListener('message', event => {

                const message = event.data;

                if (!message ||
                    message.type !== 'SAFAR_COMPONENT_SHEET_SAVE') {
                    return;
                }

                const activeFrame = root &&
                    root.querySelector('.scl-luckysheet-frame');

                if (!activeFrame ||
                    event.source !== activeFrame.contentWindow) {
                    return;
                }

                if (message.categoryId !== selectedCategoryId ||
                    message.levelId !== selectedLevelId) {
                    return;
                }

                const activeCategory = getSelectedCategory();
                const activeLevel = getSelectedLevel();

                if (!activeCategory || !activeLevel) {
                    return;
                }

                const activeDimensionKeys =
                    (DIMENSIONS[activeCategory.name.toUpperCase()] ||
                    ['Length', 'Width', 'Height'])
                    .map(name => name.toLowerCase());

                try {

                    const rows = Array.isArray(message.values)
                        ? message.values
                        : [];

                    const seen = new Set();
                    let saved = 0;

                    rows.slice(1).forEach((row, index) => {

                        if (!Array.isArray(row)) return;

                        const typeId = String(row[1] ?? '').trim();
                        const description = String(row[2] ?? '').trim();

                        const dimensionValues = row.slice(
                            3,
                            3 + activeDimensionKeys.length
                        );

                        if (
                            !typeId &&
                            !description &&
                            dimensionValues.every(
                                value => String(value ?? '').trim() === ''
                            )
                        ) {
                            return;
                        }

                        if (!typeId) {
                            throw new Error(
                                'Row ' + (index + 2) +
                                ': Component ID is required.'
                            );
                        }

                        if (seen.has(typeId)) {
                            throw new Error(
                                'Duplicate Component ID: ' + typeId
                            );
                        }

                        seen.add(typeId);

                        let type = Library.getType(
                            activeCategory.categoryId,
                            typeId
                        );

                        if (!type) {

                            Library.addType(
                                activeCategory.categoryId,
                                {
                                    typeId,
                                    displayName: description || typeId
                                }
                            );

                            type = Library.getType(
                                activeCategory.categoryId,
                                typeId
                            );

                        } else if (
                            description &&
                            description !== type.displayName
                        ) {

                            Library.renameType(
                                activeCategory.categoryId,
                                typeId,
                                description
                            );
                        }

                        const dimensions = {};

                        activeDimensionKeys.forEach((key, i) => {

                            const raw = String(
                                dimensionValues[i] ?? ''
                            ).trim();

                            if (raw === '') return;

                            const number = Number(raw);

                            if (
                                !Number.isFinite(number) ||
                                number <= 0
                            ) {
                                throw new Error(
                                    typeId + ': ' + key +
                                    ' must be a positive number.'
                                );
                            }

                            dimensions[key] = number;
                        });

                        if (Object.keys(dimensions).length) {

                            Library.setTypeDimensions(
                                activeCategory.categoryId,
                                typeId,
                                activeLevel.levelId,
                                dimensions
                            );
                        }

                        saved += 1;
                    });

                    notify(
                        'Saved ' + saved +
                        ' component row(s) to the master library.'
                    );

                } catch (error) {

                    notify('Save failed: ' + error.message);
                }
            });
        }
    }

    function renderDefaults(main) {
        main.appendChild(el('h3', {
            text: 'Table Defaults'
        }));

        main.appendChild(el('p', {
            text:
                'These settings are prepared for the next table insertion integration. ' +
                'They do not yet change the working table insertion tool.'
        }));

        const categories = Library.getData().categories;

        const categorySelect = selectField(
            'Table Category',
            'defaultCategory',
            categories.map(c => ({
                value: c.categoryId,
                label: c.name
            })),
            selectedCategoryId || categories[0]?.categoryId
        );

        main.appendChild(categorySelect);

        const form = el('div', { className: 'scl-grid' });

        form.appendChild(field('Row Height (mm)', 'rowHeight', '300', 'number'));
        form.appendChild(field('Header Height (mm)', 'headerHeight', '400', 'number'));
        form.appendChild(field('Title Height (mm)', 'titleHeight', '500', 'number'));
        form.appendChild(field('Text Height (mm)', 'textHeight', '150', 'number'));
        form.appendChild(field('Column Widths (mm, comma separated)', 'widths', '300,450,300', 'text'));

        main.appendChild(form);

        main.appendChild(button('Save Table Defaults', () => {
            const categoryId = categorySelect.querySelector('select').value;
            const values = {};

            form.querySelectorAll('input').forEach(input => {
                values[input.name] = input.value;
            });

            const widths = values.widths.split(',')
                .map(value => Number(value.trim()));

            const numbers = [
                Number(values.rowHeight),
                Number(values.headerHeight),
                Number(values.titleHeight),
                Number(values.textHeight),
                ...widths
            ];

            if (numbers.some(n => !Number.isFinite(n) || n <= 0)) {
                notify('All table dimensions must be positive numbers.');
                return;
            }

            try {
                const key = 'SAFAR_EDGE_TABLE_DEFAULTS';
                const saved = JSON.parse(
                    global.localStorage.getItem(key) || '{}'
                );

                saved[categoryId] = {
                    rowHeight: Number(values.rowHeight),
                    headerHeight: Number(values.headerHeight),
                    titleHeight: Number(values.titleHeight),
                    textHeight: Number(values.textHeight),
                    widths
                };

                global.localStorage.setItem(key, JSON.stringify(saved));
                notify('Table defaults saved in this browser.');
            } catch (error) {
                notify('Could not save defaults: ' + error.message);
            }
        }, 'primary'));
    }

    function open() {
        ensureCategories();

        if (root) {
            render();
            return;
        }

        addStyles();

        selectedCategoryId =
            Library.getData().activeCategoryId ||
            Library.getData().categories[0]?.categoryId ||
            null;

        selectedLevelId =
            Library.getData().activeLevelId ||
            Library.getData().levels[0]?.levelId ||
            null;

        root = el('section', { id: 'scl-manager' });

        root.classList.add('scl-maximized');

        document.body.appendChild(root);

        render();
    }

    function openLevelManager() {
        activeTab = 'levels';
        open();
    }

    function openCategoryManager() {
        activeTab = 'components';
        open();
    }

    global.SafarEdgeComponentLibraryManager = {
        open,
        close,
        openLevelManager,
        openCategoryManager,
        getData: () => Library.getData()
    };

})(window);
