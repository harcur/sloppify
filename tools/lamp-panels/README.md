# lamp panels

Shape a lamp shade, cover it with flat glass panels that meet edge to edge, and print the pieces to cut.

## Files

- `shape.js`: the base shape, a surface of revolution from a profile curve (optionally lobed), and stamped panels on it.
- `edit.js`: editing a design: stamp, draw, add panel, erase, move and reshape panels, fill gaps, layouts, symmetry.
- `panelize.js`: turns stamped panels and seed points into a polygon mesh of flat panels with shared edges.
- `pattern.js`: lays each panel flat, cuts it back for the gap and the glass thickness, groups identical pieces, and draws the SVG pattern.
- `compute.js`, `worker.js`: one full update, run in a Web Worker.
- `view.js`: the 3D view (2D canvas, no WebGL). By default every piece is drawn as glass of its real thickness, cut back for the gap, with the gaps between pieces in amber; a setting switches to the bare panels.
- `profile.js`: the profile editor.
- `app.js`, `strings.js`, `style.css`, `index.html`: the page.

## Editing

The page is an editor: tools on the left (on phones in a bar at the bottom), the lamp filling the rest. Every tool and action has a key; `?` lists them.

- **Stamp** (S) places a regular polygon, **Draw** (D) a panel clicked corner by corner (an outline that crosses itself becomes its hull). Both are fixed panels: exactly flat, kept as they are.
- **Select** (V) picks a fixed panel to move (drag or arrow keys), turn (R), resize ([ and ]), push out or in along the surface normal (Page Up, Page Down), and reshape: drag a corner, C picks a corner, N adds one, Delete removes it. The panel and its symmetric copies are taken out and stamped again, so it cuts back whatever it now overlaps.
- **Add panel** (A) places a seed by hand. Hand-placed seeds are fixed: filling never moves them, and dragging any other panel with Select turns its seed into a fixed one.
- **Fill** (F) redoes every other seed. It's deterministic: first one seed in the middle of each pocket between fixed panels (and the rim), biggest first; then open areas, farthest from everything first, about one panel size apart; then a few rounds of Lloyd's method (each seed moves to the middle of its area), which evens the panels out so they come out round-ish rather than long and pointed. With "Fill gaps after every change", the same runs after each edit but only moves seeds within two panel sizes of the change, so the rest of the lamp keeps its panels.

## How panels are worked out

The shape is sampled on a grid. Cells inside a stamped panel belong to it; every other cell goes to its nearest seed point. The labels are cleaned until every panel is one simply connected region, stray pieces become new panels (this is what fills gaps), and no panel touches more than one stamped edge (two fixed edges can't share a plane). Where three or more regions meet, or a region meets the rim, or a stamped panel has a corner, there's a vertex shared by every panel around it, so panels always meet edge to edge. An iterative solver then makes every panel flat while keeping vertices near the shape. Stamped panels are held exactly in their own plane, and where two stamped panels meet, their shared edge lies on the line where their planes cross; a panel that still can't be flat (typical on saddle-shaped areas) is split along a diagonal, unless that would leave a sliver; then it is flagged as not quite flat instead.

With symmetry, one sector is labelled and copied round, every clean-up step treats symmetric copies alike, and the solver averages each vertex with its symmetric images, so copies come out exactly congruent and the pattern needs only a few shapes. A lobed shape only repeats as often as its lobe count allows.

## Cutting back for gap and thickness

The panel mesh is one face of the glass (inside, middle or outside, as chosen). Each edge shared with another panel is moved in by `gap / 2 / cos(a / 2)` plus `thickness × tan(a / 2)` when the glass lies on the side the fold closes towards (or half that when the mesh is the middle of the glass), where `a` is the angle between the two panels' normals. Rim edges are not moved.
