// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// A small line drawing: a frame, a sun with a hole, hills that cross each
// other and overshoot the frame, and rays that stop short of the sun.
export const EXAMPLE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 160" width="240" height="160">
<g fill="none" stroke="#161616" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
<rect x="10" y="10" width="220" height="140"/>
<path d="M4 112C50 70 90 70 130 104S210 132 236 92"/>
<path d="M4 126Q70 96 120 124T236 118"/>
<circle cx="168" cy="52" r="22"/>
<circle cx="168" cy="52" r="8"/>
<g transform="translate(168 52)">
<path d="M0 -26V-42M0 26V40M-26 0H-58M26 0H62"/>
</g>
<path d="M10 80L60 10M60 10L118 96"/>
</g>
</svg>
`;
