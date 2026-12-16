/** Every layer starts exactly where the still has it: points are pushed along the rays of the camera that saw them. */
const PROJECT = /* glsl */ `
const float EYE = 4.2;
vec3 alongRay(vec2 p, float z) { return vec3(p * (1.0 - z / EYE), z); }
`;

/** Light shared by the wings and the figure: the gold wave, and the glow that follows the pointer. */
const LIGHT = /* glsl */ `
uniform vec2 uPointer;
uniform float uPointerOn, uAspect, uTime, uFade;
varying vec4 vClip;
float pointerGlow(float r) {
  vec2 d = vClip.xy / vClip.w - uPointer;
  d.x *= uAspect;
  return uPointerOn * exp(-dot(d, d) / (r * r));
}
float goldness(vec3 c) { return smoothstep(0.24, 0.46, c.r - c.b) * smoothstep(0.2, 0.5, c.r); }
`;

export const wingVertex = /* glsl */ `
${PROJECT}
uniform vec2 uSize, uOrigin, uHinge, uPointer;
uniform float uSide, uTime, uBeat, uBeatAmp, uFold, uPointerOn, uAspect;
varying vec2 vUv;
varying vec4 vClip;
varying float vReach, vAngle, vLift;
void main() {
  vUv = uv;
  vec2 p = uOrigin + vec2(uv.x, uv.y - 1.0) * uSize;
  vec2 d = p - uHinge;
  float reach = length(d);
  float s = clamp(reach / 1.25, 0.0, 1.2);
  float ang = atan(d.y, d.x * uSide);
  vReach = s;
  vAngle = ang;

  // wingbeat: the tip lags behind the shoulder, so the wing bends instead of swinging like a door
  float beat = sin(uBeat - s * 1.5) * uBeatAmp;
  // each feather breathes on its own, more toward the tips
  float flutter = sin(uTime * 1.7 + ang * 15.0) * 0.006 + sin(uTime * 2.9 - ang * 31.0 + s * 4.0) * 0.003;
  float turn = (beat * (0.35 + 0.9 * s) + flutter * s) * uSide;
  float c = cos(turn), n = sin(turn);
  d = mat2(c, n, -n, c) * d;

  float z = -0.04 - 0.34 * pow(s, 1.5) - 0.05 * sin(clamp(ang + 0.4, 0.0, 3.1)) * s;
  z += beat * 0.55 * s * s;
  vec3 q = alongRay(uHinge + d, z);
  // folding swings the whole wing back round the shoulder
  float f = uFold + beat * 0.5;
  vec3 h = vec3(uHinge, -0.04);
  q -= h;
  float lx = q.x * uSide;
  q = vec3((lx * cos(f) + q.z * sin(f)) * uSide, q.y, q.z * cos(f) - lx * sin(f)) + h;
  vLift = beat;
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(q, 1.0);
  // feathers rise a little where the pointer passes
  vec2 m = clip.xy / clip.w - uPointer;
  m.x *= uAspect;
  float near = uPointerOn * exp(-dot(m, m) / 0.07) * s;
  q.z += near * 0.09;
  q.y += near * sin(uTime * 5.0 + ang * 24.0) * 0.006;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(q, 1.0);
  vClip = gl_Position;
}`;

export const wingFragment = /* glsl */ `
precision highp float;
uniform sampler2D uMap;
uniform float uSide, uYaw, uWave, uWaveGain;
varying vec2 vUv;
varying float vReach, vAngle, vLift;
${LIGHT}
void main() {
  // barbs shiver along the feather, never enough to blur it
  vec2 uv = vUv + vec2(cos(vAngle), sin(vAngle)) * sin(uTime * 2.3 + vAngle * 44.0) * 0.0011 * vReach;
  vec4 t = texture2D(uMap, uv);
  if (t.a < 0.004) discard;
  vec3 c = t.rgb;
  float lum = dot(c, vec3(0.3, 0.59, 0.11));
  // fine relief of the feathers, read from the still itself
  float soft = dot(texture2D(uMap, uv, 3.5).rgb, vec3(0.3, 0.59, 0.11));
  float ridge = clamp((lum - soft) * 5.0 + 0.5, 0.0, 1.0);

  // turning the wing from the light deepens its shadows; turning into it opens them
  float facing = uYaw * uSide;
  c *= 1.0 - 0.2 * max(facing, 0.0) * (1.5 - ridge) + 0.07 * max(-facing, 0.0);
  c *= 1.0 + vLift * 0.5 * (ridge - 0.35);

  // the gold wave: starts at the shoulder, runs out through the feathers
  float front = vReach + 0.05 * sin(vAngle * 18.0) + 0.02 * sin(vAngle * 53.0);
  float wave = exp(-pow((front - uWave) / 0.13, 2.0)) + 0.35 * exp(-pow((front - uWave + 0.2) / 0.22, 2.0));
  float glow = clamp(wave * uWaveGain + pointerGlow(0.34) * 0.75, 0.0, 1.0);
  vec3 gilt = mix(vec3(0.5, 0.27, 0.1), vec3(1.0, 0.83, 0.62), smoothstep(0.35, 0.98, lum * 0.72 + ridge * 0.34));
  c = mix(c, gilt, glow * (0.3 + 0.45 * ridge));
  c += vec3(1.0, 0.74, 0.46) * glow * pow(ridge, 4.0) * 0.5;
  float a = t.a * uFade;
  gl_FragColor = vec4(min(c, 1.0) * a, a);
}`;

export const bodyVertex = /* glsl */ `
${PROJECT}
uniform vec2 uSize, uOrigin;
uniform sampler2D uDepth;
uniform float uTime;
varying vec2 vUv, vPlace;
varying vec4 vClip;
void main() {
  vUv = uv;
  vec2 p = uOrigin + vec2(uv.x, uv.y - 1.0) * uSize;
  vPlace = p;
  float z = texture2D(uDepth, uv).r * 0.6 - 0.05;
  // breath, strongest at the shoulders
  z += sin(uTime * 1.1) * 0.006 * smoothstep(0.75, 0.2, uv.y);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(alongRay(p, z), 1.0);
  vClip = gl_Position;
}`;

export const bodyFragment = /* glsl */ `
precision highp float;
uniform sampler2D uMap, uDepth;
uniform float uYaw, uPitch;
// changing pose: uGone runs 0 (here) to 1 (away); uTurn flips the pattern, so one body leaves exactly where the next one arrives
uniform float uGone, uTurn;
varying vec2 vPlace;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
varying vec2 vUv;
${LIGHT}
void main() {
  vec4 t = texture2D(uMap, vUv);
  if (t.a < 0.004) discard;
  vec3 c = t.rgb;
  vec2 e = vec2(0.012, 0.0);
  vec2 slope = vec2(texture2D(uDepth, vUv + e.xy).r - texture2D(uDepth, vUv - e.xy).r, texture2D(uDepth, vUv + e.yx).r - texture2D(uDepth, vUv - e.yx).r);
  c *= clamp(1.0 + slope.x * uYaw * 2.2 + slope.y * uPitch * 1.5, 0.78, 1.16);
  // metal answers the turn and the pointer: narrow highlights slide over the gold
  float gold = goldness(c);
  float lum = dot(c, vec3(0.3, 0.59, 0.11));
  float slide = sin(vUv.x * 26.0 + vUv.y * 9.0 - uYaw * 22.0 + uTime * 0.5);
  float glint = pow(max(slide, 0.0), 7.0) * 0.5 + pointerGlow(0.22);
  c += vec3(1.0, 0.76, 0.36) * gold * glint * smoothstep(0.3, 0.85, lum) * 0.7;
  float a = t.a * uFade;
  if (uGone > 0.0) {
    float n = clamp((vPlace.y + 0.75) / 1.5, 0.0, 1.0) * 0.6 + noise(vPlace * 9.0) * 0.28 + noise(vPlace * 34.0) * 0.12;
    n = mix(n, 1.0 - n, uTurn);
    float left = n - (uGone * 1.16 - 0.08);
    a *= smoothstep(-0.015, 0.015, left);
    if (a < 0.004) discard;
    float ember = exp(-max(left, 0.0) / 0.045) * sin(uGone * 3.1416);
    c = mix(c, vec3(1.0, 0.78, 0.4), ember * 0.75);
  }
  gl_FragColor = vec4(min(c, 1.0) * a, a);
}`;

export const featherVertex = /* glsl */ `
attribute vec3 aSeat;
attribute vec4 aRand;
uniform float uTime, uGust, uAspect;
varying vec2 vUv;
varying float vA, vSoft, vShade;
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
void main() {
  vUv = uv;
  float life = fract(aRand.x + uTime * (0.022 + 0.02 * aRand.y));
  float sway = uTime * (0.5 + aRand.z * 0.5) + aRand.w * 6.28;
  vec3 o = aSeat;
  o.x = o.x * max(uAspect, 0.7) + sin(sway) * 0.14 + uGust * (0.2 + aRand.y * 0.3);
  o.y = mix(1.25, -1.25, life) + sin(sway * 2.0) * 0.03;
  float size = mix(0.05, 0.1, aRand.w) * mix(0.8, 1.9, smoothstep(0.2, 1.0, o.z));
  vec3 p = vec3(position.x * 0.31, position.y, 0.0);
  p.z = p.y * p.y * 0.5; // curl
  p.yz = rot(sin(sway * 0.9) * 0.9) * p.yz;
  p.xz = rot(sway * 0.6) * p.xz;
  p.xy = rot(1.2 + sin(sway) * 0.8 + aRand.z * 6.0) * p.xy;
  vShade = 0.86 + 0.14 * sin(sway * 0.6);
  vSoft = smoothstep(0.45, 1.0, o.z) * 3.2;
  vA = smoothstep(0.0, 0.08, life) * smoothstep(1.0, 0.92, life);
  gl_Position = projectionMatrix * viewMatrix * vec4(o + p * size, 1.0);
}`;

export const featherFragment = /* glsl */ `
precision highp float;
uniform sampler2D uMap;
uniform float uFade;
varying vec2 vUv;
varying float vA, vSoft, vShade;
void main() {
  vec4 t = texture2D(uMap, vUv, vSoft);
  float a = t.a * vA * uFade * 0.95;
  if (a < 0.004) discard;
  gl_FragColor = vec4(t.rgb * 1.06 * vShade * a, a);
}`;
