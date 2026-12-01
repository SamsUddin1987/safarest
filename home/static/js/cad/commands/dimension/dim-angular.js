(function(g){
'use strict';
const CAD=g.CAD, T=g.THREE;
let pts=[];
let mode='choose';
let firstLine=null;

function getPickedLine(point, ctx){
 const object=ctx.getObjectAtPointer && ctx.getObjectAtPointer();
 if(!object || !object.geometry || !object.userData) return null;
 const type=String(object.userData.type||'').toLowerCase();
 if(type!=='line' && type!=='polyline') return null;
 const attr=object.geometry.getAttribute && object.geometry.getAttribute('position');
 if(!attr || attr.count<2) return null;
 object.updateMatrixWorld(true);
 let best=null, bestDistance=Infinity;
 for(let i=0;i<attr.count-1;i++){
  const a=new T.Vector3().fromBufferAttribute(attr,i).applyMatrix4(object.matrixWorld);
  const b=new T.Vector3().fromBufferAttribute(attr,i+1).applyMatrix4(object.matrixWorld);
  const ab=b.clone().sub(a); const len2=ab.lengthSq(); if(len2<1e-12) continue;
  const t=Math.max(0,Math.min(1,point.clone().sub(a).dot(ab)/len2));
  const closest=a.clone().addScaledVector(ab,t); const d=closest.distanceToSquared(point);
  if(d<bestDistance){bestDistance=d;best={a,b};}
 }
 const tolerance=ctx.getPickTolerance?ctx.getPickTolerance(18):10;
 if(!best || bestDistance>tolerance*tolerance) return null;
 return best;
}

function lineIntersection(first, second){
 const p=first.a, r=first.b.clone().sub(first.a);
 const q=second.a, s=second.b.clone().sub(second.a);
 const cross=(a,b)=>a.x*b.y-a.y*b.x;
 const denom=cross(r,s);
 if(Math.abs(denom)<1e-9) return null;
 const t=cross(q.clone().sub(p),s)/denom;
 return p.clone().addScaledVector(r,t);
}

function finish(ctx, vertex, ray1, ray2, arcPoint){
 const entity=CAD.Dimension.createAngular(vertex,ray1,ray2,arcPoint);
 if(entity)ctx.addEntity(entity);
 ctx.finishCurrentTool();
}

CAD.registerTool('dimangular',{
 onStart(ctx){pts=[];mode='choose';firstLine=null;ctx.setPrompt('DIMANGULAR — Select first line, or enter V to specify the angle vertex:');},
 onOption(value,ctx){
  const option=String(value||'').trim().toUpperCase();
  if(option==='V' || option==='VERTEX'){
   mode='vertex';pts=[];firstLine=null;
   ctx.setPrompt('DIMANGULAR — Specify vertex of angle:');return true;
  }
  return false;
 },
 onClick(p,ctx){
  ctx.clearPreview();
  if(mode==='choose'){
   const picked=getPickedLine(p,ctx);
   if(picked){firstLine=picked;mode='lines';ctx.setPrompt('DIMANGULAR — Select second intersecting line:');return;}
   mode='vertex';pts=[p.clone()];ctx.setPrompt('DIMANGULAR — Specify point on first angle line:');return;
  }
  if(mode==='lines'){
   const secondLine=getPickedLine(p,ctx);
   if(!secondLine){ctx.setPrompt('DIMANGULAR — Select a second line that intersects the first line:');return;}
   const vertex=lineIntersection(firstLine,secondLine);
   if(!vertex){ctx.setPrompt('DIMANGULAR — Lines are parallel; select two intersecting lines:');return;}
   pts=[vertex,firstLine.a.clone().add(firstLine.b).multiplyScalar(0.5),secondLine.a.clone().add(secondLine.b).multiplyScalar(0.5)];
   mode='arc';ctx.setPrompt('DIMANGULAR — Specify arc location:');return;
  }
  pts.push(p.clone());
  if(mode==='vertex' && pts.length===2){ctx.setPrompt('DIMANGULAR — Specify point on second angle line:');return;}
  if(mode==='vertex' && pts.length===3){ctx.setPrompt('DIMANGULAR — Specify arc location:');return;}
  if((mode==='vertex' && pts.length===4) || (mode==='arc' && pts.length===4)){
   finish(ctx,pts[0],pts[1],pts[2],pts[3]);
  }
 },
 onPreview(p,ctx){
  const ready=(mode==='vertex'&&pts.length===3)||(mode==='arc'&&pts.length===3);
  if(ready){
   const previewStyle={dimensionColor:'#00ffff',extensionColor:'#00ffff',textColor:'#00ffff'};
   const e=CAD.Dimension.createAngular(pts[0],pts[1],pts[2],p,previewStyle);
   if(e)ctx.setPreview(e);
  }
 },
 onEnter(ctx){ctx.clearPreview();ctx.finishCurrentTool();},
 onFinish(ctx){ctx.clearPreview();pts=[];mode='choose';firstLine=null;}
});
CAD.registerCommand({name:'DIMANGULAR',aliases:['DAN'],desc:'Create angular dimension from two intersecting lines or a specified vertex',category:'dimension',execute(ctx){ctx.setTool('dimangular');}});
})(window);
