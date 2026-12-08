// ---------------------------------------------------------------------------
// PRISM FLOOR: the prism's footprint filled with a still, soft gradient of three
// colors that blend gently into each other. Look: style.css ("Prism floor").
// ---------------------------------------------------------------------------
import * as THREE from "https://esm.sh/three@0.160.0";
import { NOISE_GLSL, toSRGB } from "./water.js";

const vertexShader = /* glsl */ `
  varying vec2 vPos; // position in the map's own (SVG) units
  void main() {
    vPos = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uColorA, uColorB, uColorC;
  uniform float uSpread; // distance over which one color fades into the next (SVG units)
  varying vec2 vPos;
  ${NOISE_GLSL}

  void main() {
    vec2 q = vPos / uSpread;
    // Two broad, smooth noise fields set how much of each color shows; blended linearly,
    // so there are no edges, only gentle transitions
    float t1 = snoise(q) * 0.5 + 0.5;
    float t2 = snoise(q * 0.7 + 11.0) * 0.5 + 0.5;
    vec3 color = mix(mix(uColorA, uColorB, t1), uColorC, t2 * 0.8);
    gl_FragColor = vec4(color, 1.0);
  }
`;

// geometry: the footprint (flat, in the map's own units); colors: [THREE.Color x3]
export function createFloor(geometry, { colors, spread }) {
  const material = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    side: THREE.DoubleSide,
    uniforms: {
      uColorA: { value: toSRGB(colors[0]) },
      uColorB: { value: toSRGB(colors[1]) },
      uColorC: { value: toSRGB(colors[2]) },
      uSpread: { value: spread },
    },
  });
  return new THREE.Mesh(geometry, material);
}
