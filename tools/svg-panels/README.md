# svg panels

Turns a line drawing into filled panels: one closed `<path>` for every area the drawing's lines enclose. The lines themselves, at their full thickness, are left blank, like a silhouette of the ink.

- `geometry.js`: pure logic, no DOM, unit tested in `tests/unit/svg-panels.test.js`. Path parsing (all commands, including arcs), transforms, curve flattening, stroke outlines, gap closing and the panel search.
- `paint.js`: works out each element's stroke and fill from presentation attributes, simple `<style>` rules (tag, `.class`, `#id`), the `style` attribute and inheritance. Also unit tested.
- `worker.js`: runs the panel search off the main thread.
- `app.js`: the page. Reads the file with `DOMParser`, collects shapes (`path`, `line`, `polyline`, `polygon`, `rect`, `circle`, `ellipse`, and `use` references) with their transforms and paint, and shows the input and output as images, so scripts in a file never run.
- `example.js`: the built-in example drawing.

## Method

1. Ink is every visible stroke and every fill except white ones (so a white background doesn't cover the drawing). Shapes with neither are ignored.
2. Shapes are flattened to straight segments within 1/4000 of the drawing's size, in the root coordinate system with transforms applied.
3. Gap closing: a loose line end whose visible edge stops within the gap of another line is extended to the nearest point on that line's centre line.
4. Every stroke becomes its outline at its own width (scaled by its transforms, unless `vector-effect="non-scaling-stroke"`), with its caps (butt, round, square), joins (miter with its limit, round, bevel) and closed loops as two rings. Fills keep their edges.
5. All outlines and edges are split where they cross, and the faces of the resulting planar graph are traced. A face is ink if an outline edge has the stroke's inside towards it, if it lies within half a stroke width of a centre line, or if it is inside a fill by that fill's rule. Every other bounded face is a panel. A separate drawing inside a face cuts a hole in it (`fill-rule="evenodd"`).
6. The output's `viewBox` covers every panel, including geometry outside the source's drawing area. When the source has a physical `width` and `height` (such as `210mm`), they are scaled with it, so shapes keep their real-world size.

## Saved data

Settings only (`sloppify:svg-panels:settings`: gap and fill). Drawings are never stored.
