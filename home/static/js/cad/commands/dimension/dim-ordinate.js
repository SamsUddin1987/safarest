(function(g){
'use strict';
const CAD=g.CAD,T=g.THREE;
let p1=null,axis='X',mode='normal';
function setPickCursor(on){const c=g.SafarEdgeCadCursor;if(c&&c.setMode)c.setMode(on?'pickbox':undefined);}
function reset(){p1=null;axis='X';mode='normal';setPickCursor(false);}
function buildOrdinate(feature,location,preview){
 const styles=preview?{dimensionColor:'#00ffff',extensionColor:'#00ffff',textColor:'#00ffff'}:undefined;
 return CAD.Dimension.createOrdinate(feature,location,axis,styles);
}
CAD.registerTool('dimordinate',{
 onStart(ctx){reset();ctx.setPrompt('DIMORDINATE — Click for point mode, or press ENTER/SPACE once for quick feature-point pick.');},
 onOption(value,ctx){const v=String(value||'').trim().toUpperCase();if(v==='X'||v==='Y'){axis=v;ctx.setPrompt(`DIMORDINATE — ${axis} ordinate; specify leader endpoint:`);return true;}return false;},
 onClick(p,ctx){
  if(mode==='quickPick'){
   p1=p.clone();mode='quickPlace';ctx.clearPreview();ctx.setPrompt(`DIMORDINATE — Feature point selected (${axis}). Move cursor to position the leader endpoint, then click to place.`);return;
  }
  if(mode==='quickPlace'){
   const e=buildOrdinate(p1,p,false);if(e)ctx.addEntity(e);
   // Return to feature-point picking without leaving quick mode or changing cursor.
   p1=null;mode='quickPick';ctx.clearPreview();
   ctx.setPrompt(e?'DIMORDINATE — Ordinate dimension placed. Select another feature point or press ESC to exit.':'DIMORDINATE — Could not create ordinate dimension. Select another feature point or press ESC to exit.');
   return;
  }
  if(!p1){p1=p.clone();ctx.updateState({isDrawing:true});ctx.setPrompt('DIMORDINATE — Specify leader endpoint (X/Y option):');return;}
  const e=buildOrdinate(p1,p,false);if(e)ctx.addEntity(e);ctx.finishCurrentTool();
 },
 onPreview(p,ctx){
  if((mode==='quickPlace'||mode!=='quickPick')&&p1){const e=buildOrdinate(p1,p,true);if(e)ctx.setPreview(e);}
 },
 onEnter(ctx){if(mode==='quickPick'||mode==='quickPlace')return;mode='quickPick';p1=null;setPickCursor(true);ctx.clearPreview();ctx.setPrompt('DIMORDINATE — QUICK PICK: click the feature point, then position the leader endpoint. Extra ENTER/SPACE presses are ignored.');},
 onDoubleEnter(ctx){if(mode==='quickPick'||mode==='quickPlace')return;mode='quickPick';p1=null;setPickCursor(true);ctx.clearPreview();ctx.setPrompt('DIMORDINATE — QUICK PICK: click the feature point, then position the leader endpoint.');},
 onFinish(ctx){ctx.clearPreview();reset();}
});
CAD.registerCommand({name:'DIMORDINATE',aliases:['DOR'],desc:'Create X/Y ordinate dimension',category:'dimension',execute(ctx){ctx.setTool('dimordinate');}});
})(window);
