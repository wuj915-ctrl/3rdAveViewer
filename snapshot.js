// ---------------------------------------------------------------------------
// SNAPSHOT PAGE (snapshot.html?street=N, opened by clicking a top line on the map).
// Shows, in the white square, a street-level two-point perspective of one block of the
// prism (from STREETS[N] to STREETS[N + 1]):
//   - each building's vector top (its lollipop height, on its facade) is joined to its
//     constrictiveness point on the floor;
//   - along each side of the street, neighbouring joins are lofted into a ruled surface
//     (a building alone on its side becomes a triangle: top, base, floor point);
//   - inside the block's slice of the prism: two side walls, the floor, a white far wall.
// Look + view: the settings at the top of snapshot.html (colors) and below (camera).
// ---------------------------------------------------------------------------
import * as THREE from "https://esm.sh/three@0.160.0";
import { LineSegments2 } from "https://esm.sh/three@0.160.0/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "https://esm.sh/three@0.160.0/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "https://esm.sh/three@0.160.0/examples/jsm/lines/LineMaterial.js";
import { STREETS, BLOCK_COUNT, loadBuildings } from "./buildings.js";

// --- CAMERA (street level, two-point perspective) ---
const EYE_HEIGHT = 0.05; // eye height, as a share of the prism's height (low = close to the ground)
const STAND_BACK = 0.2; // how far back from the block's north end you stand (share of block length)
const STAND_ACROSS = 0; // -0.5 = east facade … 0 = middle of the street … 0.5 = west facade
const TURN = 7; // degrees the view is turned off the street's axis (0 = one-point perspective)
const FILL = 0.95; // zoom: 1 = the surfaces just fit in the square; above 1 = closer in (their far tips run off the edges)
const RIBBON_STEPS = 10; // smoothness of each twisted surface

// --- SAME SIZES AS THE MAP (script.js) ---
const PRISM_WIDTH_SCALE = 2; // the prism is this much wider than the red rectangle in the SVG
const PRISM_HEIGHT = 2.5;
const LOLLIPOP_MAX_HEIGHT = PRISM_HEIGHT - 0.2; // tallest building's height
const CONSTRICT_LEVELS = 10;

const css = getComputedStyle(document.documentElement);
const cssValue = (name) => css.getPropertyValue(name).trim();
const cssNumber = (name, fallback) => {
  const n = parseFloat(cssValue(name));
  return Number.isNaN(n) ? fallback : n;
};
const cssColor = (name, fallback) => new THREE.Color(cssValue(name) || fallback);

// --- Street name ---
const street = parseInt(new URLSearchParams(location.search).get("street"), 10);
const name = STREETS[street];
if (name) {
  document.querySelector(".snapshot-label").textContent = `${name.toUpperCase()}.`;
  document.title = `3rd Ave · ${name}`;
}
addEventListener("keydown", (e) => {
  if (e.key === "Escape") location.href = "index.html";
});

// --- Sizes: the prism's length + width from the red rectangle in the SVG ---
async function loadPrismSize() {
  const svg = await (await fetch("BASEMAPSVG.svg")).text();
  const m = svg.match(/id="_3rd_avenue"[^>]*>\s*<polygon[^>]*points="([^"]+)"/);
  const n = m[1].trim().split(/[\s,]+/).map(Number);
  let L = [n[2] - n[0], n[3] - n[1]], W = [n[4] - n[2], n[5] - n[3]];
  if (Math.hypot(...W) > Math.hypot(...L)) [L, W] = [W, L];
  const length = Math.hypot(...L);
  return { length, width: (Math.abs(L[0] * W[1] - L[1] * W[0]) / length) * PRISM_WIDTH_SCALE };
}
const [buildings, prism] = await Promise.all([loadBuildings(), loadPrismSize()]);
const block = street >= 0 && street < BLOCK_COUNT ? street : -1;
const LEN = prism.length / BLOCK_COUNT; // this block's length
const W = prism.width;
const H = PRISM_HEIGHT;
const centerGap = cssNumber("--constrict-center-gap", 0.04);
const maxHeight = Math.max(...buildings.map((b) => b.height)); // same scale as the map

// Block space (y = up): x runs down the block from its north street (0) to its south street (LEN);
// z across, east facade (4th Ave side) at z = -W/2 (on your left, looking south), west at +W/2
const facadeZ = (side) => (side === "E" ? -W / 2 : W / 2);
const inward = (side) => (side === "E" ? 1 : -1);

// Each building: its vector top on the facade, its base, and its floor point
const sides = { E: [], W: [] };
for (const b of buildings) {
  if (b.block !== block || Number.isNaN(b.constrict)) continue;
  const x = (b.position * BLOCK_COUNT - block) * LEN;
  const z = facadeZ(b.side);
  const level = Math.min(CONSTRICT_LEVELS, Math.max(1, b.constrict));
  const reach = (level / CONSTRICT_LEVELS) * (0.5 - centerGap) * W;
  sides[b.side].push({
    top: new THREE.Vector3(x, (b.height / maxHeight) * LOLLIPOP_MAX_HEIGHT, z),
    base: new THREE.Vector3(x, 0, z),
    node: new THREE.Vector3(x, 0, z + inward(b.side) * reach),
  });
}
for (const s of Object.values(sides)) s.sort((a, b) => a.top.x - b.top.x);

// --- Scene ---
const box = document.querySelector(".snapshot-square");
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(devicePixelRatio);
renderer.setClearColor(cssValue("--snapshot-square") || "#ffffff");
box.appendChild(renderer.domElement);
const scene = new THREE.Scene();

scene.add(new THREE.HemisphereLight(0xffffff, 0x808080, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(-2, 4, -3);
scene.add(sun);

// Depth: everything fades toward the far wall's tone the further away it is
// (near surfaces read darker/stronger, far ones paler)
const fogColor = cssColor("--snapshot-fade", "#f2f2f2");
const nearest = STAND_BACK * LEN;
scene.fog = new THREE.Fog(
  fogColor,
  nearest,
  nearest + LEN * (1 / Math.max(0.05, cssNumber("--snapshot-depth-fade", 0.6))),
);

// The slice of the prism you're standing in. Floor + side walls run back past you, so they
// (and their edge lines) reach the square's frame
const BACK = -3 * LEN; // how far behind the block's north end they extend
const RUN = LEN - BACK;
const room = (color, w, h, position, rotationY, flat = false) => {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    flat // flat = unshaded (the far wall stays clean white)
      ? new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide })
      : new THREE.MeshStandardMaterial({ color, roughness: 1, side: THREE.DoubleSide }),
  );
  m.position.copy(position);
  m.rotation.y = rotationY;
  scene.add(m);
  return m;
};
const mid = (BACK + LEN) / 2;
const floor = room(cssColor("--snapshot-floor", "#a9a9a9"), RUN, W, new THREE.Vector3(mid, 0, 0), 0);
floor.rotation.x = -Math.PI / 2;
room(cssColor("--snapshot-wall-east", "#b8b8b8"), RUN, H, new THREE.Vector3(mid, H / 2, -W / 2), 0);
room(cssColor("--snapshot-wall-west", "#6e6e6e"), RUN, H, new THREE.Vector3(mid, H / 2, W / 2), 0);
// Room edges: along the floor + wall tops (out to the frame), the walls' far ends, the floor's far edge (the far end is open)
const roomEdges = [];
for (const z of [-W / 2, W / 2]) {
  roomEdges.push(BACK, 0, z, LEN, 0, z); // floor meets wall
  roomEdges.push(BACK, H, z, LEN, H, z); // wall top
  roomEdges.push(LEN, 0, z, LEN, H, z); // far corner
}
roomEdges.push(LEN, 0, -W / 2, LEN, 0, W / 2);

// The surfaces: per side, a ruled surface between each pair of neighbouring joins, capped
// at both ends so each side reads as one solid wedge leaning off its facade (its other two
// faces lie against the facade wall and the floor). No outlines: shading + distance fade
// do the delineating.
const positions = [];
const quad = (a, b, c, d) => positions.push(...a.toArray(), ...b.toArray(), ...c.toArray(), ...a.toArray(), ...c.toArray(), ...d.toArray());
const cap = ({ top, base, node }) => positions.push(...top.toArray(), ...base.toArray(), ...node.toArray());
for (const list of Object.values(sides)) {
  if (list.length === 0) continue;
  cap(list[0]); // first end (a lone building is just this triangle)
  if (list.length > 1) cap(list[list.length - 1]); // last end
  for (let i = 0; i < list.length - 1; i++) {
    const A = list[i], B = list[i + 1];
    // Bilinear (twisted) patch from line A (top → node) to line B (top → node)
    const at = (u, v) =>
      new THREE.Vector3().lerpVectors(A.top, A.node, u).lerp(new THREE.Vector3().lerpVectors(B.top, B.node, u), v);
    for (let s = 0; s < RIBBON_STEPS; s++)
      for (let t = 0; t < RIBBON_STEPS; t++) {
        const u0 = s / RIBBON_STEPS, u1 = (s + 1) / RIBBON_STEPS;
        const v0 = t / RIBBON_STEPS, v1 = (t + 1) / RIBBON_STEPS;
        quad(at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1));
      }
  }
}
if (positions.length) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  scene.add(
    new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({
        color: cssColor("--snapshot-surface", "#d6d6d6"),
        roughness: 0.55,
        metalness: 0.05,
        side: THREE.DoubleSide,
      }),
    ),
  );
}
const lineMaterials = [];
const addLines = (pts, color, weight) => {
  if (!pts.length) return;
  const m = new LineMaterial({ color, linewidth: weight });
  m.fog = true; // lines fade with distance too
  lineMaterials.push(m);
  scene.add(new LineSegments2(new LineSegmentsGeometry().setPositions(pts), m));
};
addLines(roomEdges, cssColor("--snapshot-room-edge", "#ffffff"), cssNumber("--snapshot-room-edge-weight", 1.2));
// --- Camera: level (verticals stay vertical), turned slightly off the street's axis ---
const camera = new THREE.PerspectiveCamera(50, 1, 0.01, 100);
const eye = new THREE.Vector3(-STAND_BACK * LEN, EYE_HEIGHT * H, STAND_ACROSS * W);
const turn = THREE.MathUtils.degToRad(TURN);
camera.position.copy(eye);
camera.lookAt(eye.clone().add(new THREE.Vector3(Math.cos(turn), 0, Math.sin(turn))));

// What must fit in the square: just the surfaces (+ the far end of the floor), so the canyon fills it
const framePoints = [];
for (let i = 0; i < positions.length; i += 3) framePoints.push(new THREE.Vector3(positions[i], positions[i + 1], positions[i + 2]));
for (const z of [-W / 2, W / 2]) framePoints.push(new THREE.Vector3(LEN, 0, z));

// The view is always centered on the middle of the far wall (where the street vanishes)
const viewCenter = new THREE.Vector3(LEN, H / 2, 0);

// Fit: shift the view (never tilt the camera, so verticals stay vertical) to put viewCenter in
// the middle of the square, then widen/narrow the lens until the surfaces fill FILL of it
function layout() {
  const size = box.clientWidth;
  renderer.setSize(size, size);
  for (const m of lineMaterials) m.resolution.set(size, size);
  camera.clearViewOffset();
  camera.aspect = 1;
  let c;
  for (let i = 0; i < 8; i++) {
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    c = viewCenter.clone().project(camera);
    let extent = 0; // furthest any point reaches from the center (1 = half the square)
    for (const p of framePoints) {
      const s = p.clone().project(camera);
      extent = Math.max(extent, Math.abs(s.x - c.x), Math.abs(s.y - c.y));
    }
    const half = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * (extent / FILL));
    camera.fov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(half * 2), 20, 140);
  }
  camera.updateProjectionMatrix();
  c = viewCenter.clone().project(camera);
  camera.setViewOffset(size, size, (c.x * size) / 2, (-c.y * size) / 2, size, size);
  renderer.render(scene, camera);
}
layout();
addEventListener("resize", layout);
