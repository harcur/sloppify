# lamp panels

Shape a lamp shade, cover it with flat glass panels that meet edge to edge, and print the pieces to cut.

## Files

- `shape.js`: the base shape, a surface of revolution from a profile curve (optionally lobed and sculpted), and stamped panels on it.
- `edit.js`: editing a design: stamp, draw, add panel, erase, move and reshape panels, move and push orbs, sculpt, fill gaps, layouts, symmetry.
- `mesh.js`: turns stamped panels and orbs into a polygon mesh of flat panels with shared edges.
- `pattern.js`: lays each panel flat, cuts it back for the gap and the glass thickness, groups identical pieces, and draws the SVG pattern.
- `compute.js`: one full update (mesh, then pattern), run on the page every frame something changes.
- `view.js`: the 3D view (2D canvas, no WebGL). By default every piece is drawn as glass of its real thickness, cut back for the gap, with the gaps between pieces in amber; a setting switches to the bare panels.
- `profile.js`: the profile editor.
- `app.js`, `strings.js`, `style.css`, `index.html`: the page.

## Editing

The page is an editor: tools on the left (on phones in a bar at the bottom), the lamp filling the rest. Every tool and action has a key; `?` lists them. On a phone, holding a tool (or tapping the tool already in use) opens its settings in a small popup over the tool bar, so a brush size or stamp shape is one gesture away; a tap anywhere else, or Escape, closes it. Sizes are sliders and short lists of choices (sides, sculpt mode) are one-tap segments.

- **Stamp** (S) places a regular polygon, **Draw** (D) a panel clicked corner by corner (an outline that crosses itself becomes its hull); with "Outline: Curves" the corners are smoothed into a curve, for petals and other organic shapes. Both are fixed panels: exactly flat, kept as they are. Either can make a **hole** instead ("Makes: Hole", or H): a place with no glass. A hole is worked out like a stamped panel and can be selected, moved, turned and reshaped the same way, but leaves no piece; its edges are open, like the rim. Stamped across the top or bottom rim with symmetry, holes give a petal, crown or scalloped edge (many sides for round scallops).
- **Select** (V) shows every panel's orb: squares for stamped and drawn panels, filled dots for orbs you placed or moved, hollow dots for orbs placed by filling, small dots for edge orbs (one just outside each stamped edge, which keeps the strip along it). Drag an orb, or anywhere on its panel, to move it; it becomes fixed and stays there, and the panels around it follow at once. Page Up and Page Down push an orb's panel (or a stamped panel) out or in. A stamped panel can also be turned (R), resized ([ and ]) and reshaped: drag a corner, C picks a corner, N adds one, Delete removes it. A panel from filling (hollow orb) can be frozen (K): its outline and plane as they are now become a stamped panel, with its copies, and the panels round it stay as they were (a frozen panel has no edge orbs, so its old neighbours keep their own; once changed, it becomes an ordinary stamped panel). Ctrl or Cmd click (Ctrl+Enter from the keyboard, or "Select more" on a phone) adds orbs to the selection: delete, freeze, push, move, turn and resize then apply to them all, and dragging any of them moves them together. Deleting takes every symmetric copy along.
- **Sculpt** (B) pushes the surface out, in, or smooths it, with every symmetric copy alike (X switches, [ and ] change the brush). Panels move with the surface. "Flatten sculpting" takes it all back off.
- **Erase** (E) removes stamped panels and orbs under the eraser (its size is a setting); every orb shows while erasing.
- **Add panel** (A) places an orb by hand. Orbs placed by hand are fixed: filling never moves them.
- **Fill** (F) redoes every orb that isn't fixed. It's deterministic: first one orb in the middle of each pocket between fixed panels (and the rim), biggest first; then open areas, farthest from everything first, about one panel size apart; then a few rounds of Lloyd's method (each orb moves to the middle of its area), which evens the panels out. Edge orbs are held fixed while filling, so the strips along stamped edges are left to them. With "Fill gaps after every change", filling runs after stamping, drawing, erasing or deleting, and only moves orbs within two panel sizes of the change; moving, turning and pushing never refill.

## How panels are worked out

Curved panels (a curve drawn, or a stamp of many short sides, away from the rims) are cut exactly as drawn and share no corners: their plane places no corners and their short sides take no edge orbs. Each neighbour keeps its few straight sides: where its outline runs along the curve, that stretch is swapped for the curve grown by half the gap and simplified to a few straight sides within the fit tolerance ("Fit tolerance", 1.5 mm by default), and the sides either side run on, or stop short, to meet it. So the gap round a curve is between the usual gap and the gap plus the tolerance, for the solder to fill, rather than every neighbour following each bend.

Holes: each long side of a hole gets an edge orb like a stamped edge; its short sides (round holes, scallops) don't. Every corner on a hole's border is held on the hole's outline (its own corners exactly), moving only in or out along the shape to suit the panels round it, since a hole has no glass to keep flat.

1. **Which panels meet.** The shape is sampled on a grid (cells about a ninth of a panel). Cells inside a stamped panel belong to it; every other cell goes to its nearest orb (edge orbs measure from their stamped edge). Each panel keeps only its biggest patch; a sizeable second patch (an edge orb's area cut in two, say) becomes a panel of its own, and smaller strays go to the neighbour they touch most, all decided from one state so the result doesn't depend on scan order.
2. **Planes.** A stamped panel keeps its own plane. An edge orb's panel takes the plane through its stamped edge, turned as close to the shape as it can (two facing edges of a narrow gap share one orb and a best-fit plane). Every other panel starts from the tangent plane at its orb, set in by a share of the typical sag, and pushed out or in by the orb's depth.
3. **Corners.** Wherever three or more panels (or two and a rim) meet on the grid there's a corner, shared by every panel around it, so panels always meet edge to edge. Each panel's outline is traced along the grid and keeps the corners on it.
4. **Shape.** Each corner goes where its panels' planes cross (weighted: stamped panels and rims count most, edge orbs next). Where planes nearly coincide, the crossing is undefined in that direction and the corner stays where the panels meet on the shape. Then each free panel's plane turns to fit its corners, and round again; a pushed panel keeps its offset. Same input, same result, and a small move makes a small change.

With symmetry, the orbs and stamped panels come in symmetric sets and every step depends only on positions, so copies come out exactly congruent and the pattern needs only a few shapes. A lobed shape only repeats as often as its lobe count allows. On straight stretches (drum, cone), three panels meeting at a point can't all be flat and convex; such panels are flagged, and columns of panels in line come out exact.

## Cutting back for gap and thickness

The panel mesh is one face of the glass (inside, middle or outside, as chosen). Each edge shared with another panel is moved in by `gap / 2 / cos(a / 2)` plus `thickness × tan(a / 2)` when the glass lies on the side the fold closes towards (or half that when the mesh is the middle of the glass), where `a` is the angle between the two panels' normals. Rim edges are not moved.

Sharp inside corners crack when the solder or lead around them heats and expands, so every inside corner is cut as a curve ("Round inside corners", 4 mm by default): the corner's own piece fills a little into the notch, and each piece pointing into the notch is rounded about the same centre with the gap taken off its radius, so the gap stays even. The radius is cut down to leave most of each edge straight; a notch narrower than 60°, or one that can't be rounded to at least 1.5 mm, is flagged instead (unless it bends less than 20° from straight). A piece that follows a curve rounds its inside corners on its own, adding no more glass into the gap than the gap can spare.
