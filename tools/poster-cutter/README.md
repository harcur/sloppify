# poster cutter

Enlarges one page of a PDF and cuts it into sheets that a normal printer can handle, with a live preview. The result is a new PDF with one page per sheet, with cut marks, glue lines and labels.

- `logic.js`: the geometry, with no DOM access (unit tested in `tests/unit/poster-cutter.test.js`)
- `preview.js`: draws the poster and the sheets on a canvas
- `source.js`: opens and draws PDFs, and talks to the export worker
- `export.js`, `export-worker.js`: write the resulting PDF, in a Web Worker
- `app.js`: the page

The source page is embedded once and shown through a different window on each sheet, so vector text and lines stay sharp.

## Libraries

Browsers can't draw a PDF onto a page's own canvas or write one, so this tool vendors two libraries in `vendor/`. They load only when a file is opened.

- [pdf.js](https://github.com/mozilla/pdf.js) 6.5.438 (Apache-2.0), files from `legacy/build/` and `wasm/` of the `pdfjs-dist` package: preview. The page's CSP blocks WebAssembly, so its JavaScript decoders for JPEG 2000 and JBIG2 images are included instead.
- [pdf-lib](https://github.com/Hopding/pdf-lib) 1.17.1 (MIT), `dist/pdf-lib.esm.min.js`: output.

The files are unchanged except that source map comments are removed.

## Known limits

- One page at a time.
- Protected PDFs are refused.
- Comments and form entries are left out, in the preview as well.
- Text in fonts that aren't embedded in the PDF depends on the fonts on the device. Unembedded Chinese, Japanese and Korean fonts may not show in the preview.
