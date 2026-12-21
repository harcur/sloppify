# svg panels

Turns a line drawing into filled panels: one closed `<path>` for every area the drawing's lines enclose. The lines themselves, at their full thickness, are left blank, like a silhouette of the ink.

- `geometry.js`: pure logic, no DOM, unit tested in `tests/unit/svg-panels.test.js`. Path parsing (all commands, including arcs), transforms, curve flattening, stroke outlines, gap closing and the panel search.
- `paint.js`: works out each element's stroke and fill from presentation attributes, simple `<style>` rules (tag, `.class`, `#id`), the `style` attribute and inheritance. Also unit tested.
- `layout.js`: lays panels out on fixed-size sheets (sheet mode), and builds the sheets SVG. Pure, unit tested in `tests/unit/svg-panels-layout.test.js`. `createPacker` lays out one *attempt* (an order of panels, a placement style, a window for sheet 1, whether later sheets keep the original layout, optionally a forced angle per panel), described as plain data so it can be sent to another worker.
- `search.js`: which attempts to try: fixed starts, then a genetic search. Runs in one thread (`searchSync`) or on several runners at once (`createOptimiser`). Pure, unit tested in `tests/unit/svg-panels-search.test.js`.
- `worker.js`: runs the panel search off the main thread, and coordinates the sheet search: it starts the pack workers, hands out attempts, keeps searching on request (Keep optimising) and draws the sheets.
- `pack-worker.js`: lays out attempts, one of 2 to 8 running at once (`navigator.hardwareConcurrency`). Each gets the panels once and builds its own rasters; the attempts and their scores are small messages, and a layout is sent back only when it beats the best so far. Same-origin module workers, so `worker-src 'self'` is enough. Where a worker can't start workers of its own, `worker.js` lays out the attempts itself.
- `app.js`: the page. Reads the file with `DOMParser`, collects shapes (`path`, `line`, `polyline`, `polygon`, `rect`, `circle`, `ellipse`, and `use` references) with their transforms and paint, and shows the input and output as images, so scripts in a file never run.
- `example.js`: the built-in example drawing.

## Method

1. Ink is every visible stroke and every fill except white ones (so a white background doesn't cover the drawing). Shapes with neither are ignored.
2. Shapes are flattened to straight segments within 1/4000 of the drawing's size, in the root coordinate system with transforms applied.
3. Gap closing: a loose line end whose visible edge stops within the gap of another line is extended to the nearest point on that line's centre line.
4. Every stroke becomes its outline at its own width (scaled by its transforms, unless `vector-effect="non-scaling-stroke"`), with its caps (butt, round, square), joins (miter with its limit, round, bevel) and closed loops as two rings. Fills keep their edges.
5. All outlines and edges are split where they cross, and the faces of the resulting planar graph are traced. A face is ink if an outline edge has the stroke's inside towards it, if it lies within half a stroke width of a centre line, or if it is inside a fill by that fill's rule. Every other bounded face is a panel. A separate drawing inside a face cuts a hole in it (`fill-rule="evenodd"`).
6. The output's `viewBox` covers every panel, including geometry outside the source's drawing area. When the source has a physical `width` and `height` (such as `210mm`), they are scaled with it, so shapes keep their real-world size.

## Sheets

For cutters with a fixed sheet or mat. Sizes are in millimetres internally; the drawing's real size comes from its root `width` and `viewBox` (CSS pixels when unknown) and can be overridden.

1. Sheet 1 keeps the drawing's own layout: of every position of the drawing on the sheet (with rotation on, also the drawing turned 90°), the one keeping the most panel area wins. The kept piece is moved to the top-left margin.
2. Every other panel goes to free space on the first sheet with room, or else onto a new sheet. With rotation on, each panel is tried at quarter turns of the angles where it's most compact (an edge of its convex hull lying flat); one too long for those is tried in 2.5° steps for a slant that fits, such as the diagonal. A panel that fits none of the open sheets that way is tried at every 15° on them before it goes to a new sheet, so small pieces find the gaps left.
3. Where it goes on a sheet, among the left-most free spot on every row: where its edge touches the most (other panels and the sheet edge) with a pull towards the top; the top-most spot; or where all panels placed so far span the smallest box. The last is an idea from [SVGnest](https://github.com/Jack000/SVGnest) by Jack Qiao (MIT); no code is taken from it.
4. Several layouts are tried within about 2 seconds, on every pack worker at once, in two phases. Fewest sheets first: three packing orders, later sheets keeping the original layout or not, the next-best positions for sheet 1, all placed top-most first (the fastest style); then a genetic search, modelled on SVGnest's. A population of the 16 best attempts so far; a child takes the first part of one parent's order and the rest in the other's, then mutates (neighbours swap, sometimes one panel gets a forced angle, another style, window or later-sheets choice). A quarter of the children instead take the panels that ended up on their parent's last sheet (all, or some of them) and place them first, so they claim room on the sheets before it. Children are bred one at a time, so no worker waits for a generation to finish, and the best attempts always survive. Then the best attempt is placed again in the other two styles, to make the last sheet as compact as possible. Fewest sheets wins, then least panel area left for the last sheet (the closer to emptying it, the better), then least of the last sheet used. A later sheet keeps the original layout only when a piece of at least 40% of the sheet fits.
5. *Keep optimising* (after the first result) carries on with the same search, in rounds of 1.5 seconds, each ending with the best attempt in the other styles; with own sheets per colour, the colours take turns. The preview and download update whenever a better layout is found; the progress line shows the layouts tried, the sheets and how much of the last sheet is used. *Stop optimising*, or any change of settings, ends it. With very few panels it stops by itself once every new attempt has been tried.
6. Free space is a grid of 1/400 of the sheet. Panels are drawn into it grown by half the spacing (round), so moved panels stay at least the spacing apart. Panels that kept their layout aren't spaced from each other. Rows that can't beat the best spot found at another angle aren't searched. Each sheet also keeps its longest free run per row and its free cells, so most positions and sheets are ruled out before the exact test, and sheet 1 with its kept panels is worked out once per window, not per attempt.
7. Output: one SVG in millimetres, sheets side by side, a group per sheet (`sheet-1`, ...), panel ids unchanged. Panels larger than a sheet go in a `too-large` group to the right.

## Colours

For cutting one colour at a time, such as glass or vinyl. The Colours view shows the panels in their original places; pick a colour from the palette and click panels (or Tab to them and press Enter) to give them that colour, again to take it away. Each colour's shade can be set to match the material. While you colour, nothing is recalculated: the result catches up when you leave the Colours view (or download), so the chosen colour and focus stay put. The Cutting view starts with all colours together, then steps through them one at a time, the other panels kept in their own colours at 30% opacity, with a download of that colour alone. In sheet mode it also shows where the panels sit in the drawing (for All colours, every panel), each numbered with its sheet when there's more than one. Sheets are numbered through the whole job, one colour's sheets after another, and every previewed sheet is captioned with its number. All colours shows every sheet together in one grid; the download keeps a row per colour.

- Output: a group per colour (`colour-1`, ..., `colour-0` for panels without one). Fill "by colour" uses the colours' shades.
- Sheets, *Colours on sheets*: **together** (default) packs all colours onto shared sheets; each colour step shows those sheets with that colour in full and the rest faint, and the download groups panels by colour within each sheet (`sheet-1-colour-2`). **Own sheets** lays each colour out on sheets of its own, one row per colour (`colour-1-sheet-1`, ...), the 2-second budget shared between colours, for a different material per colour such as glass.
- Colours are numbered by their place in the palette; removing one renumbers the rest.

## Opening from a link

Another tool can hand a drawing over in the link, after the `#`: `#svg=d.<deflated, base64url>` (or `p.` for plain UTF-8), written by `shared/handoff.js`. lamp panels does this with its pieces' outlines. A shape with `data-colour="#rrggbb"` colours the panel inside it, one colour group per colour, when the drawing has no colours saved here yet (lamp panels marks each piece with its glass colour this way). The part after `#` never leaves the browser. The drawing opens as if it were a file opened here (and is kept as the latest drawing, as any is); the link is cleared once read, so a reload doesn't open it again. One that can't be read says so. The tools share no saved state.

## Saved data

The latest drawing opened (`sloppify:svg-panels:drawing`: its text and file name), so a reload brings it back, until *Clear drawing* removes it; too large to store (browser storage holds about 5 MB) and it isn't kept. Settings (`sloppify:svg-panels:settings`: gap, fill, output, unit, rotation and sheet sizes in millimetres), and the panel colours of the ten drawings coloured most recently (`sloppify:svg-panels:colours`, keyed by a hash of the file and the gap setting). Nothing is ever sent anywhere. Drawings are never stored.

## Benchmark

`node scripts/bench-svg-panels.mjs` (dev only): drawings of random cubic curves in a frame, laid out on sheets smaller than the drawing, reporting the total sheets and the average share of the last sheet used. `--base <dir>` runs another version's `layout.js` and `geometry.js` in one thread, to compare; `--keep <ms>` carries on searching, as Keep optimising does.

Measured with 4 workers, against `main` before this search (20 drawings, 2 s each): the same 76 sheets, last sheets 54% used against 55%, in about 1.7 s against 2.5 s (the old final step ran over its budget). The sheet counts sat on plateaus that no packing order, style, window choice, finer angles or finer grid moved within 2 seconds. Given longer, Keep optimising does reduce them: one drawing went from 3 sheets to 2 in 60 s.
