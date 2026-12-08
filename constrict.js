// ---------------------------------------------------------------------------
// CONSTRICTIVENESS CHART: drawn flat on the prism's floor.
// Each side of the street gets its own shape. A building's constrict value (1–10) sets
// how far a point reaches in from ITS OWN facade toward the middle of the floor:
// 10 (the most) stops just short of the center line, so the two sides never meet.
// Each side's points, plus that facade's two corners, make one shape, shown only as a faint
// blue wash with a light white hatch (no dots or outline).
// Look: style.css ("Constrictiveness chart").
// ---------------------------------------------------------------------------
import * as THREE from "https://esm.sh/three@0.160.0";
import { toSRGB } from "./water.js";

const LEVELS = 10; // constrict values run 1..LEVELS
const Z = -0.02; // a hair above the floor (the floor is at -0.01; "up" is -z here)

// Where a building's point sits on the floor: in from its own facade toward the other one,
// by its constrict value; 10 stops `centerGap` (share of the width) short of the center line
function floorNode(t, own, other, constrict, centerGap) {
  const level = THREE.MathUtils.clamp(constrict, 1, LEVELS);
  const reach = (level / LEVELS) * (0.5 - centerGap);
  const here = new THREE.Vector2().lerpVectors(own.from, own.to, t);
  const across = new THREE.Vector2().lerpVectors(other.from, other.to, t);
  return here.lerp(across, reach);
}

const vertexShader = /* glsl */ `
  varying vec2 vPos;
  void main() {
    vPos = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// Faint fill + evenly spaced lines running ACROSS the floor (parallel to its width)
const fragmentShader = /* glsl */ `
  uniform vec3 uFill, uHatch;
  uniform float uFillOpacity, uHatchOpacity, uSpacing, uWeight;
  uniform vec2 uOrigin, uAlong; // a corner + the direction along the prism
  varying vec2 vPos;
  void main() {
    float v = dot(vPos - uOrigin, uAlong) / uSpacing; // counts hatch lines along the prism
    float dist = abs(fract(v + 0.5) - 0.5);           // 0 on a line
    float line = 1.0 - smoothstep(0.0, fwidth(v) * uWeight, dist); // uWeight px wide at any zoom
    float aH = line * uHatchOpacity;
    float a = aH + uFillOpacity * (1.0 - aH);
    vec3 color = (uHatch * aH + uFill * uFillOpacity * (1.0 - aH)) / max(a, 1e-4);
    gl_FragColor = vec4(color, a);
  }
`;

// avenue: { sides, eastSide, northAtEnd }; style: colors/opacities/sizes from style.css
export function createConstrictChart(buildings, avenue, style) {
  const { sides, eastSide, northAtEnd } = avenue;
  const facades = { E: sides[eastSide], W: sides[eastSide === "A" ? "B" : "A"] };
  const along = new THREE.Vector2().subVectors(facades.E.to, facades.E.from).normalize();

  const material = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true, // stay in front of the floor just beneath
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms: {
      uFill: { value: toSRGB(style.fill) },
      uFillOpacity: { value: style.fillOpacity },
      uHatch: { value: toSRGB(style.hatch) },
      uHatchOpacity: { value: style.hatchOpacity },
      uSpacing: { value: style.hatchSpacing },
      uWeight: { value: style.hatchWeight },
      uOrigin: { value: facades.E.from.clone() },
      uAlong: { value: along },
    },
  });

  const group = new THREE.Group();
  for (const [compass, facade] of Object.entries(facades)) {
    const other = compass === "E" ? facades.W : facades.E;
    const points = buildings
      .filter((b) => b.side === compass && !Number.isNaN(b.constrict))
      .map((b) => {
        const t = northAtEnd ? 1 - b.position : b.position; // the prism's own start→end direction
        return { t, p: floorNode(t, facade, other, b.constrict, style.centerGap) };
      })
      .sort((a, b) => a.t - b.t)
      .map((o) => o.p);
    if (points.length === 0) continue;
    if (points.length === 0) continue;

    // This facade's two corners + its points, as one closed shape
    const shape = new THREE.Shape([facade.from, ...points, facade.to]);
    const area = new THREE.Mesh(new THREE.ShapeGeometry(shape), material);
    area.position.z = Z;
    area.renderOrder = 1;
    group.add(area);
  }
  return group.children.length ? group : null;
}
