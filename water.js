// ---------------------------------------------------------------------------
// WATER: a flat surface under the map that shows wherever there's no borough.
// A gray with a faint blue tint, covered by a drifting network of
// connected, wavy, chalky white lines (like pastel drawn on water), plus ripples
// that spread out from the cursor when it moves over the water.
// Look: style.css ("WATER").
// ---------------------------------------------------------------------------
import * as THREE from "https://esm.sh/three@0.160.0";

const MAX_RIPPLES = 12; // how many ripples can be on screen at once

// The shader writes final screen colors directly, so pass colors as sRGB values
export const toSRGB = (color) => new THREE.Vector3(...color.clone().convertLinearToSRGB().toArray());

// 2D simplex noise for shaders (Ashima Arts / Stefan Gustavson, MIT); also used by floor.js
export const NOISE_GLSL = /* glsl */ `
  vec3 permute(vec3 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
  float snoise(vec2 v) {
    const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
    vec2 i = floor(v + dot(v, C.yy));
    vec2 x0 = v - i + dot(i, C.xx);
    vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    vec4 x12 = x0.xyxy + C.xxzz;
    x12.xy -= i1;
    i = mod(i, 289.0);
    vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
    vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
    m = m * m; m = m * m;
    vec3 x = 2.0 * fract(p * C.www) - 1.0;
    vec3 h = abs(x) - 0.5;
    vec3 ox = floor(x + 0.5);
    vec3 a0 = x - ox;
    m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
    vec3 g;
    g.x = a0.x * x0.x + h.x * x0.y;
    g.yz = a0.yz * x12.xz + h.yz * x12.yw;
    return 130.0 * dot(m, g);
  }
`;

const vertexShader = /* glsl */ `
  varying vec2 vPos; // position on the ground (world x, z)
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vPos = world.xz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const fragmentShader = /* glsl */ `
  #define MAX_RIPPLES ${MAX_RIPPLES}
  uniform float uTime;
  uniform vec3 uColor;          // water color
  uniform vec3 uStroke;         // line + ripple color
  uniform float uStrokeOpacity;
  uniform float uStrokeWeight;  // line thickness in pixels
  uniform float uChalk;         // 0 = smooth lines, 1 = very grainy/chalky lines
  uniform float uCellSize;      // spacing of the line network (map units); smaller = more lines
  uniform float uWobble;        // how wavy the lines are
  uniform float uSpeed;         // how fast the network drifts
  uniform float uRippleLife;    // seconds a ripple lasts
  uniform vec4 uRipples[MAX_RIPPLES]; // x, z, start time, final radius
  varying vec2 vPos;

  ${NOISE_GLSL}

  float hash1(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  vec2 hash2(vec2 p) {
    return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453);
  }

  // Distance to the nearest border between cells: the borders form a connected net of lines.
  // (Two-pass Voronoi edge distance, after Inigo Quilez.)
  float cellBorders(vec2 x, float t) {
    vec2 n = floor(x), f = fract(x);
    vec2 mg, mr;
    float md = 8.0;
    for (int j = -1; j <= 1; j++)
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = 0.5 + 0.45 * sin(t + 6.2831 * hash2(n + g)); // each cell's point drifts
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < md) { md = d; mr = r; mg = g; }
    }
    md = 8.0;
    for (int j = -2; j <= 2; j++)
    for (int i = -2; i <= 2; i++) {
      vec2 g = mg + vec2(float(i), float(j));
      vec2 o = 0.5 + 0.45 * sin(t + 6.2831 * hash2(n + g));
      vec2 r = g + o - f;
      if (dot(mr - r, mr - r) > 0.00001) md = min(md, dot(0.5 * (mr + r), normalize(r - mr)));
    }
    return md;
  }

  // A thin line wherever v crosses 0, uStrokeWeight pixels wide at any zoom
  float strokeAt(float v) {
    return 1.0 - smoothstep(0.0, fwidth(v) * uStrokeWeight, abs(v));
  }

  void main() {
    vec2 p = vPos;
    float rings = 0.0;

    // Ripples: expanding rings that also push the lines outward as they pass
    for (int i = 0; i < MAX_RIPPLES; i++) {
      vec4 r = uRipples[i];
      float age = uTime - r.z;
      if (age < 0.0 || age > uRippleLife) continue;
      float life = age / uRippleLife;          // 0 → 1
      float fade = 1.0 - life;
      vec2 d = vPos - r.xy;
      float dist = length(d);
      float radius = r.w * (1.0 - (1.0 - life) * (1.0 - life)); // fast at first, then eases out
      float band = exp(-pow((dist - radius) / (r.w * 0.18), 2.0));
      p += (dist > 0.0001 ? d / dist : vec2(0.0)) * band * fade * r.w * 0.08;
      rings = max(rings, strokeAt(dist - radius) * fade);
      rings = max(rings, strokeAt(dist - radius * 0.6) * fade * 0.7);
      rings = max(rings, strokeAt(dist - radius * 0.3) * fade * 0.4);
    }

    // The line network: cell borders, bent by noise so they meander like drawn lines
    float t = uTime * uSpeed;
    vec2 q = p / uCellSize;
    q += uWobble * vec2(snoise(q * 0.55 + vec2(t * 0.3, 0.0)), snoise(q * 0.55 + vec2(5.2, -t * 0.3)));
    q.x *= 0.7; // stretch sideways a little, so lines run more along the water than across
    float net = strokeAt(cellBorders(q, t * 6.0));

    // Chalky lines: break the lines up with fine grain (fixed to the screen)
    float grain = hash1(floor(gl_FragCoord.xy));
    float lines = max(net, rings) * mix(1.0, 0.35 + 0.65 * grain, uChalk);

    gl_FragColor = vec4(mix(uColor, uStroke, lines * uStrokeOpacity), 1.0);
  }
`;

// style: { color, stroke, strokeOpacity, strokeWeight, chalk, cellSize, wobble, speed, rippleLife }
export function createWater(style, size) {
  const ripples = Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector4(0, 0, -1e9, 1));
  let next = 0;

  const material = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: toSRGB(style.color) },
      uStroke: { value: toSRGB(style.stroke) },
      uStrokeOpacity: { value: style.strokeOpacity },
      uStrokeWeight: { value: style.strokeWeight },
      uChalk: { value: style.chalk },
      uCellSize: { value: style.cellSize },
      uWobble: { value: style.wobble },
      uSpeed: { value: style.speed },
      uRippleLife: { value: style.rippleLife },
      uRipples: { value: ripples },
    },
    // The boroughs are already pushed back a little (so their outlines draw on top);
    // push the water back further, so land always covers it, even at steep angles
    polygonOffset: true,
    polygonOffsetFactor: 8,
    polygonOffsetUnits: 8,
  });

  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), material);
  mesh.rotation.x = -Math.PI / 2; // lie flat on the ground, facing up
  mesh.renderOrder = -1;

  return {
    mesh,
    // seconds since start
    update(time) {
      material.uniforms.uTime.value = time;
    },
    // Start a ripple at ground point (x, z) that grows to `radius` map units
    ripple(x, z, radius) {
      ripples[next].set(x, z, material.uniforms.uTime.value, radius);
      next = (next + 1) % MAX_RIPPLES;
    },
  };
}
