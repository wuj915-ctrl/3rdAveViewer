// Pulls buildings fronting 3rd Ave (Brooklyn) between Baltic St and Prospect Ave from the
// NYC public feature services behind NYCityMap, and writes buildings.csv.
import fs from "node:fs";
// Run from this folder:  node scrape-buildings.mjs   (writes buildings.csv)
// Source: NYC public layers behind NYCityMap (Building footprints = height; MapPLUTO = floors;
// Address Points = addresses). Skips buildings under construction and park lots.
const [outCsv = "buildings.csv", debugJson] = process.argv.slice(2);
const base = "https://services6.arcgis.com/yG5s3afENB5iO9fj/arcgis/rest/services/";
const SR = 2263; // NY State Plane (feet)

async function query(service, params) {
  const out = [];
  for (let offset = 0; ; offset += 2000) {
    const body = new URLSearchParams({
      outFields: "*", returnGeometry: "true", outSR: String(SR), f: "json",
      resultOffset: String(offset), resultRecordCount: "2000", ...params,
    });
    const r = await (await fetch(`${base}${service}/FeatureServer/0/query`, { method: "POST", body })).json();
    if (r.error) throw new Error(`${service}: ${JSON.stringify(r.error)}`);
    out.push(...r.features);
    if (!r.exceededTransferLimit) return out;
  }
}

// ---- 1. Street centerlines: 3rd Ave + the cross streets ----
const CROSS = {
  "Baltic St": "BALTIC ST", "Butler St": "BUTLER ST", "Douglass St": "DOUGLASS ST",
  "Degraw St": "DEGRAW ST", "Sackett St": "SACKETT ST", "Union St": "UNION ST",
  "President St": "PRESIDENT ST", "Carroll St": "CARROLL ST", "1st St": "1 ST",
  "3rd St": "3 ST", "6th St": "6 ST", "7th St": "7 ST", "8th St": "8 ST",
  "9th St": "9 ST", "10th St": "10 ST", "11th St": "11 ST", "12th St": "12 ST",
  "13th St": "13 ST", "14th St": "14 ST", "15th St": "15 ST", "16th St": "16 ST",
  "Prospect Ave": "PROSPECT AVE",
};
const names = ["3 AVE", ...Object.values(CROSS)].map((n) => `'${n}'`).join(",");
const lines = await query("Centerline_view", {
  where: `BOROUGHCODE = '3' AND FULL_STREET_NAME IN (${names})`,
  outFields: "FULL_STREET_NAME,STREETWIDTH,L_LOW_HN,L_HIGH_HN,R_LOW_HN,R_HIGH_HN",
});
const segs = (name) =>
  lines.filter((f) => f.attributes.FULL_STREET_NAME === name)
    .flatMap((f) => f.geometry.paths.flatMap((p) => p.slice(1).map((pt, i) => [p[i], pt])));
const ave = segs("3 AVE");
const distToSeg = ([px, py], [[ax, ay], [bx, by]]) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
};
const distToAve = (p) => Math.min(...ave.map((s) => distToSeg(p, s)));

// Intersection of each cross street with 3rd Ave = its vertex closest to the avenue
const crossings = {};
for (const [label, name] of Object.entries(CROSS)) {
  const pts = segs(name).flat();
  let best = null, bestD = Infinity;
  for (const p of pts) { const d = distToAve(p); if (d < bestD) { bestD = d; best = p; } }
  if (!best || bestD > 60) throw new Error(`No crossing found for ${label} (closest ${bestD} ft)`);
  crossings[label] = best;
}
const labels = Object.keys(CROSS);
const A = crossings["Baltic St"], B = crossings["Prospect Ave"];
const len = Math.hypot(B[0] - A[0], B[1] - A[1]);
const dir = [(B[0] - A[0]) / len, (B[1] - A[1]) / len];
let normal = [-dir[1], dir[0]];
if (normal[0] > 0) normal = [-normal[0], -normal[1]]; // normal points WEST (smaller x)
const along = ([x, y]) => (x - A[0]) * dir[0] + (y - A[1]) * dir[1]; // feet from Baltic St
// Signed distance from the real (slightly bending) centerline; + = west side
const across = (p) => {
  let best = Infinity, sign = 1;
  for (const sgm of ave) {
    const d = distToSeg(p, sgm);
    if (d < best) {
      best = d;
      let [[ax, ay], [bx, by]] = sgm;
      if ((bx - ax) * dir[0] + (by - ay) * dir[1] < 0) [ax, ay, bx, by] = [bx, by, ax, ay];
      const cross = (bx - ax) * (p[1] - ay) - (by - ay) * (p[0] - ax);
      // cross > 0 = left of travel direction; west = same side as `normal`
      const leftIsWest = -dir[1] * normal[0] + dir[0] * normal[1] > 0;
      sign = (cross > 0) === leftIsWest ? 1 : -1;
    }
  }
  return best * sign;
};
const streetS = labels.map((l) => along(crossings[l]));
const aveWidth = Math.max(...lines.filter((f) => f.attributes.FULL_STREET_NAME === "3 AVE").map((f) => f.attributes.STREETWIDTH || 0)) || 100;
console.log(`3rd Ave: Baltic to Prospect = ${len.toFixed(0)} ft, street width ${aveWidth} ft`);
console.log(labels.map((l, i) => `${l} @ ${streetS[i].toFixed(0)}`).join(" | "));

// ---- 2. Buildings in a band along the avenue ----
const PAD = 400;
const xs = [A[0], B[0]], ys = [A[1], B[1]];
const envelope = {
  xmin: Math.min(...xs) - PAD, ymin: Math.min(...ys) - PAD,
  xmax: Math.max(...xs) + PAD, ymax: Math.max(...ys) + PAD,
  spatialReference: { wkid: SR },
};
const bldgs = await query("BUILDING_view", {
  geometry: JSON.stringify(envelope), geometryType: "esriGeometryEnvelope", inSR: String(SR),
  spatialRel: "esriSpatialRelIntersects",
  outFields: "BIN,HEIGHT_ROOF,MAPPLUTO_BBL,BASE_BBL,FEATURE_CODE,LAST_STATUS_TYPE,NAME,CONSTRUCTION_YEAR",
});
console.log(`${bldgs.length} building footprints in the box`);

// A building "fronts 3rd Ave" if its footprint reaches the avenue's lot line (within a few feet)
const FRONT_TOLERANCE = 12; // feet past the lot line
const frontLimit = 50 + FRONT_TOLERANCE; // 3rd Ave is a 100 ft right-of-way (lot line 50 ft from center)
const picked = [];
const hist = Array(21).fill(0);
const skipped = { construction: [], park: [] };
for (const f of bldgs) {
  const pts = f.geometry.rings.flat();
  const acr = pts.map(across);
  const minAbs = Math.min(...acr.map(Math.abs));
  const s = pts.map(along);
  const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
  const cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  const sc = along([cx, cy]);
  if (sc < 0 || sc > len) continue; // outside Baltic to Prospect
  hist[Math.min(20, Math.floor(minAbs / 10))]++;
  if (minAbs > frontLimit) continue;
  if (f.attributes.FEATURE_CODE === 5100) { skipped.construction.push(f.attributes.BIN); continue; } // under construction → empty
  // Skip footprints that straddle the avenue (shouldn't happen) and tiny non-buildings
  const sideSign = Math.sign(acr.reduce((a, v) => a + v, 0));
  const height = f.attributes.HEIGHT_ROOF;
  if (!(height > 0)) continue;
  picked.push({ ...f.attributes, side: sideSign > 0 ? "W" : "E", s: sc, sMin: Math.min(...s), sMax: Math.max(...s) });
}
console.log("min distance from centerline, 10 ft bins:", hist.join(" "));
console.log(`${picked.length} front 3rd Ave; feature codes:`, [...new Set(picked.map((p) => p.FEATURE_CODE))]);

// ---- 3. Addresses (by BIN) and floors (by lot) ----
const chunks = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
const bins = [...new Set(picked.map((p) => p.BIN).filter((b) => b && b % 1000000 !== 0))];
const addrByBin = new Map();
for (const c of chunks(bins, 150)) {
  const pts = await query("AddressPoint_view", {
    where: `BIN IN (${c.join(",")})`, returnGeometry: "false",
    outFields: "BIN,HOUSE_NUMBER,HOUSE_NUMBER_SUFFIX,FULL_STREET_NAME,HOUSE_NUMBER_RANGE",
  });
  for (const { attributes: a } of pts) {
    if (!addrByBin.has(a.BIN)) addrByBin.set(a.BIN, []);
    addrByBin.get(a.BIN).push(a);
  }
}
const bbls = [...new Set(picked.map((p) => p.MAPPLUTO_BBL || p.BASE_BBL).filter(Boolean))];
const lotByBbl = new Map();
for (const c of chunks(bbls, 150)) {
  const lots = await query("MapPLUTO_View", {
    where: `BBL IN (${c.join(",")})`, returnGeometry: "false",
    outFields: "BBL,Address,NumFloors,NumBldgs,BldgClass,LandUse",
  });
  for (const { attributes: a } of lots) lotByBbl.set(String(Math.round(a.BBL)), a);
}

const title = (s) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
const prettyStreet = (s) => {
  s = s.replace(/\s+/g, " ").replace(/ ST$/, " STREET").replace(/ AVE$/, " AVENUE").replace(/ PL$/, " PLACE");
  const m = s.match(/^(\d+) (STREET|AVENUE|PLACE)$/);
  if (m) {
    const n = +m[1];
    const suf = n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th";
    return `${n}${suf} ${m[2] === "STREET" ? "St" : m[2] === "AVENUE" ? "Ave" : "Pl"}`;
  }
  return title(s).replace(/ Street$/, " St").replace(/ Avenue$/, " Ave").replace(/ Place$/, " Pl");
};

const rows = [];
for (const p of picked) {
  const pts = addrByBin.get(p.BIN) ?? [];
  // Prefer an address on 3rd Ave (lowest number), else any address of the building
  const onAve = pts.filter((a) => /^3 AVE(NUE)?$/.test(a.FULL_STREET_NAME));
  const pool = onAve.length ? onAve : pts;
  pool.sort((a, b) => parseInt(a.HOUSE_NUMBER) - parseInt(b.HOUSE_NUMBER));
  const lot = lotByBbl.get(String(p.MAPPLUTO_BBL || p.BASE_BBL));
  if (lot && Number(lot.LandUse) === 9) { skipped.park.push(p.BIN); continue; } // park / open space → empty
  let number = "", street = "";
  if (pool.length) {
    number = `${pool[0].HOUSE_NUMBER}${pool[0].HOUSE_NUMBER_SUFFIX ?? ""}`;
    street = prettyStreet(pool[0].FULL_STREET_NAME);
  } else if (lot?.Address) {
    const m = lot.Address.match(/^([\d-]+[A-Z]?)\s+(.*)$/);
    if (m) { number = m[1]; street = prettyStreet(m[2]); } else street = prettyStreet(lot.Address);
  }
  // Block = which pair of cross streets the building's center falls between
  let k = streetS.findIndex((v, i) => i < streetS.length - 1 && p.s >= v && p.s < streetS[i + 1]);
  if (k < 0) k = p.s < streetS[0] ? 0 : labels.length - 2;
  const withinBlock = (p.s - streetS[k]) / (streetS[k + 1] - streetS[k]);
  rows.push({
    number, street,
    height: Math.round(p.HEIGHT_ROOF * 10) / 10,
    floors: lot?.NumFloors ? Math.round(lot.NumFloors) : "",
    side: p.side, block: labels[k], along: Math.max(0, Math.min(1, withinBlock)).toFixed(3),
    bin: p.BIN, s: p.s,
  });
}
rows.sort((a, b) => a.side.localeCompare(b.side) || a.s - b.s);
// order = 1, 2, 3... going south within each block and side (the real order of the buildings)
const counters = {};
for (const r of rows) { const key = r.side + r.block; r.order = counters[key] = (counters[key] ?? 0) + 1; }
// Keep any constrict values already in the existing CSV (matched by building ID)
const constrictByBin = new Map();
if (fs.existsSync(outCsv)) {
  const [head, ...lines] = fs.readFileSync(outCsv, "utf8").trim().split(/\r?\n/);
  const cols = head.split(",");
  const iBin = cols.indexOf("bin"), iC = cols.indexOf("constrict");
  if (iBin >= 0 && iC >= 0) for (const l of lines) { const f = l.split(","); constrictByBin.set(f.at(iBin - cols.length), f.at(iC - cols.length)); }
}
for (const r of rows) r.constrict = constrictByBin.get(String(r.bin)) ?? "";
const q = (v) => (/[",]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v);
const header = ["number", "street", "address", "height", "floors", "side", "block", "order", "bin", "constrict"];
const csv = [header.join(",")]
  .concat(rows.map((r) => [r.number, r.street, `${r.number} ${r.street}`.trim(), r.height, r.floors, r.side, r.block, r.order, r.bin, r.constrict].map(q).join(",")))
  .join("\n") + "\n";
fs.writeFileSync(outCsv, csv);
if (debugJson) fs.writeFileSync(debugJson, JSON.stringify({ crossings, streetS, len, rows }, null, 1));
console.log(`${rows.length} rows; no address: ${rows.filter((r) => !r.number).length}; no floors: ${rows.filter((r) => r.floors === "").length}`);
console.log("per block (W/E):", labels.slice(0, -1).map((l) => `${l}: ${rows.filter((r) => r.block === l && r.side === "W").length}/${rows.filter((r) => r.block === l && r.side === "E").length}`).join(", "));


console.log('skipped (under construction):', skipped.construction.length, ' (park):', skipped.park.length);

