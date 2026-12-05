/* SAFAR EDGE Drawing Appearance v2
 * CAD-entity-only display adjustment. Uses per-material shader uniforms so
 * base colours and vertex colours are both adjusted; workspace background/grid
 * are never filtered. Changes are previewed and committed with OK.
 */
(function (global) {
  'use strict';
  const STORAGE_KEY = 'safarEdge.drawingAppearance.v2';
  const MATERIAL_KEY = '__safarEdgeAppearanceMaterialV2';
  const OBJECT_KEY = '__safarEdgeAppearancePrivateMaterialsV2';
  const defaults = Object.freeze({ brightness: 100, contrast: 100, saturation: 100 });
  const limits = { brightness: [50, 180], contrast: [0, 250], saturation: [0, 250] };
  let settings = { ...defaults };
  let staged = { ...defaults };
  let renderValues = { ...defaults };
  let isOpen = false;
  let previewTimer = 0;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function normalize(input) {
    const out = {};
    Object.keys(defaults).forEach(k => {
      const n = Number(input && input[k]);
      out[k] = Number.isFinite(n) ? clamp(n, ...limits[k]) : defaults[k];
    });
    return out;
  }
  function readSettings() {
    try { settings = normalize(JSON.parse(global.localStorage.getItem(STORAGE_KEY) || '{}')); }
    catch (_) { settings = { ...defaults }; }
    staged = { ...settings };
  }

  // Same transform is used by GPU PDF batch colour generation and material shaders.
  function transformRGB(r, g, b, values) {
    const s = values || settings;
    const brightness = s.brightness / 100;
    const contrast = s.contrast / 100;
    const saturation = s.saturation / 100;
    r *= brightness; g *= brightness; b *= brightness;
    r = (r - 0.5) * contrast + 0.5;
    g = (g - 0.5) * contrast + 0.5;
    b = (b - 0.5) * contrast + 0.5;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return {
      r: clamp(luma + (r - luma) * saturation, 0, 1),
      g: clamp(luma + (g - luma) * saturation, 0, 1),
      b: clamp(luma + (b - luma) * saturation, 0, 1)
    };
  }
  function adjustColor(source, values) {
    if (!source || !source.isColor) return source;
    const out = source.clone();
    const rgb = transformRGB(out.r, out.g, out.b, values || renderValues);
    out.setRGB(rgb.r, rgb.g, rgb.b);
    return out;
  }

  function isExcluded(o) {
    if (!o) return true;
    const d = o.userData || {};
    const n = String(o.name || '').toUpperCase();
    return o.isCamera || o.isGridHelper || d.isGrid || d.isPreview || d.isSelectionGrip ||
      d.safarWideLineVisual || d.safarPdfGpuBatch || d.safarEdgeOverlay ||
      n.includes('GRID') || n.includes('GRIP') || n.includes('PREVIEW') ||
      n.startsWith('SAFAR_EDGE_PDF_BATCH_') || n.startsWith('SAFAR_EDGE_PDF_GPU_BATCH_');
  }
  function collectEntities() {
    const set = new Set();
    if (Array.isArray(global.drawnObjects)) global.drawnObjects.forEach(o => { if (o) set.add(o); });
    try {
      const ctx = global.CAD && global.CAD.createContext && global.CAD.createContext();
      const scene = ctx && ctx.getScene && ctx.getScene();
      if (scene) scene.traverse(o => {
        if (!isExcluded(o) && o.material && o.geometry) set.add(o);
      });
    } catch (_) {}
    return Array.from(set).filter(o => !isExcluded(o));
  }

  function installMaterialShader(material) {
    if (!material || !material.isMaterial) return material;
    material.userData = material.userData || {};
    if (material.userData[MATERIAL_KEY]) return material;
    const previousCompile = material.onBeforeCompile;
    const previousKey = material.customProgramCacheKey;
    const uniforms = {
      uSafarBrightness: { value: settings.brightness / 100 },
      uSafarContrast: { value: settings.contrast / 100 },
      uSafarSaturation: { value: settings.saturation / 100 }
    };
    material.onBeforeCompile = function (shader, renderer) {
      if (typeof previousCompile === 'function') previousCompile.call(this, shader, renderer);
      Object.assign(shader.uniforms, uniforms);
      const marker = '#include <color_fragment>';
      const code = `
        vec3 safarRgb = diffuseColor.rgb;
        safarRgb *= uSafarBrightness;
        safarRgb = (safarRgb - vec3(0.5)) * uSafarContrast + vec3(0.5);
        float safarLuma = dot(safarRgb, vec3(0.2126, 0.7152, 0.0722));
        safarRgb = vec3(safarLuma) + (safarRgb - vec3(safarLuma)) * uSafarSaturation;
        diffuseColor.rgb = clamp(safarRgb, 0.0, 1.0);
      `;
      shader.fragmentShader = shader.fragmentShader.replace(
        'void main() {',
        'uniform float uSafarBrightness;\nuniform float uSafarContrast;\nuniform float uSafarSaturation;\nvoid main() {'
      );
      if (shader.fragmentShader.includes(marker)) {
        shader.fragmentShader = shader.fragmentShader.replace(marker, marker + '\n' + code);
      } else {
        // Fallback for a custom shader without Three.js colour_fragment chunk.
        shader.fragmentShader = shader.fragmentShader.replace(
          /gl_FragColor\s*=\s*([^;]+);/,
          'gl_FragColor = vec4(clamp((vec3(dot(($1).rgb, vec3(0.2126,0.7152,0.0722))) + (($1).rgb - vec3(dot(($1).rgb, vec3(0.2126,0.7152,0.0722)))) * uSafarSaturation) * uSafarBrightness, 0.0, 1.0), ($1).a);'
        );
      }
    };
    material.customProgramCacheKey = function () {
      return (typeof previousKey === 'function' ? previousKey.call(this) : '') + '|safar-appearance-v2';
    };
    material.userData[MATERIAL_KEY] = { uniforms, previousCompile, previousKey };
    material.needsUpdate = true;
    return material;
  }
  function updateMaterial(material, values) {
    if (!material) return;
    const list = Array.isArray(material) ? material : [material];
    list.forEach(m => {
      if (!m || !m.isMaterial) return;
      installMaterialShader(m);
      const data = m.userData && m.userData[MATERIAL_KEY];
      if (data) {
        data.uniforms.uSafarBrightness.value = values.brightness / 100;
        data.uniforms.uSafarContrast.value = values.contrast / 100;
        data.uniforms.uSafarSaturation.value = values.saturation / 100;
      }
    });
  }
  function makePrivateMaterials(o) {
    if (!o || !o.material || (o.userData && o.userData[OBJECT_KEY])) return;
    o.userData = o.userData || {};
    const cloneOne = m => m && typeof m.clone === 'function' ? m.clone() : m;
    o.material = Array.isArray(o.material) ? o.material.map(cloneOne) : cloneOne(o.material);
    o.userData[OBJECT_KEY] = true;
  }
  function applyToEntities(values) {
    renderValues = { ...values };
    const entities = collectEntities();
    entities.forEach(root => {
      const visit = o => {
        if (isExcluded(o)) return;
        if (o.material) { makePrivateMaterials(o); updateMaterial(o.material, values); }
      };
      if (root.traverse) root.traverse(visit); else visit(root);
    });
    // PDF GPU batches use per-vertex colour arrays, so colour-transform at source
    // extraction and rebuild only when the user previews/commits a new setting.
    if (global.SafarEdgePdfGpuRenderer && typeof global.SafarEdgePdfGpuRenderer.rebuild === 'function') {
      global.SafarEdgePdfGpuRenderer.rebuild();
    }
    return entities.length;
  }
  function applyPreview() {
    if (previewTimer) global.clearTimeout(previewTimer);
    previewTimer = global.setTimeout(() => {
      previewTimer = 0;
      renderValues = { ...staged };
      const count = applyToEntities(staged);
      updateLabels();
      const status = document.querySelector('[data-safar-appearance-status]');
      if (status) status.textContent = 'Preview active · ' + count.toLocaleString() + ' drawing objects';
    }, 90);
  }
  function commit() {
    if (previewTimer) { global.clearTimeout(previewTimer); previewTimer = 0; }
    settings = { ...staged };
    renderValues = { ...settings };
    applyToEntities(settings);
    try { global.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch (_) {}
    closePanel(true);
    return { ...settings, committed: true };
  }
  function cancel() {
    if (previewTimer) { global.clearTimeout(previewTimer); previewTimer = 0; }
    staged = { ...settings };
    renderValues = { ...settings };
    applyToEntities(settings);
    closePanel(true);
    return { ...settings, cancelled: true };
  }
  function resetPreview() {
    staged = { ...defaults };
    updateLabels();
    applyPreview();
  }
  function updateLabels() {
    ['brightness', 'contrast', 'saturation'].forEach(key => {
      const input = document.querySelector('[data-safar-appearance="' + key + '"]');
      const output = document.querySelector('[data-safar-appearance-value="' + key + '"]');
      if (input) input.value = staged[key];
      if (output) output.textContent = staged[key] + '%';
    });
  }
  function closePanel(hide) {
    const panel = document.getElementById('safar-drawing-appearance-dialog');
    if (panel && hide !== false) panel.style.display = 'none';
    isOpen = false;
  }
  function openPanel() {
    const panel = document.getElementById('safar-drawing-appearance-dialog');
    if (!panel) return false;
    staged = { ...settings };
    updateLabels();
    panel.style.display = 'flex';
    isOpen = true;
    const status = panel.querySelector('[data-safar-appearance-status]');
    if (status) status.textContent = 'Adjust the preview, then choose OK to keep it.';
    return true;
  }
  function createPanel() {
    if (document.getElementById('safar-drawing-appearance-dialog')) return;
    const panel = document.createElement('div');
    panel.id = 'safar-drawing-appearance-dialog';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'safar-appearance-title');
    panel.style.cssText = 'position:fixed;inset:0;z-index:50000;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.38);padding:18px;box-sizing:border-box;font:14px Arial,sans-serif;color:#eaf0f4';
    panel.innerHTML = `
      <section style="width:min(440px,calc(100vw - 36px));background:#202a32;border:1px solid #647681;border-radius:10px;box-shadow:0 18px 55px rgba(0,0,0,.48);overflow:hidden">
        <header style="display:flex;align-items:center;justify-content:space-between;padding:14px 17px;border-bottom:1px solid #40505a">
          <strong id="safar-appearance-title" style="font-size:16px">Drawing Appearance</strong>
          <button type="button" data-cancel aria-label="Close" title="Close" style="width:30px;height:30px;border:0;border-radius:5px;background:transparent;color:#fff;font-size:24px;line-height:1;cursor:pointer">×</button>
        </header>
        <div style="padding:17px 20px 10px">
          ${[['brightness','Brightness',50,180,'Adjust overall drawing lightness.'],['contrast','Contrast',0,250,'Increase separation between darker and lighter drawing colours.'],['saturation','Saturation',0,250,'Increase or reduce colour intensity.']].map(([key,label,min,max,help]) => `
            <label style="display:block;margin:0 0 19px">
              <span style="display:flex;justify-content:space-between;align-items:center;margin-bottom:7px;font-weight:600"><span>${label}</span><output data-safar-appearance-value="${key}" style="font-variant-numeric:tabular-nums;color:#7de2c6">${staged[key]}%</output></span>
              <input data-safar-appearance="${key}" type="range" min="${min}" max="${max}" step="1" value="${staged[key]}" style="width:100%;accent-color:#20c7a0;cursor:pointer">
              <small style="display:block;color:#aebdc6;margin-top:4px;font-size:11px">${help}</small>
            </label>`).join('')}
          <div style="font-size:11px;line-height:1.5;color:#b6c4cc;background:#172128;border-radius:6px;padding:9px 10px">Preview affects CAD entity colours only. The drawing background, grid, menus and spreadsheet are excluded. Changes are saved only after selecting OK.</div>
          <div data-safar-appearance-status role="status" style="min-height:18px;margin-top:9px;color:#83d8c2;font-size:11px">Adjust the preview, then choose OK to keep it.</div>
        </div>
        <footer style="display:flex;justify-content:space-between;gap:8px;padding:12px 17px;border-top:1px solid #40505a;background:#1a232a">
          <button type="button" data-reset style="padding:8px 13px;border:1px solid #657680;border-radius:5px;background:#293740;color:#fff;cursor:pointer">Reset</button>
          <div style="display:flex;gap:8px">
            <button type="button" data-cancel style="padding:8px 14px;border:1px solid #657680;border-radius:5px;background:#293740;color:#fff;cursor:pointer">Cancel</button>
            <button type="button" data-ok style="padding:8px 18px;border:1px solid #149b7b;border-radius:5px;background:#087f67;color:#fff;font-weight:700;cursor:pointer">OK</button>
          </div>
        </footer>
      </section>`;
    document.body.appendChild(panel);
    panel.querySelectorAll('[data-cancel]').forEach(b => b.addEventListener('click', cancel));
    panel.querySelector('[data-ok]').addEventListener('click', commit);
    panel.querySelector('[data-reset]').addEventListener('click', resetPreview);
    panel.addEventListener('click', e => { if (e.target === panel) cancel(); });
    panel.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); cancel(); } });
    panel.querySelectorAll('input[type="range"]').forEach(input => {
      input.addEventListener('input', () => {
        staged[input.dataset.safarAppearance] = Number(input.value);
        updateLabels();
        applyPreview();
      });
    });
  }

  readSettings();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', createPanel, { once: true });
  else createPanel();

  global.SafarEdgeDrawingAppearance = Object.freeze({
    version: '20261205-drawing-appearance-2',
    open: openPanel,
    close: cancel,
    getSettings: () => ({ ...settings }),
    getPreviewSettings: () => ({ ...staged }),
    setSettings(next) { staged = normalize({ ...settings, ...(next || {}) }); return commit(); },
    adjustColor,
    apply: () => applyToEntities(settings),
    reset: () => { staged = { ...defaults }; return commit(); },
    diagnostics: () => ({ ready: true, version: '20261205-drawing-appearance-2', settings: { ...settings }, preview: { ...staged }, dialogOpen: isOpen, entityCount: collectEntities().length, backgroundFilter: false, gridFilter: false, method: 'material shader uniforms + PDF vertex-colour transform' })
  });
  console.info('SAFAR EDGE Drawing Appearance v2 ready.');
})(window);
