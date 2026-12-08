// ---------------------------------------------------------------------------
// STREET PAGE (street.html): one block of 3rd Ave as a flat lollipop chart.
// The selected block sits in the middle in full color; its neighbors peek in from
// the left/right, desaturated. Arrows (or ←/→ keys) move block to block; × or Esc
// goes back to the map. Colors/sizes: street.css. Data: buildings.js.
//
// Which block/side to show comes from the address bar:
//   street.html?block=0&side=W   (block 0 = Baltic St → Butler St, side E or W)
// ---------------------------------------------------------------------------
import { STREETS, BLOCK_COUNT, loadBuildings } from "./buildings.js";

document.querySelector(".load-warning")?.remove(); // the script is running, so no warning

const HEIGHT_UNIT = "'"; // shown after each building's height in the tooltip (' = feet)

const el = {
  track: document.querySelector(".chart-track"),
  label: document.querySelector(".chart-label"),
  prev: document.querySelector(".chart-prev"),
  next: document.querySelector(".chart-next"),
  tooltip: document.querySelector(".chart-tooltip"),
};

// Read the block + side from the URL (defaults: first block, west side)
const params = new URLSearchParams(location.search);
const side = params.get("side")?.toUpperCase() === "E" ? "E" : "W";
let current = clampBlock(parseInt(params.get("block"), 10) || 0);

const blocks = []; // one element per block on the track
let hoveredPop = null;

function clampBlock(k) {
  return Math.min(BLOCK_COUNT - 1, Math.max(0, k));
}

// --- BUILD: every block of this side in a row, on a "track" that slides ---
const buildings = (await loadBuildings()).filter((b) => b.side === side);
const maxHeight = Math.max(1, ...buildings.map((b) => b.height)); // one scale for all blocks

for (let k = 0; k < BLOCK_COUNT; k++) {
  const block = document.createElement("div");
  block.className = "chart-block"; // its left position is set in layout()

  const list = buildings
    .filter((b) => b.block === k)
    .sort((a, b) => a.number - b.number); // house-number order, left → right

  list.forEach((b, i) => {
    const pop = document.createElement("div");
    pop.className = "chart-lollipop";
    pop.dataset.along = (i + 0.5) / list.length; // evenly spaced along the block (see layout())
    pop.style.height = `${(b.height / maxHeight) * 100}%`;
    pop.innerHTML = '<div class="chart-stick"></div><div class="chart-head"></div>';
    pop.addEventListener("pointerenter", () => showTooltip(pop, b));
    pop.addEventListener("pointerleave", hideTooltip);
    block.append(pop);
  });

  el.track.append(block);
  blocks.push(block);
}

// --- LAYOUT (pixel-snapped) ---
// Every stick is placed on a whole screen pixel and drawn a whole number of pixels wide,
// so all sticks look exactly the same weight (no blurry or thicker-looking ones).
const snap = (px) => Math.round(px * devicePixelRatio) / devicePixelRatio;
let blockWidth = 0; // px, from --chart-block-width
let blockStart = 0; // px, from --chart-block-start

function layout() {
  const marker = document.querySelector(".chart-baseline-current").getBoundingClientRect();
  blockWidth = marker.width;
  blockStart = marker.left;
  blocks.forEach((block, k) => {
    block.style.left = `${snap(k * blockWidth)}px`;
    for (const pop of block.children) pop.style.left = `${snap(pop.dataset.along * blockWidth)}px`;
  });
  // Stick weight from street.css, rounded to whole screen pixels
  const weight = parseFloat(getComputedStyle(el.track).getPropertyValue("--chart-stick-weight")) || 1;
  const devicePx = Math.max(1, Math.round(weight * devicePixelRatio));
  el.track.style.setProperty("--stick-px", `${devicePx / devicePixelRatio}px`);
  slideTo(current, false);
}

// Slide the track so block k lines up with the dark baseline segment
function slideTo(k, animate) {
  if (!animate) el.track.style.transition = "none";
  el.track.style.transform = `translateX(${snap(blockStart) - snap(k * blockWidth)}px)`;
  if (!animate) {
    void el.track.offsetWidth; // apply the jump now, then turn sliding back on
    el.track.style.transition = "";
  }
}

// --- NAVIGATION ---
function go(k, animate = true) {
  current = clampBlock(k);
  hideTooltip();
  slideTo(current, animate);

  blocks.forEach((b, i) => b.classList.toggle("current", i === current)); // only this one in color
  el.label.textContent = `${STREETS[current].toUpperCase()}.`; // "Baltic St" → "BALTIC ST."
  el.prev.disabled = current === 0;
  el.next.disabled = current === BLOCK_COUNT - 1;
  history.replaceState(null, "", `?block=${current}&side=${side}`); // reload keeps your place
}

el.prev.addEventListener("click", () => go(current - 1));
el.next.addEventListener("click", () => go(current + 1));
addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft") go(current - 1);
  else if (e.key === "ArrowRight") go(current + 1);
  else if (e.key === "Escape") location.href = "index.html";
});
addEventListener("resize", () => {
  hideTooltip();
  layout(); // block widths are in vw, so re-snap to the new size
});

layout();
go(current, false);

// --- TOOLTIP (hovering a lollipop in the current block) ---
function showTooltip(pop, b) {
  hideTooltip();
  hoveredPop = pop;
  pop.classList.add("hovered"); // (the red color itself comes from :hover in street.css)

  const lines = [b.address];
  if (Number.isFinite(b.floors)) lines.push(`${b.floors} ${b.floors === 1 ? "FLOOR" : "FLOORS"}`);
  lines.push(`${b.height}${HEIGHT_UNIT}`);
  el.tooltip.textContent = lines.join("\n");

  // Beside the head, to the right (or to the left if it would run off screen)
  el.tooltip.classList.add("show");
  const head = pop.querySelector(".chart-head").getBoundingClientRect();
  const box = el.tooltip.getBoundingClientRect();
  const gap = head.width * 0.8;
  const x = head.right + gap + box.width < innerWidth ? head.right + gap : head.left - gap - box.width;
  el.tooltip.style.left = `${x}px`;
  el.tooltip.style.top = `${head.top}px`;
}

function hideTooltip() {
  hoveredPop?.classList.remove("hovered");
  hoveredPop = null;
  el.tooltip.classList.remove("show");
}
