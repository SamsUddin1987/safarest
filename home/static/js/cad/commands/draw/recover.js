/* SAFAR EDGE — RECOVER entry point to existing project recovery workflow. */
(function (global) {
    'use strict';
    const CAD = global.CAD;
    if (!CAD || typeof CAD.registerCommand !== 'function') return;
    if (!CAD.getCommand('RECOVER')) CAD.registerCommand({
        name: 'RECOVER', aliases: ['RCV'], desc: 'Open recent projects and available recovery copies', category: 'drawing',
        execute(ctx) {
            const files = global.SafarEdgeProjectFiles;
            if (files && typeof files.showRecentProjects === 'function') {
                ctx.notify('RECOVER: opening recent projects and available recovery copies.');
                return files.showRecentProjects();
            }
            ctx.notify('RECOVER: project recovery interface is unavailable.');
        }
    });
})(window);
