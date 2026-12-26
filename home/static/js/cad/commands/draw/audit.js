/* SAFAR EDGE — AUDIT drawing integrity checks. */
(function (global) {
    'use strict';
    const CAD = global.CAD;
    if (!CAD || typeof CAD.registerCommand !== 'function') return;

    function audit(ctx, repair) {
        const objects = ctx.getObjects();
        const settings = CAD.Dimension?.getSettings?.() || { layers: { '0': {} } };
        const layers = settings.layers || { '0': {} };
        const seen = new Set();
        const issues = [];
        let duplicateUuids = 0, invalidCoordinates = 0, missingLayers = 0, repairedLayers = 0;

        objects.forEach((object, index) => {
            if (!object) { issues.push(`Entity ${index + 1}: null entity reference.`); return; }
            if (typeof object.uuid !== 'string' || !object.uuid) {
                issues.push(`Entity ${index + 1}: missing UUID.`);
            } else if (seen.has(object.uuid)) {
                duplicateUuids++;
                issues.push(`Duplicate UUID: ${object.uuid}`);
            } else seen.add(object.uuid);

            const p = object.position;
            if (!p || ![p.x, p.y, p.z].every(Number.isFinite)) {
                invalidCoordinates++;
                issues.push(`Entity ${object.uuid || index + 1}: invalid position coordinates.`);
            }
            const layer = typeof object.userData?.layer === 'string' ? object.userData.layer : '0';
            if (!layers[layer]) {
                missingLayers++;
                if (repair && object.userData) {
                    object.userData.layer = '0';
                    repairedLayers++;
                } else issues.push(`Entity ${object.uuid || index + 1}: missing layer "${layer}".`);
            }
            const attr = object.geometry?.attributes?.position;
            if (attr) {
                for (let i = 0; i < attr.count; i++) {
                    if (![attr.getX(i), attr.getY(i), attr.getZ(i)].every(Number.isFinite)) {
                        invalidCoordinates++;
                        issues.push(`Entity ${object.uuid || index + 1}: non-finite geometry vertex.`);
                        break;
                    }
                }
            }
        });

        if (repair && repairedLayers) {
            CAD.Dimension?.setSettings?.(settings);
            global.SafarEdgeProjectFiles?.markDirty?.();
        }
        const lines = [
            repair ? 'AUDIT repair pass complete.' : 'AUDIT complete.',
            `Entities checked: ${objects.length}`,
            `Issues found: ${issues.length}`,
            `Duplicate UUIDs: ${duplicateUuids}`,
            `Invalid coordinate/vertex findings: ${invalidCoordinates}`,
            `Missing layer references: ${missingLayers}`,
            `Safe layer repairs applied: ${repairedLayers}`
        ];
        issues.slice(0, 80).forEach(issue => lines.push('• ' + issue));
        if (issues.length > 80) lines.push(`… ${issues.length - 80} additional findings omitted.`);
        if (!issues.length) lines.push('No integrity issues detected by the available checks.');
        lines.forEach(line => ctx.writeHistory(line));
        ctx.setPrompt(lines[0]);
        return { checked: objects.length, issues, repairedLayers };
    }
    if (!CAD.getCommand('AUDIT')) CAD.registerCommand({
        name: 'AUDIT', aliases: ['AU'], desc: 'Check drawing database integrity and repair missing layer assignments', category: 'drawing',
        execute: ctx => audit(ctx, global.confirm('AUDIT can safely assign entities with missing layer references to layer 0. Run repair?'))
    });
    global.SafarEdgeAudit = Object.freeze({ run: audit });
})(window);
