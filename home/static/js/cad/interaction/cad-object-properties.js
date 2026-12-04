/* SAFAR EDGE immediate object/current-drawing properties.
 * Every control change updates the current defaults and all selected objects.
 * No Apply/Set-default buttons are required. */
(function (global) {
  'use strict';

  const defaults = { color: 'ByLayer', lineweight: 'ByLayer', linetype: 'ByLayer', linetypeFactor: 1 };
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
  function normalize(values) {
    return {
      color: values.color || 'ByLayer',
      lineweight: values.lineweight || 'ByLayer',
      linetype: values.linetype || 'ByLayer',
      linetypeFactor: Math.max(0.01, Number(values.linetypeFactor) || 1),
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
    if (values.colorIndex) object.userData.colorIndex = values.colorIndex;
    else delete object.userData.colorIndex;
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

  function mountInto(host) {
    if (!host) return null;
    let section = global.document.getElementById('safar-object-properties');
    if (section) {
      if (section.parentElement !== host) host.appendChild(section);
      return section;
    }

    section = global.document.createElement('section');
    section.id = 'safar-object-properties';
    section.style.cssText = 'flex:none;display:flex;flex-direction:column;gap:5px;padding:6px;background:rgba(20,29,40,.98);border:1px solid #435367;border-radius:5px;color:#e6edf3;font:10px Segoe UI,Arial,sans-serif;pointer-events:auto;';
    section.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;color:#8fe9df;font-weight:700;font-size:9px;letter-spacing:.08em">
        <span>OBJECT PROPERTIES</span><span id="sop-count">CURRENT DEFAULTS</span>
      </div>
      <label style="display:grid;gap:3px;color:#cbd5df">Colour
        <div style="display:grid;grid-template-columns:1fr 42px;gap:5px">
          <select id="sop-color-mode"><option value="ByLayer">ByLayer</option><option value="Custom">True Color / ACI</option></select>
          <button type="button" id="sop-color-open" title="Open AutoCAD-style ACI and True Color palette" style="height:27px;border:1px solid #718096;border-radius:3px;background:#fff;padding:3px;cursor:pointer"><span id="sop-color-swatch" style="display:block;width:100%;height:100%;background:#ffffff;border:1px solid #333"></span></button>
        </div>
        <input id="sop-color" type="hidden" value="#ffffff">
      </label>
      <label style="display:grid;gap:3px;color:#cbd5df">Line thickness
        <select id="sop-lineweight"><option value="ByLayer">ByLayer</option><option value="0.13">0.13 mm</option><option value="0.18">0.18 mm</option><option value="0.25">0.25 mm</option><option value="0.35">0.35 mm</option><option value="0.50">0.50 mm</option><option value="0.70">0.70 mm</option><option value="1.00">1.00 mm</option><option value="1.40">1.40 mm</option><option value="2.00">2.00 mm</option></select>
      </label>
      <label style="display:grid;gap:3px;color:#cbd5df">Linetype
        <select id="sop-linetype"><option value="ByLayer">ByLayer</option><option value="Continuous">Continuous</option><option value="Dashed">Dashed</option><option value="Hidden">Hidden</option><option value="Center">Center</option><option value="Dotted">Dotted</option></select>
      </label>
      <label style="display:grid;gap:3px;color:#cbd5df">Linetype factor
        <input id="sop-factor" type="number" min="0.01" step="0.1" value="1">
      </label>
      <small id="sop-status" style="color:#9aa8b5;line-height:1.35">Changes apply immediately to selected objects and become defaults for new objects. ByLayer follows the assigned layer.</small>`;
    host.appendChild(section);

    const $ = id => section.querySelector('#' + id);
    const read = () => normalize({
      color: $('sop-color-mode').value === 'Custom' ? $('sop-color').value : 'ByLayer',
      colorIndex: Number($('sop-color').dataset.aci) || null,
      lineweight: $('sop-lineweight').value,
      linetype: $('sop-linetype').value,
      linetypeFactor: $('sop-factor').value
    });
    const update = () => {
      const values = read();
      const count = applyCurrent(values);
      $('sop-count').textContent = count ? count + ' SELECTED + DEFAULTS' : 'CURRENT DEFAULTS';
      $('sop-status').textContent = count
        ? 'Applied to ' + count + ' selected object(s). Ctrl+Z / Ctrl+Y available.'
        : 'Defaults updated immediately for objects created next.';
    };

    // Select controls commit on change. Colour/number controls update while
    // editing; their subsequent change event is intentionally not registered
    // to avoid duplicate Undo records for the same user action.
    ['sop-color-mode', 'sop-lineweight', 'sop-linetype'].forEach(id => {
      $(id).addEventListener('change', update);
    });
    $('sop-factor').addEventListener('input', update);
    $('sop-color-mode').addEventListener('change', () => {
      $('sop-color').disabled = $('sop-color-mode').value !== 'Custom';
      $('sop-color-open').disabled = $('sop-color-mode').value !== 'Custom';
    });
    $('sop-color').disabled = true;
    // Restore current defaults into the controls when the panel is mounted.
    const current = normalize(global.SafarEdgeCurrentObjectProperties);
    $('sop-color-mode').value = current.color === 'ByLayer' ? 'ByLayer' : 'Custom';
    $('sop-color').value = current.color === 'ByLayer' ? '#ffffff' : current.color;
    $('sop-color-swatch').style.background = current.color === 'ByLayer' ? '#ffffff' : current.color;
    $('sop-color').disabled = current.color === 'ByLayer';
    $('sop-color-open').disabled = current.color === 'ByLayer';
    $('sop-color-open').addEventListener('click', () => { const picker=ensureColorPicker(); picker.style.display='flex'; const cs=global.SafarEdgeColorSystem; const hex=cs?cs.normalizeHex($('sop-color').value):$('sop-color').value; picker._setSelected(hex, Number($('sop-color').dataset.aci)||null); });
    $('sop-color').addEventListener('input', () => { $('sop-color-swatch').style.background=$('sop-color').value; update(); });
    $('sop-lineweight').value = String(current.lineweight);
    $('sop-linetype').value = current.linetype;
    $('sop-factor').value = String(current.linetypeFactor);

    section.addEventListener('focusin', () => {
      const count = getSelected().length;
      $('sop-count').textContent = count ? count + ' SELECTED' : 'CURRENT DEFAULTS';
    });
    return section;
  }

  global.SafarEdgeObjectProperties = {
    apply: applyToObject,
    applyCurrent,
    mountInto,
    getSelected,
    getDefaults: () => Object.assign({}, global.SafarEdgeCurrentObjectProperties)
  };
})(window);
