/**
 * SAFAR EDGE — ARC
 * Methods: 3P (default), Center-Start-End (C), Start-End-Radius (R).
 * Uses the analytic arcData schema shared with trimmed circle segments.
 */
(function (global) {
  'use strict';
  const CAD = global.CAD, THREE = global.THREE;
  if (!CAD || !THREE) throw new Error('ARC: CAD Registry or Three.js unavailable.');

    // Choose a high-contrast drafting colour from the surface currently under
    // the cursor (selection highlight/material colour), falling back to selected
    // solids and then a bright default when no surface is available.
    function getContrastDrawingColor(context) {
        // Guarantee strong contrast against the surface under the cursor.
        // Black/white selection is based on relative luminance; unlike the
        // previous multi-colour ranking this guarantees a contrast ratio
        // of at least about 4.58:1 for any opaque surface colour.
        const linear = c => {
            c /= 255;
            return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
        };
        const luminance = hex =>
            0.2126 * linear((hex >> 16) & 255) +
            0.7152 * linear((hex >> 8) & 255) +
            0.0722 * linear(hex & 255);
        const surfaceColors = [];
        const addObjectColor = object => {
            if (!object) return;
            const mats = Array.isArray(object.material) ? object.material : [object.material];
            for (const material of mats) {
                if (material && material.color && material.color.isColor) {
                    surfaceColors.push(material.color.getHex());
                    break;
                }
            }
            if (!mats.some(m => m && m.color && m.color.isColor) &&
                Number.isFinite(object.userData && object.userData.originalColor)) {
                surfaceColors.push(Number(object.userData.originalColor));
            }
        };
        try {
            const hits = context && typeof context.getObjectsAtPointer === 'function'
                ? context.getObjectsAtPointer() : [];
            const target = (hits || []).find(o => o && (o.isMesh || o.isLine || o.isLineSegments));
            if (target) addObjectColor(target);
        } catch (_) {}
        if (!surfaceColors.length) {
            try {
                const selected = context && typeof context.getSelectedObjects === 'function'
                    ? context.getSelectedObjects() : [];
                (selected || []).forEach(addObjectColor);
            } catch (_) {}
        }
        if (!surfaceColors.length) return 0x00ffff;

        // Choose the darker/lighter extreme with the best worst-case contrast
        // against all sampled surface materials (e.g. multi-material faces).
        const black = 0x080808;
        const white = 0xffffff;
        const contrast = (a, b) => {
            const la = luminance(a), lb = luminance(b);
            return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
        };
        const blackScore = Math.min(...surfaceColors.map(c => contrast(black, c)));
        const whiteScore = Math.min(...surfaceColors.map(c => contrast(white, c)));
        return blackScore >= whiteScore ? black : white;
    }

    function preserveContrastOnCommittedEntity(entity, hex) {
        if (!entity) return entity;
        hex = Number.isFinite(Number(hex)) ? Number(hex) : 0x00ffff;
        const css = '#' + Number(hex).toString(16).padStart(6, '0');
        entity.userData = entity.userData || {};
        entity.userData.originalColor = hex;
        entity.userData.colorMode = 'Explicit';
        entity.userData.propertyOverrides = {
            ...(entity.userData.propertyOverrides || {}),
            color: css
        };
        const materials = Array.isArray(entity.material) ? entity.material : [entity.material];
        materials.forEach(material => {
            if (material && material.color && material.color.set) {
                material.color.set(hex);
                material.transparent = false;
                material.opacity = 1;
                material.toneMapped = false;
                material.depthWrite = false;
                material.depthTest = false;
                material.needsUpdate = true;
            }
        });
        return entity;
    }




  const TAU = Math.PI * 2, EPS = 1e-8, SEGMENTS = 96;
  let arcMode = '3P';
  let activeAxes = null;
  let activeRadius = null;

  function axesForFrame() {
    const f = global.SafarEdge3D?.getDrawingFrame?.() || {};
    const u = (f.u?.clone?.() || new THREE.Vector3(1,0,0)).normalize();
    const v = (f.v?.clone?.() || new THREE.Vector3(0,1,0));
    v.addScaledVector(u, -v.dot(u)).normalize();
    return { u, v, name: f.name || global.SafarEdge3D?.getWorkPlane?.() || 'XY' };
  }
  const rec = p => ({x:p.x,y:p.y,z:p.z});
  const norm = a => ((a % TAU) + TAU) % TAU;
  function local(p,o,a) { const d=p.clone().sub(o); return {x:d.dot(a.u),y:d.dot(a.v)}; }
  function world(x,y,o,a) { return o.clone().addScaledVector(a.u,x).addScaledVector(a.v,y); }
  function makePoints(d,a) {
    const n=Math.max(2,Math.ceil(d.sweep/(TAU/SEGMENTS))), out=[];
    for(let i=0;i<=n;i++){const t=d.startAngle+d.direction*d.sweep*i/n;
      out.push(d.center.clone().addScaledVector(a.u,Math.cos(t)*d.radius).addScaledVector(a.v,Math.sin(t)*d.radius));}
    return out;
  }
  function threePoint(p1,pm,p2,a) {
    const b=local(pm,p1,a), c=local(p2,p1,a), d=2*(b.x*c.y-c.x*b.y);
    if(Math.abs(d)<EPS)return null;
    const b2=b.x*b.x+b.y*b.y, c2=c.x*c.x+c.y*c.y;
    const ux=(b2*c.y-c2*b.y)/d;
    const uy=(c2*b.x-b2*c.x)/d;
    const center=world(ux,uy,p1,a), radius=Math.hypot(ux,uy);
    if(!(radius>EPS))return null;
    const s=Math.atan2(-uy,-ux), m=Math.atan2(b.y-uy,b.x-ux), e=Math.atan2(c.y-uy,c.x-ux);
    const ccw=norm(e-s), middle=norm(m-s), direction=middle<=ccw+1e-7?1:-1;
    const sweep=direction===1?ccw:norm(s-e);
    return sweep>EPS&&sweep<TAU-EPS?{center,radius,startAngle:s,sweep,direction}:null;
  }
  function centerStartEnd(center,start,end,a) {
    // AutoCAD-style Center-Start-End: the centre-to-start distance fixes
    // the radius; the end click supplies only the ending direction/angle.
    // Project the end direction onto the start radius instead of requiring
    // the user to click at exactly the same radial distance.
    const s=local(start,center,a), e=local(end,center,a), rs=Math.hypot(s.x,s.y), re=Math.hypot(e.x,e.y);
    if(!(rs>EPS)||!(re>EPS))return null;
    const sa=Math.atan2(s.y,s.x), ea=Math.atan2(e.y,e.x), sweep=norm(ea-sa);
    return sweep>EPS?{center:center.clone(),radius:rs,startAngle:sa,sweep,direction:1}:null;
  }
  function startEndRadius(start,end,radius,a) {
    // AutoCAD-style Start-End-Radius. A positive radius creates the minor
    // counter-clockwise arc. The center is calculated from the chord and radius.
    const p=local(end,start,a), chord=Math.hypot(p.x,p.y), r=Math.abs(radius);
    if(!(chord>EPS)||!(r>EPS)||r<chord/2-EPS)return null;
    const mx=p.x/2, my=p.y/2;
    const h=Math.sqrt(Math.max(0,r*r-chord*chord/4));
    const nx=-p.y/chord, ny=p.x/chord;
    const candidates=[
      {x:mx+nx*h,y:my+ny*h},
      {x:mx-nx*h,y:my-ny*h}
    ];
    const scored=candidates.map(c=>{
      const sa=Math.atan2(-c.y,-c.x);
      const ea=Math.atan2(p.y-c.y,p.x-c.x);
      const sweep=norm(ea-sa);
      return {center:world(c.x,c.y,start,a),radius:r,startAngle:sa,sweep,direction:1};
    });
    // One candidate gives the minor CCW sweep and the other the major sweep.
    // Negative radius is accepted as an explicit request for the major arc.
    scored.sort((x,y)=>x.sweep-y.sweep);
    return radius<0?scored[1]:scored[0];
  }
  function requestRadiusValue(ctx, retry = null) {
    ctx.setPendingCommand({
      name: 'ARC radius',
      onText(raw) {
        const value = Number(String(raw || '').trim());
        if (!Number.isFinite(value) || value === 0) {
          ctx.writeHistory('ARC — Enter a non-zero radius. Use a negative value for the major arc.');
          ctx.setPrompt('ARC — Specify radius of arc:');
          return true;
        }
        activeRadius = value;
        ctx.setPendingCommand(null);
        if (retry) {
          const d = startEndRadius(retry.start, retry.end, activeRadius, retry.axes);
          if (!d) {
            const chord = local(retry.start, retry.end, retry.axes);
            const minRadius = Math.hypot(chord.x, chord.y) / 2;
            ctx.writeHistory(`ARC — Radius is still too small. Minimum radius is ${minRadius.toFixed(4)}. Enter radius again:`);
            requestRadiusValue(ctx, retry);
            return true;
          }
          // Reset before commit: CUTOUT may install its next prompt inside addEntity().
          reset(ctx);
          commit(d, retry.axes, ctx);
          return true;
        }
        ctx.updateState({ isDrawing: false, toolStep: 0, basePoint: null, currentPoints: [] });
        ctx.setPrompt('ARC — Specify start point of arc:');
        return true;
      },
      onEnter() { ctx.setPendingCommand(null); reset(ctx); }
    });
    ctx.setPrompt('ARC — Specify radius of arc:');
  }

  function validateAndCommitRadius(ctx, start, end, axes) {
    const d = startEndRadius(start, end, activeRadius, axes);
    if (!d) {
      const chord = local(start, end, axes), minRadius = Math.hypot(chord.x, chord.y) / 2;
      ctx.writeHistory(`ARC — Radius is too small. Minimum radius for these endpoints is ${minRadius.toFixed(4)}. Enter a new radius:`);
      requestRadiusValue(ctx, { start, end, axes });
      ctx.updateState({ isDrawing: false, toolStep: 0, basePoint: null, currentPoints: [] });
      return;
    }
    // Reset before commit so CUTOUT's pending slot-width prompt is preserved.
    reset(ctx);
    commit(d, axes, ctx);
  }
  function commit(d, a, ctx) {
      const pts = makePoints(d, a);
      const geometry = new THREE.BufferGeometry().setFromPoints(pts);

      geometry.computeBoundingBox?.();
      geometry.computeBoundingSphere?.();

      const entity = new THREE.Line(
          geometry,
          new THREE.LineBasicMaterial({
              color: getContrastDrawingColor(ctx),
              linewidth: 2,
              depthTest: false,
              depthWrite: false,
              toneMapped: false
          })
      );

      entity.renderOrder = 10000;

      const currentLayer =
          global.CAD &&
          global.CAD.Dimension &&
          typeof global.CAD.Dimension.getCurrentLayer === 'function'
              ? global.CAD.Dimension.getCurrentLayer()
              : '0';

      entity.userData = {
          type: 'polyline',
          entityKind: 'polyline',
          curveType: 'arc',
          layer: currentLayer,
          colorMode: 'ByLayer',
          closed: false,
          isClosed: false,
          workPlane: a.name,
          points: pts.map(rec),
          arcData: {
              center: rec(d.center),
              radius: d.radius,
              startAngle: d.startAngle,
              sweep: d.sweep,
              direction: d.direction,
              axesU: rec(a.u),
              axesV: rec(a.v),
              workPlane: a.name,
              sourceType: 'arc'
          }
      };

      ctx.addEntity(entity);

      if (
          global.CAD &&
          global.CAD.Dimension &&
          typeof global.CAD.Dimension.applyLayerState === 'function'
      ) {
          global.CAD.Dimension.applyLayerState(entity);
      }

      return entity;
  }
  function clear(ctx) { ctx.clearPreview(); }
  function installInitialOptions(ctx) {
    ctx.setPendingCommand({
      name: 'ARC options',
      onText(up) {
        if (up === '3P' || up === '3POINT' || up === '3') {
          arcMode = '3P'; activeAxes = axesForFrame();
          ctx.setPendingCommand(null);
          ctx.setPrompt('ARC — Specify start point of arc:');
          return true;
        }
        if (up === 'C' || up === 'CENTER') {
          arcMode = 'CENTER'; activeAxes = axesForFrame();
          ctx.setPendingCommand(null);
          ctx.setPrompt('ARC — Specify center point of arc:');
          return true;
        }
        if (up === 'R' || up === 'RADIUS') {
          arcMode = 'RADIUS'; activeAxes = axesForFrame();
          ctx.setPendingCommand(null);
          requestRadiusValue(ctx);
          return true;
        }
        return false;
      },
      onEnter() { ctx.setPendingCommand(null); ctx.finishCurrentTool(); }
    });
  }
  function reset(ctx) {
    clear(ctx); arcMode = '3P'; activeAxes = null; activeRadius = null;
    ctx.updateState({isDrawing:false,toolStep:0,basePoint:null,currentPoints:[]});
    ctx.setPrompt('ARC — Specify start point or [3P/Center/Radius]:');
    installInitialOptions(ctx);
  }
  function preview(ctx,d,a) {
    clear(ctx); if(!d)return;
    ctx.setPreview(new THREE.Line(new THREE.BufferGeometry().setFromPoints(makePoints(d,a)),
      new THREE.LineBasicMaterial({
        color: getContrastDrawingColor(ctx),
        linewidth: 2.5,
        depthTest: false,
        depthWrite: false,
        toneMapped: false
    })));
  }
  function prompt(mode,step,ctx) {
    const p = mode === 'CENTER'
      ? ['Specify center point of arc:', 'Specify start point of arc:', 'Specify end point of arc:']
      : mode === 'RADIUS'
        ? ['Specify start point of arc:', 'Specify end point of arc:']
        : ['Specify start point of arc or [Center/Radius]:', 'Specify second point of arc:', 'Specify end point of arc:'];
    ctx.setPrompt('ARC — ' + p[Math.min(step, p.length-1)]);
  }
  function onStart(ctx){
    // Capture the active drafting frame immediately when ARC starts. CUTOUT
    // installs its selected-face frame before invoking the native ARC tool.
    // Deferring this until the first click can allow the standard ISO axes
    // to be picked up instead of the temporary CUTOUT face axes.
    reset(ctx);
    activeAxes = axesForFrame();
  }
  function onClick(point,ctx) {
    if (!ctx.getState().isDrawing) ctx.setPendingCommand(null);
    clear(ctx);
    const s=ctx.getState(), mode=arcMode, a=activeAxes||axesForFrame(), pts=(s.currentPoints||[]).map(p=>p.clone());
    pts.push(point.clone());
    if(mode==='RADIUS' && pts.length===2) {
      validateAndCommitRadius(ctx, pts[0], pts[1], a);
      return;
    }
    if(pts.length<3) {
      ctx.updateState({isDrawing:true,toolStep:pts.length,currentPoints:pts,basePoint:point});
      prompt(mode,pts.length,ctx);
      return;
    }
    const d=mode==='CENTER'?centerStartEnd(pts[0],pts[1],pts[2],a):threePoint(pts[0],pts[1],pts[2],a);
    if(!d){
      ctx.writeHistory(mode==='CENTER'?'ARC — Cannot create arc. Check the centre and start/end points.':'ARC — The three points are collinear or too close.');
      reset(ctx); return;
    }
    // CUTOUT's addEntity interception can replace the pending command with
    // CUTOUT_SLOT_WIDTH. Reset ARC first so it cannot overwrite that prompt.
    reset(ctx);
    commit(d,a,ctx);
  }
  function onPreview(point,ctx) {
    const s=ctx.getState(); if(!s.isDrawing)return;
    const mode=arcMode, pts=s.currentPoints||[], a=activeAxes||axesForFrame();
    if(mode==='3P'&&pts.length===1){
      clear(ctx);
      ctx.setPreview(new THREE.Line(new THREE.BufferGeometry().setFromPoints([pts[0],point]),new THREE.LineBasicMaterial({color:getContrastDrawingColor(ctx),linewidth:1.5,depthTest:false,depthWrite:false,toneMapped:false})));
      return;
    }
    if(mode==='3P'&&pts.length===2){preview(ctx,threePoint(pts[0],pts[1],point,a),a);return;}
    if(mode==='CENTER'&&pts.length===2){preview(ctx,centerStartEnd(pts[0],pts[1],point,a),a);}
  }
  function onOption(input,ctx) {
    const s=ctx.getState(), v=String(input||'').trim().toUpperCase();
    if(!s.isDrawing && (s.toolStep||0)===0 && (v==='3P'||v==='3POINT'||v==='3')) {
      arcMode='3P'; activeAxes=axesForFrame();
      ctx.updateState({currentPoints:[]});
      ctx.setPrompt('ARC — Specify start point of arc:');
      return true;
    }
    if(!s.isDrawing && (s.toolStep||0)===0 && (v==='C'||v==='CENTER')) {
      arcMode='CENTER'; activeAxes=axesForFrame();
      ctx.updateState({currentPoints:[]});
      ctx.setPrompt('ARC — Specify center point of arc:');
      return true;
    }
    if(!s.isDrawing && (s.toolStep||0)===0 && (v==='R'||v==='RADIUS')) {
      arcMode='RADIUS'; activeAxes=axesForFrame(); activeRadius=null;
      ctx.updateState({currentPoints:[]});
      requestRadiusValue(ctx);
      return true;
    }
    return false;
  }
  function onEnter(ctx){
    if(ctx.getState().isDrawing)ctx.writeHistory('ARC — Incomplete arc cancelled.');
    clear(ctx); arcMode='3P'; activeAxes=null; activeRadius=null;
    ctx.updateState({isDrawing:false,toolStep:0,basePoint:null,currentPoints:[]});
    ctx.setPendingCommand(null);
    ctx.finishCurrentTool();
  }
  function onFinish(ctx){
    if(ctx.getState().isDrawing)clear(ctx);
    ctx.setPendingCommand(null);
  }
  CAD.registerTool('arc',{onStart,onClick,onPreview,onOption,onEnter,onFinish});
  CAD.registerCommand({name:'ARC',aliases:['A'],desc:'Draw an arc (3-point, center-start-end, or radius-start-end)',category:'draw',
    execute(ctx){ctx.setTool('arc');ctx.setPrompt('ARC — Specify start point or [3P/Center/Radius]:');}});
})(window);
