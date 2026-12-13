# lamp panels

Shape a lamp shade, draw its lead lines, and print the flat glass pieces to cut.

## Files

- `shape.js`: the base shape, a surface of revolution from a profile curve (optionally lobed and sculpted).
- `net.js`: the design as lead lines: nodes and lines on the shade, the pieces between them, and every edit (add, stamp, fill, erase, split, curve, move, relax, holes), each returning a new network.
- `solve.js`: from lead lines to flat glass: each node moves only in or out along the shade so the pieces round it come out as flat as they can.
- `pattern.js`: lays each piece flat, cuts it back for the gap and the glass thickness, rounds inside corners, groups identical pieces, and draws the SVG pattern.
- `compute.js`: one full update (solve, then pattern), run on the page every frame something changes.
- `convert.js`, `mesh.js`, `edit.js`: the layouts (rows, columns, scattered), worked out from evenly spread points as before lead lines and turned into lines once; the same turns designs saved before lead lines into lines when they're opened. `edit.js` also has the sculpting brush.
- `view.js`: the 3D view (2D canvas, no WebGL). By default every piece is drawn as glass of its real thickness, cut back for the gap, with the gaps between pieces in amber; a setting switches to the bare pieces.
- `profile.js`: the profile editor.
- `app.js`, `strings.js`, `style.css`, `index.html`: the page.

## The design: lead lines

A design is a network of nodes and straight lines on the shade, in shape coordinates (around, and down the profile from the top opening to the bottom rim). The two rims are lines too. The pieces are the areas the lines enclose; a piece can be marked as a hole (no glass). Pieces only appear or go when lines are added or taken away: moving nodes never changes which pieces there are.

A move goes as far as it can towards where it was asked to go, and stops short where a line would cross another, a corner would get sharper than 30°, an inside corner wider than 200°, a line shorter than 3 mm, or a node closer than 1.5 mm to a line it isn't on (a node that is already past a limit may stay there, but not get worse). So however you drag, the pieces stay whole, with no overlaps, needle points or corners too tight to cut. Nodes on a rim stay on it; nodes on a mirror line stay on it.

After every edit, a group of lines cut off from the rest (a rim left on its own by the eraser, say) is joined to it by the shortest line that crosses nothing, and its copies: the area between would otherwise be a ring, which can't be a piece, and showed blank. Designs saved with such a blank are mended when they're opened.

Adding lines: where a new line crosses an old one they meet at a new node; nodes within a few millimetres of a new line move onto it rather than leave a sliver; a line end that doesn't reach another line is dropped. Then pieces left very small or with a needle corner next to the new lines join a neighbour (an old line between them goes). With symmetry every edit is made to every copy at once, so copies come out alike; a stamp is first cut back to its own share of the lamp (between the mirror lines either side, or half way to the next turned copy), so copies that would overlap meet edge to edge instead.

## Editing

The page is an editor: tools on the left (on phones in a bar at the bottom), the lamp filling the rest. Every tool and action has a key; `?` lists them. On a phone, holding a tool (or tapping the tool already in use) opens its settings in a small popup over the tool bar; a tap anywhere else, or Escape, closes it.

- **Select** (V) shows every node. Click a node, a line or a piece to select it (Shift, Ctrl or Cmd click, Ctrl+Enter, or "Add" on a phone adds to the selection); its copies show dashed. A drag that starts off the lamp, or a Shift-drag, draws a box that selects the nodes in it. Right-drag, Alt-drag or two fingers turn the view. Drag to move it: a node, both ends of a line, or every corner of a piece. Arrow keys move the selection, Page Up and Page Down push its nodes out or in. A line can be split (N, a new node in the middle) or curved (U, Shift+U the other way: it becomes a few short lines along an arc). A piece can become a hole or glass again (H) or be filled with smaller pieces, and two or more pieces next to each other merge into one (J): the lines between them go, and a node left in a straight line goes too. Two or more selected nodes merge into one (J), copies and all. The selection's toolbar has a caption under each icon. R evens out the selected nodes (each moves part way to the middle of its neighbours). Delete on a node keeps the pieces round it: a node between two lines is smoothed out, any other joins its nearest neighbour (as deleting a node does in a vector drawing app). Delete on a line or piece takes the lines away, joining the pieces round them; for a piece, all its lines go.
- **Draw** (D) is a pen, as in vector drawing apps: a click puts down a corner, a click and drag puts down a smooth node and pulls out its handles (a cubic Bézier through it, cut into short straight lines). A line runs from one line to another; Enter or a double-click finishes it. Clicking the first node again closes an outline instead, which works like a stamp. A click near a node lands on it, and a click just off the lamp lands on its edge or rim, so nothing is drawn off the shade. Left-drag doesn't turn the view while drawing (right-drag, Alt-drag, Shift-drag or two fingers do). Near a mirror line a node snaps onto it, and the copies show dashed while drawing. A bar over the view has Finish, Undo point and Cancel; Backspace and Escape do the same. Nodes along a curve have no ring, so a curve reads as one line.
- **Cut** (K) splits pieces along a straight line: click where it starts and where it ends. Each click snaps to a node, onto a line, or onto a mirror line; Escape starts over.
- **Stamp** (S) places a regular polygon: its outline becomes lines and the lines inside it go. Drag to stamp a row. With "Hole" (H) the stamped piece has no glass: across the top or bottom rim, with symmetry, holes give a petal, crown or scalloped edge.
- **Fill** (F): click a piece to fill it with smaller pieces: a number of them (6 by default), or pieces about a size across (Voronoi cells of evenly spread points, evened out by Lloyd's method; a piece on a mirror line gets mirror-image cells, with one on the line when the number is odd). [ and ] change the number or size. The lines a fill would add show dashed over the piece under the pointer before you click.
- **Sculpt** (B) pushes the surface out, in, or smooths it, with every symmetric copy alike (X switches, [ and ] change the brush); one stroke moves it about the strength set. While sculpting, the view shows the bare surface, finely and strongly shaded, with the lead lines on it, and the pieces are worked out when a stroke ends. The lines sit at shape coordinates, so they move with the surface; a piece across a bump can't be flat and is flagged. "Flatten sculpting" takes it all back off.
- **Erase** (E) takes away the lines under the eraser (the rims stay).
- **Lay out** (in the Panels settings) replaces every line with rows, columns or scattered pieces of the piece size. "Even out all the nodes" relaxes the whole design.

## How the glass is worked out

Every node sits on the shade (or pushed out or in by hand), then moves only in or out along the shade's normal, never sideways, so the pattern stays where it was drawn. The offsets are found by a few dozen rounds of least squares: each piece fits a plane to its corners, and each node moves towards the planes of the pieces round it, held back towards the shade (more so on a rim, which should stay round). A node where a piece's outline runs straight on (a T where another line meets it) isn't one of that piece's corners, so the piece needn't bend there. Same input, same result, and a small move makes a small change.

On a curved shade lead lines can't always give pieces that are perfectly flat: a piece whose corners stay further from flat than "Flat within" (1.5 mm by default) is flagged. Up to that, the solder takes up the difference (it closes gaps up to about 3 mm). On straight stretches (a drum, a cone), three pieces meeting at a point can't all be flat, so a brick or hexagon layout there is flagged; columns in line come out exact.

## Cutting back for gap and thickness

The pieces as worked out are one face of the glass (inside, middle or outside, as chosen). Each edge shared with another panel is moved in by `gap / 2 / cos(a / 2)` plus `thickness × tan(a / 2)` when the glass lies on the side the fold closes towards (or half that when the mesh is the middle of the glass), where `a` is the angle between the two panels' normals. Rim edges are not moved.

Sharp inside corners crack when the solder or lead around them heats and expands, so every inside corner is cut as a curve ("Round inside corners", 4 mm by default): the corner's own piece fills a little into the notch, and each piece pointing into the notch is rounded about the same centre with the gap taken off its radius, so the gap stays even. The radius is cut down to leave most of each edge straight; a notch narrower than 60°, or one that can't be rounded to at least 1.5 mm, is flagged instead (unless it bends less than 20° from straight).
