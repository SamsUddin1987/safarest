SAFAR EDGE - ISO DIMENSION VISIBILITY + VIEW RESTORE FIX
Source project: mysite(20261208-075136).zip

WHAT THIS FIXES
1. ISO is now a distinct dimension visibility plane. Dimensions created in TOP/FRONT/LEFT remain hidden in ISO.
2. ISO dimensions are retained and shown only when ISO is active.
3. Layer visibility updates no longer overwrite the active-plane visibility of dimension entities.
4. The selected standard view (TOP/FRONT/LEFT/ISO etc.) is stored in navigation3D state.
5. The standard-view button highlight is restored from saved navigation state. For older saved data without a view name, the restored camera orientation is used to infer the matching button.
6. View changes are persisted through the actual side-panel navigation controls and a standard-view-changed event. This fixes the previous listener targeting the wrong navigation element ID.

REPLACE THESE FILES (preserve the folders):
- home/static/js/cad/core/cad-dimension-engine.js
- home/static/js/cad/interaction/cad-3d-modeling.js
- home/static/js/cad/io/cad-project-files.js
- home/templates/cad_workspace.html

INSTALL
1. Back up the four existing files.
2. Extract this ZIP into the project root and overwrite the files at the paths above.
3. Restart Django.
4. In browser DevTools > Application > Service Workers, unregister the old service worker if it keeps serving stale scripts.
5. Hard refresh with Ctrl+Shift+R.
6. Click ISO once, wait a second for viewport state persistence, then refresh. ISO should remain highlighted.

BROWSER TEST
Paste into DevTools:

const dimRows = () => window.CAD.createContext().getObjects()
  .filter(o => o?.userData?.type === 'dimension')
  .map(o => ({ plane: o.userData.dimensionData?.workPlane || 'XY', visible: o.visible }));

for (const view of ['top','front','left','iso','top','iso']) {
  window.SafarEdge3D.setStandardView(view);
  console.log('VIEW', view, 'WORK PLANE', window.SafarEdge3D.getWorkPlane());
  console.table(dimRows());
}

Expected:
- TOP: XY only
- FRONT: XZ only
- LEFT: YZ only
- ISO: ISO only

Then create a new dimension while ISO is active. Its userData.dimensionData.workPlane must be "ISO". It should disappear in TOP/FRONT/LEFT and reappear in ISO.

STARTUP TEST
1. Click ISO and wait one second.
2. Hard refresh.
3. Confirm the ISO button is highlighted and only ISO dimensions are visible.

VALIDATION
The three JavaScript files were checked with node --check. This is static syntax validation; browser behaviour must still be verified in the user's running SAFAR EDGE instance.
