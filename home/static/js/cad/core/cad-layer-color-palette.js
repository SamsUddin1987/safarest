/* SAFAR EDGE Layer Colour Palette
 * Original, reusable SAFAR EDGE colour selector.
 * Compact swatches + independent advanced colour dialog.
 */
(function (global) {
  'use strict';
  if (global.SafarEdgeLayerColourPalette) return;

  const THEME_COLUMNS = [
    ['#ffffff','#f2f2f2','#d9d9d9','#bfbfbf','#a6a6a6','#7f7f7f','#595959','#3f3f3f','#262626','#000000'],
    ['#e7e6e6','#d0cece','#aeaaaa','#7c7c7c','#595959','#404040','#262626','#1c1c1c','#111111','#000000'],
    ['#d6dce4','#adb9ca','#8497b0','#52647a','#35465b','#243447','#1c2836','#151e29','#0e141c','#080b10'],
    ['#deebf7','#bdd7ee','#9dc3e6','#5b9bd5','#2f75b5','#1f4e78','#17365d','#0f243e','#081522','#06101a'],
    ['#fce4d6','#f8cbad','#f4b183','#ed7d31','#c65911','#833c0b','#66300a','#4e2508','#351a05','#1e0f03'],
    ['#ededed','#d9d9d9','#bfbfbf','#a5a5a5','#7f7f7f','#595959','#404040','#262626','#1c1c1c','#000000'],
    ['#fff2cc','#ffe699','#ffd966','#ffc000','#bf9000','#806000','#604800','#403000','#302400','#201800'],
    ['#e2f0d9','#c6e0b4','#a9d18e','#70ad47','#548235','#375623','#27401a','#1b2b11','#111b0b','#080d05'],
    ['#d9e2f3','#b4c7e7','#8faadc','#4472c4','#2f5597','#1f3864','#172849','#101b31','#0a1220','#050910'],
    ['#e4dfec','#d5c6e0','#c5b0d5','#a78ac2','#8064a2','#5f497a','#49365d','#352844','#241b2e','#120e17']
  ];
  const STANDARD = [
    '#ff0000','#ff6600','#ffff00','#00ff00','#00ffff',
    '#0080ff','#0000ff','#8000ff','#ff00ff','#ffffff',
    '#800000','#804000','#808000','#008000','#008080',
    '#000080','#800080','#404040','#808080','#c0c0c0'
  ];
  const RECENT = [];
  let popup = null, dialog = null, callback = null, anchor = null;
  let draft = '#ffffff', original = '#ffffff', dialogDraft = '#ffffff';

  function hex(v) {
    const api = global.SafarEdgeColorSystem;
    if (api && typeof api.toHex === 'function') {
      try { const converted = api.toHex(v); if (/^#[0-9a-f]{6}$/i.test(converted)) return converted.toLowerCase(); } catch (_) {}
    }
    return /^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v).toLowerCase() : '#ffffff';
  }
  function closePopup() { if (popup) popup.remove(); popup = null; anchor = null; }
  function closeDialog() { if (dialog) dialog.remove(); dialog = null; }
  function finish(value) {
    const fn = callback;
    closeDialog(); closePopup(); callback = null;
    if (typeof fn === 'function') fn(value);
  }
  function swatch(container, value, title, action) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'secp-swatch';
    b.style.backgroundColor = value; b.title = title;
    b.setAttribute('aria-label', title);
    b.addEventListener('click', action);
    container.appendChild(b);
    return b;
  }
  function addRecent(value) {
    const v = hex(value);
    const i = RECENT.indexOf(v); if (i >= 0) RECENT.splice(i, 1);
    RECENT.unshift(v); if (RECENT.length > 10) RECENT.pop();
  }
  function select(value) {
    draft = hex(value);
    if (dialog) {
      dialogDraft = draft;
      updateDialogPreview();
    } else finish(draft);
  }
  function buildPopup() {
    popup = document.createElement('div');
    popup.className = 'secp-popup';
    popup.setAttribute('role', 'dialog');
    popup.setAttribute('aria-label', 'SAFAR EDGE colour palette');

    const section = (label, cls) => {
      const wrap = document.createElement('div');
      const heading = document.createElement('div'); heading.className = 'secp-section-title'; heading.textContent = label;
      const grid = document.createElement('div'); grid.className = cls;
      wrap.append(heading, grid); popup.appendChild(wrap); return grid;
    };

    const theme = section('Theme Colours', 'secp-theme-grid');
    THEME_COLUMNS.forEach((column, col) => {
      const strip = document.createElement('div'); strip.className = 'secp-theme-column';
      column.forEach((v, row) => swatch(strip, v, `Theme colour ${col + 1}, shade ${row + 1}`, () => select(v)));
      theme.appendChild(strip);
    });

    const standard = section('Standard Colours', 'secp-standard-grid');
    STANDARD.forEach((v, i) => swatch(standard, v, `Standard colour ${i + 1}`, () => select(v)));

    const noFill = document.createElement('button');
    noFill.type = 'button'; noFill.className = 'secp-no-fill';
    noFill.textContent = 'No Fill';
    noFill.disabled = true;
    noFill.title = 'No Fill applies to filled areas, not layer line colours.';
    popup.appendChild(noFill);

    const recentWrap = document.createElement('div');
    if (RECENT.length) {
      const title = document.createElement('div'); title.className = 'secp-section-title'; title.textContent = 'Recent Colours';
      const grid = document.createElement('div'); grid.className = 'secp-standard-grid secp-recent-grid';
      RECENT.forEach((v, i) => swatch(grid, v, `Recent colour ${i + 1}: ${v}`, () => select(v)));
      recentWrap.append(title, grid); popup.appendChild(recentWrap);
    }

    const more = document.createElement('button');
    more.type = 'button'; more.className = 'secp-more';
    more.innerHTML = '<span class="secp-wheel-icon" aria-hidden="true"></span><span>More Colours…</span>';
    more.addEventListener('click', openAdvanced);
    popup.appendChild(more);
    document.body.appendChild(popup);
  }
  function open(anchorEl, current, onSelect) {
    if (!anchorEl || typeof onSelect !== 'function') return;
    closeDialog(); closePopup();
    anchor = anchorEl; callback = onSelect;
    original = hex(current); draft = original;
    buildPopup();
    const r = anchorEl.getBoundingClientRect();
    const w = popup.offsetWidth, h = popup.offsetHeight;
    const left = Math.max(6, Math.min(window.innerWidth - w - 6, r.left));
    const top = r.bottom + h + 8 <= window.innerHeight ? r.bottom + 4 : Math.max(6, r.top - h - 4);
    popup.style.left = `${left}px`; popup.style.top = `${top}px`;
    const outside = e => { if (popup && !popup.contains(e.target) && e.target !== anchor) { closePopup(); callback = null; document.removeEventListener('pointerdown', outside, true); } };
    const escape = e => { if (e.key === 'Escape') { closeDialog(); closePopup(); callback = null; document.removeEventListener('keydown', escape, true); } };
    setTimeout(() => { document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', escape, true); }, 0);
  }
  function updateDialogPreview() {
    if (!dialog) return;
    const chip = dialog.querySelector('.secp-new-chip');
    const value = dialog.querySelector('.secp-hex-value');
    if (chip) chip.style.background = dialogDraft;
    if (value) value.value = dialogDraft.toUpperCase();
  }
  function drawSpectrum(canvas) {
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const cx = w / 2, cy = h / 2, radius = Math.min(w * .43, h * .43);
    const rows = 9, cols = 11, size = 10.5, dx = size * 1.72, dy = size * 1.5;
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const x = cx + col * dx + (Math.abs(row) % 2 ? dx / 2 : 0);
        const y = cy + row * dy;
        const nx = (x - cx) / radius, ny = (y - cy) / radius;
        if (nx * nx + ny * ny > 1.04) continue;
        const hue = (Math.atan2(ny, nx) * 180 / Math.PI + 360) % 360;
        const sat = Math.min(100, Math.sqrt(nx * nx + ny * ny) * 105);
        const light = Math.max(28, Math.min(88, 91 - Math.sqrt(nx * nx + ny * ny) * 47));
        ctx.beginPath();
        for (let k = 0; k < 6; k++) {
          const a = Math.PI / 3 * k + Math.PI / 6;
          const px = x + Math.cos(a) * size, py = y + Math.sin(a) * size;
          if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = `hsl(${hue},${sat}%,${light}%)`;
        ctx.fill(); ctx.strokeStyle = '#00000022'; ctx.lineWidth = .6; ctx.stroke();
      }
    }
  }
  function drawCustomField(canvas, hue, saturation) {
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const hueGradient = ctx.createLinearGradient(0, 0, w, 0);
    for (let i = 0; i <= 6; i++) hueGradient.addColorStop(i / 6, `hsl(${i * 60},100%,50%)`);
    ctx.fillStyle = hueGradient;
    ctx.fillRect(0, 0, w, h);
    const white = ctx.createLinearGradient(0, 0, 0, h);
    white.addColorStop(0, '#ffffff');
    white.addColorStop(1, '#ffffff00');
    ctx.fillStyle = white;
    ctx.fillRect(0, 0, w, h);
    const black = ctx.createLinearGradient(0, 0, 0, h);
    black.addColorStop(0, '#00000000');
    black.addColorStop(1, '#000000');
    ctx.fillStyle = black;
    ctx.fillRect(0, 0, w, h);
    const markerX = Math.max(7, Math.min(w - 7, (Number(hue) || 0) / 360 * w));
    const markerY = Math.max(7, Math.min(h - 7, (1 - (Number(saturation) || 0) / 100) * h));
    ctx.beginPath(); ctx.arc(markerX, markerY, 6, 0, Math.PI * 2);
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.stroke();
    ctx.beginPath(); ctx.arc(markerX, markerY, 7.5, 0, Math.PI * 2);
    ctx.strokeStyle = '#20242a'; ctx.lineWidth = 1; ctx.stroke();
  }
  function openAdvanced() {
    closePopup();
    dialog = document.createElement('div');
    dialog.className = 'secp-dialog-backdrop';
    dialog.innerHTML = `
      <section class="secp-dialog" role="dialog" aria-modal="true" aria-label="Advanced colour selection">
        <header class="secp-dialog-title"><span>Colors</span><button type="button" class="secp-window-close" aria-label="Close">×</button></header>
        <nav class="secp-tabs"><button type="button" class="active" data-tab="standard">Standard</button><button type="button" data-tab="custom">Custom</button></nav>
        <div class="secp-tab-standard">
          <div class="secp-colors-label">Colors:</div>
          <canvas class="secp-spectrum" width="270" height="220" aria-label="Colour spectrum"></canvas>
          <div class="secp-gray-row"></div>
        </div>
        <div class="secp-tab-custom" hidden>
          <div class="secp-custom-workspace">
            <div class="secp-custom-field-wrap">
              <canvas class="secp-custom-field" width="230" height="170" aria-label="Custom hue and saturation field"></canvas>
              <input class="secp-custom-brightness" type="range" min="0" max="100" value="100" aria-label="Brightness">
            </div>
            <label class="secp-model-row">Color model
              <select class="secp-color-model"><option value="RGB">RGB</option><option value="HSL">HSL</option></select>
            </label>
            <div class="secp-custom-values">
              <label><span>Red:</span><input class="secp-r" type="number" min="0" max="255" step="1"></label>
              <label><span>Green:</span><input class="secp-g" type="number" min="0" max="255" step="1"></label>
              <label><span>Blue:</span><input class="secp-b" type="number" min="0" max="255" step="1"></label>
              <label><span>Hex:</span><input class="secp-hex-value" type="text" maxlength="7" spellcheck="false"></label>
            </div>
          </div>
        </div>
        <div class="secp-preview-row">
          <div class="secp-preview-spacer"></div>
          <div class="secp-preview-box"><span>New</span><i class="secp-new-chip"></i></div>
          <div class="secp-preview-box"><span>Current</span><i class="secp-current-chip"></i></div>
        </div>
        <footer class="secp-dialog-actions"><button type="button" class="secp-ok">OK</button><button type="button" class="secp-cancel">Cancel</button></footer>
      </section>`;
    document.body.appendChild(dialog);
    dialogDraft = draft;
    dialog.querySelector('.secp-current-chip').style.background = original;
    updateDialogPreview();

    // Preserve the original Standard tab's hexagonal spectrum and grayscale palette.
    drawSpectrum(dialog.querySelector('.secp-spectrum'));
    const canvas = dialog.querySelector('.secp-spectrum');
    canvas.addEventListener('click', e => {
      const r = canvas.getBoundingClientRect();
      const x = (e.clientX - r.left) * canvas.width / r.width;
      const y = (e.clientY - r.top) * canvas.height / r.height;
      const dx = x - canvas.width / 2, dy = y - canvas.height / 2;
      const hue = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
      const sat = Math.min(100, Math.sqrt(dx*dx + dy*dy) / 94 * 100);
      const light = Math.max(30, Math.min(88, 91 - Math.sqrt(dx*dx + dy*dy) / 94 * 47));
      dialogDraft = hslToHex(hue, sat, light); updateDialogPreview();
      syncCustomInputs();
    });
    const gray = dialog.querySelector('.secp-gray-row');
    ['#ffffff','#e6e6e6','#cccccc','#b3b3b3','#999999','#808080','#666666','#4d4d4d','#333333','#1a1a1a','#000000']
      .forEach(v => swatch(gray, v, `Grayscale ${v}`, () => { dialogDraft = v; updateDialogPreview(); syncCustomInputs(); }));

    const customField = dialog.querySelector('.secp-custom-field');
    const brightness = dialog.querySelector('.secp-custom-brightness');
    const model = dialog.querySelector('.secp-color-model');
    const red = dialog.querySelector('.secp-r');
    const green = dialog.querySelector('.secp-g');
    const blue = dialog.querySelector('.secp-b');
    const hexInput = dialog.querySelector('.secp-hex-value');
    let hsv = hexToHsv(dialogDraft);

    function rgbToHslLocal(value) {
      const c = hexToRgb(value), r=c.r/255, g=c.g/255, b=c.b/255;
      const max=Math.max(r,g,b), min=Math.min(r,g,b), d=max-min, l=(max+min)/2;
      let h=0,s=0;
      if(d){s=d/(1-Math.abs(2*l-1));if(max===r)h=60*(((g-b)/d)%6);else if(max===g)h=60*((b-r)/d+2);else h=60*((r-g)/d+4);}
      if(h<0)h+=360;
      return {h,s:s*100,l:l*100};
    }
    function updateInputs() {
      const c=hexToRgb(dialogDraft);
      const fields=dialog.querySelector('.secp-custom-values');
      if(model.value==='RGB'){
        const r=fields.querySelector('.secp-r'),g=fields.querySelector('.secp-g'),b=fields.querySelector('.secp-b');
        if(r)r.value=c.r;if(g)g.value=c.g;if(b)b.value=c.b;
      } else {
        const hsl=rgbToHslLocal(dialogDraft);
        const h=fields.querySelector('.secp-h'),s=fields.querySelector('.secp-s'),l=fields.querySelector('.secp-l');
        if(h)h.value=Math.round(hsl.h);if(s)s.value=Math.round(hsl.s);if(l)l.value=Math.round(hsl.l);
      }
      const hexField=fields.querySelector('.secp-hex-value');
      if(hexField)hexField.value=dialogDraft.toUpperCase();
      hsv=hexToHsv(dialogDraft);
      brightness.value=Math.round(hsv.v);
      drawCustomField(customField, hsv.h, hsv.s);
      updateDialogPreview();
    }
    function syncCustomInputs() {
      if(!dialog) return;
      updateInputs();
    }
    function applyRgbInputs() {
      const vals=[red,green,blue].map(el=>Math.max(0,Math.min(255,Math.round(Number(el.value)||0))));
      dialogDraft='#'+vals.map(v=>v.toString(16).padStart(2,'0')).join('');
      hsv=hexToHsv(dialogDraft); hexInput.value=dialogDraft.toUpperCase();
      brightness.value=Math.round(hsv.v); updateDialogPreview();
    }
    [red,green,blue].forEach(el=>el.addEventListener('change',applyRgbInputs));
    hexInput.addEventListener('change',()=>{
      const v=hexInput.value.trim();
      if(/^#[0-9a-f]{6}$/i.test(v)){dialogDraft=v.toLowerCase();updateInputs();}
      else hexInput.value=dialogDraft.toUpperCase();
    });
    model.addEventListener('change',()=>{
      const hsl=rgbToHslLocal(dialogDraft);
      if(model.value==='HSL'){
        dialog.querySelector('.secp-custom-values').innerHTML=`
          <label><span>Hue:</span><input class="secp-h" type="number" min="0" max="360" value="${Math.round(hsl.h)}"></label>
          <label><span>Saturation:</span><input class="secp-s" type="number" min="0" max="100" value="${Math.round(hsl.s)}"></label>
          <label><span>Lightness:</span><input class="secp-l" type="number" min="0" max="100" value="${Math.round(hsl.l)}"></label>
          <label><span>Hex:</span><input class="secp-hex-value" type="text" maxlength="7" value="${dialogDraft.toUpperCase()}"></label>`;
        const fields=dialog.querySelectorAll('.secp-h,.secp-s,.secp-l');
        fields.forEach(el=>el.addEventListener('change',()=>{
          const v=[...fields].map(x=>Number(x.value));
          dialogDraft=hslToHex(Math.max(0,Math.min(360,v[0])),Math.max(0,Math.min(100,v[1])),Math.max(0,Math.min(100,v[2])));
          dialog.querySelector('.secp-hex-value').value=dialogDraft.toUpperCase();hsv=hexToHsv(dialogDraft);brightness.value=Math.round(hsv.v);updateDialogPreview();
        }));
        dialog.querySelector('.secp-hex-value').addEventListener('change',e=>{
          if(/^#[0-9a-f]{6}$/i.test(e.target.value)){dialogDraft=e.target.value.toLowerCase();updateInputs();}
        });
      } else {
        dialog.querySelector('.secp-custom-values').innerHTML=`
          <label><span>Red:</span><input class="secp-r" type="number" min="0" max="255"></label>
          <label><span>Green:</span><input class="secp-g" type="number" min="0" max="255"></label>
          <label><span>Blue:</span><input class="secp-b" type="number" min="0" max="255"></label>
          <label><span>Hex:</span><input class="secp-hex-value" type="text" maxlength="7"></label>`;
        // Rebind RGB inputs after rebuilding the field group.
        const fields=dialog.querySelector('.secp-custom-values');
        ['r','g','b'].forEach((key,i)=>fields.querySelector(`.secp-${key}`).addEventListener('change',()=>{
          const v=['r','g','b'].map(k=>Math.max(0,Math.min(255,Number(fields.querySelector(`.secp-${k}`).value)||0)));
          dialogDraft='#'+v.map(n=>n.toString(16).padStart(2,'0')).join('');fields.querySelector('.secp-hex-value').value=dialogDraft.toUpperCase();hsv=hexToHsv(dialogDraft);brightness.value=Math.round(hsv.v);updateDialogPreview();
        }));
        fields.querySelector('.secp-hex-value').addEventListener('change',e=>{if(/^#[0-9a-f]{6}$/i.test(e.target.value)){dialogDraft=e.target.value.toLowerCase();updateInputs();}});
        updateInputs();
      }
    });

    drawCustomField(customField, hsv.h, hsv.s);
    customField.addEventListener('click',e=>{
      const r=customField.getBoundingClientRect();
      const x=Math.max(0,Math.min(1,(e.clientX-r.left)/r.width));
      const y=Math.max(0,Math.min(1,(e.clientY-r.top)/r.height));
      hsv.h=x*360; hsv.s=(1-y)*100;
      dialogDraft=hsvToHex(hsv.h,hsv.s,hsv.v);updateInputs();
    });
    brightness.addEventListener('input',()=>{
      hsv.v=Number(brightness.value);
      dialogDraft=hsvToHex(hsv.h,hsv.s,hsv.v);updateInputs();
    });
    updateInputs();

    dialog.querySelectorAll('.secp-tabs button').forEach(tab=>tab.addEventListener('click',()=>{
      dialog.querySelectorAll('.secp-tabs button').forEach(b=>b.classList.toggle('active',b===tab));
      dialog.querySelector('.secp-tab-standard').hidden=tab.dataset.tab!=='standard';
      dialog.querySelector('.secp-tab-custom').hidden=tab.dataset.tab!=='custom';
      dialog.querySelector('.secp-dialog').classList.toggle('secp-custom-mode',tab.dataset.tab==='custom');
    }));
    dialog.querySelector('.secp-window-close').addEventListener('click',()=>closeDialog());
    dialog.querySelector('.secp-cancel').addEventListener('click',()=>closeDialog());
    dialog.querySelector('.secp-ok').addEventListener('click',()=>{addRecent(dialogDraft);finish(dialogDraft);});
  }
  function hexToHsv(value) {
    const c=hexToRgb(value),r=c.r/255,g=c.g/255,b=c.b/255;
    const max=Math.max(r,g,b),min=Math.min(r,g,b),d=max-min;
    let h=0;
    if(d){if(max===r)h=60*(((g-b)/d)%6);else if(max===g)h=60*((b-r)/d+2);else h=60*((r-g)/d+4);}
    if(h<0)h+=360;
    return {h,s:max===0?0:d/max*100,v:max*100};
  }
  function hslToHex(h,s,l) {
    s/=100; l/=100;
    const c=(1-Math.abs(2*l-1))*s, x=c*(1-Math.abs((h/60)%2-1)), m=l-c/2;
    let r=0,g=0,b=0;
    if(h<60){r=c;g=x;}else if(h<120){r=x;g=c;}else if(h<180){g=c;b=x;}else if(h<240){g=x;b=c;}else if(h<300){r=x;b=c;}else{r=c;b=x;}
    return '#'+[r,g,b].map(v=>Math.round((v+m)*255).toString(16).padStart(2,'0')).join('');
  }
  function hexToRgb(v) { const n=parseInt(hex(v).slice(1),16); return {r:(n>>16)&255,g:(n>>8)&255,b:n&255}; }

  global.SafarEdgeLayerColourPalette = Object.freeze({ open, close: closePopup, version: '20261226-layer-palette-4-custom-polish' });
})(window);
