(function(g){
'use strict';
const CAD=g.CAD,T=g.THREE,H=CAD.DimensionTools;
let quick=false;
function centerInfo(o){
 const info=H.circleInfo(o);if(info)return info;
 if(!o||!o.geometry||!o.geometry.attributes.position)return null;
 const box=new T.Box3().setFromObject(o);if(box.isEmpty())return null;
 const center=box.getCenter(new T.Vector3()),radius=Math.max(box.max.x-box.min.x,box.max.y-box.min.y)/2;
 return radius>0?{center,radius,object:o}:null;
}
function setPickCursor(on){const c=g.SafarEdgeCadCursor;if(c&&c.setMode)c.setMode(on?'pickbox':undefined);}
function create(ctx,obj){const info=centerInfo(obj);if(!info)return false;const e=CAD.Dimension.createCenterMark(info.center,info.radius);if(e)ctx.addEntity(e);return !!e;}
function findAt(p,ctx){
 const tolerance=ctx.getPickTolerance?ctx.getPickTolerance(24):1;let best=null,bestD=Infinity;
 const objects=ctx.getObjectsAtPointer?ctx.getObjectsAtPointer():[];
 const ordered=[...objects,...(ctx.getObjects?ctx.getObjects():[])];
 [...new Set(ordered)].forEach(o=>{const info=centerInfo(o);if(!info)return;const d=Math.abs(Math.hypot(p.x-info.center.x,p.y-info.center.y)-info.radius);if(d<bestD){bestD=d;best=o;}});
 if(best&&bestD<=tolerance)return best;
 const selected=ctx.getSelectedObjects?ctx.getSelectedObjects():[];return selected.find(o=>centerInfo(o))||null;
}
CAD.registerTool('dimcenter',{
 onStart(ctx){quick=false;setPickCursor(false);const selected=ctx.getSelectedObjects();const obj=selected.find(o=>centerInfo(o));if(obj){create(ctx,obj);ctx.finishCurrentTool();return;}ctx.setPrompt('DIMCENTER — Select a circle/arc, or press ENTER/SPACE once to activate square-pick selection.');},
 onClick(p,ctx){const obj=findAt(p,ctx);if(!obj){ctx.setPrompt('DIMCENTER — No circle/arc found at the pickbox. Click near its circumference.');return;}if(create(ctx,obj)){if(quick){ctx.setPrompt('DIMCENTER — Centre mark created. Select another circle/arc or press ESC to exit.');}else{ctx.setPrompt('DIMCENTER — Centre mark created.');ctx.finishCurrentTool();}}},
 onEnter(ctx){if(quick)return;quick=true;setPickCursor(true);ctx.setPrompt('DIMCENTER — QUICK PICK: click near the circumference of a circle or arc. Extra ENTER/SPACE presses are ignored.');},
 onDoubleEnter(ctx){if(quick)return;quick=true;setPickCursor(true);ctx.setPrompt('DIMCENTER — QUICK PICK: click near the circumference of a circle or arc.');},
 onFinish(ctx){quick=false;setPickCursor(false);}
});
CAD.registerCommand({name:'DIMCENTER',aliases:['DCE'],desc:'Create circle or arc centre mark',category:'dimension',execute(ctx){ctx.setTool('dimcenter');}});
})(window);
