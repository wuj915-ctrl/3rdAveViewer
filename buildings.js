// ---------------------------------------------------------------------------
// SHARED DATA: the cross streets and the buildings CSV.
// Used by both pages: the 3D map (script.js) and the street charts (street.js).
// ---------------------------------------------------------------------------

// Cross streets along 3rd Ave, north (Baltic) to south (Prospect). Each street is a
// boundary line, so 22 streets make 21 blocks, each bookended by two streets.
export const STREETS = [
  "Baltic St", "Butler St", "Douglass St", "Degraw St", "Sackett St", "Union St",
  "President St", "Carroll St", "1st St", "3rd St", "6th St", "7th St", "8th St",
  "9th St", "10th St", "11th St", "12th St", "13th St", "14th St", "15th St",
  "16th St", "Prospect Ave",
];
export const BLOCK_COUNT = STREETS.length - 1; // block k runs from STREETS[k] to STREETS[k + 1]

// --- THE CSV ---
// Swap in your own file here. Columns (header names are case-insensitive):
//   address  - e.g. "142 3rd Ave" (required; the house number sets the order along the block)
//   height   - building height, any unit (required; sets lollipop height)
//   floors   - OPTIONAL: number of floors (shown in the street chart tooltip)
//   q        - OPTIONAL: your qualitative score (loaded as b.q; not used for placement yet)
//   block    - OPTIONAL: the cross street at the block's NORTH end, e.g. "Baltic St" = the
//              block between Baltic St and Butler St. Must match a name in STREETS
//              (" St"/" Ave" can be left off). If missing, buildings are spread along the
//              whole avenue in address order.
//   side     - OPTIONAL: "E" or "W". If missing, the house number decides (see EVEN_SIDE).
//   constrict- OPTIONAL: constrictiveness, 1 (open) to 10 (tight). Plotted as points across the
//              prism's floor, joined into a shaded chart.
//   order    - OPTIONAL: 1, 2, 3... going south within its block and side (the buildings'
//              real order). If missing, house numbers set the order.
// Within each block (per side), lollipops are spaced evenly in that order, kept clear of the
// block's ends; a single building sits in the middle. Leave a building out of the CSV to
// leave its spot empty (e.g. parks, buildings under construction).
export const BUILDINGS_CSV = "buildings.csv";
const BLOCK_END_MARGIN = 0.06; // share of a block kept empty at each end, clear of the slice lines
const EVEN_SIDE = "W"; // which side even house numbers are on (only used if there's no side column)

// Loads the CSV and returns one object per usable row:
//   { address, number, height, floors, q, constrict, side: "E"|"W", block: 0..BLOCK_COUNT-1,
//     position: 0 (Baltic St) → 1 (Prospect Ave), evenly spaced within each block }
// Returns [] (and logs why in the F12 console) if the file is missing or unusable.
export async function loadBuildings() {
  let rows;
  try {
    const response = await fetch(BUILDINGS_CSV);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    rows = parseCSV(await response.text());
  } catch (err) {
    console.error(`Could not load ${BUILDINGS_CSV}:`, err);
    return [];
  }

  // Find the columns, whatever exactly they're called
  const keys = Object.keys(rows[0] ?? {});
  const col = (test) => keys.find(test);
  const addressCol = col((k) => k.includes("address"));
  const heightCol = col((k) => k.includes("height"));
  const floorsCol = col((k) => k.includes("floor") || k.includes("stories"));
  const qCol = col((k) => k === "q");
  const blockCol = col((k) => k.includes("block") || k.includes("cross"));
  const sideCol = col((k) => k.includes("side"));
  const orderCol = col((k) => k === "order");
  const constrictCol = col((k) => k.includes("constrict"));
  if (!addressCol || !heightCol) {
    console.error(`${BUILDINGS_CSV} needs address and height columns. Found:`, keys);
    return [];
  }

  const buildings = [];
  for (const r of rows) {
    const number = parseInt(r[addressCol], 10); // leading house number, e.g. 142
    const height = parseFloat(r[heightCol]);
    if (Number.isNaN(height)) {
      console.warn("Skipping row with a missing height:", r);
      continue;
    }
    // Side: from the side column, or from odd/even house number
    let side = sideCol ? r[sideCol].charAt(0).toUpperCase() : "";
    if (side !== "E" && side !== "W") {
      if (Number.isNaN(number)) {
        console.warn("Skipping row (no side, no house number):", r);
        continue;
      }
      side = number % 2 === 0 ? EVEN_SIDE : EVEN_SIDE === "W" ? "E" : "W";
    }
    // Block: from the block column (index of its north street), or worked out below
    let block = null;
    if (blockCol && r[blockCol]) {
      block = streetIndex(r[blockCol]);
      if (block < 0 || block >= BLOCK_COUNT) {
        console.warn(`Skipping row: block "${r[blockCol]}" isn't one of the blocks in STREETS:`, r);
        continue;
      }
    }
    buildings.push({
      address: r[addressCol],
      number: Number.isNaN(number) ? 0 : number,
      height,
      floors: floorsCol ? parseInt(r[floorsCol], 10) : NaN,
      q: qCol ? parseFloat(r[qCol]) : NaN,
      side,
      block,
      order: orderCol ? parseFloat(r[orderCol]) : NaN,
      constrict: constrictCol ? parseFloat(r[constrictCol]) : NaN,
    });
  }
  if (buildings.length === 0) console.warn(`${BUILDINGS_CSV} had no usable rows.`);

  // Spacing: each block (per side) is divided evenly into as many spots as it has
  // buildings, in house-number order. Without a block column, the whole avenue is.
  const groups = new Map();
  for (const b of buildings) {
    const key = `${b.side}|${b.block ?? "all"}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(b);
  }
  for (const group of groups.values()) {
    // The order column if given, else house numbers (which rise going south)
    group.sort((a, b) =>
      !Number.isNaN(a.order) && !Number.isNaN(b.order) ? a.order - b.order : a.number - b.number,
    );
    group.forEach((b, i) => {
      // Evenly spaced, kept BLOCK_END_MARGIN clear of each end (one building = the middle)
      const within = BLOCK_END_MARGIN + (1 - 2 * BLOCK_END_MARGIN) * ((i + 0.5) / group.length);
      if (b.block === null) {
        b.position = within;
        b.block = Math.min(BLOCK_COUNT - 1, Math.floor(within * BLOCK_COUNT));
      } else {
        b.position = (b.block + within) / BLOCK_COUNT;
      }
    });
  }
  return buildings;
}

// Minimal CSV reader: handles quoted fields (so addresses can contain commas)
function parseCSV(text) {
  const rows = [];
  let row = [], field = "", inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);

  const header = (rows.shift() ?? []).map((h) => h.trim().toLowerCase());
  return rows.map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? "").trim()])));
}

// "Baltic St", "baltic", "1st" ... -> index in STREETS (or -1)
function streetIndex(name) {
  const simplify = (s) => s.toLowerCase().replace(/\b(st|street|ave|avenue)\b\.?/g, "").trim();
  const target = simplify(name);
  return STREETS.findIndex((s) => simplify(s) === target);
}
