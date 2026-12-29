/* SAFAR EDGE immediate object/current-drawing properties.
 * Every control change updates the current defaults and all selected objects.
 * No Apply/Set-default buttons are required. */
(function (global) {
  'use strict';

  let rebarBodyRef = null;
  let addRebarRowRef = null;
  const defaults = { color: 'ByLayer', lineweight: 'ByLayer', linetype: 'ByLayer', linetypeFactor: 'ByLayer' };
  global.SafarEdgeCurrentObjectProperties = Object.assign(
    {}, defaults, global.SafarEdgeCurrentObjectProperties || {}
  );

  function getContext() {
    try { return global.CAD && global.CAD.createContext ? global.CAD.createContext() : null; }
    catch (_) { return null; }
  }
  function getSelected() {
    const context = getContext();
    try { return context && context.getSelectedObjects ? context.getSelectedObjects() || [] : []; }
    catch (_) { return []; }
  }
  function getLiveTmtSetCount(setId) {
    if (!setId) return 1;
    const context = getContext();
    try {
      const objects = context && typeof context.getObjects === 'function' ? context.getObjects() : [];
      return (Array.isArray(objects) ? objects : []).filter(object =>
        object && object.userData && object.userData.tmtSetId === setId &&
        /^(TMT Bar|TMT Bars|Rebar)$/i.test(String(object.userData.layer || ''))
      ).length || 1;
    } catch (_) {
      return 1;
    }
  }
  function normalize(values) {
    return {
      color: values.color || 'ByLayer',
      lineweight: values.lineweight || 'ByLayer',
      linetype: values.linetype || 'ByLayer',
      linetypeFactor: values.linetypeFactor === 'ByLayer' ? 'ByLayer' : Math.max(0.01, Number(values.linetypeFactor) || 1),
      colorIndex: Number.isInteger(Number(values.colorIndex)) && Number(values.colorIndex) > 0 ? Number(values.colorIndex) : null
    };
  }
  function applyToObject(object, values, selectedSet) {
    if (!object) return;
    object.userData = object.userData || {};
    const overrides = object.userData.propertyOverrides || (object.userData.propertyOverrides = {});
    ['color', 'lineweight', 'linetype', 'linetypeFactor'].forEach(key => {
      const value = values[key];
      if (value == null || value === '' || value === 'ByLayer') delete overrides[key];
      else overrides[key] = (key === 'lineweight' || key === 'linetypeFactor') ? Number(value) : value;
    });
    if (values.color === 'ByLayer') {
      object.userData.colorMode = 'ByLayer';
      delete object.userData.colorIndex;
    } else {
      object.userData.colorMode = 'Explicit';
      if (values.colorIndex) object.userData.colorIndex = values.colorIndex;
      else delete object.userData.colorIndex;
    }
    if (!Object.keys(overrides).length) delete object.userData.propertyOverrides;
    if (global.CAD && global.CAD.Dimension && global.CAD.Dimension.applyLayerState) {
      global.CAD.Dimension.applyLayerState(object);
    }
    // Keep the real material colour separate from the temporary selection
    // highlight. The cached base must reflect the newly-applied properties.
    if (global.CADVisualState && typeof global.CADVisualState.syncBase === 'function') {
      global.CADVisualState.syncBase(object);
      if (selectedSet && selectedSet.has(object) && typeof global.CADVisualState.apply === 'function') {
        global.CADVisualState.apply(object, 'selected');
      }
    }
  }
  function refresh(objects) {
    const renderer = global.SafarEdgePdfGpuRenderer;
    if (renderer && typeof renderer.markDirty === 'function' && objects.length) renderer.markDirty(objects);
    if (global.CADSnapping && typeof global.CADSnapping.update === 'function' && objects.length) {
      global.CADSnapping.update(objects);
    }
    if (global.SafarEdgeProjectFiles && typeof global.SafarEdgeProjectFiles.markDirty === 'function') {
      global.SafarEdgeProjectFiles.markDirty();
    }
    if (typeof global.SafarEdgeRefreshSidePanel === 'function') global.SafarEdgeRefreshSidePanel();
    // Use the renderer owned by cad-core's module closure. Do not depend on
    // window.renderer/window.scene globals, which this project does not expose.
    const context = getContext();
    if (context && typeof context.renderNow === 'function') {
      context.renderNow();
    } else if (context && context.getRenderer && context.getScene && context.getCamera) {
      const activeRenderer = context.getRenderer();
      if (activeRenderer) activeRenderer.render(context.getScene(), context.getCamera());
    }
  }
  function applyCurrent(values) {
    const normalized = normalize(values);
    const objects = getSelected();
    const context = getContext();
    const selectedSet = new Set(objects);
    // Capture the complete pre-edit state before touching userData/materials.
    // The existing CAD history engine owns the Undo/Redo stacks.
    const before = objects.length && context && typeof context.captureObjects === 'function'
      ? context.captureObjects(objects) : null;
    objects.forEach(object => applyToObject(object, normalized, selectedSet));
    global.SafarEdgeCurrentObjectProperties = Object.assign({}, normalized);
    if (objects.length && before && context && typeof context.recordModify === 'function') {
      context.recordModify(objects, before);
    }
    refresh(objects);
    return objects.length;
  }

  function ensureColorPicker() {
    let dialog = global.document.getElementById('safar-cad-color-picker');
    if (dialog) return dialog;
    dialog = global.document.createElement('div');
    dialog.id = 'safar-cad-color-picker';
    dialog.style.cssText = 'position:fixed;inset:0;z-index:100000;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.62);font:12px Segoe UI,Arial,sans-serif;';
    dialog.innerHTML = `<div style="width:min(650px,94vw);max-height:86vh;overflow:auto;background:#17212d;color:#e8f0f8;border:1px solid #60758a;border-radius:8px;box-shadow:0 18px 60px #000b;padding:14px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><strong style="font-size:14px;letter-spacing:.04em">SAFAR EDGE COLOUR SELECTOR</strong><button type="button" data-close style="background:#33465a;color:white;border:1px solid #60758a;border-radius:4px;padding:5px 10px">Close</button></div>
      <div style="display:flex;gap:6px;margin-bottom:10px"><button type="button" data-tab="aci" class="sec-tab">ACI INDEX COLOURS</button><button type="button" data-tab="true" class="sec-tab">TRUE COLOUR (RGB)</button></div>
      <section data-pane="aci"><div style="color:#b9c9d8;margin:0 0 8px">AutoCAD-style indexed colour palette · ACI 1–255</div><div style="display:grid;grid-template-columns:64px 1fr;gap:10px;align-items:center;margin:0 0 10px;padding:8px;background:#0d151e;border:1px solid #405164;border-radius:5px"><div id="safaredge-aci-preview" style="height:48px;background:#ff0000;border:2px solid #fff;border-radius:3px;box-shadow:0 0 0 1px #000"></div><div><strong id="safaredge-aci-label">ACI 1 · #FF0000</strong><div id="safaredge-aci-rgb" style="color:#b9c9d8;margin-top:4px">RGB 255, 0, 0</div></div></div><div id="safaredge-aci-grid" style="display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:4px"></div></section>
      <section data-pane="true" style="display:none"><div style="display:grid;grid-template-columns:110px 1fr;gap:12px;align-items:center"><div id="safaredge-true-preview" style="height:86px;border:2px solid #aab7c5;border-radius:5px;background:#00aaff"></div><div style="display:grid;gap:9px"><label>Choose RGB colour <input id="safaredge-true-input" type="color" value="#00aaff" style="width:100%;height:38px"></label><label>HEX value <input id="safaredge-true-hex" type="text" value="#00aaff" maxlength="7" style="width:100%;padding:7px;background:#0d151e;color:#fff;border:1px solid #60758a;border-radius:4px"></label></div></div><div style="color:#b9c9d8;margin-top:10px">24-bit True Color · 16.7 million RGB combinations</div></section>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;border-top:1px solid #405164;padding-top:10px"><span id="safaredge-color-selected">Selected: #ffffff</span><button type="button" data-apply style="background:#087eaa;color:white;border:1px solid #46b9e6;border-radius:4px;padding:7px 18px;font-weight:700">Apply Colour</button></div>
    </div>`;
    global.document.body.appendChild(dialog);
    const style=global.document.createElement('style');
    style.textContent='#safar-cad-color-picker .sec-tab{background:#2a3a4c;color:#eaf3fc;border:1px solid #60758a;border-radius:4px;padding:7px 12px;cursor:pointer}#safar-cad-color-picker .sec-tab.active{background:#087eaa;border-color:#51c5ed}#safaredge-aci-grid button{min-width:0;aspect-ratio:1;border:1px solid #d3dce5;border-radius:2px;position:relative;cursor:pointer}#safaredge-aci-grid button:hover{outline:2px solid #fff;outline-offset:1px;z-index:1}#safaredge-aci-grid button small{position:absolute;left:1px;bottom:0;background:#0009;color:#fff;font:8px Arial;padding:1px 2px}';
    global.document.head.appendChild(style);
    const grid=dialog.querySelector('#safaredge-aci-grid');
    const cs=global.SafarEdgeColorSystem;
    if (!cs || typeof cs.getPalette !== 'function') {
      throw new Error('SAFAR EDGE CAD Colour System did not load. Check cad-color-system.js in the Network tab.');
    }
    const palette=cs.getPalette();
    let selected='#ff0000', selectedAci=1;
    function rgbText(hex){const h=String(hex||'#000000').replace('#','');const n=parseInt(h,16)||0;return 'RGB '+((n>>16)&255)+', '+((n>>8)&255)+', '+(n&255);}
    function setSelected(hex,aci){
      selected=cs.normalizeHex(hex); selectedAci=aci==null?null:Number(aci);
      const label=dialog.querySelector('#safaredge-color-selected');
      label.textContent='Selected: '+selected.toUpperCase()+(selectedAci?' · ACI '+selectedAci:' · True Color');
      dialog.querySelector('#safaredge-true-preview').style.backgroundColor=selected;
      dialog.querySelector('#safaredge-true-input').value=selected;
      dialog.querySelector('#safaredge-true-hex').value=selected;
      dialog.querySelector('#safaredge-aci-preview').style.backgroundColor=selected;
      dialog.querySelector('#safaredge-aci-label').textContent=(selectedAci?'ACI '+selectedAci:'True Color')+' · '+selected.toUpperCase();
      dialog.querySelector('#safaredge-aci-rgb').textContent=rgbText(selected);
      grid.querySelectorAll('button').forEach(b=>b.style.outline=(Number(b.dataset.aci)===selectedAci?'2px solid #ffffff':'none'));
    }
    for(let i=1;i<=255;i++){
      const hex=palette[i];
      if(!hex || !/^#[0-9a-f]{6}$/i.test(hex)) throw new Error('Invalid ACI palette entry '+i+': '+hex);
      const b=global.document.createElement('button'); b.type='button'; b.dataset.aci=String(i);
      b.style.backgroundColor=hex; b.title='ACI '+i+' · '+hex.toUpperCase(); b.setAttribute('aria-label','ACI '+i+' '+hex);
      b.innerHTML='<small>'+i+'</small>'; b.addEventListener('click',()=>setSelected(hex,i)); grid.appendChild(b);
    }
    setSelected(palette[1],1);
    dialog.querySelectorAll('[data-tab]').forEach(btn=>btn.addEventListener('click',()=>{dialog.querySelectorAll('[data-tab]').forEach(x=>x.classList.toggle('active',x===btn));dialog.querySelectorAll('[data-pane]').forEach(x=>x.style.display=x.dataset.pane===btn.dataset.tab?'':'none');}));
    dialog.querySelector('[data-tab="aci"]').classList.add('active');
    dialog.querySelector('#safaredge-true-input').addEventListener('input',e=>setSelected(e.target.value,null));
    dialog.querySelector('#safaredge-true-hex').addEventListener('change',e=>{const h=cs?cs.normalizeHex(e.target.value):e.target.value;setSelected(h,null);});
    dialog.querySelector('[data-close]').addEventListener('click',()=>dialog.style.display='none');
    dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.style.display='none';});
    dialog.querySelector('[data-apply]').addEventListener('click',()=>{
      const input=global.document.getElementById('sop-color');
      const mode=global.document.getElementById('sop-color-mode');
      if(input && mode){
        mode.value='Custom'; input.disabled=false;
        const open=global.document.getElementById('sop-color-open'); if(open) open.disabled=false;
        input.value=selected; input.dataset.aci=selectedAci||'';
        input.dispatchEvent(new Event('input',{bubbles:true}));
      }
      dialog.style.display='none';
    });
    dialog._setSelected=setSelected;
    return dialog;
  }

  function getDisplayedLayerColor() {
    const selected = getSelected();
    const dim = global.CAD && global.CAD.Dimension;
    const layerName = selected.length
      ? String((selected[0].userData || {}).layer || '0')
      : (dim && typeof dim.getCurrentLayer === 'function' ? dim.getCurrentLayer() : '0');
    const layer = dim && typeof dim.getLayer === 'function' ? dim.getLayer(layerName) || {} : {};
    return String(layer.color || '#ffffff');
  }

  function mountInto(host) {
    if (!host) return null;
    let section = global.document.getElementById('safar-object-properties');

    if (section) {
        const hasRequiredControls =
            section.querySelector('#sop-color-mode') &&
            section.querySelector('#sop-color') &&
            section.querySelector('#sop-color-open') &&
            section.querySelector('#sop-color-swatch');

        if (hasRequiredControls) {
          if (section.parentElement !== host) {
              host.appendChild(section);
          }

          // Refresh properties when the existing panel is reused.
          refreshDisplay();

          return section;
      }

        // Remove an incomplete old properties panel.
        section.remove();
        section = null;
    }

    section = global.document.createElement('section');
    section.id = 'safar-object-properties';
    section.style.cssText = 'flex:none;display:flex;flex-direction:column;gap:7px;padding:8px;width:100%;min-width:0;max-width:100%;resize:none;overflow:auto;box-sizing:border-box;background:rgba(20,29,40,.98);border:1px solid #435367;border-radius:5px;color:#e6edf3;font:10px Segoe UI,Arial,sans-serif;pointer-events:auto;';
    section.innerHTML = `
      <span id="sop-count" style="display:none">CURRENT DEFAULTS</span>
      <div id="sop-general-properties" style="display:grid;grid-template-columns:1.2fr 1fr 1fr .85fr;gap:5px;align-items:end">
        <label style="display:grid;min-width:0;gap:2px;color:#cbd5df">Colour
          <div style="display:grid;grid-template-columns:minmax(0,1fr) 25px;gap:3px">
            <select id="sop-color-mode" style="min-width:0"><option value="ByLayer">ByLayer</option><option value="Custom">Custom</option></select>
            <button type="button" id="sop-color-open" title="Open AutoCAD-style ACI and True Color palette" style="height:25px;border:1px solid #718096;border-radius:3px;background:#fff;padding:2px;cursor:pointer"><span id="sop-color-swatch" style="display:block;width:100%;height:100%;background:#ffffff;border:1px solid #333"></span></button>
          </div>
          <input id="sop-color" type="hidden" value="#ffffff">
        </label>
        <label style="display:grid;min-width:0;gap:2px;color:#cbd5df">Thickness
          <select id="sop-lineweight" style="min-width:0"><option value="ByLayer">ByLayer</option><option value="0.13">0.13</option><option value="0.18">0.18</option><option value="0.25">0.25</option><option value="0.35">0.35</option><option value="0.50">0.50</option><option value="0.70">0.70</option><option value="1.00">1.00</option><option value="1.40">1.40</option><option value="2.00">2.00</option></select>
        </label>
        <label style="display:grid;min-width:0;gap:2px;color:#cbd5df">Linetype
          <select id="sop-linetype" style="min-width:0"><option value="ByLayer">ByLayer</option><option value="Continuous">Continuous</option><option value="Dashed">Dashed</option><option value="Hidden">Hidden</option><option value="Center">Center</option><option value="Dotted">Dotted</option></select>
        </label>
        <label style="display:grid;min-width:0;gap:2px;color:#cbd5df">Factor
          <input id="sop-factor" type="text" inputmode="decimal" value="ByLayer" title="ByLayer follows the assigned layer" style="min-width:0">
        </label>
      </div>
      <div id="sop-tmt-fields" style="display:none;border-top:1px solid #435367;padding-top:7px;margin-top:3px;gap:5px">
        <div style="color:#8fe9df;font-weight:700;font-size:9px;letter-spacing:.06em">TMT BAR PARAMETERS</div>
        <div style="display:grid;grid-template-columns:1fr .8fr 1fr;gap:5px">
        <label style="display:grid;min-width:0;gap:2px;color:#cbd5df">Dia. (mm)
          <select id="sop-tmt-dia" style="min-width:0">
            <option value="">Select diameter</option><option value="8">8 mm</option><option value="10">10 mm</option>
            <option value="12">12 mm</option><option value="16">16 mm</option><option value="20">20 mm</option><option value="25">25 mm</option>
          </select>
        </label>
        <label style="display:grid;min-width:0;gap:2px;color:#cbd5df">Nos.
          <input id="sop-tmt-nos" type="number" min="1" step="1" value="1">
        </label>
        <label style="display:grid;min-width:0;gap:2px;color:#cbd5df">Length (mm)
          <input id="sop-tmt-length" type="number" min="0" step="1" value="0" title="0 uses CAD centreline length when available">
        </label></div>
        <div style="border-top:1px solid #435367;padding-top:7px;margin-top:3px;display:grid;gap:5px">
          <div style="color:#8fe9df;font-weight:700;font-size:9px;letter-spacing:.06em">BAR DISTRIBUTION / C-C SPACING</div>
          <div style="display:grid;grid-template-columns:1.2fr .8fr 1fr;gap:5px">
          <label style="display:grid;min-width:0;gap:2px;color:#cbd5df">Method
            <select id="sop-tmt-method" style="min-width:0"><option value="number-spacing">Number with spacing</option><option value="maximum-spacing">Maximum spacing</option><option value="fixed-number">Fixed number across length</option></select>
          </label>
            <label style="display:grid;min-width:0;gap:2px;color:#cbd5df">Nos.
              <input id="sop-tmt-array-nos" type="number" min="1" step="1" value="1">
            </label>
            <label style="display:grid;min-width:0;gap:2px;color:#cbd5df">C/C (mm)
              <input id="sop-tmt-spacing" type="number" min="1" step="1" value="150">
            </label></div>
          <div style="display:grid;grid-template-columns:1fr 1fr 1.2fr;gap:5px">
          <label style="display:grid;min-width:0;gap:2px;color:#cbd5df">Length (mm)
            <input id="sop-tmt-distribution-length" type="number" min="0" step="1" value="0">
          </label>
          <label style="display:grid;min-width:0;gap:2px;color:#cbd5df">Direction
            <select id="sop-tmt-direction" style="min-width:0"><option value="x">World X</option><option value="y">World Y</option><option value="z">World Z</option></select>
          </label>
          <label style="display:grid;min-width:0;gap:2px;color:#cbd5df">Side
            <select id="sop-tmt-side" style="min-width:0"><option value="positive">From selected bar – positive</option><option value="negative">From selected bar – negative</option><option value="centered">Centred about selected bar</option></select>
          </label></div>
          <button type="button" id="sop-tmt-create-array" style="padding:6px 8px;border:1px solid #48b8ad;border-radius:4px;background:#173b3b;color:#e8ffff;cursor:pointer">Create / Update Bar Set</button>
          <small id="sop-tmt-array-status" style="color:#9aa8b5">Select one source TMT bar, set quantity and spacing, then create the set.</small>
        </div>
        <div id="sop-tmt-coeff" style="color:#9aa8b5;font-size:10px">Coefficient: select a diameter</div>
      </div>
      <div id="sop-rebar-editor" style="display:none;border-top:1px solid #435367;padding-top:8px;gap:6px">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px"><strong style="color:#8fe9df;font-size:10px">REINFORCEMENT CAGE · BEAM / COLUMN</strong><span id="sop-rebar-host-status" style="color:#9aa8b5">Host selected</span></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:5px">
          <label style="display:grid;min-width:0;gap:2px;color:#cbd5df">Member<select id="sop-rebar-member" style="min-width:0"><option value="beam">Beam</option><option value="column">Column</option><option value="slab">Slab</option><option value="footing">Footing</option><option value="wall">Wall</option></select></label>
          <label style="display:grid;min-width:0;gap:2px;color:#cbd5df">Cover (mm)<input id="sop-rebar-cover" type="number" min="0" step="1" value="25"></label>
        </div>
        <div style="overflow-x:auto"><table id="sop-rebar-table" style="width:100%;border-collapse:collapse;min-width:370px;font-size:10px"><thead><tr style="color:#9fb4c7;text-align:left"><th style="padding:4px">Bar group</th><th>Dia</th><th>Nos</th><th>C/C mm</th><th>Length mm</th><th></th></tr></thead><tbody></tbody></table></div>
        <div style="display:flex;gap:5px;flex-wrap:wrap"><button type="button" id="sop-rebar-add" style="padding:5px 8px;border:1px solid #64748b;border-radius:4px;background:#263548;color:#e6edf3;cursor:pointer">+ Add row</button><button type="button" id="sop-rebar-save" style="padding:5px 9px;border:1px solid #64748b;border-radius:4px;background:#263548;color:#e6edf3;cursor:pointer">Save inputs</button><button type="button" id="sop-rebar-generate" style="padding:5px 9px;border:1px solid #48b8ad;border-radius:4px;background:#173b3b;color:#e8ffff;cursor:pointer">Generate slab bars</button></div>
        <small id="sop-rebar-status" style="color:#9aa8b5;line-height:1.35">Select an RCC slab host. Save inputs, then generate visible 3D slab bars. Beam/column cage generation is not yet enabled.</small>
      </div>
      <small id="sop-status" style="color:#9aa8b5;line-height:1.35">Changes apply immediately to selected objects and become defaults for new objects. ByLayer follows the assigned layer.</small>`;
    // Compact industrial property palette: consistent control sizing and dense rows.
    const compactStyle = global.document.createElement('style');
    compactStyle.textContent = `
      #safar-object-properties { font-size:10px !important; }
      #safar-object-properties input:not([type=hidden]), #safar-object-properties select,
      #safar-object-properties button { box-sizing:border-box; min-height:25px; height:25px; padding:3px 5px; font-size:10px; border-radius:3px; }
      #safar-object-properties label { line-height:1.15; }
      #safar-object-properties table th, #safar-object-properties table td { white-space:nowrap; }
      #safar-object-properties #sop-tmt-fields, #safar-object-properties #sop-rebar-editor { min-width:0; }
    `;
    if (!global.document.getElementById('sop-compact-style')) {
      compactStyle.id = 'sop-compact-style';
      global.document.head.appendChild(compactStyle);
    }
    host.appendChild(section);

    const $ = id => section.querySelector('#' + id);
    const read = () => {
        const colorMode = $('sop-color-mode');
        const colorInput = $('sop-color');
        const lineweightInput = $('sop-lineweight');
        const linetypeInput = $('sop-linetype');
        const factorInput = $('sop-factor');

        return normalize({
            color: colorMode && colorInput && colorMode.value === 'Custom'
                ? colorInput.value
                : 'ByLayer',

            colorIndex: colorInput
                ? Number(colorInput.dataset.aci) || null
                : null,

            lineweight: lineweightInput ? lineweightInput.value : 'ByLayer',
            linetype: linetypeInput ? linetypeInput.value : 'ByLayer',
            linetypeFactor: factorInput ? factorInput.value : 'ByLayer'
        });
    };
    const update = (changedId) => {
      const values = read();
      const selected = getSelected();
      const keyById = {
        'sop-color-mode': 'color',
        'sop-color': 'color',
        'sop-lineweight': 'lineweight',
        'sop-linetype': 'linetype',
        'sop-factor': 'linetypeFactor'
      };
      const key = keyById[changedId] || null;
      if (!key) return;

      // Selected objects: apply the property only to the selected objects.
      if (selected.length) {
        const context = getContext();
        const before = context && typeof context.captureObjects === 'function'
          ? context.captureObjects(selected)
          : null;
        const selectedSet = new Set(selected);

        selected.forEach(object => {
          object.userData = object.userData || {};
          const overrides = object.userData.propertyOverrides ||
            (object.userData.propertyOverrides = {});
          const value = values[key];

          if (value === 'ByLayer' || value == null || value === '') {
            delete overrides[key];
          } else {
            overrides[key] = value;
          }

          if (key === 'color') {
            if (value === 'ByLayer' || value == null || value === '') {
              object.userData.colorMode = 'ByLayer';
              delete object.userData.colorIndex;
            } else {
              object.userData.colorMode = 'Explicit';
              if (values.colorIndex) object.userData.colorIndex = values.colorIndex;
              else delete object.userData.colorIndex;
            }
          }

          if (!Object.keys(overrides).length) {
            delete object.userData.propertyOverrides;
          }

          if (global.CAD && global.CAD.Dimension &&
              typeof global.CAD.Dimension.applyLayerState === 'function') {
            global.CAD.Dimension.applyLayerState(object);
          }

          if (global.CADVisualState &&
              typeof global.CADVisualState.syncBase === 'function') {
            global.CADVisualState.syncBase(object);
            if (typeof global.CADVisualState.apply === 'function') {
              global.CADVisualState.apply(object, 'selected');
            }
          }
        });

        if (before && context && typeof context.recordModify === 'function') {
          context.recordModify(selected, before);
        }
        refresh(selected);
        $('sop-count').textContent = selected.length + ' SELECTED';
        $('sop-status').textContent =
          'Updated ' + key + ' for selected object(s). Other properties remain unchanged.';
        return;
      }

      // No selection: Custom colour is an object-level override on all
      // objects assigned to the current layer. The Layer Properties Manager
      // layer colour itself is deliberately left unchanged.
      if (key === 'color') {
        const dim = global.CAD && global.CAD.Dimension;
        const layerName = dim && typeof dim.getCurrentLayer === 'function'
          ? dim.getCurrentLayer()
          : '0';
        const context = getContext();
        const objects = context && typeof context.getObjects === 'function'
          ? context.getObjects()
          : [];
        const affected = objects.filter(object => object && object.userData &&
          String(object.userData.layer || '0') === String(layerName));
        const before = context && typeof context.captureObjects === 'function'
          ? context.captureObjects(affected)
          : null;

        affected.forEach(object => {
          object.userData = object.userData || {};
          const overrides = object.userData.propertyOverrides ||
            (object.userData.propertyOverrides = {});

          if (values.color === 'ByLayer') {
            delete overrides.color;
            delete object.userData.colorIndex;
            object.userData.colorMode = 'ByLayer';
          } else {
            overrides.color = values.color;
            object.userData.colorMode = 'Explicit';
            if (values.colorIndex) object.userData.colorIndex = values.colorIndex;
            else delete object.userData.colorIndex;
          }

          if (!Object.keys(overrides).length) {
            delete object.userData.propertyOverrides;
          }
          if (dim && typeof dim.applyLayerState === 'function') {
            dim.applyLayerState(object);
          }
          if (global.CADVisualState &&
              typeof global.CADVisualState.syncBase === 'function') {
            global.CADVisualState.syncBase(object);
          }
        });

        // Keep the ribbon in the chosen mode for this current drawing layer.
        // This does not alter the layer's stored colour in Layer Properties Manager.
        global.SafarEdgeCurrentObjectProperties = Object.assign(
          {},
          normalize(global.SafarEdgeCurrentObjectProperties || defaults),
          { color: values.color, colorIndex: values.colorIndex || null }
        );

        if (before && context && typeof context.recordModify === 'function') {
          context.recordModify(affected, before);
        }
        if (global.SafarEdgeProjectFiles &&
            typeof global.SafarEdgeProjectFiles.markDirty === 'function') {
          global.SafarEdgeProjectFiles.markDirty();
        }
        if (global.SafarEdgePdfGpuRenderer &&
            typeof global.SafarEdgePdfGpuRenderer.markDirty === 'function' && affected.length) {
          global.SafarEdgePdfGpuRenderer.markDirty(affected);
        }
        if (context && typeof context.renderNow === 'function') context.renderNow();
        $('sop-count').textContent = 'LAYER: ' + layerName;
        $('sop-status').textContent = values.color === 'ByLayer'
          ? 'Current-layer objects now inherit the stored layer colour.'
          : 'Custom colour applied to current-layer objects. Layer Properties Manager colour unchanged.';
        refreshDisplay();
        return;
      }

      // Other no-selection properties retain their existing layer-level behaviour.
      const dim = global.CAD && global.CAD.Dimension;
      const layerName = dim && typeof dim.getCurrentLayer === 'function'
        ? dim.getCurrentLayer()
        : '0';
      const layer = dim && typeof dim.getLayer === 'function'
        ? dim.getLayer(layerName)
        : null;

      if (!layer) {
        $('sop-status').textContent = 'Unable to find current layer: ' + layerName;
        return;
      }

      const context = getContext();
      const objects = context && typeof context.getObjects === 'function'
        ? context.getObjects()
        : [];
      const affected = objects.filter(object => object && object.userData &&
        String(object.userData.layer || '0') === String(layerName));
      const before = context && typeof context.captureObjects === 'function'
        ? context.captureObjects(affected)
        : null;

      const layerKey = key === 'lineweight' ? 'lineweight'
        : key === 'linetype' ? 'linetype' : 'linetypeFactor';
      layer[layerKey] = values[key];

      affected.forEach(object => {
        const overrides = object.userData.propertyOverrides ||
          (object.userData.propertyOverrides = {});
        delete overrides[key];
        if (!Object.keys(overrides).length) delete object.userData.propertyOverrides;
      });

      if (dim && typeof dim.save === 'function') dim.save();
      if (dim && typeof dim.applyLayerStates === 'function') dim.applyLayerStates();
      if (before && context && typeof context.recordModify === 'function') {
        context.recordModify(affected, before);
      }
      if (global.SafarEdgeProjectFiles &&
          typeof global.SafarEdgeProjectFiles.markDirty === 'function') {
        global.SafarEdgeProjectFiles.markDirty();
      }
      $('sop-count').textContent = 'LAYER: ' + layerName;
      $('sop-status').textContent =
        'Updated ' + key + ' on layer "' + layerName +
        '" and applied it to ' + affected.length + ' existing object(s).';
      refreshDisplay();
    };

    // Select controls commit on change. Colour/number controls update while
    // editing; their subsequent change event is intentionally not registered
    // to avoid duplicate Undo records for the same user action.
    ['sop-lineweight', 'sop-linetype'].forEach(id => {
      $(id).addEventListener('change', () => update(id));
    });
    $('sop-factor').addEventListener('change', () => update('sop-factor'));
    const tmtCoefficients = { 8: 0.395, 10: 0.617, 12: 0.888, 16: 1.58, 20: 2.47, 25: 3.85 };
    function saveTmtProperty(key, value) {
      const selected = getSelected();
      if (!selected.length) return;
      const context = getContext();
      const before = context && typeof context.captureObjects === 'function' ? context.captureObjects(selected) : null;
      selected.forEach(object => {
        object.userData = object.userData || {};
        if (value === '' || value == null) delete object.userData[key];
        else object.userData[key] = value;
      });
      if (before && context && typeof context.recordModify === 'function') context.recordModify(selected, before);
      refresh(selected);
      const coefficient = tmtCoefficients[Number($('sop-tmt-dia').value)];
      $('sop-tmt-coeff').textContent = coefficient ? 'Coefficient: ' + coefficient + ' kg/m' : 'Coefficient: select a diameter';
      $('sop-status').textContent = 'TMT properties saved to ' + selected.length + ' selected object(s). Click MEASURE to update the spreadsheet.';
    }
    $('sop-tmt-dia').addEventListener('change', () => saveTmtProperty('diameterMm', Number($('sop-tmt-dia').value) || ''));
    $('sop-tmt-nos').addEventListener('change', () => saveTmtProperty('quantity', Math.max(1, Number($('sop-tmt-nos').value) || 1)));
    $('sop-tmt-length').addEventListener('change', () => saveTmtProperty('lengthMm', Math.max(0, Number($('sop-tmt-length').value) || 0) || ''));
    $('sop-tmt-create-array').addEventListener('click', () => {
      const selected = getSelected();
      if (selected.length !== 1) {
        $('sop-tmt-array-status').textContent = 'Select exactly one TMT bar (any member of the set).';
        return;
      }
      const picked = selected[0];
      const pickedData = picked.userData || {};
      const layer = String(pickedData.layer || '');
      if (!/^(TMT Bar|TMT Bars|Rebar)$/i.test(layer)) {
        $('sop-tmt-array-status').textContent = 'Selected object is not on a TMT Bar layer.';
        return;
      }
      const context = getContext();
      if (!context || typeof context.addEntities !== 'function' ||
          typeof context.removeEntities !== 'function' || typeof context.getObjects !== 'function') {
        $('sop-tmt-array-status').textContent = 'CAD entity registry is unavailable; no bars were changed.';
        return;
      }
      const method = $('sop-tmt-method').value;
      let count = Math.max(1, Math.floor(Number($('sop-tmt-array-nos').value) || 1));
      let spacing = Math.max(1, Number($('sop-tmt-spacing').value) || 150);
      const distributionLength = Math.max(0, Number($('sop-tmt-distribution-length').value) || 0);
      if (method === 'maximum-spacing') {
        if (!distributionLength) { $('sop-tmt-array-status').textContent = 'Enter distribution length for Maximum Spacing.'; return; }
        count = Math.max(1, Math.ceil(distributionLength / spacing) + 1);
        spacing = count > 1 ? distributionLength / (count - 1) : 0;
      } else if (method === 'fixed-number') {
        if (!distributionLength || count < 2) { $('sop-tmt-array-status').textContent = 'Enter distribution length and at least 2 bars.'; return; }
        spacing = distributionLength / (count - 1);
      }
      const THREE = global.THREE;
      if (!THREE || typeof picked.clone !== 'function' || !THREE.Vector3) {
        $('sop-tmt-array-status').textContent = 'Cannot create array: selected bar has no supported Three.js geometry.';
        return;
      }
      const allEntities = context.getObjects();
      const setId = pickedData.tmtSetId ||
        ('TMTSET-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2,7));
      const members = allEntities.filter(object =>
        object && object.userData && object.userData.tmtSetId === setId);
      const oldSet = members.length ? members : [picked];
      const anchor = picked;
      const before = context.captureObjects ? context.captureObjects([anchor]) : null;

      // Generated bars are top-level CAD entities, not children of another bar.
      // This makes every member independently selectable, movable, copyable and deletable.
      const axisName = $('sop-tmt-direction').value;
      const axis = new THREE.Vector3(axisName === 'x' ? 1 : 0, axisName === 'y' ? 1 : 0, axisName === 'z' ? 1 : 0);
      const side = $('sop-tmt-side').value;
      if (side === 'centered' && count % 2 === 0) {
        $('sop-tmt-array-status').textContent = 'For a centred set with the selected bar at the centre, use an odd number of bars.';
        return;
      }

      const origin = new THREE.Vector3();
      if (anchor.updateWorldMatrix) anchor.updateWorldMatrix(true, false);
      if (anchor.getWorldPosition) anchor.getWorldPosition(origin);
      else origin.copy(anchor.position || new THREE.Vector3());

      const newMembers = [];
      for (let index = 1; index < count; index++) {
        const clone = anchor.clone(true);
        clone.userData = Object.assign({}, anchor.userData || {}, {
          tmtSetId: setId,
          tmtSetRole: 'member',
          tmtSetIndex: index,
          tmtSetCount: count,
          quantity: 1,
          nos: 1,
          barCount: 1
        });
        // CAD scene entities are registered in world/scene coordinates.
        const offsetIndex = side === 'negative' ? -index :
          (side === 'centered' ? (index <= (count - 1) / 2
            ? index - (count - 1) / 2 - 1
            : index - (count - 1) / 2) : index);
        clone.position.copy(origin).add(axis.clone().multiplyScalar(offsetIndex * spacing));
        if (anchor.getWorldQuaternion && clone.quaternion) anchor.getWorldQuaternion(clone.quaternion);
        if (anchor.getWorldScale && clone.scale) anchor.getWorldScale(clone.scale);
        clone.updateMatrixWorld && clone.updateMatrixWorld(true);
        newMembers.push(clone);
      }

      // Remove previous generated members through the CAD registry, then add
      // replacements through the same registry used by native CAD commands.
      const obsolete = oldSet.filter(object => object !== anchor);
      if (obsolete.length) context.removeEntities(obsolete);
      const anchorData = anchor.userData || (anchor.userData = {});
      anchorData.tmtSetId = setId;
      anchorData.tmtSetRole = 'member';
      anchorData.tmtSetIndex = 0;
      anchorData.tmtSetCount = count;
      anchorData.tmtDistribution = {
        method, count, spacingMm: spacing, direction: axisName,
        side, distributionLengthMm: distributionLength
      };
      newMembers.forEach(member => {
        member.userData.tmtDistribution = Object.assign({}, anchorData.tmtDistribution);
      });
      anchorData.quantity = 1;
      anchorData.nos = 1;
      anchorData.barCount = 1;
      if (newMembers.length) context.addEntities(newMembers, true);
      if (before && context.recordModify) context.recordModify([anchor], before);
      if (context.renderNow) context.renderNow();
      $('sop-tmt-array-status').textContent =
        count + ' independent CAD bars created at ' + spacing.toFixed(2) +
        ' mm C/C. Select, move, copy or delete each bar separately.';
      $('sop-tmt-array-nos').value = String(count);
      $('sop-tmt-spacing').value = String(spacing);
    });
    // Host-based reinforcement input editor (initial beam/column parameter stage).
    const rebarDefaults = { slab:20, beam:25, column:40, footing:50, wall:30 };
    const rebarBody = $('sop-rebar-table').querySelector('tbody');
    rebarBodyRef = rebarBody;
    function addRebarRow(row) {
      row = row || { group:'Top bars', dia:16, nos:4, cc:0, length:0 };
      const tr = global.document.createElement('tr');
      tr.innerHTML = `<td style="padding:3px"><select class="rb-group" style="width:100%"><option>Top bars</option><option>Bottom bars</option><option>Top distributor</option><option>Bottom distributor</option><option>Stirrups / ties</option><option>Side-face bars</option><option>Extra bars</option></select></td><td><select class="rb-dia"><option>8</option><option>10</option><option>12</option><option>16</option><option>20</option><option>25</option><option>32</option></select></td><td><input class="rb-nos" type="number" min="1" step="1" value="4" style="width:48px"></td><td><input class="rb-cc" type="number" min="0" step="1" value="0" style="width:58px"></td><td><input class="rb-length" type="number" min="0" step="1" value="0" style="width:65px"></td><td><button type="button" class="rb-remove" title="Remove row">×</button></td>`;
      tr.querySelector('.rb-group').value = row.group;
      tr.querySelector('.rb-dia').value = String(row.dia || 16);
      tr.querySelector('.rb-nos').value = String(row.nos || 1);
      tr.querySelector('.rb-cc').value = String(row.cc || 0);
      tr.querySelector('.rb-length').value = String(row.length || 0);
      tr.querySelector('.rb-remove').addEventListener('click', () => tr.remove());
      rebarBody.appendChild(tr);
    }
    addRebarRowRef = addRebarRow;
    function readRebarRows() {
      return Array.from(rebarBody.querySelectorAll('tr')).map(tr => ({
        group: tr.querySelector('.rb-group').value,
        dia: Number(tr.querySelector('.rb-dia').value),
        nos: Math.max(1, Math.floor(Number(tr.querySelector('.rb-nos').value) || 1)),
        cc: Math.max(0, Number(tr.querySelector('.rb-cc').value) || 0),
        length: Math.max(0, Number(tr.querySelector('.rb-length').value) || 0)
      }));
    }
    $('sop-rebar-member').addEventListener('change', () => {
      $('sop-rebar-cover').value = String(rebarDefaults[$('sop-rebar-member').value] || 25);
    });
    $('sop-rebar-add').addEventListener('click', () => addRebarRow());
    $('sop-rebar-save').addEventListener('click', () => {
      const selected = getSelected();
      if (selected.length !== 1) { $('sop-rebar-status').textContent = 'Select exactly one concrete host solid before saving.'; return; }
      const host = selected[0];
      const spec = { version:1, memberType:$('sop-rebar-member').value, coverMm:Math.max(0,Number($('sop-rebar-cover').value)||0), rows:readRebarRows(), updatedAt:new Date().toISOString() };
      if (!spec.rows.length) { $('sop-rebar-status').textContent = 'Add at least one reinforcement row.'; return; }
      const context = getContext();
      const before = context && context.captureObjects ? context.captureObjects([host]) : null;
      host.userData = host.userData || {};
      host.userData.rebarCageSpec = spec;
      if (before && context && context.recordModify) context.recordModify([host], before);
      if (context && context.renderNow) context.renderNow();
      if (global.SafarEdgeProjectFiles && global.SafarEdgeProjectFiles.markDirty) global.SafarEdgeProjectFiles.markDirty();
      $('sop-rebar-status').textContent = 'Saved ' + spec.rows.length + ' reinforcement rows and ' + spec.coverMm + ' mm cover on selected host.';
    });

    function inferRebarMember(object) {
      const d = object && object.userData || {};
      const text = [object && object.name, d.name, d.type, d.entityType, d.objectType, d.category, d.memberType, d.layer]
        .filter(Boolean).join(' ').toLowerCase();
      if (/slab|floor plate|raft slab/.test(text)) return 'slab';
      if (/footing|foundation|pile cap/.test(text)) return 'footing';
      if (/column|pillar/.test(text)) return 'column';
      if (/beam|girder|lintel/.test(text)) return 'beam';
      if (/wall|shear/.test(text)) return 'wall';
      return '';
    }
    function collectHostBounds(host) {
      const THREE = global.THREE;
      if (!THREE || !THREE.Box3 || !THREE.Vector3) throw new Error('Three.js geometry tools are unavailable.');
      host.updateMatrixWorld && host.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(host);
      if (!Number.isFinite(box.min.x) || box.isEmpty()) throw new Error('Selected host has no measurable 3D solid bounds.');
      return { min:box.min.clone(), max:box.max.clone(), size:box.getSize(new THREE.Vector3()) };
    }
    $('sop-rebar-generate').addEventListener('click', () => {
      const selected = getSelected();
      if (selected.length !== 1) { $('sop-rebar-status').textContent = 'Select exactly one RCC slab solid.'; return; }
      const host = selected[0];
      const detected = inferRebarMember(host);
      const member = detected || $('sop-rebar-member').value;
      if (member !== 'slab') {
        $('sop-rebar-status').textContent = detected
          ? 'Detected ' + detected + '. This generator currently supports slabs only.'
          : 'Could not identify this host as a slab. Set Member to Slab and confirm the selected solid is a slab.';
        return;
      }
      const context = getContext();
      if (!context || typeof context.addEntity !== 'function' || typeof context.getObjects !== 'function') {
        $('sop-rebar-status').textContent = 'CAD entity registry is unavailable; no bars were created.';
        return;
      }
      const THREE = global.THREE;
      try {
        const bounds = collectHostBounds(host);
        const size = bounds.size;
        // Initial slab generator supports horizontal XY slabs with Z as vertical.
        if (size.z <= 0 || size.x <= 0 || size.y <= 0 || size.z > Math.min(size.x,size.y) * 0.5) {
          throw new Error('This first generator supports horizontal slab solids whose thickness is along World Z.');
        }
        const cover = Math.max(0, Number($('sop-rebar-cover').value) || 20);
        const rows = readRebarRows().filter(row => /top bars|bottom bars|top distributor|bottom distributor/i.test(row.group));
        if (!rows.length) throw new Error('Add at least one top/bottom bar or distributor row.');
        const availableX = size.x - 2 * cover;
        const availableY = size.y - 2 * cover;
        if (availableX <= 0 || availableY <= 0 || size.z <= 2 * cover) throw new Error('Cover leaves no usable reinforcement space inside this slab.');
        const mainAlongX = size.x <= size.y;
        const mainAxis = mainAlongX ? 'x' : 'y';
        const crossAxis = mainAlongX ? 'y' : 'x';
        const setId = host.userData && host.userData.rebarCageSetId || ('REBAR-' + Date.now().toString(36));
        host.userData = host.userData || {};
        host.userData.rebarCageSetId = setId;
        host.userData.rebarCageSpec = { version:1, memberType:'slab', coverMm:cover, rows, generated:true, updatedAt:new Date().toISOString() };
        const existing = context.getObjects().filter(o => o && o.userData && o.userData.rebarHostId === host.uuid && o.userData.rebarCageSetId === setId);
        if (existing.length && typeof context.removeEntities === 'function') context.removeEntities(existing);
        else existing.forEach(o => context.removeEntity && context.removeEntity(o));
        const material = new THREE.MeshStandardMaterial({ color:0xb85c25, metalness:0.55, roughness:0.34, transparent:true, opacity:0.98, depthTest:false, depthWrite:false });
        const created = [];
        rows.forEach((row,rowIndex) => {
          const dia = Math.max(6, Number(row.dia) || 12);
          const radius = dia / 2;
          const group = row.group.toLowerCase();
          const isTop = group.startsWith('top');
          const isDistributor = group.includes('distributor');
          const axis = isDistributor ? crossAxis : mainAxis;
          const cross = axis === 'x' ? 'y' : 'x';
          const span = axis === 'x' ? availableX : availableY;
          const width = cross === 'x' ? availableX : availableY;
          const barLength = Number(row.length) > 0 ? Number(row.length) : span;
          if (barLength > span + 0.01) throw new Error(row.group + ': entered length exceeds available slab dimension after cover.');
          const countBySpacing = Number(row.cc) > 0 ? Math.max(1, Math.floor((width - dia) / Number(row.cc)) + 1) : 0;
          const count = Number(row.nos) > 1 ? Math.floor(Number(row.nos)) : (countBySpacing || 1);
          const usable = width - dia;
          if (count < 1 || (count > 1 && (usable / (count - 1)) + 0.01 < dia)) throw new Error(row.group + ': bars do not fit within the slab cover zone.');
          const actualSpacing = count > 1 ? usable / (count - 1) : 0;
          const z = isTop
            ? bounds.max.z - cover - radius - (isDistributor ? 1 : 0)
            : bounds.min.z + cover + radius + (isDistributor ? 1 : 0);
          if (z - radius < bounds.min.z + cover - 0.01 || z + radius > bounds.max.z - cover + 0.01) {
            throw new Error(row.group + ': cover and bar diameter exceed slab thickness.');
          }
          for (let n=0;n<count;n++) {
            const crossPos = (cross === 'x' ? bounds.min.x : bounds.min.y) + cover + radius + (count > 1 ? n * actualSpacing : usable / 2);
            const centre = new THREE.Vector3(
              axis === 'x' ? (bounds.min.x + bounds.max.x)/2 : (cross === 'x' ? crossPos : (bounds.min.x+bounds.max.x)/2),
              axis === 'y' ? (bounds.min.y + bounds.max.y)/2 : (cross === 'y' ? crossPos : (bounds.min.y+bounds.max.y)/2),
              z
            );
            // Centre each bar in the available host span; geometry length remains exact.
            if (axis === 'x') centre.x = (bounds.min.x + bounds.max.x) / 2;
            else centre.y = (bounds.min.y + bounds.max.y) / 2;
            const geometry = new THREE.CylinderGeometry(radius,radius,barLength,10,1,false);
            const mesh = new THREE.Mesh(geometry, material.clone());
            const direction = axis === 'x' ? new THREE.Vector3(1,0,0) : new THREE.Vector3(0,1,0);
            mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),direction);
            mesh.position.copy(centre);
            mesh.name = 'REBAR_' + row.group.replace(/[^a-z0-9]+/gi,'_').toUpperCase() + '_' + (n+1);
            mesh.renderOrder = 50;
            mesh.userData = {
              type:'tmtbar', layer:'TMT Bars', diameterMm:dia, lengthMm:barLength,
              barMark:'RB-' + (rowIndex+1), rebarGroup:row.group,
              // Takeoff groups by tmtSetId. Use one ID per reinforcement row,
              // not one ID for the entire cage, so different diameters/groups
              // produce separate schedule lines.
              tmtSetId:setId + '-ROW-' + (rowIndex+1),
              tmtSetRole:'instance', tmtSetIndex:n, rebarHostId:host.uuid,
              rebarCageSetId:setId, rebarSpacingMm:actualSpacing,
              rebarRequestedSpacingMm:Math.max(0, Number(row.cc) || 0),
              rebarMemberType:'Slab', rebarHostName:String(host.name || 'RCC Slab'),
              gridLocation:String((host.userData && (host.userData.gridLocation || host.userData.grid)) || ''),
              tmtDistribution:{method:'number-spacing',count,spacingMm:actualSpacing,direction:axis,side:'cover-distributed'},
              quantity:1, nos:1, barCount:1, generatedBy:'SAFAR_EDGE_REBAR_CAGE'
            };
            context.addEntity(mesh,true);
            created.push(mesh);
          }
        });
        if (context.renderNow) context.renderNow();
        if (global.SafarEdgeProjectFiles && global.SafarEdgeProjectFiles.markDirty) global.SafarEdgeProjectFiles.markDirty();
        $('sop-rebar-status').textContent = 'Generated ' + created.length + ' individual slab bars. Main direction: ' + mainAxis.toUpperCase() + '. Cover: ' + cover + ' mm. Select bars individually to edit.';
      } catch (error) {
        $('sop-rebar-status').textContent = 'Generation stopped: ' + (error && error.message || error);
      }
    });

    addRebarRow({group:'Top bars',dia:16,nos:4,cc:0,length:0});
    addRebarRow({group:'Bottom bars',dia:20,nos:4,cc:0,length:0});
    addRebarRow({group:'Top distributor',dia:10,nos:6,cc:150,length:0});
    addRebarRow({group:'Bottom distributor',dia:10,nos:6,cc:150,length:0});

    const currentPanel = () =>
        global.document.getElementById('safar-object-properties');

    global.document.addEventListener('change', (event) => {
        const panel = currentPanel();

        if (!panel || !panel.contains(event.target)) return;
        if (event.target.id !== 'sop-color-mode') return;

        const colorMode = panel.querySelector('#sop-color-mode');
        const colorInput = panel.querySelector('#sop-color');
        const colorOpen = panel.querySelector('#sop-color-open');
        const colorSwatch = panel.querySelector('#sop-color-swatch');

        if (!colorMode || !colorInput || !colorOpen || !colorSwatch) {
            console.error('[SAFAR EDGE] Current colour controls missing');
            return;
        }

        const custom = colorMode.value === 'Custom';

        if (custom && (!colorInput.value || colorInput.value.toLowerCase() === '#ffffff')) {
            colorInput.value = getDisplayedLayerColor();
        }

        colorInput.disabled = !custom;
        colorOpen.disabled = !custom;

        update('sop-color-mode');

        colorSwatch.style.background = custom
            ? colorInput.value
            : getDisplayedLayerColor();
    });
    $('sop-color').disabled = true;
    // Restore current defaults into the controls when the panel is mounted.
    const current = normalize(global.SafarEdgeCurrentObjectProperties);
    $('sop-color-mode').value = current.color === 'ByLayer' ? 'ByLayer' : 'Custom';
    $('sop-color').value = current.color === 'ByLayer' ? '#ffffff' : current.color;
    $('sop-color-swatch').style.background = current.color === 'ByLayer' ? '#ffffff' : current.color;
    $('sop-color').disabled = current.color === 'ByLayer';
    $('sop-color-open').disabled = current.color === 'ByLayer';
    const colorOpenButton = $('sop-color-open');
    const colorInput = $('sop-color');
    const colorSwatch = $('sop-color-swatch');

    if (colorOpenButton && colorInput) {
        colorOpenButton.addEventListener('click', () => {
            const picker = ensureColorPicker();

            if (!picker || typeof picker._setSelected !== 'function') {
                console.error('[SAFAR EDGE] Colour picker could not be initialized.');
                return;
            }

            const cs = global.SafarEdgeColorSystem;
            const rawColor = colorInput.value || '#ffffff';
            const hex = cs ? cs.normalizeHex(rawColor) : rawColor;

            picker.style.display = 'flex';
            picker._setSelected(
                hex,
                Number(colorInput.dataset.aci) || null
            );
        });
    }

    if (colorInput) {
        colorInput.addEventListener('input', () => {
            if (colorSwatch) {
                colorSwatch.style.background = colorInput.value;
            }

            update('sop-color');
        });
    }
    $('sop-lineweight').value = String(current.lineweight);
    $('sop-linetype').value = current.linetype;
    $('sop-factor').value = String(current.linetypeFactor);

    section.addEventListener('focusin', () => {
      const count = getSelected().length;
      $('sop-count').textContent = count ? count + ' SELECTED' : 'CURRENT DEFAULTS';
    });
    refreshDisplay();
    return section;
  }

  function refreshDisplay() {
    const section = global.document.getElementById('safar-object-properties');
    if (!section) return;
    const $ = id => section.querySelector('#' + id);
    const selected = getSelected();
    const dim = global.CAD && global.CAD.Dimension;
    const layerName = selected.length ? String((selected[0].userData || {}).layer || '0')
      : (dim && typeof dim.getCurrentLayer === 'function' ? dim.getCurrentLayer() : '0');
    const layer = dim && typeof dim.getLayer === 'function' ? dim.getLayer(layerName) || {} : {};
    const object = selected[0];
    const overrides = object && object.userData ? object.userData.propertyOverrides || {} : {};
    const currentDefaults = normalize(
        global.SafarEdgeCurrentObjectProperties || defaults
    );

    const effective = {
        color: selected.length
            ? (overrides.color || 'ByLayer')
            : (currentDefaults.color || 'ByLayer'),

        lineweight: selected.length
            ? (overrides.lineweight != null
                ? String(overrides.lineweight)
                : String(layer.lineweight != null ? layer.lineweight : 'ByLayer'))
            : (
                currentDefaults.lineweight === 'ByLayer'
                    ? String(layer.lineweight != null ? layer.lineweight : 'ByLayer')
                    : String(currentDefaults.lineweight || 'ByLayer')
            ),

        linetype: selected.length
            ? (overrides.linetype || layer.linetype || 'Continuous')
            : (
                currentDefaults.linetype === 'ByLayer'
                    ? (layer.linetype || 'Continuous')
                    : (currentDefaults.linetype || 'ByLayer')
            ),

        linetypeFactor: selected.length
            ? (overrides.linetypeFactor != null
                ? String(overrides.linetypeFactor)
                : String(layer.linetypeFactor != null ? layer.linetypeFactor : 1))
            : (
                currentDefaults.linetypeFactor === 'ByLayer'
                    ? String(layer.linetypeFactor != null ? layer.linetypeFactor : 1)
                    : String(currentDefaults.linetypeFactor || 1)
            )
    };
    if ($('sop-lineweight')) $('sop-lineweight').value = ['ByLayer','0.13','0.18','0.25','0.35','0.50','0.70','1.00','1.40','2.00'].includes(effective.lineweight) ? effective.lineweight : 'ByLayer';
    if ($('sop-linetype')) $('sop-linetype').value = ['ByLayer','Continuous','Dashed','Hidden','Center','Dotted'].includes(effective.linetype) ? effective.linetype : 'ByLayer';
    if ($('sop-factor')) $('sop-factor').value = effective.linetypeFactor;
    const customColor = effective.color !== 'ByLayer';
    if ($('sop-color-mode')) {
      $('sop-color-mode').value = customColor ? 'Custom' : 'ByLayer';
    }

    if ($('sop-color')) {
        $('sop-color').value = customColor
            ? effective.color
            : (layer.color || '#ffffff');

        $('sop-color').disabled = !customColor;
    }

    if ($('sop-color-open')) {
        $('sop-color-open').disabled = !customColor;
    }

    if ($('sop-color-swatch')) {
        $('sop-color-swatch').style.background =
            customColor ? effective.color : (layer.color || '#ffffff');
    }
    if ($('sop-count')) $('sop-count').textContent = selected.length ? selected.length + ' SELECTED · ' + layerName : 'LAYER: ' + layerName;
    const isTmt = selected.length > 0 && selected.every(object => /^(TMT Bar|TMT Bars|Rebar)$/i.test(String(object.userData && object.userData.layer || '')));
    const tmtPanel = $('sop-tmt-fields');
    const rebarEditor = $('sop-rebar-editor');
    if (rebarEditor) {
      const selectedHost = selected.length === 1 ? selected[0] : null;
      let hasHostGeometry = false;
      if (selectedHost && !isTmt) {
        if (selectedHost.isMesh || selectedHost.isLine || selectedHost.isLineSegments || selectedHost.geometry) {
          hasHostGeometry = true;
        } else if (typeof selectedHost.traverse === 'function') {
          selectedHost.traverse(child => {
            if (child && (child.isMesh || child.geometry)) hasHostGeometry = true;
          });
        }
      }
      const showRebar = selected.length === 1 && !isTmt && hasHostGeometry;
      rebarEditor.style.display = showRebar ? 'grid' : 'none';
      if (showRebar) {
        const hostData = selected[0].userData || {};
        const inferredText = [selected[0].name, hostData.name, hostData.type, hostData.entityType, hostData.objectType, hostData.category, hostData.layer].filter(Boolean).join(' ').toLowerCase();
        const inferredMember = /slab|floor plate|raft slab|rcc slab/.test(inferredText) ? 'slab'
          : /footing|foundation|pile cap/.test(inferredText) ? 'footing'
          : /column|pillar/.test(inferredText) ? 'column'
          : /beam|girder|lintel/.test(inferredText) ? 'beam'
          : /wall|shear/.test(inferredText) ? 'wall' : '';
        const rebarMemberInput = $('sop-rebar-member');
        const rebarCoverInput = $('sop-rebar-cover');

        if (inferredMember && rebarMemberInput && rebarCoverInput) {
            rebarMemberInput.value = inferredMember;
            rebarCoverInput.value = String(
                ({ slab: 20, beam: 25, column: 40, footing: 50, wall: 30 })[inferredMember]
            );
        }
        const saved = hostData.rebarCageSpec;
        const rebarHostStatus = $('sop-rebar-host-status');

        if (saved && saved.version === 1) {
            if (rebarMemberInput) {
                rebarMemberInput.value = saved.memberType || 'beam';
            }

            if (rebarCoverInput) {
                rebarCoverInput.value = String(
                    saved.coverMm == null
                        ? (rebarDefaults[saved.memberType] ?? 25)
                        : saved.coverMm
                );
            }

            if (rebarBodyRef && addRebarRowRef) {
                rebarBodyRef.innerHTML = '';
                (saved.rows || []).forEach(addRebarRowRef);
            }

            if (rebarHostStatus) rebarHostStatus.textContent = 'Saved layout';
        } else {
            if (rebarHostStatus) rebarHostStatus.textContent = 'New host';

            if (rebarMemberInput) rebarMemberInput.value = 'beam';
            if (rebarCoverInput) rebarCoverInput.value = '25';

            if (rebarBodyRef && addRebarRowRef) {
                rebarBodyRef.innerHTML = '';
                [
                    {group:'Top bars',dia:16,nos:4,cc:0,length:0},
                    {group:'Bottom bars',dia:20,nos:4,cc:0,length:0},
                    {group:'Top distributor',dia:10,nos:6,cc:150,length:0},
                    {group:'Bottom distributor',dia:10,nos:6,cc:150,length:0}
                ].forEach(addRebarRowRef);
            }
        }
      }
    }
    if (tmtPanel) {
      tmtPanel.style.display = isTmt ? 'grid' : 'none';
      if (isTmt) {
        const d = selected[0].userData || {};
        $('sop-tmt-dia').value = String(d.diameterMm || d.barDiameter || d.diameter || d.rebarDiameter || d.tmtDiameter || '');
        $('sop-tmt-nos').value = String(d.quantity || d.nos || d.barCount || 1);
        $('sop-tmt-length').value = String(d.lengthMm || d.barLengthMm || 0);
        // Always show the number of bars that still exist in the CAD entity registry.
        // tmtSetCount is only historical array metadata and must not override deletions.
        $('sop-tmt-array-nos').value = String(d.tmtSetId
          ? getLiveTmtSetCount(d.tmtSetId)
          : (d.quantity || d.nos || d.barCount || 1));
        $('sop-tmt-spacing').value = String(d.tmtDistribution?.spacingMm || 150);
        $('sop-tmt-direction').value = d.tmtDistribution?.direction || 'x';
        $('sop-tmt-side').value = d.tmtDistribution?.side || 'positive';
        $('sop-tmt-method').value = d.tmtDistribution?.method || 'number-spacing';
        $('sop-tmt-distribution-length').value = String(d.tmtDistribution?.distributionLengthMm || 0);
        const coeffs = {8:0.395,10:0.617,12:0.888,16:1.58,20:2.47,25:3.85};
        const coeff = coeffs[Number($('sop-tmt-dia').value)];
        $('sop-tmt-coeff').textContent = coeff ? 'Coefficient: ' + coeff + ' kg/m' : 'Coefficient: select a diameter';
      }
    }
  }

  // Apply current drawing defaults to every newly committed entity.
  function applyDefaultsToNewObject(object) {
      if (!object) return object;

      const values = normalize(
          global.SafarEdgeCurrentObjectProperties || defaults
      );

      applyToObject(object, values, null);

      return object;
  }

  global.SafarEdgeObjectProperties = {
      apply: applyToObject,
      applyCurrent,
      applyDefaultsToNewObject,
      mountInto,
      getSelected,
      getDefaults: () => Object.assign(
          {},
          global.SafarEdgeCurrentObjectProperties
      ),
      refresh: refreshDisplay
  };
})(window);
