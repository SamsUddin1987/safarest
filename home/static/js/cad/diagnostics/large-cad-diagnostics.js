/* SAFAR EDGE large drawing diagnostics — observational only; does not alter CAD behaviour. */
(function (global) {
  'use strict';
  if (global.SafarEdgeLargeCadDiagnostics) return;

  const state = {
    version: '20261204-large-cad-diagnostics-3',
    calls: { addEntities: 0, removeEntities: 0 },
    totals: { addCount: 0, removeCount: 0 },
    last: { addMs: null, removeMs: null, addCount: 0, removeCount: 0 },
    installed: false
  };

  function wrap(name, countKey, msKey) {
    const original = global[name];
    if (typeof original !== 'function' || original.__safarEdgeMeasured) return false;
    function measured(objects, ...rest) {
      const count = Array.isArray(objects) ? objects.length : 0;
      const start = global.performance && performance.now ? performance.now() : Date.now();
      try {
        return original.call(this, objects, ...rest);
      } finally {
        const end = global.performance && performance.now ? performance.now() : Date.now();
        state.calls[name]++;
        state.totals[countKey] += count;
        state.last[msKey] = +(end - start).toFixed(2);
        state.last[name === 'addEntities' ? 'addCount' : 'removeCount'] = count;
      }
    }
    measured.__safarEdgeMeasured = true;
    measured.__safarEdgeOriginal = original;
    global[name] = measured;
    return true;
  }

  function install() {
    const add = wrap('addEntities', 'addCount', 'addMs');
    const remove = wrap('removeEntities', 'removeCount', 'removeMs');
    state.installed = add || remove || state.installed;
    return { addWrapped: add, removeWrapped: remove, installed: state.installed };
  }

  function snapshot() {
    const gpu = global.SafarEdgePdfGpuRenderer?.getStats?.() || null;
    const pdf = global.SafarEdgePdfImport?.getStats?.() || null;
    let sceneEntityCount = null;
    try { sceneEntityCount = global.CAD?.createContext?.().getObjects?.().filter(object => object?.userData?.pdfSource || object?.userData?.importedPDF).length ?? null; } catch (_) {}
    return {
      ...JSON.parse(JSON.stringify(state)),
      api: {
        addEntities: typeof global.addEntities,
        removeEntities: typeof global.removeEntities,
        deleteSelectedObjects: typeof global.deleteSelectedObjects,
        moveCommand: !!global.CAD?.getCommand?.('MOVE'),
        copyCommand: !!global.CAD?.getCommand?.('COPY'),
        rectangleCommand: !!global.CAD?.getCommand?.('RECTANG')
      },
      pdf: pdf ? { ...pdf, sceneEntityCount } : { sceneEntityCount }, gpu,
      memory: global.performance?.memory ? {
        usedMB: +(performance.memory.usedJSHeapSize / 1048576).toFixed(1),
        totalMB: +(performance.memory.totalJSHeapSize / 1048576).toFixed(1),
        limitMB: +(performance.memory.jsHeapSizeLimit / 1048576).toFixed(1)
      } : null
    };
  }

  global.SafarEdgeLargeCadDiagnostics = {
    version: state.version,
    install,
    snapshot,
    reset() {
      state.calls.addEntities = 0;
      state.calls.removeEntities = 0;
      state.totals.addCount = 0;
      state.totals.removeCount = 0;
      state.last = { addMs: null, removeMs: null, addCount: 0, removeCount: 0 };
      return snapshot();
    }
  };

  // The file is loaded after the CAD history module, so both batch APIs exist.
  install();
  console.info('SAFAR EDGE large CAD diagnostics ready:', state.version);
})(window);
