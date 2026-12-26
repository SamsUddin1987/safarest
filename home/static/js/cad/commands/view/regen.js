/* SAFAR EDGE — REGEN / REGENALL display refresh. */
(function (global) {
    'use strict';
    const CAD = global.CAD;
    if (!CAD || typeof CAD.registerCommand !== 'function') return;
    function regen(ctx) {
        const index = global.CADSelectionSpatialIndex;
        if (index && typeof index.invalidate === 'function') index.invalidate('regen-command');
        const renderer = global.SafarEdgePdfGpuRenderer;
        if (renderer && typeof renderer.markDirty === 'function') {
            try { renderer.markDirty(ctx.getObjects()); } catch (error) { console.warn('REGEN renderer refresh:', error); }
        }
        const measurements = global.SafarEdgeMeasurements;
        if (measurements && typeof measurements.scheduleSync === 'function') measurements.scheduleSync();
        ctx.notify('REGEN: drawing display and derived caches refreshed.');
    }
    if (!CAD.getCommand('REGEN')) CAD.registerCommand({
        name: 'REGEN', aliases: ['RE', 'REGENALL', 'REA'], desc: 'Regenerate drawing display and derived caches', category: 'view', execute: regen
    });
    global.SafarEdgeRegen = Object.freeze({ run: regen });
})(window);
