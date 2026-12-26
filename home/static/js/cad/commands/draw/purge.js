/* SAFAR EDGE — PURGE / PURGEALL. Conservative resource cleanup. */
(function (global) {
    'use strict';
    const CAD = global.CAD;
    if (!CAD || typeof CAD.registerCommand !== 'function') return;

    function output(ctx, lines) {
        lines.forEach(line => ctx.writeHistory(line));
        ctx.setPrompt(lines[0] || 'PURGE complete.');
    }
    function layerOf(object) {
        return object?.userData && typeof object.userData.layer === 'string'
            ? object.userData.layer : '0';
    }
    function purge(ctx, allPasses) {
        const dimension = CAD.Dimension;
        if (!dimension?.getSettings || !dimension?.setSettings) {
            output(ctx, ['PURGE cancelled: layer settings are unavailable.']);
            return { removed: 0 };
        }
        const settings = dimension.getSettings() || {};
        const layers = settings.layers || {};
        const referenced = new Set(['0', 'Grid', 'DIMENSION', settings.currentLayer || '0']);
        ctx.getObjects().forEach(object => referenced.add(layerOf(object)));
        Object.values(settings.styles || {}).forEach(style => {
            if (style?.layer) referenced.add(style.layer);
        });

        const removed = [];
        const maxPasses = allPasses ? 10 : 1;
        for (let pass = 0; pass < maxPasses; pass++) {
            let passRemoved = 0;
            Object.keys(layers).forEach(name => {
                if (!referenced.has(name)) {
                    removed.push(name);
                    delete layers[name];
                    passRemoved++;
                }
            });
            if (!passRemoved) break;
        }
        if (removed.length) {
            settings.layers = layers;
            dimension.setSettings(settings);
            global.SafarEdgeProjectFiles?.markDirty?.();
        }
        output(ctx, [
            allPasses ? 'PURGE ALL complete.' : 'PURGE complete.',
            `Unused layer definitions removed: ${removed.length}`,
            removed.length ? `Removed: ${removed.join(', ')}` : 'No unused layer definitions found.',
            'All drawing entities, text, dimensions, grids and BOQ metadata were preserved.',
            'Current scope: unused layer definitions. Other resource types are not purged.'
        ]);
        return { removed: removed.length, layers: removed };
    }
    if (!CAD.getCommand('PURGE')) CAD.registerCommand({
        name: 'PURGE', aliases: ['PU'], desc: 'Remove unused layer definitions safely', category: 'drawing',
        execute: ctx => purge(ctx, false)
    });
    if (!CAD.getCommand('PURGEALL')) CAD.registerCommand({
        name: 'PURGEALL', aliases: ['PA'], desc: 'Repeated comprehensive unused-layer purge', category: 'drawing',
        execute: ctx => purge(ctx, true)
    });
    global.SafarEdgePurge = Object.freeze({ run: purge });
})(window);
