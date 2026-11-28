# svg panels

Turns a line drawing into filled panels: one closed `<path>` for every area the drawing's lines enclose. The lines themselves, at their full thickness, are left blank, like a silhouette of the ink.

- `geometry.js`: pure logic, no DOM, unit tested in `tests/unit/svg-panels.test.js`. Path parsing (all commands, including arcs), transforms, curve flattening, stroke outlines, gap closing and the panel search.
- `paint.js`: works out each element's stroke and fill from presentation attributes, simple `<style>` rules (tag, `.class`, `#id`), the `style` attribute and inheritance. Also unit tested.
- `layout.js`: lays panels out on fixed-size sheets (sheet mode), and builds the sheets SVG. Pure, unit tested in `tests/unit/svg-panels-layout.test.js`.
- `worker.js`: runs the panel search and the sheet layout off the main thread.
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
2. Every other panel, largest first, goes to the top-most free spot on the first sheet with room, trying all four quarter turns when rotation is on, and otherwise onto a new sheet. Packing towards the top keeps the rest of each sheet in one piece.
3. A new sheet also keeps the original layout first when a large piece of the remaining drawing fits on it (at least 40% of the sheet).
4. Free space is a grid of about 1/250 of the sheet. Panels are drawn into it grown by half the spacing, so moved panels stay at least the spacing apart. Panels that kept their layout aren't spaced from each other.
5. Output: one SVG in millimetres, sheets side by side, a group per sheet (`sheet-1`, ...), panel ids unchanged. Panels larger than a sheet go in a `too-large` group to the right.

## Saved data

Settings only (`sloppify:svg-panels:settings`: gap, fill, output, unit, rotation and sheet sizes in millimetres). Drawings are never stored.
