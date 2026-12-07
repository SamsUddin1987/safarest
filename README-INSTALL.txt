SAFAR EDGE — 3D OSNAP / WORK-PLANE / RESPONSIVENESS PATCH
=========================================================

SOURCE
------
Built against the latest uploaded project:
mysite(20261207-084812).zip

FILES IN THIS PATCH
-------------------
1. home/static/js/cad/interaction/cad-snapping.js
2. home/static/js/cad/interaction/cad-3d-modeling.js
3. home/static/js/cad/core/cad-dimension-engine.js
4. home/static/js/cad/commands/dimension/dimension-tools-common.js
5. home/templates/cad_workspace.html
6. OSNAP-PLANE-FREEZE-FIX.patch

WHAT WAS WRONG IN THE UPLOADED SOURCE
-------------------------------------
A. Standard OSNAP's getSnapData()/computeOsnap path reduced geometry to X/Y
   and dropped Z. It therefore could not correctly locate projected nodes in
   FRONT/BACK (XZ), LEFT/RIGHT (YZ), or elevated solid geometry.
B. The solid-edge node cache existed only in the MOVE/COPY path. Normal drawing
   and dimension tools did not use that 3D screen-projected cache.
C. getDrawingFrame() comments said the active plane passed through the view
   target, but the actual origin was fixed at (0,0,0). This caused cursor rays
   and dimensions to use the wrong parallel plane when the model was offset.
D. Dense solid meshes could make synchronous EdgesGeometry extraction expensive.

CHANGES
-------
- Reuses the true 3D screen-projected node cache for normal drawing/dimension
  tools as well as MOVE/COPY. It returns actual X/Y/Z snap coordinates.
- Displays projected endpoint/midpoint/node marks in standard views.
- Keeps the existing richer legacy XY snap path for intersections, quadrants,
  nearest and other XY-only snap modes; it no longer incorrectly applies that
  XY-only fallback in XZ/YZ.
- Adds a bounded fallback for very dense solid meshes to reduce long blocking
  geometry extraction. Solid edge cache build duration and solid count are
  exposed in CADSnapping.getStats().
- Makes the active XY/XZ/YZ work plane pass through the current view target.
- Stores the work-plane origin with dimension metadata so dimensions can be
  rebuilt without silently changing their original plane.
- Bumps script query versions in cad_workspace.html to avoid stale cached JS.

INSTALLATION
------------
1. Back up the five listed files.
2. Extract this ZIP into the SAFAR EDGE project root, preserving directories.
3. Overwrite the five files.
4. Restart Django.
5. Hard-refresh the browser with Ctrl+Shift+R.
6. If hosted, commit and push all five files to GitHub.

GIT COMMANDS
------------
git add home/static/js/cad/interaction/cad-snapping.js
git add home/static/js/cad/interaction/cad-3d-modeling.js
git add home/static/js/cad/core/cad-dimension-engine.js
git add home/static/js/cad/commands/dimension/dimension-tools-common.js
git add home/templates/cad_workspace.html
git commit -m "Fix 3D OSNAP and active-plane dimensions"
git push origin main

TEST SEQUENCE
-------------
1. Open a drawing and run the console diagnostics below.
2. Draw a line/polyline in TOP and test Endpoint and Midpoint.
3. Switch to FRONT and test Endpoint and Midpoint on visible geometry.
4. Repeat in LEFT, RIGHT, BACK and BOTTOM.
5. EXTRUDE a rectangle, then test endpoint/midpoint snaps on the solid.
6. Run DIMLINEAR and DIMALIGNED in FRONT and LEFT.
7. Save, close and reopen the project; repeat a dimension test.

DEVTOOLS DIAGNOSTICS
--------------------
console.log('Active view/work plane:', window.SafarEdge3D?.getWorkPlane());
console.log('Drawing frame:', window.SafarEdge3D?.getDrawingFrame?.());
console.table(window.CADSnapping?.getStats?.());

After switching to FRONT:
window.SafarEdge3D?.setStandardView('front');
console.log('Expected work plane XZ:', window.SafarEdge3D?.getWorkPlane());

After switching to LEFT:
window.SafarEdge3D?.setStandardView('left');
console.log('Expected work plane YZ:', window.SafarEdge3D?.getWorkPlane());

After EXTRUDE and moving over a visible solid edge, check:
console.table(window.CADSnapping?.getStats?.());

Look for:
- moveNodeCacheBuilt: true
- moveNodeSolidCount: at least 1
- moveNodeEndpointCount: greater than 0
- moveNodeLastBuildMs: a reasonable build duration

VALIDATION
----------
The four changed JavaScript files passed Node.js syntax checks.
This is not a substitute for browser verification. The patch has not been
executed in the user's browser, so actual OSNAP acquisition, dimension
placement, responsiveness and save/reopen still require the test sequence.

SCOPE NOTE
----------
The 3D projected cache covers endpoint, midpoint and node snapping on line,
polyline, rectangle, circle/arc centres and extruded solid edges. Existing
intersection, quadrant, perpendicular and nearest calculations remain in the
legacy XY path; they are not yet generalized to arbitrary 3D planes.
