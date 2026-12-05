/* SAFAR EDGE unified menu search.
 * Searches the existing CAD menubar DOM; does not duplicate menu definitions
 * or replace existing menu click handlers / CAD command implementations.
 *
 * Search examples:
 *   DRAW
 *   DRAW+LINE
 *   DRAW+SHAPES+CIRCLE
 *   MODIFY+MOVE
 *   FILE+IMPORT+PDF
 *   DIMENSION
 */
(() => {
    'use strict';

    if (window.SafarEdgeMenuSearch) return;

    const INPUT_SELECTOR = '#cad-hud-input, #cad-cmd-input';
    const MENU_ROOT_SELECTOR = '.cad-menubar > .cad-menu';
    const OVERLAY_ID = 'safar-edge-menu-search';
    const MAX_RESULTS = 18;

    let activeInput = null;
    let results = [];
    let selectedIndex = 0;
    let overlay = null;
    let refreshFrame = 0;

    const normalise = value => String(value || '')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase();

    const visibleText = element => {
        if (!element) return '';
        return (element.innerText || element.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
    };

    function getDirectPanel(menuElement) {
        return Array.from(menuElement.children)
            .find(child => child.classList &&
                child.classList.contains('cad-menu-panel')) || null;
    }

    function getDirectTrigger(menuElement) {
        return Array.from(menuElement.children)
            .find(child => child.classList &&
                child.classList.contains('cad-menu-trigger')) || null;
    }

    function getSubTrigger(subElement) {
        return Array.from(subElement.children)
            .find(child => child.classList &&
                child.classList.contains('cad-menu-sub-trigger')) || null;
    }

    function getSubPanel(subElement) {
        return Array.from(subElement.children)
            .find(child => child.classList &&
                child.classList.contains('cad-menu-panel')) || null;
    }

    function collectMenuEntries() {
        const entries = [];

        function walkPanel(panel, path, ancestors) {
            if (!panel) return;

            Array.from(panel.children).forEach(child => {
                if (child.matches('hr, .separator')) return;

                if (child.classList.contains('cad-menu-sub')) {
                    const trigger = getSubTrigger(child);
                    const subPanel = getSubPanel(child);
                    const title = visibleText(trigger).replace(/[›»]\s*$/, '');

                    if (title) {
                        const nextPath = path.concat(title);
                        entries.push({
                            kind: 'submenu',
                            label: title,
                            path: nextPath,
                            element: trigger,
                            ancestors: ancestors.slice(),
                            disabled: !!(trigger && trigger.disabled)
                        });
                        walkPanel(
                            subPanel,
                            nextPath,
                            ancestors.concat(child)
                        );
                    }
                    return;
                }

                if (child.classList.contains('cad-menu-item')) {
                    const label = visibleText(child);
                    if (!label) return;

                    entries.push({
                        kind: 'item',
                        label,
                        path: path.slice(),
                        element: child,
                        ancestors: ancestors.slice(),
                        disabled: !!child.disabled
                    });
                }
            });
        }

        document.querySelectorAll(MENU_ROOT_SELECTOR).forEach(menu => {
            const trigger = getDirectTrigger(menu);
            const panel = getDirectPanel(menu);
            const title = visibleText(trigger);
            if (!title) return;

            entries.push({
                kind: 'menu',
                label: title,
                path: [title],
                element: trigger,
                ancestors: [],
                disabled: !!(trigger && trigger.disabled)
            });

            walkPanel(panel, [title], []);
        });

        return entries;
    }

    function splitCriteria(raw) {
        return String(raw || '')
            .split('+')
            .map(part => normalise(part))
            .filter(Boolean);
    }

    function entrySearchText(entry) {
        const element = entry.element;
        const extra = element
            ? [
                element.getAttribute('title'),
                element.getAttribute('aria-label'),
                element.getAttribute('data-search')
            ].filter(Boolean).join(' ')
            : '';

        return normalise([
            entry.label,
            entry.path.join(' '),
            extra
        ].join(' '));
    }

    function getRegisteredCommands() {
        try {
            return window.CAD && typeof window.CAD.getCommands === 'function'
                ? window.CAD.getCommands() : [];
        } catch (_) {
            return [];
        }
    }

    function splitCommandCriteria(raw) {
        return String(raw || '').split('+').map(normalise).filter(Boolean);
    }

    function commandSearchText(command) {
        return normalise([
            command.name,
            ...(Array.isArray(command.aliases) ? command.aliases : []),
            command.category,
            command.desc,
            command.description
        ].filter(Boolean).join(' '));
    }

    function findCommandMatches(raw) {
        const criteria = splitCommandCriteria(raw);
        if (!criteria.length) return [];

        return getRegisteredCommands().map(command => {
            const name = normalise(command.name);
            const aliases = (command.aliases || []).map(normalise);
            const haystack = commandSearchText(command);
            const exact = criteria.length === 1 &&
                (name === criteria[0] || aliases.includes(criteria[0]));
            const prefix = criteria.length === 1 &&
                (name.startsWith(criteria[0]) || aliases.some(a => a.startsWith(criteria[0])));
            const rank = exact ? 0 : prefix ? 1 : 2;
            return { kind: 'command', command, label: command.name, path: [],
                disabled: !(typeof command.execute === 'function' || typeof command.run === 'function'),
                exact, rank, haystack };
        }).filter(item => criteria.every(term => item.haystack.includes(term)))
          .sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label));
    }

    function isExactCommandAlias(raw) {
        const criteria = splitCommandCriteria(raw);
        if (criteria.length !== 1) return false;
        return getRegisteredCommands().some(command =>
            normalise(command.name) === criteria[0] ||
            (command.aliases || []).some(alias => normalise(alias) === criteria[0])
        );
    }

    function findMatches(raw) {
        const criteria = splitCriteria(raw);
        if (!criteria.length) return [];

        // Commands always appear before menu entries. This makes command
        // discovery the primary workflow while retaining menu navigation.
        const commandMatches = findCommandMatches(raw);
        const entries = collectMenuEntries();

        const matches = entries.filter(entry => {
            const haystack = entrySearchText(entry);
            return criteria.every(term => haystack.includes(term));
        });

        // Prefer exact menu matches, then alphabetic path ordering.
        matches.sort((a, b) => {
            const aText = entrySearchText(a);
            const bText = entrySearchText(b);
            const aExact = criteria.some(term => normalise(a.label) === term);
            const bExact = criteria.some(term => normalise(b.label) === term);

            if (aExact !== bExact) return aExact ? -1 : 1;

            const aDepth = a.path.length + (a.kind === 'item' ? 1 : 0);
            const bDepth = b.path.length + (b.kind === 'item' ? 1 : 0);
            if (aDepth !== bDepth) return aDepth - bDepth;

            const pathCompare = a.path.join(' ').localeCompare(b.path.join(' '));
            return pathCompare || a.label.localeCompare(b.label) ||
                aText.localeCompare(bText);
        });

        return commandMatches.concat(matches).slice(0, MAX_RESULTS);
    }

    function ensureOverlay() {
        if (overlay && overlay.isConnected) return overlay;

        overlay = document.createElement('div');
        overlay.id = OVERLAY_ID;
        overlay.setAttribute('role', 'listbox');
        overlay.style.cssText = `
            position:fixed;
            display:none;
            z-index:30000;
            width:max-content;
            min-width:190px;
            max-width:min(560px, calc(100vw - 16px));
            max-height:min(320px, calc(100vh - 24px));
            overflow:auto;
            box-sizing:border-box;
            padding:4px;
            background:rgba(24,24,24,.98);
            border:1px solid #52616b;
            border-radius:4px;
            box-shadow:0 5px 16px rgba(0,0,0,.45);
            color:#e8eef2;
            font:14px Calibri,Arial,sans-serif;
            line-height:1.5;
            white-space:nowrap;
        `;
        document.body.appendChild(overlay);
        return overlay;
    }

    function positionOverlay() {
        if (!activeInput || !activeInput.isConnected || !overlay) return;

        const rect = activeInput.getBoundingClientRect();
        const width = Math.min(
            Math.max(190, overlay.scrollWidth + 2),
            window.innerWidth - 16,
            560
        );

        let left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
        let top = rect.bottom + 5;

        const height = Math.min(overlay.scrollHeight, 320);
        if (top + height > window.innerHeight - 8) {
            top = Math.max(8, rect.top - height - 5);
        }

        overlay.style.left = `${left}px`;
        overlay.style.top = `${top}px`;
        overlay.style.width = 'max-content';
        overlay.style.maxWidth = `${Math.max(190, Math.min(560, window.innerWidth - 16))}px`;
    }

    function render() {
        const box = ensureOverlay();
        box.replaceChildren();

        results.forEach((entry, index) => {
            const row = document.createElement('div');
            row.setAttribute('role', 'option');
            row.setAttribute('aria-selected', index === selectedIndex ? 'true' : 'false');

            const pathText = entry.path.join('  ›  ');
            if (entry.kind === 'command') {
                const aliases = (entry.command.aliases || []).join(', ');
                row.textContent = `${entry.label}${aliases ? '  (' + aliases + ')' : ''}` +
                    (entry.disabled ? '  [NOT IMPLEMENTED]' : '  [COMMAND]');
            } else {
                const prefix = entry.kind === 'menu'
                    ? '[MENU] '
                    : entry.kind === 'submenu'
                        ? '[SUBMENU] '
                        : '[MENU ITEM] ';
                row.textContent = `${prefix}${pathText}${entry.kind === 'item' ? '  ›  ' + entry.label : ''}` +
                    (entry.disabled ? '  [UNAVAILABLE]' : '');
            }

            row.style.cssText = `
                padding:5px 9px;
                cursor:${entry.disabled ? 'not-allowed' : 'pointer'};
                border-radius:2px;
                color:${entry.disabled ? '#858585' : '#00e6bd'};
                background:${index === selectedIndex ? '#094771' : 'transparent'};
                outline:${index === selectedIndex ? '1px solid #1675b9' : 'none'};
                white-space:nowrap;
            `;

            row.addEventListener('pointerdown', event => {
                event.preventDefault();
                if (entry.disabled) return;
                activate(entry);
            });

            box.appendChild(row);
        });

        box.style.display = results.length ? 'block' : 'none';
        positionOverlay();
    }

    function openAncestors(entry) {
        (entry.ancestors || []).forEach(submenu => {
            submenu.classList.add('open');
        });

        const rootMenu = entry.element &&
            entry.element.closest('.cad-menu');
        if (rootMenu) rootMenu.classList.add('open');
    }

    function closeOverlay() {
        results = [];
        selectedIndex = 0;
        if (overlay) overlay.style.display = 'none';
    }

    function activate(entry) {
        if (!entry || entry.disabled) return;

        if (entry.kind === 'command') {
            const name = entry.command.name;
            closeOverlay();
            if (activeInput) activeInput.value = '';
            if (window.CAD && typeof window.CAD.executeCommand === 'function') {
                window.CAD.executeCommand(name);
            } else if (typeof window.runCADCommand === 'function') {
                window.runCADCommand(name);
            }
            return;
        }

        if (!entry.element) return;
        const target = entry.element;

        if (entry.kind === 'menu' || entry.kind === 'submenu') {
            target.click();
            closeOverlay();
            if (activeInput) activeInput.focus();
            return;
        }

        openAncestors(entry);

        // Use the original HTML click handler. This preserves the existing
        // command/menu implementation and its safeguards.
        target.click();
        closeOverlay();
    }

    // Menu search must never take over input while a CAD tool/command is active.
    // This checks both the public CAD API and the legacy shared runtime state,
    // because some command modules update the latter directly.
    function isCADCommandActive() {
        let toolName = '';
        let pending = null;

        try {
            if (window.CAD && typeof window.CAD.getToolName === 'function') {
                toolName = String(window.CAD.getToolName() || '').trim().toLowerCase();
            }
            if (window.CAD && typeof window.CAD.getPendingCommand === 'function') {
                pending = window.CAD.getPendingCommand();
            }
        } catch (_) {}

        const legacyToolActive =
            (typeof currentTool !== 'undefined' &&
                String(currentTool || '').toLowerCase() !== 'select') ||
            (typeof isDrawing !== 'undefined' && !!isDrawing);
        const legacyPromptActive =
            (typeof pendingCommand !== 'undefined' && !!pendingCommand);

        return (!!toolName && toolName !== 'select') || !!pending ||
            legacyToolActive || legacyPromptActive;
    }

    function isMenuSearchQuery(value) {
        const query = normalise(value);
        if (!query || /^[-+@#.,\d]/.test(query)) return false;

        // Only take over when the query actually matches an existing menu
        // entry. Otherwise the existing CAD command autocomplete remains active.
        return findMatches(query).length > 0;
    }

    function onInput(event) {
        const input = event.target;
        if (!input || !input.matches || !input.matches(INPUT_SELECTOR)) return;

        // Critical: do not display either menu-item or command suggestions
        // while LINE/ALIGN/MIRROR or any other CAD command is in progress.
        // Let the active command's normal input handlers receive the keystroke.
        if (isCADCommandActive()) {
            closeOverlay();
            activeInput = null;
            return;
        }

        const value = input.value || '';

        // A complete command name or alias belongs to the normal CAD command
        // input path. Enter executes it directly without requiring a list pick.
        if (isExactCommandAlias(value)) {
            if (activeInput === input) closeOverlay();
            activeInput = null;
            return;
        }

        const matches = findMatches(value);

        if (!matches.length) {
            if (activeInput === input) closeOverlay();
            activeInput = null;
            return; // Let the existing command autocomplete handle it.
        }

        activeInput = input;
        event.stopImmediatePropagation();

        // Preserve the existing cursor input's horizontal auto-sizing.
        if (input.id === 'cad-hud-input') {
            input.style.width = Math.max(60, Math.ceil(value.length * 7.5 + 14)) + 'px';
        }

        results = matches;
        selectedIndex = 0;

        // Suppress the command-only overlay for menu-aware matches.
        const commandOverlay = document.getElementById('cad-cmd-overlay');
        if (commandOverlay) commandOverlay.style.display = 'none';

        render();
    }

    function onKeyDown(event) {
        if (!activeInput || event.target !== activeInput || !results.length) return;

        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopImmediatePropagation();
            const delta = event.key === 'ArrowDown' ? 1 : -1;
            selectedIndex = (selectedIndex + delta + results.length) % results.length;
            render();
            return;
        }

        if (event.key === 'Tab') {
            event.preventDefault();
            event.stopImmediatePropagation();
            selectedIndex = (selectedIndex + 1) % results.length;
            render();
            return;
        }

        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.stopImmediatePropagation();
            const entry = results[selectedIndex];
            activate(entry);
            return;
        }

        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopImmediatePropagation();
            closeOverlay();
            // Do not cancel the active CAD command just because the user
            // dismissed the search suggestions.
        }
    }

    function refresh() {
        if (!results.length || !activeInput) return;
        positionOverlay();
    }

    // Capture phase allows menu search to replace only matching menu queries;
    // all other typing continues through the existing CAD input handlers.
    document.addEventListener('input', onInput, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('scroll', refresh, true);
    window.addEventListener('resize', refresh);
    window.addEventListener('mousemove', () => {
        if (results.length) {
            if (refreshFrame) cancelAnimationFrame(refreshFrame);
            refreshFrame = requestAnimationFrame(refresh);
        }
    }, { passive: true });

    document.addEventListener('focusout', event => {
        if (event.target === activeInput) {
            setTimeout(() => {
                if (!overlay || !overlay.matches(':hover')) closeOverlay();
            }, 180);
        }
    });

    window.SafarEdgeMenuSearch = {
        search: findMatches,
        isCADCommandActive,
        searchCommands: findCommandMatches,
        isExactCommandAlias,
        close: closeOverlay,
        refresh
    };
})();
