SAFAR EDGE — ISO DIMENSION VISIBILITY CORRECTIVE PATCH
Base project: mysite(20261208-075136).zip

PURPOSE
- ISO view displays only dimensions created while ISO is the active view.
- XY, XZ and YZ dimensions remain hidden in ISO.
- ISO dimensions remain hidden in TOP/FRONT/LEFT/BACK/RIGHT/BOTTOM.
- Returning to ISO restores ISO dimensions.
- On reload, the navigation button and dimension plane are inferred from the restored camera direction, so an ISO camera pose is not incorrectly labelled TOP.

ROOT CAUSE FOUND IN THE BASE PROJECT
1. cad-3d-modeling.js mapped `iso` to `XY`, so the dimension visibility system could not distinguish ISO dimensions from TOP dimensions.
2. cad-dimension-engine.js accepted only XY/XZ/YZ as active dimension planes.
3. applyLayerState() overwrote the plane-specific visibility with layer visibility alone. This could make dimensions reappear after a dimension refresh/layer update.
4. The navigation UI initialized activeStandardView to `top` even when the restored camera was still in an ISO pose.

FILES TO REPLACE (project-root relative)
- home/static/js/cad/core/cad-dimension-engine.js
- home/static/js/cad/interaction/cad-3d-modeling.js
- home/templates/cad_workspace.html

INSTALL
1. Back up the three existing files.
2. Extract this ZIP into the project root and overwrite the files.
3. Restart Django.
4. Hard refresh the CAD workspace with Ctrl+Shift+R.
5. If a service worker is controlling the page, use DevTools > Application > Service Workers > Unregister, then hard refresh once.

TEST
Paste this block in DevTools Console:

const rows = () => window.CAD.createContext().getObjects()
  .filter(o => o?.userData?.type === 'dimension')
  .map(o => ({
    plane: o.userData.dimensionData?.workPlane || 'XY',
    visible: o.visible
  }));

for (const view of ['top', 'front', 'left', 'iso', 'top', 'iso']) {
  window.SafarEdge3D.setStandardView(view);
  console.log('VIEW', view,
    'ACTIVE', window.SafarEdge3D.getWorkPlane(),
    'DIMENSION API', window.CAD.Dimension.getActiveWorkPlane());
  console.table(rows());
}

Expected:
- TOP: only XY visible.
- FRONT: only XZ visible.
- LEFT: only YZ visible.
- ISO: only ISO visible.
- Returning to TOP and ISO restores the corresponding group.

To test creation, select ISO, create a dimension using the normal dimension command, then inspect:
rows()
The new entity should have dimensionData.workPlane === 'ISO'.

Reload test:
- Leave the camera in ISO, reload the page.
- ISO navigation button should be selected (not TOP).
- ISO dimensions should be visible, and non-ISO dimensions hidden.

VALIDATION
- Node.js syntax checks passed for both modified JavaScript files.
- This is static validation only. Browser behaviour, save/reopen and Undo/Redo must still be tested in the user's running project.
