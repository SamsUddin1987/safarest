SAFAR EDGE — PLANE-SPECIFIC DIMENSION VISIBILITY
Based on: mysite(20261207-094638).zip

BEHAVIOUR
- TOP/BOTTOM/ISO/HOME (XY): only XY dimensions are shown.
- FRONT/BACK (XZ): only XZ dimensions are shown.
- LEFT/RIGHT (YZ): only YZ dimensions are shown.
- FIT preserves the current work plane and therefore preserves its dimension filter.
- Dimensions are hidden, not deleted. Switching back to their authoring plane shows them again.
- Existing dimensions without plane metadata are treated as XY for backward compatibility.
- Layer On/Freeze settings continue to apply in addition to the plane filter.

FILES TO REPLACE (relative to project root)
1. home/static/js/cad/core/cad-dimension-engine.js
2. home/static/js/cad/interaction/cad-3d-modeling.js
3. home/templates/cad_workspace.html

INSTALL
1. Back up the three files above.
2. Extract this ZIP into the project root, preserving folders, and overwrite those files.
3. Restart Django.
4. In the browser, press Ctrl+Shift+R (hard refresh). The template query versions were bumped to avoid stale JS cache.

BROWSER TEST
Run this in DevTools Console after the CAD workspace loads:

const dimRows = () => window.CAD.createContext().getObjects()
  .filter(o => o?.userData?.type === 'dimension')
  .map(o => ({
    plane: o.userData.dimensionData?.workPlane || o.userData.workPlane || 'XY',
    visible: o.visible
  }));

window.SafarEdge3D.setStandardView('top');
console.table(dimRows()); // Only XY rows should have visible=true.

window.SafarEdge3D.setStandardView('front');
console.table(dimRows()); // Only XZ rows should have visible=true.

window.SafarEdge3D.setStandardView('left');
console.table(dimRows()); // Only YZ rows should have visible=true.

window.SafarEdge3D.setStandardView('top');
console.table(dimRows()); // XY dimensions should reappear; others stay hidden.

OPTIONAL API CHECK
console.log('Active plane:', window.CAD.Dimension.getActiveWorkPlane());
console.log('Visibility update:', window.CAD.Dimension.setActiveWorkPlane('XZ'));

VALIDATION
- Both modified JavaScript files pass Node.js syntax checks.
- Browser interaction, save/reopen and Undo/Redo have not been executed in this environment; please run the test above in your browser.
