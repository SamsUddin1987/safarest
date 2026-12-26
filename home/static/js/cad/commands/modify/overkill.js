/* SAFAR EDGE — OVERKILL conservative duplicate-line preview. */
(function (global) {
    'use strict';
    const CAD = global.CAD;
    if (!CAD || typeof CAD.registerCommand !== 'function') return;
    function preview(ctx) {
        const candidates = new Map();
        ctx.getObjects().forEach(object => {
            const data = object?.userData || {};
            if (!object || object.isSprite || data.type === 'dimension' || data.isStructuralGrid || data.isPdfImported === false) return;
            const attr = object.geometry?.attributes?.position;
            if (!attr || attr.count !== 2) return;
            const points = [0, 1].map(i => [attr.getX(i), attr.getY(i), attr.getZ(i)].map(n => Number(n).toFixed(6)).join(','));
            const key = points.sort().join('|');
            if (!candidates.has(key)) candidates.set(key, []);
            candidates.get(key).push(object);
        });
        const groups = [...candidates.values()].filter(group => group.length > 1);
        const duplicates = groups.reduce((count, group) => count + group.length - 1, 0);
        [
            'OVERKILL preview only — no geometry deleted.',
            `Exact duplicate line groups: ${groups.length}`,
            `Potential duplicate entities: ${duplicates}`,
            'Automatic deletion is disabled until bulk CAD undo/transaction support is available.'
        ].forEach(line => ctx.writeHistory(line));
        ctx.setPrompt('OVERKILL preview complete; no objects changed.');
        return { groups: groups.length, duplicates, previewOnly: true };
    }
    if (!CAD.getCommand('OVERKILL')) CAD.registerCommand({
        name: 'OVERKILL', aliases: ['OVK'], desc: 'Preview exact duplicate line candidates without deleting geometry', category: 'modify', execute: preview
    });
    global.SafarEdgeOverkill = Object.freeze({ preview });
})(window);
