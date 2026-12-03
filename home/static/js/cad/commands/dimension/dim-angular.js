(function(g){
'use strict';
const CAD=g.CAD,T=g.THREE,H=CAD.DimensionTools;
let pts=[],mode='choose',firstLine=null,secondLine=null,quickGeometry=null;
function lineIntersection(first,second){
 const p=first.a,r=first.b.clone().sub(first.a),q=second.a,s=second.b.clone().sub(second.a);
 const cross=(a,b)=>a.x*b.y-a.y*b.x,denom=cross(r,s);
 if(Math.abs(denom)<1e-9)return null;
 return p.clone().addScaledVector(r,cross(q.clone().sub(p),s)/denom);
}
function setPickCursor(on){const c=g.SafarEdgeCadCursor;if(c&&c.setMode)c.setMode(on?'pickbox':undefined);}
function reset(){pts=[];mode='choose';firstLine=null;secondLine=null;quickGeometry=null;setPickCursor(false);}
function geometryFromLines(a,b){
 const vertex=lineIntersection(a,b);if(!vertex)return null;
 const ray1=a.a.distanceTo(vertex)>a.b.distanceTo(vertex)?a.a.clone():a.b.clone();
 const ray2=b.a.distanceTo(vertex)>b.b.distanceTo(vertex)?b.a.clone():b.b.clone();
 return {vertex,ray1,ray2};
}
function buildAngular(geometry,arcPoint,preview){
 if(!geometry)return null;
 const styles=preview?{dimensionColor:'#00ffff',extensionColor:'#00ffff',textColor:'#00ffff'}:undefined;
 return CAD.Dimension.createAngular(geometry.vertex,geometry.ray1,geometry.ray2,arcPoint,styles);
}
function commitAngular(ctx,geometry,arcPoint){
 const entity=buildAngular(geometry,arcPoint,false);if(entity)ctx.addEntity(entity);return entity;
}
CAD.registerTool('dimangular',{
 onStart(ctx){reset();ctx.setPrompt('DIMANGULAR — Click to use point mode, or press ENTER/SPACE once for quick two-line pick.');},
 onOption(value,ctx){const option=String(value||'').trim().toUpperCase();if(option==='V'||option==='VERTEX'){mode='vertex';pts=[];firstLine=null;setPickCursor(false);ctx.setPrompt('DIMANGULAR — Specify angle vertex:');return true;}return false;},
 onClick(p,ctx){
  ctx.clearPreview();
  if(mode==='quickLines'){
   const picked=H.getPickedSegment(p,ctx,{allowCurves:false});
   if(!picked){ctx.setPrompt('DIMANGULAR — Click directly on a straight line segment.');return;}
   if(!firstLine){firstLine=picked;ctx.setPrompt('DIMANGULAR — Select the second intersecting straight line.');return;}
   quickGeometry=geometryFromLines(firstLine,picked);
   if(!quickGeometry){ctx.setPrompt('DIMANGULAR — Lines do not intersect. Select another line.');return;}
   mode='quickPlace';ctx.setPrompt('DIMANGULAR — Move the cursor to position the angle arc, then click to place the dimension.');return;
  }
  if(mode==='quickPlace'){
   const entity=commitAngular(ctx,quickGeometry,p);
   // Keep quick angular dimension active for repeated two-line picks.
   firstLine=null;secondLine=null;quickGeometry=null;mode='quickLines';
   ctx.clearPreview();
   ctx.setPrompt(entity?'DIMANGULAR — Angular dimension placed. Select another pair of lines or press ESC to exit.':'DIMANGULAR — Could not create angular dimension. Select another pair of lines or press ESC to exit.');
   return;
  }
  if(mode==='choose'){
   const picked=H.getPickedSegment(p,ctx,{allowCurves:false});
   if(picked){firstLine=picked;mode='lines';ctx.setPrompt('DIMANGULAR — Select second intersecting line:');return;}
   mode='vertex';pts=[p.clone()];ctx.setPrompt('DIMANGULAR — Specify point on first angle line:');return;
  }
  if(mode==='lines'){
   const picked=H.getPickedSegment(p,ctx,{allowCurves:false});
   if(!picked){ctx.setPrompt('DIMANGULAR — Select a second straight line:');return;}
   const geometry=geometryFromLines(firstLine,picked);if(!geometry){ctx.setPrompt('DIMANGULAR — Lines are parallel or do not intersect.');return;}
   const bisector=geometry.ray1.clone().sub(geometry.vertex).normalize().add(geometry.ray2.clone().sub(geometry.vertex).normalize()).normalize();
   const offset=ctx.getPickTolerance?ctx.getPickTolerance(48)*4:4;
   const entity=commitAngular(ctx,geometry,geometry.vertex.clone().addScaledVector(bisector,offset));
   if(entity)ctx.finishCurrentTool();return;
  }
  pts.push(p.clone());
  if(pts.length===2)ctx.setPrompt('DIMANGULAR — Specify point on second angle line:');
  else if(pts.length===3)ctx.setPrompt('DIMANGULAR — Specify arc location:');
  else if(pts.length===4){const e=CAD.Dimension.createAngular(pts[0],pts[1],pts[2],pts[3]);if(e)ctx.addEntity(e);ctx.finishCurrentTool();}
 },
 onPreview(p,ctx){
  const s={dimensionColor:'#00ffff',extensionColor:'#00ffff',textColor:'#00ffff'};
  if(mode==='quickPlace'&&quickGeometry){const e=buildAngular(quickGeometry,p,true);if(e)ctx.setPreview(e);}
  else if(mode==='vertex'&&pts.length===3){const e=CAD.Dimension.createAngular(pts[0],pts[1],pts[2],p,s);if(e)ctx.setPreview(e);}
 },
 onEnter(ctx){if(mode==='quickLines'||mode==='quickPlace')return;mode='quickLines';pts=[];firstLine=null;secondLine=null;quickGeometry=null;setPickCursor(true);ctx.clearPreview();ctx.setPrompt('DIMANGULAR — QUICK PICK: select two intersecting straight line segments. Extra ENTER/SPACE presses are ignored.');},
 onDoubleEnter(ctx){if(mode==='quickLines'||mode==='quickPlace')return;mode='quickLines';pts=[];firstLine=null;secondLine=null;quickGeometry=null;setPickCursor(true);ctx.clearPreview();ctx.setPrompt('DIMANGULAR — QUICK PICK: select two intersecting straight line segments.');},
 onFinish(ctx){ctx.clearPreview();reset();}
});
CAD.registerCommand({name:'DIMANGULAR',aliases:['DAN'],desc:'Create angular dimension from two intersecting lines or a specified vertex',category:'dimension',execute(ctx){ctx.setTool('dimangular');}});
})(window);
