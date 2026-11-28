# svg panels

Turns a line drawing into filled panels: one closed `<path>` for every area the drawing's strokes enclose, with the strokes themselves left out.

- `geometry.js`: pure logic, no DOM, unit tested in `tests/unit/svg-panels.test.js`. Path parsing (all commands, including arcs), transforms, curve flattening, and the panel search.
- `worker.js`: runs the panel search off the main thread.
- `app.js`: the page. Reads the file with `DOMParser`, collects shapes (`path`, `line`, `polyline`, `polygon`, `rect`, `circle`, `ellipse`, and `use` references) with their transforms, and shows the input and output as images, so scripts in a file never run.
- `example.js`: the built-in example drawing.

## Method

1. Every shape is flattened to straight segments along its centre line, within 1/4000 of the drawing's size. Stroke width is ignored, so neighbouring panels share edges exactly.
2. Segments are split wherever they cross. With gap closing on, a point within the gap distance of another stroke is joined to it; merged points never spread wider than twice the gap.
3. Loose ends (overshoots, stray lines) are pruned, and the faces of the remaining planar graph are traced. Every bounded face is a panel. A separate drawing inside a panel becomes a hole in it (`fill-rule="evenodd"`).
4. The output keeps the source's `viewBox`, `width` and `height`. Coordinates are in the source's root coordinate system, with transforms applied.

## Saved data

Settings only (`sloppify:svg-panels:settings`: gap and fill). Drawings are never stored.
