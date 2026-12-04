/* SAFAR EDGE CAD Colour System
 * Central colour authority for AutoCAD-style ACI indexed colours and 24-bit True Color.
 * ACI 1-255 are resolved here so DXF import, layers and object properties share one palette.
 */
(function (global) {
  'use strict';
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  function hslToHex(h, s, l) {
    h = ((h % 360) + 360) % 360; s = clamp(s,0,100)/100; l = clamp(l,0,100)/100;
    const c = (1 - Math.abs(2*l - 1))*s, x = c*(1-Math.abs((h/60)%2-1)), m=l-c/2;
    let r=0,g=0,b=0;
    if(h<60){r=c;g=x;} else if(h<120){r=x;g=c;} else if(h<180){g=c;b=x;}
    else if(h<240){g=x;b=c;} else if(h<300){r=x;b=c;} else {r=c;b=x;}
    const n=v=>Math.round((v+m)*255).toString(16).padStart(2,'0');
    return '#'+n(r)+n(g)+n(b);
  }
  const palette = new Array(256);
  const base = {1:'#ff0000',2:'#ffff00',3:'#00ff00',4:'#00ffff',5:'#0000ff',6:'#ff00ff',7:'#ffffff',8:'#808080',9:'#c0c0c0'};
  Object.keys(base).forEach(k=>palette[Number(k)] = base[k]);
  // AutoCAD indexed palette structure: 24 hue families, each with ten intensity/tint steps.
  const levels = [50,65,80,90,35,25,15,10,5,42];
  for(let i=10;i<=249;i++){
    const n=i-10, hue=Math.floor(n/10)*15, step=n%10;
    palette[i]=hslToHex(hue,100,levels[step]);
  }
  [0,1,2,3,4,5].forEach((v,i)=>{ palette[250+i]=['#333333','#505050','#696969','#828282','#bebebe','#ffffff'][i]; });
  function normalizeHex(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return '#'+(value>>>0).toString(16).padStart(6,'0').slice(-6);
    if (typeof value !== 'string') return '#ffffff';
    const s=value.trim();
    if (/^#?[0-9a-f]{3}$/i.test(s)) { const x=s.replace('#',''); return '#'+x.split('').map(c=>c+c).join('').toLowerCase(); }
    if (/^#?[0-9a-f]{6}$/i.test(s)) return '#'+s.replace('#','').toLowerCase();
    if (/^0x[0-9a-f]{6}$/i.test(s)) return '#'+s.slice(2).toLowerCase();
    return '#ffffff';
  }
  function aciToHex(index, background) {
    const n=Number(index);
    if (!Number.isInteger(n) || n<1 || n>255) return null;
    if(n===7) return background==='light' ? '#000000' : '#ffffff';
    return palette[n] || '#ffffff';
  }
  function toHex(value, options) {
    options=options||{};
    if (value && typeof value==='object') {
      if (Number.isInteger(value.aci)) return aciToHex(value.aci, options.background);
      if (value.trueColor!=null) return normalizeHex(value.trueColor);
      if (value.hex) return normalizeHex(value.hex);
    }
    if (typeof value==='number' && Number.isInteger(value) && value>=1 && value<=255) return aciToHex(value, options.background);
    return normalizeHex(value);
  }
  function getPalette() { return palette.slice(); }
  function describe(index) { return { index, hex: aciToHex(index), name: index===1?'Red':index===2?'Yellow':index===3?'Green':index===4?'Cyan':index===5?'Blue':index===6?'Magenta':index===7?'White/Black':index===8?'Dark gray':index===9?'Light gray':'ACI '+index }; }
  global.SafarEdgeColorSystem = Object.freeze({ version:'20261204-aci-palette-2', palette:Object.freeze(palette.slice()), getPalette, aciToHex, toHex, normalizeHex, describe });
})(window);
