# Project Decisions

Living record of decisions for **sloppify**, a local-first hub of tools and games. Update this file whenever a decision changes. Status: **hub built (first version)**. Tool and game design language comes next.

The name is deliberate: the site is openly AI-generated and says so up front.

## Purpose

A collection of web pages with utilities, games and similar tools people commonly use. Open source, no data ever leaves the browser, nothing is being sold. Plain, factual wording throughout; no marketing language.

Starter tools: **Sudoku** and **Interest rate calculator**.

Tools:

- **sign document** (`tools/sign-document/`): open a PDF or a picture of a document (PNG, JPEG, WebP), place a saved signature, draw with a pen, add text, or add a date, and save a signed copy. Dates start as today and are written the way the browser's own language and region write them (through `Intl`, not the site's language setting), in long, medium, short or ISO style; the date and style can be changed, and the style is remembered. Text and Date add where the page is tapped, or, from the keyboard, in the middle of the page in view. Signatures are made by drawing, by typing a name (shown in the device's handwriting-style font) or from a photo of a signature on paper (the paper is made transparent and the strokes take the ink colour); up to six are saved locally as small PNGs, in black or blue ink. Documents are never stored. Items are moved by dragging or with the arrow keys and resized with the corner square, buttons or plus and minus; undo covers every change. Any selected item can be put on every page at once (same relative spot, scaled with the page width), for initialling each page of a contract. Ticks and crosses for checkboxes are placed from the Signatures panel, in the ink colour, like a signature. Zoom (buttons stepping through 100, 150, 200 and 300 percent, in the tools panel on wide screens and the options sheet on phones) widens the pages for precise placement; they scroll sideways when wider than the screen and are drawn again at the sharper size. Pinching the pages zooms smoothly between 100 and 300 percent, keeping the spot between the fingers under them, and two fingers pan; the browser's own pinch zoom is held off there (`touch-action: pan-x pan-y`, and Safari's `gesturestart`), and on phones across the whole app screen once a document is open, so the tool row and top line never slide off screen. Pages are drawn again at the sharper size when the fingers lift. A second finger drops a drag or pen stroke the first one started. The browser's text size setting still applies. Documents with more than one page get a Go to page menu next to the zoom, and on phones the top line follows the page in view. A PDF's own form fields (text, checkboxes, radio buttons, choice lists) show as real inputs over the page and are saved into the file: values on the fields, a generated appearance for text in the WinAnsi range (other text is left for the viewer to draw, with `NeedAppearances` set), and any XFA dropped so viewers use these values. Signature fields and buttons aren't filled. The preview also draws annotations' appearances (stamps, notes, filled-in fields). On phones it's an app screen (`initPage({ app: true })`): the file name and page on top, the pages scrolling in the middle, and one slim row of icon tools with short captions at the bottom (Sign, Select, Pen, Text, Date, Undo, More, Save). Editing follows design tools: the selected item gets a small toolbar floating next to it (its text or date fields, smaller, larger, every page, delete) instead of a panel, and the document scrolls so the item and its toolbar are in view. The signatures are a slim strip that takes its own room above the tools, so the page shrinks instead of being covered; choosing another tool or tapping the page closes it. New signatures are made in their own sheet. Until a document is open, Open is the full-width bottom button; once one is open, Save sits at the end of the tool row instead of taking a row of its own, a deliberate exception to the app layout's full-width primary button so the document gets the room. The document's details, Save as PDF, Open another, Close document, Go to page and Zoom are in the options sheet (More). Wide screens keep a side panel. It says plainly that it adds a picture of a signature, not a certified digital signature.
  - **No PDF library.** pdf.js is over 1 MB, so the tool has its own small reader, preview renderer and writer, run in a Web Worker that only loads when a PDF is opened. The preview approximates text with similar system fonts and skips shadings, patterns and JPEG 2000, CCITT and JBIG2 images, saying so on the page; the saved file always keeps the original content.
  - **Saving** adds everything placed on a page as one transparent image, appended as an incremental update, so the original bytes are untouched (a cross-reference stream is written when the file uses one). Damaged files without a usable cross-reference table are written out again in full. Encrypted PDFs are refused. Pictures are saved as PNG or JPEG (matching the original), or as a one-page PDF.
  - **Size:** about 126 KB, within the 1 MB tool budget. The PDF half (about 57 KB with form filling) loads only in the worker, when a PDF is opened; the page itself is about 65 KB. It had its own exception (110, then 125, then 135 KB) until the tool budget was raised to 1 MB.

Games:

- **mines** (`tools/mines/`): the classic hidden-mines grid game under a generic name, since the familiar name is a trademark. Three board sizes (9×9/10, 16×16/40, 16×30/99), plus a mine density slider per size from 8% to 30% of the cells (default the size's own count); a change applies at once before the first move, otherwise from the next game, and records are kept per size and mine count (the default count keeps the plain size key, so older records still count). First move always opens an area, flags by right-click, long-press, flag mode or the F key, opening a number with all its flags placed opens its neighbours. Violet gem-like tiles over a warm cream field (deep plum in dark mode), gold flags, its own mine icon. Openings ripple outwards from the cell played, flags drop in and wave, a loss shakes the board and rings the mine that went off, a win sends a wave across the board plus confetti; all CSS and SVG, all off under reduced motion. On narrow screens it fills the screen like an app (`initPage({ app: true })`): counters on top, the board in the middle, Flag mode / New game / Options at the bottom, and an options sheet with board size, record, help and the footer's text and source link; the site menu stays as a floating button. A wide board is shown turned on its side. Saves the game in progress, the chosen mine count per size, plus wins and best time per size and mine count.
- **solitaire** (`tools/solitaire/`): the traditional patience game also known as Klondike. Turn over one or three cards (a setting that starts a new game), unlimited passes through the stock, unlimited undo, and once every card is face up the rest plays itself onto the foundations. Tap or click sends a card to the best place (a foundation first, then a column with cards, then an empty column; never a pointless move), dragging puts it where it's dropped, and on the keyboard Enter picks a card up and puts it down. Cream square cards on a deep teal felt, cobalt backs with a gold lattice; cards glide between piles and flip when turned up, a win sends suit-shaped confetti. Counts moves and time only. **Only fair, winnable deals:** random deals are sometimes impossible, which is no fun. The first fix dealt only games a full solver could win, but that solver sees the face-down cards, so its deals could hinge on one precise line that a player could only find by guessing. Now every deal is first won by `fairPlay()` in `solver.js`, a computer player that never looks at face-down cards: it plans with what's face up (searching up to 3,000 positions, with the stock counted as known since it can be gone through freely), stops each plan at the first move that turns a card over, and scores positions by cards turned up (deepest columns first), empty columns, cards home and cards out of the stock. A unit test checks it plans the same whatever is face down. It wins about 21% of random one-card deals and 14% of three-card deals, so deals take a few tries (median about 60–80 ms in Node, worst seen about 0.5 s); up to 150 are tried. It runs in a Worker, and the next deal is found ahead of time so New game is instant. The table ignores input while a deal is being found. **Hint** (button, or H) shows the next move of a winning line from the current position: the fair player's if it wins from there, otherwise the full solver's (up to 30,000 positions), all in the Worker. The card and where it goes get a mint outline, and the move is written in the status line ("Hint: 7 of clubs to column 1."). When the line needs a card from the stock, the hint names it ("turn over cards from the stock until the 5 of hearts comes up"), and if that card has already been passed it says so and to go round again. If no win is found, it says so and suggests undoing. Hints aren't counted or limited. Same app layout on narrow screens as mines (Undo / New game / Options at the bottom). Saves the game in progress with its undo history, plus wins, best time and fewest moves per draw setting.
  - **Legal check before building:** the rules are a 19th-century public-domain card game, and "solitaire" and "Klondike" are its generic names. The one live US registration for SOLITAIRE on game software found (Finger Arts, reg. 5124425) is a logo mark, a triangle in front of the word, which doesn't stop anyone using the plain word for the game; we use no logo, just the lowercase name. The earlier "THE KLONDIKE" registration is cancelled. "Klondike" stays out of the name and appears only as a tag and in the README. The card art is our own (own suit shapes, letters instead of court figures, own back), so nothing from a commercial deck or from any computer version of the game: no card backs, sounds, scoring system (no points, no "Vegas" scoring) or bouncing-cards win animation. Not a full trademark clearance; revisit if anyone objects.
  - **Free cell mode.** A second game on the same table rather than a new tool (one tool per job): Options has a **Game** choice, classic or free cell; the Turn over choice applies to the classic game only and is hidden while free cell is played, and the classic game keeps its last draw setting. Rules in `freecell.js`, with the same interface as `logic.js`, so the page swaps rule sets: four free cells (one card each) and four foundations on top, eight columns dealt 7, 7, 7, 7, 6, 6, 6, 6, all face up. Columns build down in alternating colours, any card fills an empty column, and a run moves together when (free cells + 1) × 2^(empty columns, not counting the one moved to) is at least its length, the same as moving it card by card. Cards don't come back off the foundations. A tap sends a card home, then onto a column, then to an empty column, then to a free cell (never a whole column to an empty one). Once every column is in order the rest plays itself, as in the classic game. **Deals:** every card is visible, so a deal the computer wins is fair; `freecell-solver.js` is a best-first search (cards home, cards sitting on lower cards, depth of the next cards needed, free cells and empty columns), sending cards nobody can need straight home. It wins 198 of 200 random deals within its 20,000-position limit (median about 4 ms in Node; all 200 within 100,000), and up to 20 deals are tried. Hint uses the same search (up to 40,000 positions) in the Worker. Records are kept separately (one card, three cards, free cell). The saved game says which game it is (`mode: 'freecell'`), and the store keeps `mode` next to `draw`; no schema change, since old saves are classic games.
  - **Name:** "free cell", lowercase and in two words, as the generic name of the game (Paul Alfille's 1978 patience, itself a variant of older games). No logo, no deal numbers from any computer version, no product's scoring, art or sounds. Not a trademark clearance; revisit if anyone objects.
- **sudoku** (`tools/sudoku/`): the 9 × 9 number puzzle. Kept under the name "sudoku": it is the common generic name for the puzzle almost everywhere, and the registered mark is a Japanese one for publications; we use the word only as the puzzle's name, with our own puzzles, design and text. Puzzles are generated in the browser in a Web Worker (`worker.js`, falling back to the main thread if a module worker can't start): a random full grid thinned in symmetric pairs while it keeps exactly one solution. Easy (at least 38 givens) and medium (at least 30) must be solvable with naked and hidden singles alone; hard goes down to 22 givens and retries until it needs more than singles. Pick a cell, then a digit from the pad or keyboard; picking the digit a cell holds clears it. Notes mode (or Shift with a digit) pencils in candidates, and placing a digit removes it from the notes around it. Repeats in a row, column or box are hatched and shake; no checking against the answer, so mistakes are found by the rules, not revealed. Undo (this visit only), and hints that fill the selected cell or the one with fewest candidates and lock it; best times only count games without hints. A calm "garden notebook" look: warm paper cells, faint sage boxes, hairline cell lines with slightly heavier sage box lines, an apricot selection with a thin terracotta ring, ink digits; givens are bold, hinted digits dotted-underlined, repeats hatched. Each pad button shows nine pips that fill as that digit is placed. Motion is quiet and never blocks input: digits settle in like ink, givens fade in outwards on a new game, highlights glide, a repeat gives a small shiver, a finished row, column or box catches a soft wash of light, and a solved board ripples once with confetti; all off under reduced motion. Same app layout as mines on narrow screens: counters on top, the board, then tools, a row of nine digits, and New game / Options. Saves the game in progress (including notes), plus solved count and best time per difficulty.

Tools:

- **interest calculator** (`tools/interest-calculator/`): four situations behind one switch. **Loan** (amount, rate, time in years or months, equal payments or equal principal, optional extra monthly payment): monthly payment, total interest, a table of the payment at the rate ±2 points, and what the extra payment saves. **Savings** (starting amount, monthly deposit, rate, time, interest added daily/monthly/yearly or never for simple interest, optional inflation): end amount, interest earned, value in today's money. **Pay off debt** (balance, rate, monthly payment): time to clear it and the month it's done, a table of larger payments, and a clear message when the payment never covers the interest. **Find the rate** (amount, payment, time, fees at the start and per month): the real yearly cost (effective rate, fees included) and the nominal rate. Sizes are made easy to grasp: a to-scale bar of principal against interest with shares, large amounts also in words ("about 188 thousand"), an "in perspective" list of plain comparisons (pay back 1.75 for every 1, years of payments that go to interest, interest per day, doubling time), and a yearly stacked bar chart (an image with a written summary, plus a year-by-year table). Every situation shows its formula and a not-financial-advice line. Everything runs month by month in `logic.js` (unit tested); payments and deposits fall at the end of each month. Numbers are typed and shown in the browser's locale; the parser accepts `250 000`, `250,000`, `1.234,5`, `4,5`, `250k`. On phones the main result stays pinned under the header while it's scrolled out of view. Saves the chosen situation and what was typed in each, as typed.

Tools:

- **work and rest timer** (`tools/work-rest-timer/`): alternating work and rest intervals under a generic name, since the best-known name for the method is a trademark. Presets 25/5, 50/10, 90/20 or custom lengths, a long rest after a set number of rounds, optional auto-start. An SVG hourglass whose sand drains with the time (levels follow the square root of time left, like a real glass) and turns over when a phase ends; sand colour marks the phase (warm for work, cool for rest), always next to the written phase name. Sounds are generated with the Web Audio API, no audio files: three calm (chime, singing bowl, rising notes) and two harder to miss (beeps, alarm), chosen separately for the end of work and the end of a rest, each with its own volume slider; changing either plays the sound, so there are no play buttons (saved data schema 2 split the old single volume). Every alert can be switched on or off on its own, sound included (the sound choices are kept but greyed out while it's off). Alerts: a soft glow from the screen edges (2.4 s fade, low contrast, never a flash; a still tint under reduced motion), vibration, and a system notification when the page is in the background. On phones it fills the screen like an app: phase and round on top, the glass and time in the middle, Start/Pause full width at the bottom with Reset, Skip, Minimal and Settings under it; the settings live in the options sheet. A minimal view shows only the glass and one button, with no ticking numbers and no falling grains, since running motion can be distracting; the sand levels alone show time passing. The screen stays on while the timer runs (Screen Wake Lock API, switchable, on by default, hidden where unsupported). Saves settings, the timer (a running timer carries on after a reload), work sessions today and the minimal view.

Tools:

- **random numbers** (`tools/random-numbers/`): whole numbers in a range (From/To, typed; a backwards range is swapped), how many (1 to 100, stepper or typed), no repeats, sort. Up to four numbers show as large tiles in the tool colour, more as a numbered list that scrolls inside the result area, with their sum. A new pick flickers in grey for about half a second, then the numbers pop in and the result frame flashes, so a fresh pick is visible even when the number is the same; off under reduced motion. Copy puts the numbers on the clipboard. On phones Pick and Copy are pinned to the bottom of the screen. Uses `crypto.getRandomValues`. Saves the settings and the last 20 picks. No preset ranges (dropped after the mockup). Picking people or items from a list, dice, a wheel and similar will be separate tools rather than modes of this one.

Party:

- **pick a person** (`tools/pick-a-person/`, category `party`): five ways to pick from a group around one screen. **Bottle**: the phone lies in the middle of the group; tap, press Spin or flick the bottle, and it stops pointing at someone (with names, they sit around the edge in list order, each in a faint sector of their colour with a line between neighbours; without names, clock ticks mark the hour it points at). **Fingers**: everyone holds a finger on the screen; read with touch events, which list every finger on the screen each time, so a missed lift can't leave a finger stuck; once they hold still a two-second countdown runs and the result shows under the fingers (one person, teams with a letter each, or an order); a lifted or added finger restarts it. It needs a touch screen: an earlier fallback that placed the players in a circle and picked from them was dropped, since without fingers it only repeats the other modes. **Wheel**: one segment per player, optionally taking each winner off for the next spin. **Straws**: one straw per player in a paper cup; the straws fan out from one point low in the cup like a hand of cards, thicker the fewer there are, and the cup is cut to fit the fan (it stays in front, so a drawn straw slides out from behind its rim); a tap goes to the nearest straw, up to about a fingertip (24px) beyond its edge, while the straw buttons stay for keyboards and screen readers; a fan that stays on screen leaves 30 straws too thin to tap reliably, so **Draw for me** draws a random straw for whoever holds the phone (the same as tapping one, since nobody can tell them apart, and the large target the small ones lack); the phone goes round and each person taps one straw until someone pulls out the short one. No names or turns: whoever holds the phone drew it, and after a long straw the straws wait a moment so nobody taps twice. **Teams**: by number of teams or players per team, sizes differ by at most one, copyable. Players are a number (2–30) or a saved list of names; modes that need names fall back to numbers. Every result is picked with `crypto.getRandomValues` (rejection sampling, Fisher–Yates) before its animation starts, and every reveal can be skipped. Each mode has its own deep stage colour; players share ten bright colours with dark text, and teams also get a letter. Optional vibration, no sound. The finger mode is a well-known party mechanic with many independent apps; we don't use any app's name or copy its look (we use square gems and dashed rings on a striped stage, not glowing circles on black).

Tools:

- **todo list** (`tools/todo-list/`): kept deliberately simple; a feature that made it harder to use was left out. Several lists (a column on desktop; rename by editing the list's title), add from one field at the top (new tasks go on top), tick to finish. Finished tasks fold into a collapsed "Done" section with "Clear done", which replaces filters. Tap a task to open its details in place: text, due date, note and one level of steps; Escape closes them. One "important" star instead of priority levels. Reorder by dragging the handle (mouse, pen or touch) or with the arrow keys on it. Deleting a task, clearing done tasks or deleting a list never asks first; an Undo bar appears for 8 seconds instead. Due dates show as Today, Tomorrow, Overdue or a short date from `Intl`. Left out to stay simple: sorting, filters, search, priority levels, reminders, recurring tasks. On phones it's an app screen (`initPage({ app: true })`): the lists as tabs on top, the tasks scrolling in the middle, and the add field with New list and Options at the bottom; Delete list is in the options sheet there. Saves all lists automatically.

Tools:

- **stream overlay** (`tools/stream-overlay/`): generative art overlays for streaming, under a generic name (no streaming software is named, since those names are trademarks). The user marks zones (camera, chat, game, alerts, info panel, buttons, other) that are never drawn themselves: each one bends a shared field that the art reads, so flat zones look three dimensional. Effects per zone: raised (art bends around it, drop shadow), sunken (art spirals in, inner shadow), orbit (swirl and rings), paint splash (splats and drips), gravity (pieces pile on the top edge and slide off), and for art streams tape (torn see-through tape on the corners), brush strokes (dry brush with bristle streaks), sketch (overshooting pencil construction lines and hatching), watercolour (layered washes with pooled rims), plus vines and glitch, or a plain window. Art styles: draped lines (hidden-line removal), flow lines, contours, wireframe mesh (a grid lifted by the field), halftone dots, stippling (random dots packed by shading), tile mosaic (tiles that twist with height and shrink on slopes), brush dashes (short strokes along the flow), pen hatching, or effects only; eight palettes, or custom colours (background, frames and four art colours, starting from the palette on screen), carried in the design and its link so browser sources need no storage; custom colours can be saved as named colour profiles (up to 12, kept in this browser under the tool's `profiles` key, reusable in any layout); the last change is saved on `pagehide` as well as after a short pause; four starting layouts (gameplay, just chatting, break screen, art stream, the last with a canvas zone kind for the drawing area); links store list indexes, so new kinds, effects and styles are only ever appended, keeping old links valid; detail, reach and fill settings; a seed for new patterns. Each zone's content sits either on top of the art (chat) or under its torn, rough edges and optional frame (camera). Output is two transparent layers: back (under all content) and front (only the art over zones whose content sits under it). Both download as PNG, or load as browser sources from `view.html#back.<design>` / `#front.<design>`, where the whole design is encoded in the link after the `#`, so it's never sent to the server. Drawing runs in a module Web Worker on OffscreenCanvas, falling back to the page. Saves the design locally. The editor (second design, after the options outgrew one long column): the stage is the editor. The selected zone gets a small toolbar next to it, like sign document's (effect, content under the edges, duplicate, remove); on phones it docks under the stage. An Edit / Preview switch (P) hides outlines, handles and the toolbar and shows the zones' content as dark video blocks; in preview the stage shows the whole scene, the back layer or the front layer alone, holding Space peeks at the preview, and full screen (F) shows it at full resolution, through the Fullscreen API or a fixed layer where that's missing. Removing is one step from the zone's toolbar, its row in the zone list or the Delete key, with no confirmation: a toast offers Undo, and Ctrl+Z / Ctrl+Shift+Z undo and redo any change (50 steps, this visit only). Settings are three tabs by how often they're used: Zones (the list with add and remove, then the selected zone: effect as a grid of named buttons with its hint, content over or under, strength, and shape, position and kind folded away), Art (style, colour swatches, detail, reach, fill) and Use it (downloads, links, steps, then canvas size and starting layouts, the one replace-everything action, behind a confirmation). On phones it's an app screen: the state on top, the stage, the open tab's controls scrolling in their own area, and a tool row (Zones, Art, Preview, Use it, More); tapping the open tool again closes it and the stage grows. Canvas size and starting layouts are in the options sheet there.
  - `view.html` is the one page that doesn't call `initPage`: it's output for streaming software, so it has no header, footer, first-visit notice, storage or service worker, and a transparent background. It keeps the same CSP.
  - Size: about 110 KB, within the tool budget. The renderer (ten styles, twelve effects and the layer compositor) is most of it, and runs in a worker.
  - Static art for now; animating the browser source layers is a possible follow-up.

Tools:

- **svg panels** (`tools/svg-panels/`): takes one SVG line drawing and returns one SVG where every area the lines enclose is its own filled `<path>` (`panel-1`, `panel-2`, ... ordered from the top). The lines themselves are left blank at their full thickness, a silhouette of the ink: each stroke is turned into its outline with its own width, caps and joins, filled shapes count as ink too (except white fills, so a background rectangle doesn't cover everything), and panels are what no ink covers. Loose ends and stray lines are therefore cut out of panels rather than ignored. Curves are flattened to straight segments within 1/4000 of the drawing's size. A gap setting (off, small, medium, large: 0, 0.2%, 0.6%, 1.5% of the drawing's diagonal) extends line ends whose visible edge stops that close to another line; it works on centre lines before outlines are built, so a thin line's two edges can never be merged into each other. A separate drawing inside a panel cuts a hole in it (`fill-rule="evenodd"`). Styles are read from attributes, simple `<style>` rules and `style` attributes with inheritance, without a browser style engine (the page's CSP would block a file's own `<style>`). Fill is varied light colours or one grey. The search runs in a Web Worker; input and output are shown as images so scripts in a file never run. Saves settings, the panel colours of the ten most recently coloured drawings (keyed by a hash of the file), and the latest drawing opened, so a reload brings it back until it's cleared (Clear drawing); a drawing too large for browser storage isn't kept. Nothing is ever sent anywhere. Colours: panels are painted with numbered colours in a Colours view (click, or Tab and Enter), and a Cutting view steps through one colour at a time with a download of that colour alone, for cutting glass or vinyl colour by colour; the output has a group per colour. In sheet mode, colours share sheets by default (each colour step shows them with that colour in full, the rest faint; panels grouped by colour within each sheet), or each colour gets sheets of its own (Colours on sheets: own sheets). Sheet mode, for cutters with a fixed sheet or mat: sheet 1 keeps the drawing's own layout (the position keeping the most panel area, also tried turned 90°), panels that don't fit move into free space on sheets already in use, else onto new sheets packed towards the top so the rest stays in one piece; with rotation on they may turn to any angle (quarter turns of their most compact angles, or a slant when only that fits). Several layouts are tried within about 2 seconds: first for the fewest sheets (packing orders, later sheets keeping the original layout or not, shuffles), placing top-most first; then the best order again, placed so all panels span the smallest box (an idea from SVGnest by Jack Qiao, MIT; no code taken) or nestled against neighbours, for the most compact last sheet. SVGnest itself was considered and not used: its workers start from eval and blob URLs, which the CSP blocks, and it can't keep the drawing's original layout. A layout still running is abandoned when settings change, so changes never queue up. Exported as one SVG in millimetres with a group per sheet. The page shows one large preview at a time, kept in view on desktop. Kept deliberately to one input and one output so it can grow later (for example keeping curves, or exporting panels separately). It's more specialised than most tools here (guidelines 1.2), accepted because files people draw are exactly what they'd rather not upload to a random converter.

## Core principles

1. **No data is sent anywhere.** Zero external requests: no CDNs, no remote fonts, no analytics, no telemetry. System fonts and self-hosted assets only.
2. **All data is stored locally** in the visitor's browser.
3. **Everything can be exported, imported and reset**, across all tools at once. Each tool's data can also be reset on its own.
4. **Open about AI.** The site states clearly that it was made with AI and that it never shares data.
5. **Every page links to its source code** on GitHub.
6. **Mobile and desktop are both first-class.** Every page has a deliberate mobile layout and desktop layout, not just a stacked fallback. On phones every tool and game feels like an app: it fills the screen, with its main actions at the bottom within thumb reach. Smooth and responsive.
7. **Accessible:** WCAG 2.2 AA, full keyboard and screen reader support.

## Architecture

- **One site, one origin.** Required so one export/import/reset covers every tool (browser storage is per origin).
- **Plain HTML/CSS/JS, no build step.** The source in the repo is exactly what runs, so code links show real, readable code. ES modules for sharing code between pages.
- **Each tool is its own page** in its own folder.
- **Offline via service worker.** The hub and shared files are cached on first visit; each tool page is cached when first opened. The site is installable (web app manifest).
- **Hosting: GitHub Pages** at `harcur.github.io/sloppify/` (no custom domain). Code hosted on **GitHub**.
- **Deployment:** on every push to `main`, right away and without waiting for any test (for quick iteration), GitHub Actions collects only the site files (dev tooling, tests and docs never ship) and publishes them both ways, so either Pages setting works: it pushes them to the `gh-pages` branch and asks GitHub to build it (for "Deploy from a branch", `gh-pages`, `/ (root)`), and it deploys them directly (for "GitHub Actions"). Pushes made by the workflow's own token don't start a branch build by themselves, hence the explicit build request.
- **All internal links and asset paths are relative**, so the site works both at a project subpath (`user.github.io/sloppify/`) and on a custom domain.
- **Content Security Policy via `<meta>` tag** on every page (`default-src 'self'`), since GitHub Pages can't set custom headers. This makes the browser itself block any external request, enforcing the zero-requests rule.

### Repo layout

```
/
├── index.html, hub.js, hub.css   Hub page
├── hub-order.js                  Hub ordering logic (pure, unit tested)
├── tools.json                    Tool list for the hub, generated
├── sw.js                         Service worker
├── manifest.webmanifest, icon.svg
├── shared/
│   ├── config.js                 Repo URL, branch, language
│   ├── page.js                   Page shell: header, menu, footer, notice, recents, favourites
│   ├── storage.js                Namespaced storage, migrations, export/import/reset
│   ├── backup.js                 Export download
│   ├── dialog.js                 Accessible modal dialogs
│   ├── sheet.js                  Options sheet for app pages on phones
│   ├── toast.js                  Status messages, with an optional action (Undo)
│   ├── strings.js, i18n.js       Shared strings and lookup
│   ├── dom.js, icons.js          DOM helper and inline icons
│   ├── theme-boot.js             Applies the saved theme before first paint
│   └── base.css                  Tokens and shared components
├── tools/<id>/                   One folder per tool: tool.json, index.html, app.js, strings.js, style.css, README.md
├── tools/categories.json         Hub categories
├── scripts/tools-index.mjs       Generates tools.json from every tool.json (dev only)
├── tools/_template/              Starting point for new tools (not deployed)
├── tests/unit/, tests/e2e/       Dev only, never deployed
├── .github/workflows/ci.yml      Tests, license check, deploy
├── LICENSE, LICENSES/, REUSE.toml
└── docs/DECISIONS.md
```

### Offline caching

- On install, the service worker caches only the hub and the shared files. Each tool page is cached the first time it's opened, so nothing is loaded up front no matter how many tools exist.
- Network first, falling back to the cache when offline or when the network takes over 3 seconds. This is what makes updates silent.
- An unvisited page opened offline shows a short explanation.

### Data migrations

- Each tool declares a schema version and a `migrate` function when it opens its store. Migration runs on the tool's own page, so the hub never loads tool code, and an imported backup is upgraded the next time each tool is opened.
- If migration fails, or the data is from a newer version, the tool's data is left untouched and the page offers to export it and reset that tool. This is the only case where users see an update notice.

## Tool manifest

Each tool describes itself in `tools/<id>/tool.json` (name, description, category, tags, license); the folder name is its id and path. Categories live in `tools/categories.json`. GitHub Pages can't list folders, so the hub can't discover tools at runtime: `scripts/tools-index.mjs` (`npm run tools`) generates `tools.json` from the per-tool files. CI fails if the committed file is out of date or a config is invalid, and the deploy regenerates it before publishing. Folders starting with `_` are skipped.

`tools.json` lists every tool with: id, name, description, tags, category, license, path. It is used by:

- the hub, to render cards and power search
- the service worker, to know what can be cached
- code links, to build each tool's GitHub folder URL

Designed so advanced search (filters, fuzzy matching, sorting) can be added later without restructuring.

## Hub page

- **Card grid with simple text search** for now (matches name, description, category, tags). Every word must match. Case and accents are ignored, and a word of 4+ letters may have one typo (a wrong, missing or extra letter, or two letters swapped) against the start of a word. Exact matches are listed before typo matches.
- Search placeholder: "Find a tool or game".
- More advanced search will be added as the number of tools grows.
- **Favourites and recents only change the order of the cards.** One grid, split by thin labeled separators (a mono label followed by a 1px line): `favourites` (ordered by most recent use), `recent` (last 4 used that aren't favourites), `everything else` (alphabetical). Separators only appear when there's more than one group; a first-time visitor sees one plain grid.
- **Searching** replaces the groups with one flat list of matches.
- **Favouriting:** an outline star button on each hub card (filled when active, labeled e.g. "Add sudoku to favourites"), plus a favourite option in the menu on each tool page.
- **Recents** are recorded by the shared page script whenever a tool page opens.
- **Remembers between visits:** the search text and scroll position, stored under `sloppify:hub:*` and included in export/reset like everything else.
- Each card shows its category as a colored top edge **and** a written label, so color is never the only signal.
- **Mobile:** single header row, search below it, two-column card grid (one column on very narrow screens).
- **Desktop:** content centered with a max width (~1100px), header and search pinned at the top while scrolling, grid adds columns as width allows (cards ~240px minimum). A category sidebar can be added later when there are enough tools to justify it. To be tested.

## Data storage

- Every key starts with a site prefix, `sloppify:`, then is namespaced per tool: `sloppify:sudoku:*`, `sloppify:interest-calculator:*`. Site-wide settings use `sloppify:hub:*` (theme, notice seen, etc.).
- Export, import and reset only ever touch keys with the `sloppify:` prefix. This matters on GitHub Pages, where all of an account's project sites share one origin and therefore one storage space.
- All storage access goes through `shared/storage.js`, never directly from tools. If a tool needs IndexedDB for larger data, the shared layer must still include it in export, import and reset.

### Export format

One JSON file for the whole site:

```json
{
  "format": "sloppify-backup",
  "formatVersion": 1,
  "exportedAt": "2026-10-01T12:00:00Z",
  "tools": {
    "hub":    { "schemaVersion": 1, "data": { } },
    "sudoku": { "schemaVersion": 1, "data": { } }
  }
}
```

Each tool owns its schema version and provides migrations so older backups can be imported.

### Import

- **Replaces all existing data.**
- Always shows a confirmation first, with a one-tap option to export current data before replacing.
- Validates the file before touching existing data; an invalid file changes nothing.

### Reset

- Clears all site data after confirmation, with the same "export first" option.
- A full reset also clears the "notice seen" flag, so the first-visit notice shows again.
- **Per-tool reset:** on a tool page the data menu also offers "Reset <tool> data", next to Reset everything. It clears only `sloppify:<tool-id>:*` (saved progress, records, settings, schema version), with the same confirmation and "export first" option. Hub data (favourites, recents, theme) and other tools are kept.
- After a reset or import the page reloads, and storage refuses writes until it does (`freeze()` in `shared/storage.js`), so a tool that saves on `pagehide` can't write back the data that was just cleared.

## Data menu

- A small menu on **every page** containing: back to hub and add/remove favourite (tool pages only), theme toggle (system / light / dark), Export, Import, Reset <tool> data (tool pages only) and Reset everything.
- Implemented once in `shared/page.js` so all pages behave identically.
- **App pages** (every tool and game, `initPage({ app: true })`; only the hub is a plain page): on narrow screens the header shrinks to the menu button alone, floating top right, so the game can fill the screen. The footer is hidden there and its text and source link move into the page's options sheet (`shared/sheet.js`), which also holds the page's settings and help. Layout on phones: state on top, the main thing in the middle, the primary action full width at the bottom with secondary actions under it. Details in `docs/TOOL-GUIDELINES.md` 4.1.

## AI and privacy disclosure

Tone: personal, plain and honest, in the developer's own voice. No marketing phrasing (e.g. avoid "Made with AI").

- **First-visit notice**, shown as a **modal dialog that must be dismissed** (native `<dialog>` with `showModal()`, focus moved into it and returned afterward, closable with its button or Escape; both count as dismissed). Remembered locally:

  > Not hand-coded at all, just generated with AI by a dev with no greed behind it. No ads, no tracking, and no server, so I couldn't collect your data even if I wanted to. Everything here is free to copy.

- **Footer on every page**:

  > AI-generated, no greed involved. No ads, no tracking, your data stays in this browser.

  Followed by the page's license and a source link with the GitHub icon (official `mark-github` from GitHub's Octicons, MIT, vendored as inline SVG; a generic code icon is used until then).

## Updates

- **Mostly silent.** New versions install in the background and apply on the next visit.
- A notice is shown **only** when an update is incompatible with the visitor's stored data and cannot be migrated automatically. The notice offers an export before continuing.
- Breaking data changes should be avoided; migrations are the default.

## Testing

The site itself has no build step and no dependencies. Test tooling is dev-only and runs in CI; none of it is deployed.

- **Unit tests** for shared code (storage, export/import/reset, migrations, i18n) with Node's built-in test runner (`node:test`), no extra dependencies.
- **Browser tests** with Playwright on mobile and desktop viewports, in Chromium, Firefox and WebKit. In CI each of the five browser setups is its own job, running in parallel and installing only its own browser.
- **Browser tests are deferred, for quick iteration.** Pull requests run only the unit tests and the licence check (seconds). Browser tests run in full on `main`, alongside the deploy, which doesn't wait for them; a failure shows on that commit and is fixed in the next change. They can also be run by hand (workflow_dispatch). Locally, `npm run test:changed` uses `scripts/affected-tests.mjs` to run only the specs a change touches: a tool's folder maps to `tests/e2e/<id>.spec.js`, hub files to the hub spec, docs to nothing, and anything shared or unknown to everything. A single `test` check sums up the unit tests and all browser jobs, so the check name stays stable.
- **Accessibility checks** with axe-core on every page, in light and dark mode, in Chromium (desktop and mobile) only: axe checks what the page says, not how an engine draws it, and it's the slowest step. Any WCAG AA violation fails the build.
- **No-external-requests check:** browser tests fail if any page makes a request outside the site's origin.
- **License check:** REUSE lint.
- Every new tool must come with tests.

## What tools belong

`docs/TOOL-GUIDELINES.md` collects every rule a tool follows, from this file and elsewhere, into one guide with a checklist. Decisions it adds: self-contained with nothing that goes stale (no live data such as exchange rates or weather), a common everyday use, low stakes, no trademarks or one-to-one copies of existing games or apps, and per-page size budgets enforced by `tests/unit/budget.test.js`. The per-tool budget started at 60 KB and was raised to 100 KB once tools grew richer (pick a person, a party tool with five modes, is about 75 KB): games and party tools carry their own art and animation, and 100 KB is still small for a page that loads once and is then cached. It was then raised to 1 MB, so tools that genuinely need real code (a PDF reader, an engine) don't each need an exception. The 1 MB is a ceiling, not a target: tools still shouldn't waste bytes, most should stay well under 100 KB, and heavy parts should load only when used (`docs/TOOL-GUIDELINES.md` 2.1).

### Lamp panels

`tools/lamp-panels` turns a lamp shade shape into flat glass panels and prints the pieces to cut. Recorded here because it is unusual:

- **Niche use.** It is a hobby tool for stained glass, not an everyday one. Accepted because it is self-contained, low stakes, and something people otherwise do by hand with paper and patience.
- **Size.** About 300 KB, well over the usual size for a tool but inside the 1 MB ceiling, so no exception is needed. The 3D view, the panel solver and the pattern layout are written by hand without libraries; a 3D library alone would be larger than the whole tool. The 3D view uses Canvas 2D, not WebGL. The pieces are worked out on the page, every frame while something changes (about 50 ms for a few hundred pieces), not in a worker: a worker's answer lags behind the pointer and arrives out of step, which made editing feel jittery.
- **Name.** The style it helps with is often called after a famous maker, which is a trademark; the tool and its strings use generic words (lamp, shade, glass panels) instead.
- **Method: lead lines.** A design is a network of nodes and lines drawn on the shade, and the pieces are the areas between them, as a glass artist draws a cartoon. Pieces only appear or go when lines are added or taken away (draw, stamp, fill, erase, delete); moving nodes never changes which pieces there are, and a move stops short where lines would cross or a corner, line or gap would get too small or an inside corner too tight to cut. Nodes then move only in or out along the shade's normal to make each piece as flat as they can; what is left over is flagged against a tolerance ("Flat within", 1.5 mm) that solder takes up. This replaced a model where every panel had an orb and a labelling of the surface decided the panels: there, dragging re-solved everything, so panels appeared, vanished, overlapped and grew spikes while editing. The old orb engine is kept only to generate the layouts and to convert designs saved before lead lines, once, when they're opened.
- **What can't be flat.** On a straight stretch (a drum, a cone) three pieces meeting at a point can't all be flat, so a brick or hexagon layout there is flagged; columns of pieces in line are exact.
- **Editor first.** Like sign document: tools with icons and keys beside the lamp, the selection's own toolbar over the view, and on phones a bottom bar with the settings in the options sheet. Select shows every node; a node, a line or a piece can be selected and dragged, and the same tools work on several at once. Symmetry applies to every edit, with copies made together so they come out alike. On phones, holding a tool (or tapping it again) opens that tool's settings in a small popup over the bar, so the brush size and the like are one gesture away instead of in the options sheet.
- **The lamp fills the window on desktop.** In the first editor the view sat in the page's `.wrap` beside a side panel of tabs, so it was small and the settings were hard to find. Now, from 720 px, it is laid out like a drawing app: the view fills everything under the site header, with the tools in a strip on the left, a bar on top (status, Undo, Redo, the Panels, Shape and Pattern buttons, Help), the tool in use's settings floating beside the tools (its help folded under "How it works") and the chosen settings floating on the right. The lamp centres in the space between the boxes. The page doesn't scroll, so the site footer is hidden there and its text and source link are in the Help dialog. A deliberate exception to content in `.wrap`; phones keep the app layout (bottom bar, options sheet).
- **Sculpting.** A brush (raise, lower, smooth, with every symmetric copy alike) pushes the surface in and out on a 96 × 48 grid around the profile, smoothed with Catmull-Rom; lines sit at shape coordinates, so they follow the surface. Dabs go down a quarter of the brush apart and each adds its share, so a stroke (or a click) raises the middle by the strength set (4 mm by default); stacked whole dabs had made a stroke raise four times that. While sculpting the view shows the bare surface, shaded hard, with the lead lines drawn on it as wires: the pieces, shaded flat, hid the bumps being made. The pieces are worked out when the stroke ends.
- **Draw is a pen.** Click for a corner, click and drag for a smooth node with handles, as in vector drawing apps; the curve is a cubic Bézier cut into short straight lines. An earlier version smoothed a curve through clicked points (Catmull-Rom), which bent lines nobody asked to bend, and left-drag turned the view, which mixed up with drawing; now left-drag never turns the view while drawing. Clicks just off the lamp land on its nearest visible edge or rim (searched on the view's picking mesh, then bisected to the edge), never off the shade. The drawn line snaps by only 1.5 mm (more at an open line's ends, to land on the line clicked): snapping by several millimetres pulled a curve onto old lines it passed near, so outlines lost whole stretches, and in different ways for different copies. 1.5 mm also keeps any new line long enough to cut back for the gap.
- **The pen's magnet.** A click on a line used to land some way along it, or at its end: the point was found by casting the pointer onto the shade and taking the nearest point of the line there, and where the glass stands off the shade (or through the top opening) that hit is somewhere else on the lamp. Now the point along the line is worked out on screen, on the line as drawn (corrected for perspective), and shown there. Snapping is a magnet that can be turned off (Q, or Ctrl or ⌘ held): nodes, lines, mirror lines, and guides in line with the last point, round the lamp or straight up it (lamp shades are full of rings and ribs). A marker shows what a click will snap to before it's made. Handles snap to the tangent of the line or curve their node sits on (and to round the lamp and straight up it) within 8°, so a new curve can leave or meet an old one smoothly; the tangent shows as a guide.
- **Outlines across a mirror line.** A stamp or drawn outline is cut back to its own share of the lamp so copies meet edge to edge. Where it crossed one edge of its share into the neighbour's, both copies are cut along the same line, so that line goes and the two halves make one piece (a heart on a mirror line is one heart). Where it crossed both edges, only the mirror line nearest the outline's middle loses its line; the other stays, so the copies don't join all the way round into a ring (a wide heart drawn on a mirror line was split down its middle, and half of it looked gone). The pen snaps onto a mirror line within 10 px, and shows the copies dashed while drawing, since an outline a few millimetres off the line is cut back and mirrored into a notch. The lines an outline lays down are marked as it goes, so they stay even where snapping moved them off the exact outline.
- **Merge.** Selected pieces next to each other merge (J): the lines between them go, and with them nodes left in a straight line. The selection's toolbar has a short caption under every icon, since icons alone didn't say what they did.
- **Nodes and lines as in a vector drawing app.** Select works like Inkscape's node tool: a drag that starts off the lamp, or with Shift, draws a box that selects the nodes in it; Shift or Ctrl click adds; dragging anything already selected moves the whole selection, and the item under the pointer is found with a wider reach than a click so a drag never drops it. The view turns with right-drag, Alt-drag or two fingers (on touch, a drag off everything still turns it). Selected nodes merge into one (J), at their middle, on their rim if one is on a rim; nodes on two rims never merge, and a merge that would cross lines is refused. Delete on a node keeps the pieces round it: a node between two lines is smoothed out, any other joins its nearest neighbour (along the rim, for a rim node), instead of taking its lines and joining the pieces. Copies a mirror maps onto each other meet in the middle, so merging across a mirror line stays symmetric.
- **A curve is one line.** Curves (the pen's, Curve's) used to be many short lines whose nodes could each be grabbed, so bending one meant dragging its points one at a time. Now a curve is edited as one line with two handles, as Inkscape's node tool edits a Bézier segment: a click selects all of it, a drag bends it where it's grabbed with its ends held (Inkscape's curve drag, which moves the nearer handle more), the handles can be dragged, and an end's handle moves with it so the curve keeps its shape. Onshape edits arcs and splines much the same way (drag the curve, drag its handles or end points). Underneath it stays short straight lines through points marked `cv`, so pieces, cutting, solving and every check work unchanged; the curve is fitted with a cubic when it's edited, and its points are moved onto the new cubic (each keeps its place along it). A curve point that gets a third line becomes a node, splitting the curve. Designs saved before this get their curve points marked when opened (nodes between two lines, nearly straight through).
- **Rim nodes slide along the rim.** A drag works from the shade under the pointer, and at an opening that can be the inside of the far wall, so a rim node dragged there moved the wrong way or hardly at all. Nodes on a rim now go to the point of the rim nearest the pointer on screen (within a quarter turn, so they never jump to the far side). The copies of a selected node, which move with it, show as dashed rings, not squares: squares looked like extra points that couldn't be moved.
- **A drawn outline is kept as drawn.** After new lines go in, slivers they make are cleaned up: a new piece with a corner under 30° loses a line and joins its neighbour. A closed outline filling a narrow gap (between two panels meeting at a point) has such a corner by design, so it was merged away and most of the shape was lost. A piece whose every line is the outline as drawn now stays. It has to be a few millimetres wide on average, though, so real slivers still go.
- **No slivers along mirror lines.** A line drawn down a mirror line, from a point on it to another, but a millimetre or two off it in between, has a mirror copy just the other side: the two made a sliver too thin to cut, which showed as a dark wedge with stray nodes along the joint. A stretch of a drawn line between two points on the same mirror line that stays within 3 mm of it (or 6% of its length) is now put on it, so it and its copy are one line; a wider one (a leaf drawn across the mirror line) stays as drawn. Slivers already there (a thin piece whose two corners are on the same mirror line) close up when a design is opened or a line is drawn: one side goes and the other goes on the mirror line.
- **Only glass corners limit a drag.** A drag stops where a piece's corner would get too sharp or too wide to cut. It also checked the corners of holes and of blank areas (the space round panels drawn on a bare shade, which isn't a piece), where no glass is cut: a blank's corner at a drawn panel's tip is wide, so every node of a drawn panel could lock, now and then or for good. Those corners are now left out; lines still can't cross, and lines and gaps still keep their minimum size.
- **Cut.** The Cut tool (K) splits pieces along a straight line between two clicks, each snapping to a node, onto a line, or onto a mirror line; it is the same as drawing a two-point line, but quicker for splitting a gap Fill handles badly (Fill fills a whole piece with cells of one size).
- **The eraser takes nodes, not lines.** It took away every line the brush touched, so a stroke merged many pieces at once and nothing showed what would go. It now marks the nodes it passes over (shown highlighted while dragging) and removes them on release, each as Delete on a node does, as erasing nodes in a vector drawing app does: the lines either side join and the pieces round them stay. Taking lines away is Delete on a selected line or piece.
- **Middle-drag pans.** As in Onshape: right-drag turns, middle-drag moves the view, the wheel zooms. The pan is kept within one and a half times the lamp's size so it can't be lost, and Home centres it again.
- **No blank rings.** An area between two groups of lines that don't touch (a rim cut off by the eraser) is a ring, which can't be a piece, so it showed blank and couldn't be clicked to fill. After every edit (and on opening a saved design) such groups are joined by the shortest line that crosses nothing, with its copies, so the ring becomes pieces that Fill can work on.
- **Fill by number.** Fill takes a number of pieces (6 by default) or a size, and shows the lines it would add, dashed, before the click: a size alone didn't say how much a fill would add to a given piece. On a mirror-image piece the cells come in mirrored pairs, plus one on the mirror line for an odd number, so the number comes out exact.
- **Curves move.** The pen's curves are runs of short straight lines, and a move refused to make any line under 3 mm shorter, so nodes on a curve were stuck. The limit is now per line, and 1 mm next to a node on a smooth run (two lines, within 35° of straight); such a node may bend to 235° (200° elsewhere). Dragging one node on a curve brings its run along with a falloff over about half the piece size, as dragging a point on a curve does in a drawing app, so the curve bends instead of spiking. The pen now steps by its curve's real length (at least 4 mm), not round its handles.
- **Flat glass on a curved shape.** A big piece on a curve can't be flat, so its glass stands off the shape and gaps open round it. The amber gap is now drawn in the plane of each piece's glass, so it shows the cut-back round the glass and not, seen at a slant, how far the shape bends away from the glass (and lead of pieces facing the camera is drawn before any glass, so it doesn't paint over a neighbour). The base shape shows as a faint ghost over the pieces (on by default) to show that instead. Fill gains "Until flat", and the Panels settings "Split pieces until flat": the fewest pieces (2 up to 40) whose glass, worked out for the whole lamp, is flat within "Flat within".
- **Cutting back short sides.** The cut-back outline is the inner offset of each side by its own inset. On a drawn curve, a short side between two with different insets can turn its offset inside out; that side is now dropped (its neighbours meet), worst first, until none is flipped, instead of giving up on the piece, which showed as a piece with no glass.
- **3D view.** Shows every piece as glass of its real thickness, cut back for the gap, so the result looks like the finished lamp; the gaps (where lead or foil goes) are amber, the one colour that carries meaning there. A setting switches back to bare panels.
- **Pattern.** Pieces are cut back from the lead line's centre by half the gap, plus the glass thickness where panels meet at an angle on the side that closes up. Shown full size, seen from outside, with edge lengths and a 50 mm scale bar. Inside corners are cut round (4 mm by default), and the pieces pointing into them are rounded to match so the gap stays even, because a sharp inside corner cracks when the solder around it heats; only notches too tight to round are flagged.
- **Curves.** A curved line is a chain of short straight lines, so it edits like any other line, and every piece along it is cut exactly to it.

## Contributions

Open to contributions, with guidelines in `CONTRIBUTING.md`. A new tool must:

- live in its own folder with a `tool.json` describing it (the hub list is generated from it)
- use the shared storage, menu, notice, theme and i18n code
- keep all visible text in its strings file
- make no external requests
- have designed mobile and desktop layouts
- meet WCAG 2.2 AA
- carry SPDX license headers
- include tests and pass CI

## Licensing

- Project license: **MIT**.
- A tool may use a different license (e.g. GPL) when it depends on a copyleft library. Such tools are self-contained in their own folder with their own `LICENSE` file and vendored library.
- Shared code is MIT, which is GPL-compatible, so copyleft tools can use it.
- Follow the **REUSE** convention (reuse.software): SPDX headers on every file, checked automatically.
- Each page's footer shows its license.

## Code links

- Each page links to **its folder** in the GitHub repo.
- Built from one base repo URL in `shared/config.js` plus the tool's path, so renaming the repo is a one-line change. Placeholder until the repo exists.

## Languages

- **English only for now, structured for translation.** Every visible string lives in a strings file keyed by language. Adding a language means adding strings, not changing page code.

## Visual design

- **Theme:** follows the system light/dark setting, with a manual toggle (stored in `hub:*`).
- **Style:** minimal and plain, with a distinct identity.
- **Shape:** sharp corners (no border radius), thin 1px lines, no shadows.
- **Typography (system fonts only):** monospace for headings (`ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace`), sans-serif for text (`system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`). Headings will vary slightly by OS; accepted as the cost of zero font downloads.
- **Color by zone:**
  - Shared chrome (header, data menu, footer): neutral grays only, identical on every page.
  - Hub: neutral, with one hue per category for wayfinding (tools = blue, games = orange, party = magenta).
  - Tools: monochrome; color only carries meaning (focus, errors, chart series, main result).
  - Games: colourful and good-looking rather than utilitarian, with their own palette, textures and short vector animations (CSS and SVG only) inside the play area; chrome around it stays neutral. Details in `docs/TOOL-GUIDELINES.md` 4.6.
  - Party (things a group uses together on one screen): the game rules plus very large results, one big main button and reveals of a few seconds that can be skipped. A third category rather than tags or a mix of styles, to keep one category per tool. Tools always stay utilitarian. Details in `docs/TOOL-GUIDELINES.md` 4.7.
- **Starting palette** (all text ≥ 4.5:1, UI edges ≥ 3:1):

  | Token | Light | Dark |
  |---|---|---|
  | Background | `#F6F6F4` | `#111111` |
  | Surface | `#FFFFFF` | `#1A1A1A` |
  | Text | `#161616` | `#ECECEC` |
  | Muted text | `#5A5A5A` | `#A3A3A3` |
  | Line | `#CFCFCB` | `#343434` |
  | Tools accent | `#2F5D8A` | `#82AEDB` |
  | Games accent | `#B34A24` | `#EE8A62` |
  | Party accent | `#8E3A9E` | `#DDA2EC` |

- Every page has a designed mobile variant and desktop variant. On phones, tools and games use the app layout (see Data menu, App pages).

## Open questions

- GitHub repo URL (placeholder in `shared/config.js`)
- PNG app icons for iOS and older Android
- How contributions fit with the "not hand-coded" disclosure (deferred)
- Design language for tools and games (after the hub)
