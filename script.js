// Imports straight from full web addresses, so no import map is needed in the HTML.
import * as THREE from "https://esm.sh/three@0.160.0";
import { MapControls } from "https://esm.sh/three@0.160.0/examples/jsm/controls/MapControls.js";
import { SVGLoader } from "https://esm.sh/three@0.160.0/examples/jsm/loaders/SVGLoader.js";
// "Fat lines": unlike normal WebGL lines (always 1px), these can be any thickness
import { LineSegments2 } from "https://esm.sh/three@0.160.0/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "https://esm.sh/three@0.160.0/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "https://esm.sh/three@0.160.0/examples/jsm/lines/LineMaterial.js";
import {
  STREETS,
  BLOCK_COUNT,
  BUILDINGS_CSV,
  loadBuildings,
} from "./buildings.js"; // shared with street.html
import { createWater } from "./water.js"; // the rippling water under the map
import { createFloor } from "./floor.js"; // the prism's soft gradient floor
import { createConstrictChart } from "./constrict.js"; // the constrictiveness chart on that floor
// --- STYLE (all colors/opacities live in style.css as CSS variables) ---
// Read a CSS variable from :root in style.css
function cssValue(name) {
  return getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
}
// CSS color -> Three.js color (or null for "none" / missing)
function cssColor(name) {
  const value = cssValue(name);
  return value && value !== "none" ? new THREE.Color(value) : null;
}
// CSS number (e.g. an opacity), with a fallback if it's missing
function cssNumber(name, fallback) {
  const value = parseFloat(cssValue(name));
  return Number.isNaN(value) ? fallback : value;
}

// --- SCENE ---
// No scene background: the canvas is transparent, so the page background from style.css shows
const scene = new THREE.Scene();

// --- CAMERA ---
// A narrow field of view (like a telephoto lens) flattens perspective, so the view
// looks almost axonometric while still being a perspective camera.
const CAMERA_FOV = 15; // degrees; smaller = flatter / more axonometric
const camera = new THREE.PerspectiveCamera(
  CAMERA_FOV,
  innerWidth / innerHeight,
  1,
  20000, // far plane; adjusted automatically in the render loop
);
camera.position.set(0, 3000, 3000); // temporary, until the map loads

// Starting view direction: classic isometric angle (45° around, ~35° down)
const ISO_DIRECTION = new THREE.Vector3(1, 1, 1).normalize();
const START_ZOOM_MARGIN = 1.6; // how much empty space around the prism at load (1 = tight)

// --- RENDERER (creates the <canvas> and adds it to the page) ---
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); // alpha = transparent canvas
renderer.setSize(innerWidth, innerHeight);
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
document.body.appendChild(renderer.domElement);

// --- LIGHTS ---
scene.add(new THREE.AmbientLight(0xffffff, 0.6));
const sun = new THREE.DirectionalLight(0xffffff, 1);
sun.position.set(300, 500, 200);
scene.add(sun);

// --- CONTROLS ---
const controls = new MapControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.zoomToCursor = true;
controls.minDistance = 5;
controls.maxDistance = 20000; // replaced every frame by the "map just fits" limit below
// Keep the camera above the map: stop tilting just before it reaches the ground
controls.maxPolarAngle = Math.PI / 2 - 0.05;

// --- ZOOM-IN SPEED (depends on how far the camera is from the prism) ---
// Zooming in is fast when far from the prism and slows down smoothly as you get close.
// Zooming out always stays at the normal pace (1).
const ZOOM_IN_SPEED_FAR = 2.5; // speed when zoomed all the way out (1 = normal pace)
const ZOOM_IN_SPEED_NEAR = 0.35; // speed right up against the prism
let prismBox = null; // set once the map loads
let prismAxis = null; // [start, end] of the prism's center line, in world units once the map loads

function zoomInSpeed() {
  if (!prismBox) return 1;
  const near = controls.minDistance; // this close (or closer) = slowest
  const far = Math.max(controls.maxDistance, near * 2);
  const d = THREE.MathUtils.clamp(prismBox.distanceToPoint(camera.position), near, far);
  // 0 near the prism → 1 at the zoom-out limit, measured on a log scale so the change feels even
  const t = Math.log(d / near) / Math.log(far / near);
  return THREE.MathUtils.lerp(ZOOM_IN_SPEED_NEAR, ZOOM_IN_SPEED_FAR, t);
}

// Runs before the controls handle the wheel (capture phase), setting the speed for this step
window.addEventListener(
  "wheel",
  (e) => {
    controls.zoomSpeed = e.deltaY < 0 ? zoomInSpeed() : 1; // deltaY < 0 = zooming in
  },
  { capture: true, passive: true }
);

// --- ZOOM-OUT LIMIT 2: the prism always takes up at least this share of the window width ---
const PRISM_MIN_SCREEN_SHARE = 0.2; // 0.2 = 20%
const prismDir = new THREE.Vector3();
const camRight = new THREE.Vector3();
const camUp = new THREE.Vector3();

// The farthest camera distance (from the view center) at which the prism is still that wide.
// Uses how long the prism looks from the current angle, but not where it is on screen,
// so panning away from it never pulls the camera in.
function distanceForPrismShare() {
  prismDir.subVectors(prismAxis[1], prismAxis[0]);
  const length = prismDir.length();
  camRight.setFromMatrixColumn(camera.matrixWorld, 0);
  camUp.setFromMatrixColumn(camera.matrixWorld, 1);
  // Length as seen on screen (seen end-on it shrinks; don't let that count for less than half)
  const seen = Math.max(
    Math.hypot(prismDir.dot(camRight), prismDir.dot(camUp)),
    length * 0.5,
  );
  const hHalf = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect);
  return seen / (PRISM_MIN_SCREEN_SHARE * 2 * Math.tan(hHalf));
}

// --- ZOOM-OUT LIMIT (Brooklyn just fits in the window, no further) ---
// 1 = stop where all of Brooklyn fits; smaller = stop closer in; bigger = a bit more room
const ZOOM_OUT_LIMIT = 1;
let mapBounds = null; // the whole map's box, set once the map loads (pan limit, far plane)
const mapCenter = new THREE.Vector3(); // center of what the zoom limit fits (Brooklyn)
const mapCorners = []; // ground corners of what the zoom limit fits (Brooklyn)
const brooklynParts = []; // Brooklyn's shapes, measured once the map loads
const landFills = []; // every borough's filled shape (so ripples only start over water)
let water = null; // the rippling water surface (water.js), created once the map loads

// --- PAN LIMIT (the view's center stays over Brooklyn) ---
// Extra room past Brooklyn's edges, as a fraction of its size (0 = exactly its edges)
const PAN_MARGIN = 0.05;
let panBounds = null; // set once the map loads
const fitCamera = new THREE.PerspectiveCamera(); // scratch camera for testing distances
const tmp = new THREE.Vector3();

// Would every map corner be on screen if the camera were `distance` away from `target`?
function mapFitsAt(target, direction, distance) {
  fitCamera.position.copy(target).addScaledVector(direction, distance);
  fitCamera.lookAt(target);
  fitCamera.updateMatrixWorld();
  for (const corner of mapCorners) {
    tmp.copy(corner).applyMatrix4(fitCamera.matrixWorldInverse);
    if (tmp.z > -fitCamera.near) return false; // behind the camera
    tmp.applyMatrix4(fitCamera.projectionMatrix);
    if (Math.abs(tmp.x) > 1 || Math.abs(tmp.y) > 1) return false; // off screen
  }
  return true;
}

// Smallest distance at which the whole map fits (binary search)
function distanceToFitMap(target, direction) {
  fitCamera.copy(camera); // same lens and window shape as the real camera
  let near = controls.minDistance,
    far = 1e6;
  for (let i = 0; i < 40; i++) {
    const mid = (near + far) / 2;
    if (mapFitsAt(target, direction, mid)) far = mid;
    else near = mid;
  }
  return far;
}

// --- BASEMAP ---
const BROOKLYN_INDEX = 0; // Brooklyn is the 1st shape in BASEMAPSVG.svg
// (map colors: see style.css)

// --- 3RD AVE PRISM SIZE (built from the red rectangle in the SVG) ---
const PRISM_WIDTH_SCALE = 2; // how much wider than the red rectangle (1 = same width)
const PRISM_HEIGHT = 2.5; // height, in SVG units (the red rectangle is ~50 long)
// Cross streets (STREETS) and the buildings CSV are set up in buildings.js
const PRISM_DIVISIONS = BLOCK_COUNT; // one slice per block
const LABEL_GAP = 0.5; // space between the prism's side and the street name (SVG units)

// --- BUILDINGS (lollipops from the CSV, see buildings.js) ---
const LOLLIPOP_TOP_OFFSET = 0.2; // the tallest lollipop stops this far below the prism's top (SVG units)
const LOLLIPOP_MAX_HEIGHT = PRISM_HEIGHT - LOLLIPOP_TOP_OFFSET; // tallest building's lollipop height
// Lollipops are flat (2D), standing against each long facade of the prism (west buildings
// on the west facade, east buildings on the east facade).
const LOLLIPOP_FACADE_OFFSET = 0.01; // how far out from the facade they sit (SVG units)

// --- KEYBOARD NAVIGATION ---
const WASD_SPEED = 0.8; // how fast W/A/S/D moves, relative to how zoomed in you are

// Hover state
const hoverFaces = []; // invisible-until-hovered face of each slice (what the mouse can "hit")
const topCross = { normal: null, hover: null, lines: [] }; // lines across the prism's top at each slice boundary
let avenue = null; // prism layout (corners, sides, directions), saved for placing lollipops
const streetLabels = { A: [], B: [] }; // flat text labels per street, one set beside each facade
// (prism colors: see style.css)
const lineMaterials = []; // fat-line materials that need the window size kept up to date
// Takes the 4 corners of the red rectangle and returns a widened copy.
// The width grows outward from the rectangle's center line; the length stays the same.
function widenRectangle(points, widthScale) {
  const [p0, p1, p2] = points;
  const center = new THREE.Vector2();
  for (const p of points.slice(0, 4)) center.add(p);
  center.divideScalar(4);

  // The two edges at p1: the longer one is the length, the shorter one the width
  let lengthEdge = new THREE.Vector2().subVectors(p1, p0);
  let widthEdge = new THREE.Vector2().subVectors(p2, p1);
  if (widthEdge.length() > lengthEdge.length())
    [lengthEdge, widthEdge] = [widthEdge, lengthEdge];

  // The shape in the SVG is slightly slanted (a parallelogram, corners ~76°/104°).
  // Square it up: the width runs exactly perpendicular to the length (true 90° corners),
  // keeping the same center, length, and width, and the same side it points to.
  const perpendicular = new THREE.Vector2(-lengthEdge.y, lengthEdge.x).normalize();
  widthEdge = perpendicular.multiplyScalar(widthEdge.dot(perpendicular));

  const halfLength = lengthEdge.clone().multiplyScalar(0.5);
  const halfWidth = widthEdge.clone().multiplyScalar(0.5 * widthScale);

  // Four corners, going around the rectangle
  return [
    center.clone().sub(halfLength).sub(halfWidth),
    center.clone().add(halfLength).sub(halfWidth),
    center.clone().add(halfLength).add(halfWidth),
    center.clone().sub(halfLength).add(halfWidth),
  ];
}

// Draws text onto a canvas and puts it on a flat plane, for lying on the map.
// The plane is centered on its position; its width is saved in label.userData.width.
function makeTextLabel(text, style) {
  const fontPx = 128; // drawing resolution (bigger = sharper)
  const font = `${style.fontWeight} ${fontPx}px ${style.fontFamily}`;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  ctx.font = font;
  const pad = fontPx * 0.1;
  canvas.width = Math.ceil(ctx.measureText(text).width + pad * 2);
  canvas.height = Math.ceil(fontPx * 1.3);
  ctx.font = font; // resizing the canvas resets this
  ctx.fillStyle = style.color;
  ctx.textBaseline = "middle";
  ctx.fillText(text, pad, canvas.height / 2);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy(); // stays sharp at low angles

  const height = style.size;
  const width = (height * canvas.width) / canvas.height;
  const geometry = new THREE.PlaneGeometry(width, height); // centered on its position
  const label = new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  label.scale.y = -1; // SVG y points down; flip so the text isn't mirrored
  label.userData.width = width;
  return label;
}

// --- BASEMAP (SVG shapes drawn as 3D fills + outlines) ---
new SVGLoader().load(
  "BASEMAPSVG.svg",
  (data) => {
    // Runs only after the SVG has finished loading
    const basemap = new THREE.Group();
    let prism = null;

    // Pull the look from style.css
    const MAP_STYLE = {
      other: {
        fill: cssColor("--map-other-fill"),
        stroke: cssColor("--map-other-stroke"),
      },
      brooklyn: {
        fill: cssColor("--map-brooklyn-fill"),
        stroke: cssColor("--map-brooklyn-stroke"),
      },
    };
    const PRISM_STYLE = {
      fill: cssColor("--prism-fill"),
      fillOpacity: cssNumber("--prism-fill-opacity", 1),
      stroke: cssColor("--prism-stroke"),
      strokeOpacity: cssNumber("--prism-stroke-opacity", 1),
      strokeWeight: cssNumber("--prism-stroke-weight", 1),
      dividerStroke: cssColor("--prism-divider-stroke"),
      dividerOpacity: cssNumber("--prism-divider-opacity", 1),
      dividerWeight: cssNumber("--prism-divider-weight", 1),
      hoverFill: cssColor("--slice-hover-fill") ?? new THREE.Color("yellow"),
      hoverOpacity: cssNumber("--slice-hover-opacity", 0.5),
      topWeight: cssNumber("--facade-top-weight", 0.6),
      topHoverWeight: cssNumber("--facade-top-hover-weight", 1.4),
      topOpacity: cssNumber("--facade-top-opacity", 0.5),
      topHoverOpacity: cssNumber("--facade-top-hover-opacity", 0.5),
    };
    const LABEL_STYLE = {
      color: cssValue("--street-label-color") || "gray",
      fontFamily:
        cssValue("--street-label-font-family") ||
        "Helvetica, Arial, sans-serif",
      fontWeight: cssValue("--street-label-font-weight") || "bold",
      size: cssNumber("--street-label-size", 1),
    };

    data.paths.forEach((path, i) => {
      // The red rectangle (inside <g id="_3rd_avenue">) becomes a 3D prism instead of a flat shape
      if (path.userData.node.parentNode.id === "_3rd_avenue") {
        const corners = widenRectangle(
          path.subPaths[0].getPoints(),
          PRISM_WIDTH_SCALE,
        );
        // The two ends of the prism's center line (for the zoom-out limit)
        prismAxis = [
          new THREE.Vector3((corners[0].x + corners[3].x) / 2, (corners[0].y + corners[3].y) / 2, 0),
          new THREE.Vector3((corners[1].x + corners[2].x) / 2, (corners[1].y + corners[2].y) / 2, 0),
        ];

        // Floor: the prism's footprint in a soft, still gradient of three colors
        const floorColors = [1, 2, 3].map((n) => cssColor(`--prism-floor-color-${n}`));
        if (floorColors.every((c) => c !== null)) {
          const floor = createFloor(new THREE.ShapeGeometry(new THREE.Shape(corners)), {
            colors: floorColors,
            spread: cssNumber("--prism-floor-gradient-size", 14),
          });
          floor.position.z = -0.01; // a hair above the ground ("up" is -z here)
          basemap.add(floor);
        }

        // Extrude the widened rectangle straight up into a box shape
        const prismGeometry = new THREE.ExtrudeGeometry(
          new THREE.Shape(corners),
          {
            depth: PRISM_HEIGHT,
            bevelEnabled: false,
          },
        );
        // Fill (color + opacity from style.css; "none" = invisible fill)
        prism = new THREE.Mesh(
          prismGeometry,
          new THREE.MeshBasicMaterial({
            color: PRISM_STYLE.fill ?? 0xffffff,
            visible: PRISM_STYLE.fill !== null,
            transparent: true,
            opacity: PRISM_STYLE.fillOpacity,
            depthWrite: false, // lets you see the map and back edges through it
          }),
        );
        // Stroke: lines along the box's 12 edges, with adjustable thickness
        if (PRISM_STYLE.stroke !== null) {
          const edgeMaterial = new LineMaterial({
            color: PRISM_STYLE.stroke,
            linewidth: PRISM_STYLE.strokeWeight, // in pixels
            transparent: true,
            opacity: PRISM_STYLE.strokeOpacity,
          });
          edgeMaterial.resolution.set(innerWidth, innerHeight); // needed to size lines in pixels
          lineMaterials.push(edgeMaterial);
          prism.add(
            new LineSegments2(
              new LineSegmentsGeometry().fromEdgesGeometry(
                new THREE.EdgesGeometry(prismGeometry),
              ),
              edgeMaterial,
            ),
          );
        }
        // Dividers: the prism stays one solid piece, but lines wrap around it at
        // evenly spaced points along its length, marking PRISM_DIVISIONS sections
        if (PRISM_STYLE.dividerStroke !== null) {
          const [c0, c1, c2, c3] = corners; // c0→c1 and c3→c2 run along the length
          const H = PRISM_HEIGHT;
          const positions = [];
          for (let k = 1; k < PRISM_DIVISIONS; k++) {
            const t = k / PRISM_DIVISIONS;
            const a = new THREE.Vector2().lerpVectors(c0, c1, t); // point on one long side
            const b = new THREE.Vector2().lerpVectors(c3, c2, t); // matching point on the other
            // A loop across the prism: two sides + bottom. (z = 0 is the TOP here; the top
            // segment is drawn separately as a "top cross line" so it can be heavier.)
            positions.push(
              b.x,
              b.y,
              0,
              b.x,
              b.y,
              H,
              b.x,
              b.y,
              H,
              a.x,
              a.y,
              H,
              a.x,
              a.y,
              H,
              a.x,
              a.y,
              0,
            );
          }
          const dividerMaterial = new LineMaterial({
            color: PRISM_STYLE.dividerStroke,
            linewidth: PRISM_STYLE.dividerWeight, // in pixels
            transparent: true,
            opacity: PRISM_STYLE.dividerOpacity,
          });
          dividerMaterial.resolution.set(innerWidth, innerHeight);
          lineMaterials.push(dividerMaterial);
          prism.add(
            new LineSegments2(
              new LineSegmentsGeometry().setPositions(positions),
              dividerMaterial,
            ),
          );
        }

        // ---- HOVER FACES: each slice gets its own outer faces, hidden until hovered ----
        // (Inside the prism's own coordinates, z = 0 is the TOP and z = H is the bottom,
        // because the prism is flipped to sit on the map.)
        {
          const [c0, c1, c2, c3] = corners;
          const H = PRISM_HEIGHT;
          const N = PRISM_DIVISIONS;

          // Top cross lines: the short lines running ACROSS the prism's top surface at every
          // slice boundary (one per street, k = 0..N). Heavier + softer than the other lines;
          // hovering a slice swaps its two bounding lines to the heavier "hover" material.
          const makeTopMaterial = (weight, opacity) => {
            const m = new LineMaterial({
              color: cssColor("--facade-top-stroke") ?? PRISM_STYLE.stroke ?? 0xffffff,
              linewidth: weight,
              transparent: true,
              opacity,
              depthWrite: false,
            });
            m.resolution.set(innerWidth, innerHeight);
            lineMaterials.push(m);
            return m;
          };
          topCross.normal = makeTopMaterial(
            PRISM_STYLE.topWeight,
            PRISM_STYLE.topOpacity,
          );
          topCross.hover = makeTopMaterial(
            PRISM_STYLE.topHoverWeight,
            PRISM_STYLE.topHoverOpacity,
          );
          for (let k = 0; k <= N; k++) {
            const a = new THREE.Vector2().lerpVectors(c0, c1, k / N); // on side A
            const b = new THREE.Vector2().lerpVectors(c3, c2, k / N); // matching point on side B
            const line = new LineSegments2(
              new LineSegmentsGeometry().setPositions([
                a.x,
                a.y,
                0,
                b.x,
                b.y,
                0,
              ]), // z = 0 = top
              topCross.normal,
            );
            prism.add(line);
            topCross.lines.push(line);
          }

          // Walls: each inner top line extruded straight down to the floor, as a faint
          // see-through sheet (no outline). Look: --prism-wall-* in style.css.
          const wallFill = cssColor("--prism-wall-fill");
          if (wallFill !== null) {
            const wallMaterial = new THREE.MeshBasicMaterial({
              color: wallFill,
              transparent: true,
              opacity: cssNumber("--prism-wall-opacity", 0.05),
              side: THREE.DoubleSide,
              depthWrite: false,
            });
            const wallPoints = [];
            for (let k = 1; k < N; k++) {
              // (k = 0 and k = N are the prism's own end faces, already filled)
              const a = new THREE.Vector2().lerpVectors(c0, c1, k / N);
              const b = new THREE.Vector2().lerpVectors(c3, c2, k / N);
              // two triangles: top a, top b, bottom b / top a, bottom b, bottom a
              wallPoints.push(a.x, a.y, 0, b.x, b.y, 0, b.x, b.y, H);
              wallPoints.push(a.x, a.y, 0, b.x, b.y, H, a.x, a.y, H);
            }
            const wallGeometry = new THREE.BufferGeometry();
            wallGeometry.setAttribute(
              "position",
              new THREE.Float32BufferAttribute(wallPoints, 3),
            );
            const walls = new THREE.Mesh(wallGeometry, wallMaterial);
            // Draw after the prism's fill and the hover highlights, so they never cover the
            // walls: the walls look the same whether or not a slice is hovered
            walls.renderOrder = 1;
            prism.add(walls);
          }

          // A flat 4-cornered face from 4 [x, y, z] points.
          // side = "A" or "B" (which long facade it's on), or null for the top (a blocker:
          // it catches the mouse so the top never highlights, but nothing lights up).
          const makeFace = (sliceIndex, side, pts) => {
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute(
              "position",
              new THREE.Float32BufferAttribute(pts.flat(), 3),
            );
            geometry.setIndex([0, 1, 2, 0, 2, 3]);
            const face = new THREE.Mesh(
              geometry,
              new THREE.MeshBasicMaterial({
                color: PRISM_STYLE.hoverFill,
                transparent: true,
                opacity: PRISM_STYLE.hoverOpacity,
                side: THREE.DoubleSide,
                depthWrite: false,
                visible: false, // hidden, but the mouse can still detect it
              }),
            );
            face.userData.slice = sliceIndex;
            face.userData.side = side;
            prism.add(face);
            hoverFaces.push(face);
          };

          for (let k = 0; k < N; k++) {
            const a0 = new THREE.Vector2().lerpVectors(c0, c1, k / N); // side A, start of slice
            const a1 = new THREE.Vector2().lerpVectors(c0, c1, (k + 1) / N); // side A, end
            const b0 = new THREE.Vector2().lerpVectors(c3, c2, k / N); // side B, start
            const b1 = new THREE.Vector2().lerpVectors(c3, c2, (k + 1) / N); // side B, end

            makeFace(k, null, [
              [a0.x, a0.y, 0],
              [a1.x, a1.y, 0],
              [b1.x, b1.y, 0],
              [b0.x, b0.y, 0],
            ]); // top (blocker)
            makeFace(k, "A", [
              [a0.x, a0.y, 0],
              [a1.x, a1.y, 0],
              [a1.x, a1.y, H],
              [a0.x, a0.y, H],
            ]); // side A facade
            makeFace(k, "B", [
              [b0.x, b0.y, 0],
              [b1.x, b1.y, 0],
              [b1.x, b1.y, H],
              [b0.x, b0.y, H],
            ]); // side B facade
          }

          // ---- STREET LABELS: flat on the map, running perpendicular to the prism ----
          // One set of labels beside each long facade; hovering a facade shows that side's set.
          const across = new THREE.Vector2().subVectors(c3, c0).normalize(); // from side A toward side B
          // Both sides read in the same direction (-across) so they're never upside down
          // relative to each other
          const readAngle = Math.atan2(-across.y, -across.x);
          // SVG y points down, so the end with the smaller y is north (Baltic St)
          const northAtEnd = c1.y < c0.y;

          const sides = {
            A: { from: c0, to: c1, outward: across.clone().negate() },
            B: { from: c3, to: c2, outward: across.clone() },
          };
          for (const [sideName, side] of Object.entries(sides)) {
            for (let k = 0; k <= N; k++) {
              const label = makeTextLabel(
                STREETS[northAtEnd ? N - k : k],
                LABEL_STYLE,
              );
              // Center the text just outside this facade, at this street's boundary line
              const center = new THREE.Vector2()
                .lerpVectors(side.from, side.to, k / N)
                .addScaledVector(
                  side.outward,
                  LABEL_GAP + label.userData.width / 2,
                );
              label.position.set(center.x, center.y, -0.02); // -z = slightly above the map
              label.rotation.z = readAngle; // text runs across the prism
              label.visible = false;
              basemap.add(label);
              streetLabels[sideName][k] = label;
            }
          }

          // Save the layout so the lollipops can be placed once the CSV loads
          avenue = {
            basemap,
            sides,
            northAtEnd,
            halfWidth: c0.distanceTo(c3) / 2,
            // East is +x in the SVG, so whichever facade lies further toward +x is east
            eastSide: across.x > 0 ? "B" : "A",
          };
        }
        // In the map's flipped coordinates, "up" is -z, so start the prism at -height
        // and it extrudes up to sit exactly on the map surface
        prism.position.z = -PRISM_HEIGHT;
        basemap.add(prism);
        return;
      }

      // Pick a style: Brooklyn or everything else
      const style = i === BROOKLYN_INDEX ? MAP_STYLE.brooklyn : MAP_STYLE.other;

      // Fill: turn the outline into a flat filled shape
      if (style.fill !== null) {
        const fillMaterial = new THREE.MeshBasicMaterial({
          color: style.fill,
          side: THREE.DoubleSide, // visible from both sides after we rotate the map
          polygonOffset: true, // push fills back slightly so outlines draw on top
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        });
        for (const shape of SVGLoader.createShapes(path)) {
          const fill = new THREE.Mesh(new THREE.ShapeGeometry(shape), fillMaterial);
          basemap.add(fill);
          landFills.push(fill);
          if (i === BROOKLYN_INDEX) brooklynParts.push(fill);
        }
      }

      // Outline: draw each piece of the path as a line
      if (style.stroke !== null) {
        const lineMaterial = new THREE.LineBasicMaterial({
          color: style.stroke,
        });
        for (const subPath of path.subPaths) {
          const geometry = new THREE.BufferGeometry().setFromPoints(
            subPath.getPoints(),
          );
          const outline = new THREE.Line(geometry, lineMaterial);
          basemap.add(outline);
          if (i === BROOKLYN_INDEX) brooklynParts.push(outline);
        }
      }
    });

    // SVG is drawn on x/y (like a wall); rotate it to lie flat on the ground.
    // +90° (not -90°) keeps the map from being mirrored, since SVG y points down.
    basemap.rotation.x = Math.PI / 2;

    // Scale to 1000 units wide (measure the drawing, then resize it)
    const size = new THREE.Box3()
      .setFromObject(basemap)
      .getSize(new THREE.Vector3());
    basemap.scale.setScalar(1000 / size.x);

    // Center the map on the origin
    const center = new THREE.Box3()
      .setFromObject(basemap)
      .getCenter(new THREE.Vector3());
    basemap.position.set(-center.x, 0, -center.z);

    scene.add(basemap);
    basemap.updateMatrixWorld(true);

    // Remember the map's outer box (pan limit) and Brooklyn's box (zoom-out limit)
    mapBounds = new THREE.Box3().setFromObject(basemap);
    const zoomBounds = new THREE.Box3();
    for (const part of brooklynParts) zoomBounds.expandByObject(part);
    if (zoomBounds.isEmpty()) zoomBounds.copy(mapBounds); // fallback: Brooklyn not found
    zoomBounds.getCenter(mapCenter);
    const zoomSize = zoomBounds.getSize(new THREE.Vector3());
    panBounds = zoomBounds.clone().expandByVector(zoomSize.multiplyScalar(PAN_MARGIN));
    panBounds.min.y = mapBounds.min.y; // keep the full height range (Brooklyn itself is flat)
    panBounds.max.y = mapBounds.max.y;
    const { min, max } = zoomBounds;
    // Only the 4 ground-level corners (the map is flat)
    for (const x of [min.x, max.x])
      for (const z of [min.z, max.z])
        mapCorners.push(new THREE.Vector3(x, 0, z));

    // Water: one big surface just under the map, reaching well past its edges
    water = createWater(
      {
        color: cssColor("--water-color") ?? new THREE.Color("#eeeeee"),
        stroke: cssColor("--water-stroke") ?? new THREE.Color("#ffffff"),
        strokeOpacity: cssNumber("--water-stroke-opacity", 0.8),
        strokeWeight: cssNumber("--water-stroke-weight", 1),
        chalk: cssNumber("--water-line-chalk", 0.5),
        cellSize: cssNumber("--water-line-spacing", 14),
        wobble: cssNumber("--water-line-wobble", 0.35),
        speed: cssNumber("--water-line-speed", 0.03),
        rippleLife: cssNumber("--water-ripple-time", 1.6),
      },
      Math.max(mapBounds.max.x - mapBounds.min.x, mapBounds.max.z - mapBounds.min.z) * 8,
    );
    water.mesh.position.set(
      (mapBounds.min.x + mapBounds.max.x) / 2,
      -1, // just below the boroughs, so land always covers it
      (mapBounds.min.z + mapBounds.max.z) / 2,
    );
    scene.add(water.mesh);

    // Starting view: look at the prism from the isometric angle, close enough to fill the view
    if (prism) {
      prismBox = new THREE.Box3().setFromObject(prism);
      prismAxis.forEach((p) => basemap.localToWorld(p)); // map units → world
      const prismSphere = prismBox.getBoundingSphere(new THREE.Sphere());
      const vHalf = THREE.MathUtils.degToRad(camera.fov / 2);
      const hHalf = Math.atan(Math.tan(vHalf) * camera.aspect);
      const distance =
        (prismSphere.radius / Math.sin(Math.min(vHalf, hHalf))) *
        START_ZOOM_MARGIN;

      controls.target.copy(prismSphere.center);
      camera.position
        .copy(prismSphere.center)
        .addScaledVector(ISO_DIRECTION, distance);
      controls.update();
    }

    loadBuildings().then(drawLollipops); // map is ready, so the lollipops can be placed
  },
  undefined,
  (err) => console.error("Could not load BASEMAPSVG.svg:", err), // shows in F12 console
);

// =====================================================================
// BUILDINGS: one lollipop per CSV row (loading/parsing is in buildings.js)
// =====================================================================

function drawLollipops(buildings) {
  if (!avenue || buildings.length === 0) return;
  const { basemap, sides, northAtEnd, eastSide } = avenue;
  const westSide = eastSide === "A" ? "B" : "A";

  // Height is proportional: the tallest building gets LOLLIPOP_MAX_HEIGHT
  const maxHeight = Math.max(...buildings.map((b) => b.height));

  const style = {
    stick: cssColor("--lollipop-stick") ?? new THREE.Color("#555"),
    stickOpacity: cssNumber("--lollipop-stick-opacity", 1),
    stickWeight: cssNumber("--lollipop-stick-weight", 1),
    head: cssColor("--lollipop-head") ?? new THREE.Color("#555"),
    headSize: cssNumber("--lollipop-head-size", 0.12),
  };

  const stickPositions = [];
  const headMatrices = [];
  const up = new THREE.Vector3(0, 0, -1); // in map coordinates "up" is -z

  for (const b of buildings) {
    // b.position: 0 at Baltic St (north end) → 1 at Prospect Ave (south end)
    const t = northAtEnd ? 1 - b.position : b.position; // the prism's own start→end direction
    // Flat against its side's facade: on the long edge, nudged a hair outward so it
    // doesn't flicker against the facade's yellow hover fill
    const side = sides[b.side === "E" ? eastSide : westSide];
    const point = new THREE.Vector2()
      .lerpVectors(side.from, side.to, t)
      .addScaledVector(side.outward, LOLLIPOP_FACADE_OFFSET);
    const h = (b.height / maxHeight) * LOLLIPOP_MAX_HEIGHT;

    stickPositions.push(point.x, point.y, 0, point.x, point.y, -h);

    // Head: a flat circle lying in the facade's plane (facing outward)
    const along = new THREE.Vector3(
      side.to.x - side.from.x,
      side.to.y - side.from.y,
      0,
    ).normalize();
    const outward = new THREE.Vector3(side.outward.x, side.outward.y, 0);
    headMatrices.push(
      new THREE.Matrix4()
        .makeBasis(along, up, outward)
        .setPosition(point.x, point.y, -h),
    );
  }

  // Sticks: one fat-line object for all of them
  const stickMaterial = new LineMaterial({
    color: style.stick,
    linewidth: style.stickWeight,
    transparent: style.stickOpacity < 1,
    opacity: style.stickOpacity,
  });
  stickMaterial.resolution.set(innerWidth, innerHeight);
  lineMaterials.push(stickMaterial);
  basemap.add(
    new LineSegments2(
      new LineSegmentsGeometry().setPositions(stickPositions),
      stickMaterial,
    ),
  );

  // Heads: one flat circle shape, drawn many times (fast even with lots of buildings)
  const heads = new THREE.InstancedMesh(
    new THREE.CircleGeometry(style.headSize, 24),
    new THREE.MeshBasicMaterial({ color: style.head, side: THREE.DoubleSide }),
    headMatrices.length,
  );
  headMatrices.forEach((m, i) => heads.setMatrixAt(i, m));
  basemap.add(heads);

  console.log(`Drew ${buildings.length} lollipops from ${BUILDINGS_CSV}`);

  // Constrictiveness chart on the floor (only if the CSV has a constrict column)
  const chart = createConstrictChart(
    buildings,
    avenue,
    {
      fill: cssColor("--constrict-fill") ?? new THREE.Color("#cfe2f3"),
      fillOpacity: cssNumber("--constrict-fill-opacity", 0.15),
      hatch: cssColor("--constrict-hatch") ?? new THREE.Color("#ffffff"),
      hatchOpacity: cssNumber("--constrict-hatch-opacity", 0.5),
      hatchSpacing: cssNumber("--constrict-hatch-spacing", 0.5),
      hatchWeight: cssNumber("--constrict-hatch-weight", 0.6),
      centerGap: cssNumber("--constrict-center-gap", 0.04),
    },
  );
  if (chart) basemap.add(chart);
}

// --- RESIZE ---
addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  for (const m of lineMaterials) m.resolution.set(innerWidth, innerHeight); // keep line widths correct
});

// --- HOVER (highlight a slice's face + show its two bookending street names) ---
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let pointerInside = false;
let hoveredFace = null;

renderer.domElement.addEventListener("pointermove", (e) => {
  pointer.set(
    (e.clientX / innerWidth) * 2 - 1,
    -(e.clientY / innerHeight) * 2 + 1,
  );
  pointerInside = true;
});
renderer.domElement.addEventListener(
  "pointerleave",
  () => (pointerInside = false),
);

// --- CLICKS ---
//   a top line across the prism → snapshot.html (for that cross street)
//   a facade                    → that block's chart on street.html
// A click only counts if the mouse barely moved (so dragging the map doesn't open anything)
const pressedAt = new THREE.Vector2();
renderer.domElement.addEventListener("pointerdown", (e) =>
  pressedAt.set(e.clientX, e.clientY),
);
renderer.domElement.addEventListener("pointerup", (e) => {
  if (e.button !== 0) return;
  if (pressedAt.distanceTo({ x: e.clientX, y: e.clientY }) > 5) return;

  // Top lines win over facades (a line sits right on the facades' top edge)
  if (hoveredLine) {
    location.href = `snapshot.html?street=${lineStreet(hoveredLine)}`;
    return;
  }

  if (!hoveredFace) return;
  const { slice, side } = hoveredFace.userData;
  // Slices count from the prism's own start corner; blocks count from Baltic St (north)
  const block = avenue.northAtEnd ? PRISM_DIVISIONS - 1 - slice : slice;
  const compass = side === avenue.eastSide ? "E" : "W";
  location.href = `street.html?block=${block}&side=${compass}`;
});

function setHovered(face) {
  if (face === hoveredFace) return;
  if (hoveredFace) {
    hoveredFace.material.visible = false;
    const { slice: k, side } = hoveredFace.userData;
    streetLabels[side][k].visible = streetLabels[side][k + 1].visible = false;
  }
  hoveredFace = face;
  if (face) {
    face.material.visible = true;
    // Show the slice's two bookending streets, on the same side as the hovered facade
    const { slice: k, side } = face.userData;
    streetLabels[side][k].visible = streetLabels[side][k + 1].visible = true;
  }
}

// Top cross lines that open a snapshot page. Streets listed here keep a plain line
// (no hover, no click).
const NO_SNAPSHOT_STREETS = ["Prospect Ave"];

// Which street a top line sits on: index in STREETS (0 = Baltic St)
function lineStreet(line) {
  const k = topCross.lines.indexOf(line); // counts from the prism's start corner
  return avenue.northAtEnd ? PRISM_DIVISIONS - k : k;
}
function snapshotLines() {
  return topCross.lines.filter((l) => !NO_SNAPSHOT_STREETS.includes(STREETS[lineStreet(l)]));
}

// Top cross lines are hovered on their own: only the one line under the mouse gets heavier
let hoveredLine = null;
const LINE_HOVER_TOLERANCE = 6; // how close (in pixels) the mouse must be to a top line to hover it
raycaster.params.Line2 = { threshold: LINE_HOVER_TOLERANCE };

function setHoveredLine(line) {
  if (line === hoveredLine) return;
  if (hoveredLine) hoveredLine.material = topCross.normal;
  hoveredLine = line;
  if (line) line.material = topCross.hover;
}

// --- "3rd Avenue" label (bottom-left, see .place-label in style.css) ---
// Shows while the mouse is over the prism or within this many pixels of its footprint
const PRISM_NEAR_PX = 60;
const placeLabel = document.querySelector(".place-label");
function showPlaceLabel(on) {
  placeLabel?.classList.toggle("visible", on);
}
const nearA = new THREE.Vector2(), nearB = new THREE.Vector2(), nearP = new THREE.Vector2();
const nearV = new THREE.Vector3();
function toScreen(v, out) {
  nearV.copy(v).project(camera);
  return out.set(((nearV.x + 1) / 2) * innerWidth, ((1 - nearV.y) / 2) * innerHeight);
}
function pointerNearPrism() {
  if (!prismAxis) return false;
  nearP.set(((pointer.x + 1) / 2) * innerWidth, ((1 - pointer.y) / 2) * innerHeight);
  // Distance from the mouse to the prism's center line, as drawn on screen
  toScreen(prismAxis[0], nearA);
  toScreen(prismAxis[1], nearB);
  const ab = nearB.clone().sub(nearA);
  const t = THREE.MathUtils.clamp(nearP.clone().sub(nearA).dot(ab) / (ab.lengthSq() || 1), 0, 1);
  return nearP.distanceTo(nearA.clone().addScaledVector(ab, t)) < PRISM_NEAR_PX;
}

function updateHover() {
  if (!pointerInside || hoverFaces.length === 0) {
    setHovered(null);
    setHoveredLine(null);
    showPlaceLabel(false);
    renderer.domElement.style.cursor = "";
    return;
  }
  raycaster.setFromCamera(pointer, camera);

  const hit = raycaster.intersectObjects(hoverFaces, false)[0]; // closest face under the mouse
  // "3rd Avenue" shows while the mouse is over the prism or close to it
  showPlaceLabel(Boolean(hit) || pointerNearPrism());
  // The top (side === null) only blocks; hovering it highlights nothing
  setHovered(hit && hit.object.userData.side ? hit.object : null);

  const lineHit = raycaster.intersectObjects(snapshotLines(), false)[0];
  setHoveredLine(lineHit ? lineHit.object : null);

  renderer.domElement.style.cursor =
    hoveredFace || hoveredLine ? "pointer" : "";
}

// --- WATER RIPPLES: moving the cursor over water leaves a trail of ripples ---
const waterClock = new THREE.Clock();
const waterRay = new THREE.Raycaster();
const lastRipplePointer = new THREE.Vector2(9, 9); // off screen
let lastRippleTime = -1;
const RIPPLE_EVERY = 0.12; // seconds between ripples while the cursor keeps moving
const RIPPLE_MIN_MOVE = 0.015; // how far the cursor must move before the next ripple (screen fraction)

function updateWater() {
  if (!water) return;
  const now = waterClock.getElapsedTime();
  water.update(now);
  if (!pointerInside || now - lastRippleTime < RIPPLE_EVERY) return;
  if (pointer.distanceTo(lastRipplePointer) < RIPPLE_MIN_MOVE * 2) return;

  // Only start a ripple if the first thing under the cursor is water (not land)
  waterRay.setFromCamera(pointer, camera);
  const hit = waterRay.intersectObjects([water.mesh, ...landFills], false)[0];
  lastRipplePointer.copy(pointer);
  if (!hit || hit.object !== water.mesh) return;

  // Ripple size follows the zoom, so it looks about the same size on screen
  const radius = camera.position.distanceTo(hit.point) * cssNumber("--water-ripple-size", 0.025);
  water.ripple(hit.point.x, hit.point.z, radius);
  lastRippleTime = now;
}

// --- KEYBOARD (W/A/S/D slides the view over the map, like panning) ---
const keysDown = new Set();
addEventListener("keydown", (e) => {
  const k = e.key.toLowerCase();
  if ("wasd".includes(k) && k.length === 1) keysDown.add(k);
});
addEventListener("keyup", (e) => keysDown.delete(e.key.toLowerCase()));
addEventListener("blur", () => keysDown.clear()); // don't keep moving if the window loses focus

const clock = new THREE.Clock();
const forward = new THREE.Vector3();
const right = new THREE.Vector3();
const move = new THREE.Vector3();

function updateKeyboardMove() {
  const dt = Math.min(clock.getDelta(), 0.1); // seconds since last frame (capped)
  if (keysDown.size === 0) return;

  // "Forward" = where the camera faces, flattened onto the ground
  camera.getWorldDirection(forward);
  forward.y = 0;
  forward.normalize();
  right.crossVectors(forward, camera.up).normalize();

  move
    .set(0, 0, 0)
    .addScaledVector(
      forward,
      (keysDown.has("w") ? 1 : 0) - (keysDown.has("s") ? 1 : 0),
    )
    .addScaledVector(
      right,
      (keysDown.has("d") ? 1 : 0) - (keysDown.has("a") ? 1 : 0),
    );
  if (move.lengthSq() === 0) return;

  // Move faster when zoomed out, slower when zoomed in
  const speed = camera.position.distanceTo(controls.target) * WASD_SPEED;
  move.normalize().multiplyScalar(speed * dt);
  camera.position.add(move);
  controls.target.add(move);
}

// --- KEEP THE PRISM IN VIEW ---
// Moving (WASD, or dragging the map) stops before the prism would leave the screen
// entirely: at least this much of it stays visible, at any zoom.
const PRISM_KEEP_VISIBLE = 0.04; // how far inside the screen edge the prism must still reach (0.04 = 2% of the width)
const PRISM_SAMPLES = 24; // points checked along the prism's length
const lastTarget = new THREE.Vector3();
let hasLastTarget = false;
const samplePoint = new THREE.Vector3();
const moved = new THREE.Vector3();
const tryMove = new THREE.Vector3();

function prismOnScreen() {
  camera.updateMatrixWorld();
  const limit = 1 - PRISM_KEEP_VISIBLE;
  for (let i = 0; i <= PRISM_SAMPLES; i++) {
    samplePoint.lerpVectors(prismAxis[0], prismAxis[1], i / PRISM_SAMPLES).project(camera);
    if (
      samplePoint.z < 1 && // in front of the camera
      Math.abs(samplePoint.x) <= limit &&
      Math.abs(samplePoint.y) <= limit
    )
      return true;
  }
  return false;
}

// Shift the camera + view center together (a pan) by v
function panBy(v) {
  camera.position.add(v);
  controls.target.add(v);
}

function keepPrismOnScreen() {
  if (!prismBox) return;
  if (hasLastTarget && !prismOnScreen()) {
    // Undo this frame's move, then keep whichever part of it (sideways or forward) is still OK,
    // so you slide along the limit instead of getting stuck on it
    moved.subVectors(controls.target, lastTarget);
    panBy(tryMove.copy(moved).negate());
    for (const keep of [new THREE.Vector3(moved.x, 0, 0), new THREE.Vector3(0, 0, moved.z)]) {
      panBy(keep);
      if (prismOnScreen()) break;
      panBy(tryMove.copy(keep).negate());
    }
  }
  lastTarget.copy(controls.target);
  hasLastTarget = true;
}

// --- RENDER LOOP ---
const viewDirection = new THREE.Vector3();
const clampedTarget = new THREE.Vector3();

renderer.setAnimationLoop(() => {
  updateKeyboardMove();
  if (mapBounds) {
    // Zoom-out limit: from the current angle, the distance where Brooklyn just fits,
    // measured as if looking at Brooklyn's center (so panning doesn't loosen it), times ZOOM_OUT_LIMIT
    viewDirection.subVectors(camera.position, controls.target).normalize();
    controls.maxDistance =
      distanceToFitMap(mapCenter, viewDirection) * ZOOM_OUT_LIMIT;
    // ...and never so far that the prism looks smaller than PRISM_MIN_SCREEN_SHARE of the width
    if (prismBox) {
      controls.maxDistance = Math.min(controls.maxDistance, distanceForPrismShare());
    }

    // Keep the far plane past the map so nothing gets clipped when zoomed out
    const neededFar = controls.maxDistance + mapBounds.getSize(tmp).length();
    if (Math.abs(camera.far - neededFar) > 1) {
      camera.far = neededFar;
      camera.updateProjectionMatrix();
    }
  }

  controls.update();

  if (panBounds) {
    // Don't let panning (mouse or WASD) drag the view center far outside Brooklyn
    clampedTarget.copy(controls.target).clamp(panBounds.min, panBounds.max);
    camera.position.add(tmp.subVectors(clampedTarget, controls.target));
    controls.target.copy(clampedTarget);
  }

  keepPrismOnScreen();

  updateHover();
  updateWater();
  renderer.render(scene, camera);
});

// --- INFO (top left): click the cross to slide the text in/out ---
// (look: style.css "INFO"; words: index.html)
const info = document.querySelector(".info");
const infoToggle = document.querySelector(".info-toggle");
function setInfoOpen(open) {
  info.classList.toggle("open", open); // text slides in, cross moves right and becomes a minus
  infoToggle.setAttribute("aria-expanded", open);
  info.querySelector(".info-text").setAttribute("aria-hidden", !open);
}
infoToggle?.addEventListener("click", () => setInfoOpen(!info.classList.contains("open")));
addEventListener("keydown", (e) => {
  if (e.key === "Escape" && info?.classList.contains("open")) setInfoOpen(false);
});
