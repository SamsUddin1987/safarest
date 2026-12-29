/**
 * Shared helpers for dimension commands.
 * ENTER or SPACE once = quick object/segment pick workflow.
 * Additional ENTER/SPACE presses are harmless and keep quick-pick active.
 * Normal point-by-point dimensioning remains available by direct canvas clicks.
 */
(function(global){
    'use strict';
    const CAD=global.CAD, THREE=global.THREE;
    if(!CAD||!THREE||!CAD.Dimension) throw new Error('Dimension command helpers loaded before dimension engine.');

    function point(v){return v&&v.isVector3?v.clone():new THREE.Vector3(v.x,v.y,v.z||0);}
    function setPickCursor(enabled){
        const cursor=global.SafarEdgeCadCursor;
        if(cursor&&typeof cursor.setMode==='function') cursor.setMode(enabled?'pickbox':undefined);
    }
    function entityType(o){return String(o&&o.userData&&o.userData.type||'').toLowerCase();}
    function circleInfo(object){
        if(!object||!object.userData)return null;
        const d=object.userData;
        if((d.type==='circle'||d.type==='arc')&&d.center&&Number.isFinite(Number(d.radius)))
            return {center:point(d.center),radius:Number(d.radius),object,arcData:d.arcData||null};
        if(d.arcData&&d.arcData.center&&Number.isFinite(Number(d.arcData.radius)))
            return {center:point(d.arcData.center),radius:Number(d.arcData.radius),object,arcData:d.arcData};
        return null;
    }
    function pointerCandidates(ctx){
        const hits=ctx.getObjectsAtPointer?ctx.getObjectsAtPointer():[];
        const hitObjects=hits.map(h=>h&&h.object&&h.object.userData?h.object:h).filter(Boolean);
        const all=ctx.getObjects?ctx.getObjects():[];
        // Keep hit order first, then include all entities as a reliable fallback.
        return [...new Set([...hitObjects,...all])];
    }
    function getActiveDimensionAxes(){
        try {
            const frame=global.SafarEdge3D&&typeof global.SafarEdge3D.getDrawingFrame==='function'
                ? global.SafarEdge3D.getDrawingFrame() : null;
            if(frame&&frame.origin&&frame.u&&frame.v) return {
                name:frame.name||'XY', origin:point(frame.origin),
                u:point(frame.u).normalize(), v:point(frame.v).normalize()
            };
        } catch (_) {}
        return {name:'XY',origin:new THREE.Vector3(),u:new THREE.Vector3(1,0,0),v:new THREE.Vector3(0,1,0)};
    }
    function toActiveDimensionPlane(p,axes){
        const d=point(p).sub(axes.origin);
        return new THREE.Vector3(d.dot(axes.u),d.dot(axes.v),0);
    }
    function distancePointSegmentXY(p,a,b){
        const dx=b.x-a.x,dy=b.y-a.y,len2=dx*dx+dy*dy;
        if(len2<1e-16)return Math.hypot(p.x-a.x,p.y-a.y);
        const t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/len2));
        return Math.hypot(p.x-(a.x+t*dx),p.y-(a.y+t*dy));
    }
    function getPickedSegment(p,ctx,options={}){
        const tolerance=ctx.getPickTolerance?ctx.getPickTolerance(20):1;
        const allowCurves=options.allowCurves!==false;
        const candidates=pointerCandidates(ctx);
        const axes=getActiveDimensionAxes();
        const pickPoint=toActiveDimensionPlane(p,axes);
        let best=null,bestDistance=Infinity,bestHitOrder=Infinity;
        candidates.forEach((object,hitOrder)=>{
            if(!object||!object.geometry||!object.userData||object.userData.layerLocked)return;
            const type=entityType(object);
            if(!['line','polyline','rect','rectangle'].includes(type))return;
            if(!allowCurves&&(object.userData.curveType==='arc'||object.userData.arcData))return;
            const attr=object.geometry.getAttribute&&object.geometry.getAttribute('position');
            if(!attr||attr.count<2)return;
            object.updateMatrixWorld&&object.updateMatrixWorld(true);
            const pts=[];
            for(let i=0;i<attr.count;i++)pts.push(new THREE.Vector3().fromBufferAttribute(attr,i).applyMatrix4(object.matrixWorld));
            const planePts=pts.map(value=>toActiveDimensionPlane(value,axes));
            for(let i=0;i<pts.length-1;i++){
                const a=pts[i],b=pts[i+1];
                const d=distancePointSegmentXY(pickPoint,planePts[i],planePts[i+1]);
                if(d<bestDistance-1e-10||(Math.abs(d-bestDistance)<=1e-10&&hitOrder<bestHitOrder)){
                    bestDistance=d;bestHitOrder=hitOrder;best={a:a.clone(),b:b.clone(),object,segmentIndex:i,distance:d};
                }
            }
            if((object.userData.closed||object.userData.isClosed)&&pts.length>2){
                const a=pts[pts.length-1],b=pts[0],d=distancePointSegmentXY(pickPoint,planePts[pts.length-1],planePts[0]);
                if(d<bestDistance){bestDistance=d;bestHitOrder=hitOrder;best={a:a.clone(),b:b.clone(),object,segmentIndex:pts.length-1,distance:d};}
            }
        });
        return best&&bestDistance<=tolerance?best:null;
    }
    function getPickedCircle(p,ctx){
        const tolerance=ctx.getPickTolerance?ctx.getPickTolerance(24):1;
        let best=null,bestError=Infinity;
        pointerCandidates(ctx).forEach(object=>{
            const info=circleInfo(object);if(!info||object.userData.layerLocked)return;
            const axes=getActiveDimensionAxes();
            const pick=toActiveDimensionPlane(p,axes), center=toActiveDimensionPlane(info.center,axes);
            const radial=Math.hypot(pick.x-center.x,pick.y-center.y);
            const error=Math.abs(radial-info.radius);
            if(error<bestError){bestError=error;best=info;}
        });
        // A preselected circle/arc remains a valid target even when the cursor
        // is intentionally placed away from its circumference.
        if(best&&bestError<=tolerance)return best;
        const selected=ctx.getSelectedObjects?ctx.getSelectedObjects():[];
        return selected.map(circleInfo).find(Boolean)||null;
    }
    function defaultDimensionLocation(a,b,ctx){
        const axes=getActiveDimensionAxes();
        const a2=toActiveDimensionPlane(a,axes),b2=toActiveDimensionPlane(b,axes);
        const delta=b2.clone().sub(a2),length=delta.length();
        if(length<1e-9)return a.clone();
        const u=delta.clone().normalize();
        let normal=new THREE.Vector3(-u.y,u.x,0);
        if(Math.abs(delta.x)>=Math.abs(delta.y)){if(normal.y<0)normal.negate();}
        else if(normal.x>0)normal.negate();
        const tolerance=ctx.getPickTolerance?ctx.getPickTolerance(32):1;
        const local=a2.clone().add(b2).multiplyScalar(0.5).addScaledVector(normal,Math.max(tolerance*3,length*0.08,1));
        return axes.origin.clone().addScaledVector(axes.u,local.x).addScaledVector(axes.v,local.y);
    }
    function registerLinearTool(toolName,commandName,alias,aligned){
        let pts=[],mode='normal',pickedSegment=null;
        function reset(){
            pts=[];
            mode='normal';
            pickedSegment=null;
            setPickCursor(false);

            if (global.CADSnapping &&
                typeof global.CADSnapping.setDimensionBasePoint === 'function') {
                global.CADSnapping.setDimensionBasePoint(null);
            }
        }
        function buildLinear(a,b,location,preview){
            return CAD.Dimension.createLinear(a,b,location,aligned,preview?{dimensionColor:'#00ffff',extensionColor:'#00ffff',textColor:'#00ffff'}:undefined);
        }
        function addLinear(ctx,a,b,location){
            const entity=buildLinear(a,b,location,false);
            if(entity){ctx.addEntity(entity);CAD.Dimension.setLastLinear({p1:a.toArray(),p2:b.toArray(),location:location.toArray(),aligned:!!aligned});}
            return entity;
        }
        CAD.registerTool(toolName,{
            onStart(ctx){reset();ctx.setPrompt(`${commandName} — Click to use point-by-point dimensioning, or press ENTER/SPACE once for quick segment pick.`);},
            onClick(p,ctx){
                ctx.clearPreview();
                if(mode==='quickPick'){
                    pickedSegment=getPickedSegment(p,ctx);
                    if(!pickedSegment){ctx.setPrompt(`${commandName} — No line segment found at the pickbox. Click directly on a LINE/POLYLINE/RECTANGLE edge.`);return;}
                    mode='quickPlace';
                    ctx.setPrompt(`${commandName} — Move the cursor to position the dimension, then click to place it.`);
                    return;
                }
                if(mode==='quickPlace'){
                    const entity=addLinear(ctx,pickedSegment.a,pickedSegment.b,point(p));
                    // Quick dimension is a persistent repeat-pick mode. Keep the
                    // square pickbox active so the user can dimension more edges.
                    pickedSegment=null;
                    mode='quickPick';
                    ctx.clearPreview();
                    ctx.setPrompt(entity?`${commandName} — Dimension placed: ${entity.userData.dimensionText}. Select another segment or press ESC to exit.`:`${commandName} — Could not create dimension. Select another segment or press ESC to exit.`);
                    return;
                }
                pts.push(point(p));

                if (pts.length === 1 &&
                    global.CADSnapping &&
                    typeof global.CADSnapping.setDimensionBasePoint === 'function') {
                    global.CADSnapping.setDimensionBasePoint(pts[0]);
                }

                if (pts.length === 1) {
                    ctx.setPrompt(`${commandName} — Specify second extension line origin:`);
                } else if (pts.length === 2) {
                    ctx.setPrompt(`${commandName} — Specify dimension line location:`);
                }
                else{
                    const entity=addLinear(ctx,pts[0],pts[1],pts[2]);
                    ctx.setPrompt(entity?`${commandName} — Dimension created: ${entity.userData.dimensionText}`:`${commandName} — Invalid points; dimension not created.`);
                    ctx.finishCurrentTool();
                }
            },
            onPreview(p,ctx){
                if(mode==='quickPlace'&&pickedSegment){const e=buildLinear(pickedSegment.a,pickedSegment.b,point(p),true);if(e)ctx.setPreview(e);}
                else if(mode!=='quickPick'&&pts.length===2){const e=buildLinear(pts[0],pts[1],point(p),true);if(e)ctx.setPreview(e);}
            },
            onEnter(ctx){if(mode==='quickPick'||mode==='quickPlace')return;mode='quickPick';pts=[];pickedSegment=null;setPickCursor(true);ctx.clearPreview();ctx.setPrompt(`${commandName} — QUICK PICK: click directly on the required LINE/POLYLINE/RECTANGLE segment. Extra ENTER/SPACE presses are ignored.`);},
            onDoubleEnter(ctx){if(mode==='quickPick'||mode==='quickPlace')return;mode='quickPick';pts=[];pickedSegment=null;setPickCursor(true);ctx.clearPreview();ctx.setPrompt(`${commandName} — QUICK PICK: click directly on the required LINE/POLYLINE/RECTANGLE segment.`);},
            onFinish(ctx){ctx.clearPreview();reset();}
        });
        CAD.registerCommand({name:commandName,aliases:alias?[alias]:[],desc:aligned?'Create aligned dimension':'Create horizontal or vertical linear dimension',category:'dimension',execute(ctx){ctx.setTool(toolName);}});
    }
    function registerRadialTool(toolName,commandName,alias,diameter){
        let info=null,mode='normal';
        function reset(){info=null;mode='normal';setPickCursor(false);}
        function locationFromPointer(p,ctx){
            const direction=point(p).sub(info.center);if(direction.lengthSq()<1e-12)direction.set(1,0,0);
            direction.normalize();const offset=ctx.getPickTolerance?ctx.getPickTolerance(32)*2:2;
            return info.center.clone().addScaledVector(direction,info.radius+offset);
        }
        function build(location,preview){return CAD.Dimension.createRadial(info.center,info.radius,location,diameter,preview?{dimensionColor:'#00ffff',extensionColor:'#00ffff',textColor:'#00ffff'}:undefined);}
        function create(ctx,location){const e=build(location,false);if(e)ctx.addEntity(e);return e;}
        CAD.registerTool(toolName,{
            onStart(ctx){reset();ctx.setPrompt(`${commandName} — Click a circle/arc for normal placement, or press ENTER/SPACE once for quick pick.`);},
            onClick(p,ctx){
                if(mode==='quickPick'){
                    info=getPickedCircle(p,ctx);
                    if(!info){ctx.setPrompt(`${commandName} — No circle/arc found at the pickbox. Click near its circumference.`);return;}
                    mode='quickPlace';ctx.setPrompt(`${commandName} — Move the cursor to position the ${diameter?'diameter':'radius'} dimension, then click to place it.`);return;
                }
                if(mode==='quickPlace'){
                    const e=create(ctx,point(p));
                    info=null;
                    mode='quickPick';
                    ctx.clearPreview();
                    ctx.setPrompt(e?`${commandName} — ${diameter?'Diameter':'Radius'} dimension placed. Select another circle/arc or press ESC to exit.`:`${commandName} — Could not create dimension. Select another circle/arc or press ESC to exit.`);
                    return;
                }
                if(!info){info=getPickedCircle(p,ctx);if(!info){ctx.setPrompt(`${commandName} — Select a circle or arc.`);return;}ctx.setPrompt(`${commandName} — Specify dimension line location:`);return;}
                const e=create(ctx,point(p));ctx.setPrompt(e?`${commandName} — Dimension created.`:`${commandName} — Could not create dimension.`);ctx.finishCurrentTool();
            },
            onPreview(p,ctx){
                if(info&&(mode==='quickPlace'||mode!=='quickPick')){const e=build(point(p),true);if(e)ctx.setPreview(e);}
            },
            onEnter(ctx){if(mode==='quickPick'||mode==='quickPlace')return;mode='quickPick';info=null;setPickCursor(true);ctx.clearPreview();ctx.setPrompt(`${commandName} — QUICK PICK: click near the circumference of a circle or arc. Extra ENTER/SPACE presses are ignored.`);},
            onDoubleEnter(ctx){if(mode==='quickPick'||mode==='quickPlace')return;mode='quickPick';info=null;setPickCursor(true);ctx.clearPreview();ctx.setPrompt(`${commandName} — QUICK PICK: click near the circumference of a circle or arc.`);},
            onFinish(ctx){ctx.clearPreview();reset();}
        });
        CAD.registerCommand({name:commandName,aliases:[alias],desc:diameter?'Create diameter dimension':'Create radius dimension',category:'dimension',execute(ctx){ctx.setTool(toolName);}});
    }
    CAD.DimensionTools={point,entityAt:function(ctx){const selected=ctx.getSelectedObjects().filter(o=>o&&o.userData);return selected[0]||ctx.getObjectAtPointer&&ctx.getObjectAtPointer()||null;},circleInfo,registerLinearTool,registerRadialTool,getPickedSegment,getPickedCircle,defaultDimensionLocation};
})(window);
