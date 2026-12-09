import * as THREE from '../vendor/three/three.module.js';
import { RoomEnvironment } from '../vendor/three/addons/RoomEnvironment.js';
import { buildPart } from './parts.js';
import { buildCharacter } from './characters.js';
import { SCENES } from './scenes.js';
import { CANONICAL } from './landmarks.js';
import { HEAD } from './geometry.js';

const GLSL_COMMON = /* glsl */ `
  vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
  vec3 toSrgb(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
  float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash12(i), hash12(i + vec2(1,0)), u.x), mix(hash12(i + vec2(0,1)), hash12(i + vec2(1,1)), u.x), u.y); }
`;

const QUAD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// --- Background compositor --------------------------------------------------
const COMPOSITE_FRAG = /* glsl */ `
  ${GLSL_COMMON}
  uniform sampler2D uVideo; uniform vec2 uCrop; uniform vec2 uCenter; uniform float uHasVideo;
  uniform sampler2D uBlur; uniform sampler2D uMask; uniform float uHasMask;
  uniform int uMode; uniform int uStyle; uniform vec3 uC0; uniform vec3 uC1; uniform vec3 uC2;
  uniform float uTime; uniform float uAspect;
  uniform sampler2D uBg; uniform vec2 uBgCrop; uniform float uHasBg; uniform vec3 uKey;
  varying vec2 vUv;

  vec3 scene(vec2 uv) {
    vec2 p = vec2((uv.x - 0.5) * uAspect, uv.y - 0.5);
    vec3 col;
    if (uStyle == 0) {
      float r = length(p - vec2(0.0, 0.18));
      col = mix(uC0, uC1, smoothstep(0.0, 0.95, r));
      float spot = exp(-pow(length((p - vec2(0.0, 0.42)) * vec2(1.2, 2.2)), 2.0) * 3.0);
      col += uC2 * spot * 0.35;
      col *= mix(0.7, 1.0, smoothstep(-0.5, -0.15, p.y));
    } else if (uStyle == 1) {
      col = uC0;
      for (int i = 0; i < 3; i++) {
        float fi = float(i);
        float y = 0.12 + 0.12 * fi + 0.06 * sin(p.x * (2.2 + fi) + uTime * (0.25 + 0.1 * fi)) + 0.05 * vnoise(vec2(p.x * 3.0 + uTime * 0.2, fi));
        float band = exp(-pow((p.y - y) * (9.0 - fi * 2.0), 2.0));
        col += mix(uC1, uC2, fi / 2.0) * band * 0.55;
      }
      col += uC2 * 0.15 * smoothstep(0.6, -0.2, p.y);
    } else {
      vec2 a = vec2(-0.45 + 0.12 * sin(uTime * 0.21), 0.3 + 0.08 * cos(uTime * 0.17));
      vec2 b = vec2(0.5 + 0.1 * cos(uTime * 0.19), -0.2 + 0.12 * sin(uTime * 0.23));
      vec2 c = vec2(0.05 * sin(uTime * 0.13), -0.55);
      float wa = 1.0 / (0.05 + pow(length(p - a), 2.0));
      float wb = 1.0 / (0.05 + pow(length(p - b), 2.0));
      float wc = 1.0 / (0.08 + pow(length(p - c), 2.0));
      col = (uC0 * wa + uC1 * wb + uC2 * wc) / (wa + wb + wc);
    }
    col += (hash12(uv * 1300.0 + uTime) - 0.5) * 0.012;
    return col;
  }

  vec3 blurred(vec2 uv) {
    vec2 px = vec2(1.0 / 256.0, 1.0 / 144.0) * 1.6;
    vec3 s = vec3(0.0); float w = 0.0;
    for (int x = -2; x <= 2; x++) for (int y = -2; y <= 2; y++) {
      float k = exp(-float(x * x + y * y) / 4.5);
      s += texture2D(uBlur, uv + vec2(float(x), float(y)) * px).rgb * k; w += k;
    }
    return s / w;
  }

  void main() {
    vec2 vuv = (vUv - 0.5) * uCrop + uCenter;
    vec3 cam = toLinear(texture2D(uVideo, vuv).rgb);
    if (uHasVideo < 0.5) cam = scene(vUv) * 0.6;
    vec3 col = cam;
    // Alpha marks how much of a pixel is foreground. Only the green screen uses
    // it: the grade pass puts back an exact key colour wherever alpha is low.
    float fg = 1.0;
    if (uMode == 3) {
      col = scene(vUv);
    } else if (uMode >= 1) {
      vec3 bg;
      if (uMode == 1) bg = blurred(vUv);
      else if (uMode == 4) bg = uHasBg > 0.5 ? toLinear(texture2D(uBg, (vUv - 0.5) * uBgCrop + 0.5).rgb) : scene(vUv);
      else if (uMode == 5) bg = uKey;
      else bg = scene(vUv);
      float m = uHasMask > 0.5 ? smoothstep(0.3, 0.75, texture2D(uMask, vuv).r) : 1.0;
      col = mix(bg, cam, m);
      if (uMode == 5) fg = m;
    }
    gl_FragColor = vec4(col, fg);
  }`;

const BLUR_FRAG = /* glsl */ `
  ${GLSL_COMMON}
  uniform sampler2D uVideo; uniform vec2 uCrop; uniform vec2 uCenter; varying vec2 vUv;
  void main() {
    vec2 vuv = (vUv - 0.5) * uCrop + uCenter;
    vec2 px = vec2(1.0 / 256.0, 1.0 / 144.0) * uCrop;
    vec3 s = vec3(0.0);
    for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) s += toLinear(texture2D(uVideo, vuv + vec2(float(x), float(y)) * px).rgb);
    gl_FragColor = vec4(s / 9.0, 1.0);
  }`;

// --- Colour grade (linear in, sRGB out) ---------------------------------------
const GRADE_FRAG = /* glsl */ `
  ${GLSL_COMMON}
  uniform sampler2D uScene; uniform int uGrade; uniform float uGrain; uniform float uVignette;
  uniform float uFlicker; uniform float uTime; uniform float uAspect;
  uniform float uKeyed; uniform vec3 uKeySrgb;
  varying vec2 vUv;
  void main() {
    vec4 src = texture2D(uScene, vUv);
    vec3 c = toSrgb(src.rgb);
    float l = dot(c, vec3(0.299, 0.587, 0.114));
    if (uGrade == 1) { c = vec3(smoothstep(0.02, 0.98, l)); c = mix(c, c * vec3(0.96, 0.98, 1.04), 0.6); }
    else if (uGrade == 2) { float s = smoothstep(0.03, 0.97, l); c = mix(vec3(0.16, 0.09, 0.05), vec3(1.0, 0.93, 0.8), s); }
    else if (uGrade == 3) {
      c = mix(c, c * c * (3.0 - 2.0 * c), 0.45);
      vec3 shadowTint = vec3(0.0, 0.05, 0.08), highTint = vec3(0.07, 0.02, -0.04);
      c += mix(shadowTint, highTint, smoothstep(0.2, 0.8, l)) ;
    }
    else if (uGrade == 4) { c *= vec3(1.06, 1.0, 0.9); c = mix(c, c * c * (3.0 - 2.0 * c), 0.2); }
    else if (uGrade == 5) { c *= vec3(0.92, 0.99, 1.08); }
    if (uFlicker > 0.5) {
      c *= 0.94 + 0.06 * hash12(vec2(floor(uTime * 18.0), 3.1));
      float scratch = step(0.9985, hash12(vec2(floor(vUv.x * 500.0), floor(uTime * 9.0))));
      c = mix(c, vec3(0.85), scratch * 0.25);
    }
    vec2 p = vec2((vUv.x - 0.5) * uAspect, vUv.y - 0.5);
    c *= mix(1.0, smoothstep(1.05, 0.25, length(p)), uVignette);
    c += (hash12(vUv * vec2(1920.0, 1080.0) + fract(uTime * 7.31) * 91.0) - 0.5) * uGrain * 0.16;
    // Green screen: the background must stay one flat colour so other apps can
    // key it out, whatever look the lens gives the person.
    if (uKeyed > 0.5) c = mix(uKeySrgb, c, smoothstep(0.02, 0.6, src.a));
    gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
  }`;

const COPY_FRAG = /* glsl */ `
  uniform sampler2D uTex; varying vec2 vUv;
  void main() { gl_FragColor = vec4(texture2D(uTex, vUv).rgb, 1.0); }`;

// --- NV12 packer: RGBA8 target of (W/4) x (H*1.5); each texel = 4 bytes -------
// Row r of the readback (bottom-up in GL = top-down in our buffer) holds Y for
// image row r when r < H, otherwise interleaved UV for chroma row r - H. BT.601
// limited range, which is what DirectShow consumers assume for NV12.
const NV12_FRAG = /* glsl */ `
  uniform sampler2D uTex; uniform vec2 uSize;
  float Y(vec3 c) { return (16.0 + 219.0 * dot(c, vec3(0.299, 0.587, 0.114))) / 255.0; }
  float U(vec3 c) { return (128.0 + 224.0 * dot(c, vec3(-0.168736, -0.331264, 0.5))) / 255.0; }
  float V(vec3 c) { return (128.0 + 224.0 * dot(c, vec3(0.5, -0.418688, -0.081312))) / 255.0; }
  void main() {
    float W = uSize.x, H = uSize.y;
    float tx = floor(gl_FragCoord.x), r = floor(gl_FragCoord.y);
    if (r < H) {
      float v = 1.0 - (r + 0.5) / H;
      vec4 o;
      o.r = Y(texture2D(uTex, vec2((tx * 4.0 + 0.5) / W, v)).rgb);
      o.g = Y(texture2D(uTex, vec2((tx * 4.0 + 1.5) / W, v)).rgb);
      o.b = Y(texture2D(uTex, vec2((tx * 4.0 + 2.5) / W, v)).rgb);
      o.a = Y(texture2D(uTex, vec2((tx * 4.0 + 3.5) / W, v)).rgb);
      gl_FragColor = o;
    } else {
      float c = r - H;
      float v = 1.0 - (2.0 * c + 1.0) / H;
      vec3 a = texture2D(uTex, vec2((4.0 * tx + 1.0) / W, v)).rgb;
      vec3 b = texture2D(uTex, vec2((4.0 * tx + 3.0) / W, v)).rgb;
      gl_FragColor = vec4(U(a), V(a), U(b), V(b));
    }
  }`;

// --- Face paint -----------------------------------------------------------------
const PAINT_VERT = /* glsl */ `
  attribute vec2 local; attribute float edge;
  varying vec2 vLocal; varying float vEdge;
  void main() { vLocal = local; vEdge = edge; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const PAINT_COMMON = /* glsl */ `
  ${GLSL_COMMON}
  uniform vec2 uEyeA; uniform vec2 uEyeB; uniform vec2 uMouth; uniform float uMouthOpen; uniform float uPresence;
  varying vec2 vLocal; varying float vEdge;
  float featureMask() {
    float e = min(length((vLocal - uEyeA) * vec2(1.0, 1.7)), length((vLocal - uEyeB) * vec2(1.0, 1.7)));
    float eyes = smoothstep(0.13, 0.24, e);
    float mouth = smoothstep(0.05, 0.14, length((vLocal - uMouth) * vec2(0.55, 1.0 / (0.6 + uMouthOpen * 2.0))) - 0.08);
    return eyes * mouth;
  }
  float edgeMask() { return smoothstep(0.0, 0.55, vEdge); }
`;

const TINT_FRAG = /* glsl */ `
  ${PAINT_COMMON}
  uniform vec3 uTint; uniform float uStrength;
  void main() {
    float k = uStrength * edgeMask() * featureMask() * uPresence;
    gl_FragColor = vec4(mix(vec3(1.0), uTint, k), 1.0);
  }`;

const PAINT_FRAG = /* glsl */ `
  ${PAINT_COMMON}
  uniform vec3 uBlush; uniform float uBlushK; uniform vec3 uStubble; uniform float uStubbleK; uniform float uRingsK;
  void main() {
    vec3 col = vec3(0.0); float a = 0.0;
    float fm = featureMask(), em = edgeMask();
    // blush
    float b = max(exp(-pow(length((vLocal - vec2(-0.52, -0.5)) * vec2(1.4, 2.0)), 2.0) * 9.0),
                  exp(-pow(length((vLocal - vec2(0.52, -0.5)) * vec2(1.4, 2.0)), 2.0) * 9.0));
    float ab = b * uBlushK * 0.6;
    col = mix(col, uBlush, ab); a = max(a, ab);
    // goggle tan rings (pale around the eyes)
    float r = min(length((vLocal - uEyeA) * vec2(0.85, 1.3)), length((vLocal - uEyeB) * vec2(0.85, 1.3)));
    float ar = smoothstep(0.32, 0.18, r) * (1.0 - smoothstep(0.16, 0.12, r) * 0.0) * uRingsK * 0.45;
    col = mix(col, vec3(1.0, 0.86, 0.74), ar); a = max(a, ar);
    // stubble
    float region = smoothstep(-0.55, -0.72, vLocal.y) * smoothstep(0.75, 0.55, abs(vLocal.x));
    float dots = step(0.45, hash12(floor(vLocal * 110.0))) * (0.6 + 0.4 * vnoise(vLocal * 30.0));
    float as = region * dots * uStubbleK * 0.75;
    col = mix(col, uStubble, as); a = max(a, as);
    a *= fm * em * uPresence;
    gl_FragColor = vec4(toLinear(col), a);
  }`;

const GRADE_IDS = { none: 0, mono: 1, sepia: 2, cinematic: 3, warm: 4, cool: 5 };
const OVAL_N = 36;

function quad(material) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  m.frustumCulled = false;
  return m;
}

// A standard chroma-key green (sRGB 0–1).
const KEY_GREEN_SRGB = [0, 177 / 255, 64 / 255];
const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

const hexVec = (hex) => {
  const c = new THREE.Color(hex);
  return new THREE.Vector3(c.r, c.g, c.b); // linear
};

export class Stage {
  constructor(canvas, { width = 1280, height = 720 } = {}) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(1);
    this.renderer.autoClear = false;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.time = 0;
    this.lens = null;
    this.parts = [];
    this.character = null;
    this.background = 'camera';
    this.compare = false;
    this.videoTexture = null;
    this.bgTexture = null;
    this.bgSize = { w: 16, h: 9 };
    this.videoSize = { w: 16, h: 9 };
    this._uv = new THREE.Vector2();
    this.center = new THREE.Vector2(0.5, 0.5);
    this.focus = new THREE.Vector2(0.5, 0.5);
    this.crop = new THREE.Vector2(1, 1);

    // Lighting & reflections shared by all props
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    this._buildPipelines();
    this.setSize(width, height);
  }

  // -------------------------------------------------------------------------
  _buildPipelines() {
    const placeholder = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    placeholder.needsUpdate = true;
    this.placeholder = placeholder;
    this.maskTex = new THREE.DataTexture(new Uint8Array([255]), 1, 1, THREE.RedFormat);
    this.maskTex.minFilter = this.maskTex.magFilter = THREE.LinearFilter;
    this.maskTex.needsUpdate = true;
    this.maskData = null;

    this.blurRT = new THREE.WebGLRenderTarget(256, 144, { type: THREE.HalfFloatType });
    this.blurMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: BLUR_FRAG,
      uniforms: { uVideo: { value: placeholder }, uCrop: { value: new THREE.Vector2(1, 1) }, uCenter: { value: new THREE.Vector2(0.5, 0.5) } },
      depthTest: false,
      depthWrite: false,
    });
    this.blurScene = new THREE.Scene().add(quad(this.blurMat));

    this.compMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: COMPOSITE_FRAG,
      uniforms: {
        uVideo: { value: placeholder },
        uCrop: { value: new THREE.Vector2(1, 1) },
        uCenter: { value: new THREE.Vector2(0.5, 0.5) },
        uHasVideo: { value: 0 },
        uBlur: { value: this.blurRT.texture },
        uMask: { value: this.maskTex },
        uHasMask: { value: 0 },
        uMode: { value: 0 },
        uStyle: { value: 0 },
        uC0: { value: new THREE.Vector3() },
        uC1: { value: new THREE.Vector3() },
        uC2: { value: new THREE.Vector3() },
        uTime: { value: 0 },
        uAspect: { value: 16 / 9 },
        uBg: { value: placeholder },
        uBgCrop: { value: new THREE.Vector2(1, 1) },
        uHasBg: { value: 0 },
        uKey: { value: new THREE.Vector3(...KEY_GREEN_SRGB.map(srgbToLinear)) },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.bgScene = new THREE.Scene().add(quad(this.compMat));

    this.gradeMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: GRADE_FRAG,
      uniforms: {
        uScene: { value: null },
        uGrade: { value: 0 },
        uGrain: { value: 0 },
        uVignette: { value: 0 },
        uFlicker: { value: 0 },
        uTime: { value: 0 },
        uAspect: { value: 16 / 9 },
        uKeyed: { value: 0 },
        uKeySrgb: { value: new THREE.Vector3(...KEY_GREEN_SRGB) },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.gradeScene = new THREE.Scene().add(quad(this.gradeMat));

    this.copyMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: COPY_FRAG,
      uniforms: { uTex: { value: null } },
      depthTest: false,
      depthWrite: false,
    });
    this.copyMat.toneMapped = false;
    this.copyScene = new THREE.Scene().add(quad(this.copyMat));

    this.nv12Mat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: NV12_FRAG,
      uniforms: { uTex: { value: null }, uSize: { value: new THREE.Vector2() } },
      depthTest: false,
      depthWrite: false,
    });
    this.nv12Scene = new THREE.Scene().add(quad(this.nv12Mat));

    // --- Main 3D scene (world = output pixels) -----------------------------------
    this.scene = new THREE.Scene();
    this.scene.environment = this.envMap;
    this.scene.environmentIntensity = 0.55;
    const hemi = new THREE.HemisphereLight('#fff6ee', '#2a2530', 0.55);
    const key = new THREE.DirectionalLight('#ffffff', 1.35);
    key.position.set(-0.45, 0.75, 1);
    const rim = new THREE.DirectionalLight('#b9c6ff', 0.6);
    rim.position.set(0.8, 0.3, -0.4);
    this.scene.add(hemi, key, rim);

    this.headGroup = new THREE.Group();
    this.neckGroup = new THREE.Group();
    this.charGroup = new THREE.Group();
    this.scene.add(this.headGroup, this.neckGroup, this.charGroup);

    // Invisible head that hides the back of hats, bands and hair.
    const occ = new THREE.Mesh(
      new THREE.SphereGeometry(1, 40, 28),
      new THREE.MeshBasicMaterial({ colorWrite: false }),
    );
    occ.scale.set(HEAD.rx * 0.95, HEAD.ry * 0.94, HEAD.rz * 0.95);
    occ.position.set(HEAD.cx, HEAD.cy, HEAD.cz - 0.02);
    occ.renderOrder = -1;
    this.occluder = occ;
    this.headGroup.add(occ);

    this._buildFacePaint();
  }

  _buildFacePaint() {
    const count = 1 + OVAL_N * 2;
    const geo = new THREE.BufferGeometry();
    this.paintPos = new Float32Array(count * 3);
    this.paintLocal = new Float32Array(count * 2);
    const edge = new Float32Array(count);
    edge[0] = 1;
    for (let k = 0; k < OVAL_N; k++) {
      edge[1 + k] = 1;
      edge[1 + OVAL_N + k] = 0;
    }
    const idx = [];
    for (let k = 0; k < OVAL_N; k++) {
      const a = 1 + k, b = 1 + ((k + 1) % OVAL_N);
      idx.push(0, b, a);
      idx.push(a, b, a + OVAL_N, b, b + OVAL_N, a + OVAL_N);
    }
    geo.setAttribute('position', new THREE.BufferAttribute(this.paintPos, 3));
    geo.setAttribute('local', new THREE.BufferAttribute(this.paintLocal, 2));
    geo.setAttribute('edge', new THREE.BufferAttribute(edge, 1));
    geo.setIndex(idx);

    const shared = {
      uEyeA: { value: new THREE.Vector2(-0.33, 0) },
      uEyeB: { value: new THREE.Vector2(0.33, 0) },
      uMouth: { value: new THREE.Vector2(0, -0.92) },
      uMouthOpen: { value: 0 },
      uPresence: { value: 0 },
    };
    this.paintShared = shared;
    this.tintMat = new THREE.ShaderMaterial({
      vertexShader: PAINT_VERT,
      fragmentShader: TINT_FRAG,
      uniforms: { ...shared, uTint: { value: new THREE.Vector3(1, 1, 1) }, uStrength: { value: 0 } },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.DstColorFactor,
      blendDst: THREE.ZeroFactor,
    });
    this.paintMat = new THREE.ShaderMaterial({
      vertexShader: PAINT_VERT,
      fragmentShader: PAINT_FRAG,
      uniforms: {
        ...shared,
        uBlush: { value: new THREE.Color() },
        uBlushK: { value: 0 },
        uStubble: { value: new THREE.Color() },
        uStubbleK: { value: 0 },
        uRingsK: { value: 0 },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.tintMesh = new THREE.Mesh(geo, this.tintMat);
    this.paintMesh = new THREE.Mesh(geo, this.paintMat);
    for (const m of [this.tintMesh, this.paintMesh]) {
      m.frustumCulled = false;
      m.visible = false;
    }
    this.tintMesh.renderOrder = 0;
    this.paintMesh.renderOrder = 1;
    // Drawn in its own pass between the background and the 3D props.
    this.paintScene = new THREE.Scene();
    this.paintScene.add(this.tintMesh, this.paintMesh);
  }

  // -------------------------------------------------------------------------
  setSize(width, height) {
    this.width = width;
    this.height = height;
    this.renderer.setSize(width, height, false);
    this.camera = new THREE.OrthographicCamera(0, width, height, 0, -20000, 20000);
    this.sceneRT?.dispose();
    this.finalRT?.dispose();
    this.nv12RT?.dispose();
    this.sceneRT = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, samples: 4 });
    this.finalRT = new THREE.WebGLRenderTarget(width, height, { type: THREE.UnsignedByteType });
    this.finalRT.texture.minFilter = this.finalRT.texture.magFilter = THREE.LinearFilter;
    this.nv12RT = new THREE.WebGLRenderTarget(width / 4, (height * 3) / 2, { type: THREE.UnsignedByteType });
    this.nv12RT.texture.minFilter = this.nv12RT.texture.magFilter = THREE.NearestFilter;
    this.nv12Buffer = new Uint8Array((width / 4) * ((height * 3) / 2) * 4);
    this.gradeMat.uniforms.uScene.value = this.sceneRT.texture;
    this.copyMat.uniforms.uTex.value = this.finalRT.texture;
    this.nv12Mat.uniforms.uTex.value = this.finalRT.texture;
    this.nv12Mat.uniforms.uSize.value.set(width, height);
    const aspect = width / height;
    this.compMat.uniforms.uAspect.value = aspect;
    this.gradeMat.uniforms.uAspect.value = aspect;
    this._updateCrop();
    this._updateBgCrop();
  }

  /** The user's own background picture or video (cover-fitted), or null. */
  setBackdrop(el, w, h) {
    this.bgTexture?.dispose();
    this.bgTexture = null;
    if (el) {
      const tex = el instanceof HTMLVideoElement ? new THREE.VideoTexture(el) : new THREE.CanvasTexture(el);
      tex.colorSpace = THREE.NoColorSpace;
      tex.minFilter = tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      this.bgTexture = tex;
      this.bgSize = { w, h };
    }
    this.compMat.uniforms.uBg.value = this.bgTexture || this.placeholder;
    this.compMat.uniforms.uHasBg.value = this.bgTexture ? 1 : 0;
    this._updateBgCrop();
  }

  _updateBgCrop() {
    const { w, h } = this.bgSize;
    const s = Math.max(this.width / w, this.height / h);
    this.compMat.uniforms.uBgCrop.value.set(this.width / (w * s), this.height / (h * s));
  }

  /** @param {HTMLVideoElement|HTMLCanvasElement|null} el */
  setSource(el, w, h) {
    this.videoTexture?.dispose();
    this.videoTexture = null;
    if (el) {
      const tex = el instanceof HTMLVideoElement ? new THREE.VideoTexture(el) : new THREE.CanvasTexture(el);
      tex.colorSpace = THREE.NoColorSpace;
      tex.minFilter = tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      this.videoTexture = tex;
      this.videoSize = { w, h };
    }
    const t = this.videoTexture || this.placeholder;
    this.compMat.uniforms.uVideo.value = t;
    this.compMat.uniforms.uHasVideo.value = this.videoTexture ? 1 : 0;
    this.blurMat.uniforms.uVideo.value = t;
    this._updateCrop();
    // Character features sample the camera directly — rebuild them with the new texture.
    if (this.lens) this.setLens(this.lens);
  }

  /** Marks a canvas-based source dirty (for photo sources). */
  touchSource() {
    if (this.videoTexture && !this.videoTexture.isVideoTexture) this.videoTexture.needsUpdate = true;
  }

  _updateCrop() {
    const { w, h } = this.videoSize;
    const s = Math.max(this.width / w, this.height / h);
    this.dispW = w * s;
    this.dispH = h * s;
    const crop = new THREE.Vector2(this.width / this.dispW, this.height / this.dispH);
    this.compMat.uniforms.uCrop.value.copy(crop);
    this.blurMat.uniforms.uCrop.value.copy(crop);
    this.crop = crop;
    this._applyCenter();
  }

  /**
   * Auto-framing: keeps a point of the source (camera UV, y up) centred when the
   * source is cropped to fit 16:9. Used for photos and videos, whose framing
   * the user can't adjust.
   */
  setFocus(x, y) {
    this.focus.set(x, y);
  }

  resetFocus() {
    this.focus.set(0.5, 0.5);
    this.center.set(0.5, 0.5);
    this._applyCenter();
  }

  _applyCenter() {
    const hx = this.crop.x / 2, hy = this.crop.y / 2;
    this.center.x = Math.min(1 - hx, Math.max(hx, this.center.x));
    this.center.y = Math.min(1 - hy, Math.max(hy, this.center.y));
    this.compMat.uniforms.uCenter.value.copy(this.center);
    this.blurMat.uniforms.uCenter.value.copy(this.center);
  }

  /** Normalized landmark → world (output pixels). */
  toWorld = (lm, out) => {
    const sx = (lm.x - this.center.x) / this.crop.x + 0.5;
    const sy = (1 - lm.y - this.center.y) / this.crop.y + 0.5;
    return out.set(sx * this.width, sy * this.height, -lm.z * this.dispW);
  };

  /** World → camera texture UV. */
  worldToUv = (world, out) => {
    return out.set(
      (world.x / this.width - 0.5) * this.crop.x + this.center.x,
      (world.y / this.height - 0.5) * this.crop.y + this.center.y,
    );
  };

  setBackground(id) {
    this.background = id;
  }

  /** Person mask from the segmenter. Smoothed over time to avoid shimmer. */
  setMask(mask) {
    if (!mask) {
      this.compMat.uniforms.uHasMask.value = 0;
      return;
    }
    const { data, width, height } = mask;
    if (!this.maskData || this.maskData.length !== width * height) {
      this.maskData = new Uint8Array(width * height);
      this.maskTex.dispose();
      this.maskTex = new THREE.DataTexture(this.maskData, width, height, THREE.RedFormat);
      this.maskTex.minFilter = this.maskTex.magFilter = THREE.LinearFilter;
      this.maskTex.flipY = true;
      this.compMat.uniforms.uMask.value = this.maskTex;
    }
    const md = this.maskData;
    for (let i = 0; i < md.length; i++) md[i] = md[i] * 0.4 + data[i] * 255 * 0.6;
    this.maskTex.needsUpdate = true;
    this.compMat.uniforms.uHasMask.value = 1;
  }

  // -------------------------------------------------------------------------
  /** Applies a validated lens (or null for none). */
  setLens(lens) {
    this._clearLens();
    this.lens = lens;
    if (!lens) return;
    if (lens.kind === 'character') {
      this.character = buildCharacter(lens.character, this.videoTexture || this.placeholder);
      this.charPos = null;
      this.charGroup.add(this.character.root);
    } else {
      for (const spec of lens.parts) {
        const part = buildPart(spec);
        const holder = new THREE.Group();
        holder.add(part.object);
        holder.userData.anchor = part.anchor;
        part.object.traverse((o) => {
          if (o.isMesh && o.renderOrder === 0) o.renderOrder = 2;
        });
        (part.anchor === 'neck' ? this.neckGroup : this.headGroup).add(holder);
        this.parts.push({ part, holder });
      }
    }
    const f = lens.face;
    if (f && lens.kind === 'costume') {
      this.tintMat.uniforms.uTint.value.copy(hexVec(f.tint));
      this.tintMat.uniforms.uStrength.value = f.tintStrength;
      this.paintMat.uniforms.uBlush.value.set(f.blush);
      this.paintMat.uniforms.uBlushK.value = f.blushStrength;
      this.paintMat.uniforms.uStubble.value.set(f.stubble);
      this.paintMat.uniforms.uStubbleK.value = f.stubbleStrength;
      this.paintMat.uniforms.uRingsK.value = f.eyeRings;
      this.tintMesh.visible = f.tintStrength > 0;
      this.paintMesh.visible = f.blushStrength > 0 || f.stubbleStrength > 0 || f.eyeRings > 0;
    }
  }

  _clearLens() {
    this.parts = this.parts || [];
    for (const { holder } of this.parts) {
      holder.parent?.remove(holder);
      disposeTree(holder);
    }
    this.parts = [];
    if (this.character) {
      this.charGroup.remove(this.character.root);
      this.character.dispose();
      this.character = null;
    }
    this.tintMesh.visible = false;
    this.paintMesh.visible = false;
  }

  /** True when the current state needs the person segmenter. */
  needsMask() {
    if (this.compare) return false;
    if (this.lens?.kind === 'character') return false;
    return this.background !== 'camera';
  }

  // -------------------------------------------------------------------------
  _updateRig(pose, t, dt) {
    const U = pose.unit;
    const vis = pose.presence > 0.02;

    // Head-anchored parts
    this.headGroup.visible = vis && this.lens?.kind === 'costume';
    this.headGroup.position.copy(pose.origin);
    this.headGroup.quaternion.copy(pose.quaternion);
    this.headGroup.scale.setScalar(U * (0.9 + 0.1 * pose.presence));
    for (const { part, holder } of this.parts) {
      const a = holder.userData.anchor;
      if (a !== 'neck' && a !== 'origin') {
        const c = CANONICAL[a];
        const live = pose.anchors[a];
        holder.position.set(live.x - c[0], live.y - c[1], live.z - c[2]);
      }
      part.update?.(pose, t, dt, U);
    }

    // Neck: follows the chin, but only a little of the head's roll.
    this.neckGroup.visible = this.headGroup.visible;
    const roll = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), pose.roll * 0.35);
    const off = new THREE.Vector3(0, -0.32, -0.55).multiplyScalar(U).applyQuaternion(roll);
    this.neckGroup.position.copy(pose.chinWorld).add(off);
    this.neckGroup.quaternion.copy(roll);
    this.neckGroup.scale.setScalar(U);

    // Face paint
    const paintOn = this.tintMesh.visible || this.paintMesh.visible;
    if (paintOn && pose.found) {
      const ov = pose.oval;
      const c = ov.center, cl = ov.centerLocal;
      this.paintPos.set([c.x, c.y, 0], 0);
      this.paintLocal.set([cl.x, cl.y], 0);
      for (let k = 0; k < OVAL_N; k++) {
        const w = ov.world[k], l = ov.local[k];
        // Inner ring at 82% toward the edge; outer ring is the face outline.
        this.paintPos.set([c.x + (w.x - c.x) * 0.82, c.y + (w.y - c.y) * 0.82, 0], (1 + k) * 3);
        this.paintLocal.set([cl.x + (l.x - cl.x) * 0.82, cl.y + (l.y - cl.y) * 0.82], (1 + k) * 2);
        this.paintPos.set([w.x, w.y, 0], (1 + OVAL_N + k) * 3);
        this.paintLocal.set([l.x, l.y], (1 + OVAL_N + k) * 2);
      }
      const g = this.tintMesh.geometry;
      g.attributes.position.needsUpdate = true;
      g.attributes.local.needsUpdate = true;
      const s = this.paintShared;
      s.uEyeA.value.set(pose.anchors.eyeA.x, pose.anchors.eyeA.y);
      s.uEyeB.value.set(pose.anchors.eyeB.x, pose.anchors.eyeB.y);
      s.uMouth.value.set(pose.anchors.mouth.x, pose.anchors.mouth.y);
      s.uMouthOpen.value = pose.blend.jawOpen;
    }
    this.paintShared.uPresence.value = pose.presence;

    // Character
    if (this.character) {
      const ch = this.character;
      this.charLost = pose.found ? 0 : (this.charLost || 0) + dt;
      const idle = !pose.found && (this.charLost > 0.8 || !this.charSeen);
      if (pose.found) this.charSeen = true;
      let S, q, pos;
      if (idle) {
        // Nobody in view: drift to a centred, gently swaying rest pose.
        S = this.height * 0.26;
        q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.sin(t * 0.7) * 0.18, Math.sin(t * 0.9) * 0.05));
        pos = new THREE.Vector3(this.width / 2, this.height * 0.5 - S * 0.25, 0);
      } else {
        // Big enough to feel like you, capped so it never swallows the frame.
        S = Math.min(U * 2.1, this.height * 0.3);
        q = new THREE.Quaternion().slerp(pose.quaternion, 0.75);
        // Keep the character's eye line on the user's eye line.
        const eye = new THREE.Vector3(0, ch.eyeLine, 0).applyQuaternion(q).multiplyScalar(S);
        pos = pose.origin.clone().sub(eye);
        pos.z = 0;
        // Keep the whole character inside the frame.
        const m = 1.45 * S;
        pos.y = Math.min(this.height - m, Math.max(m * 0.95, pos.y));
        pos.x = Math.min(this.width - m * 0.8, Math.max(m * 0.8, pos.x));
      }
      // Tracking is already smoothed; only ease when entering or leaving rest.
      let k;
      if (!this.charPos) k = 1;
      else if (pose.found) {
        this.charBlend = Math.min(1, (this.charBlend ?? 1) + dt * 4);
        k = this.charBlend >= 1 ? 1 : Math.min(1, dt * 12);
      } else {
        this.charBlend = 0;
        k = Math.min(1, dt * 2.5);
      }
      if (!this.charPos) {
        this.charPos = pos.clone();
        this.charS = S;
      } else {
        this.charPos.lerp(pos, k);
        this.charS += (S - this.charS) * k;
      }
      ch.body.quaternion.slerp(q, k);
      ch.root.scale.setScalar(this.charS);
      ch.root.position.copy(this.charPos);
      ch.update(pose, this.worldToUv, t, dt);
    }
  }

  /**
   * Renders one frame into the output target and the preview canvas.
   * @returns nothing; call readNV12()/snapshot() afterwards if needed.
   */
  render(pose, dt) {
    this.time += dt;
    const t = this.time;
    if (this.center.distanceToSquared(this.focus) > 1e-8) {
      this.center.lerp(this.focus, Math.min(1, dt * 3));
      this._applyCenter();
    }
    const r = this.renderer;
    const lens = this.compare ? null : this.lens;
    const bg = lens?.kind === 'character' ? lens.scene : this.compare ? 'camera' : this.background;

    // Background mode & scene
    const u = this.compMat.uniforms;
    u.uTime.value = t;
    if (lens?.kind === 'character') u.uMode.value = 3;
    else if (bg === 'camera') u.uMode.value = 0;
    else if (bg === 'blur') u.uMode.value = 1;
    else if (bg === 'custom') u.uMode.value = 4;
    else if (bg === 'green') u.uMode.value = 5;
    else u.uMode.value = 2;
    const sc = SCENES[bg] || SCENES.studio;
    u.uStyle.value = sc.style;
    u.uC0.value.copy(hexVec(sc.colors[0]));
    u.uC1.value.copy(hexVec(sc.colors[1]));
    u.uC2.value.copy(hexVec(sc.colors[2]));

    if (!this.compare) this._updateRig(pose, t, dt);
    this.headGroup.visible = this.headGroup.visible && !this.compare;
    this.neckGroup.visible = this.neckGroup.visible && !this.compare;
    this.charGroup.visible = !this.compare;

    if (u.uMode.value === 1) {
      r.setRenderTarget(this.blurRT);
      r.render(this.blurScene, this.quadCam);
    }

    r.setRenderTarget(this.sceneRT);
    r.setClearColor(0x000000, 1);
    r.clear(true, true, true);
    r.render(this.bgScene, this.quadCam);
    if (!this.compare) r.render(this.paintScene, this.camera);
    r.render(this.scene, this.camera);

    const g = this.gradeMat.uniforms;
    const grade = lens?.grade || { mode: 'none', grain: 0, vignette: 0, flicker: false };
    g.uGrade.value = GRADE_IDS[grade.mode] || 0;
    g.uGrain.value = grade.grain;
    g.uVignette.value = grade.vignette;
    g.uFlicker.value = grade.flicker ? 1 : 0;
    g.uTime.value = t;
    g.uKeyed.value = u.uMode.value === 5 ? 1 : 0;
    r.setRenderTarget(this.finalRT);
    r.render(this.gradeScene, this.quadCam);

    r.setRenderTarget(null);
    r.render(this.copyScene, this.quadCam);
  }

  /** Packs the last frame to NV12 on the GPU and reads it back (async when supported). */
  async readNV12() {
    const r = this.renderer;
    r.setRenderTarget(this.nv12RT);
    r.render(this.nv12Scene, this.quadCam);
    r.setRenderTarget(null);
    const w = this.width / 4, h = (this.height * 3) / 2;
    const buf = new Uint8Array(w * h * 4);
    if (typeof r.readRenderTargetPixelsAsync === 'function') {
      await r.readRenderTargetPixelsAsync(this.nv12RT, 0, 0, w, h, buf);
    } else {
      r.readRenderTargetPixels(this.nv12RT, 0, 0, w, h, buf);
    }
    return buf;
  }

  /** Returns the current frame as PNG bytes. */
  async snapshot() {
    const w = this.width, h = this.height;
    const px = new Uint8Array(w * h * 4);
    this.renderer.readRenderTargetPixels(this.finalRT, 0, 0, w, h, px);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d');
    const img = g.createImageData(w, h);
    for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
    g.putImageData(img, 0, 0);
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
  }

  // -------------------------------------------------------------------------
  // Gallery thumbnails: each lens rendered in 3D on a neutral bust.
  // -------------------------------------------------------------------------
  renderThumbnail(lens, size = 320) {
    const r = this.renderer;
    if (!this._thumb) {
      const rt = new THREE.WebGLRenderTarget(size, size, { samples: 4 });
      rt.texture.colorSpace = THREE.SRGBColorSpace;
      const scene = new THREE.Scene();
      scene.environment = this.envMap;
      scene.environmentIntensity = 0.6;
      scene.add(new THREE.HemisphereLight('#ffffff', '#3a3440', 0.7));
      const key = new THREE.DirectionalLight('#ffffff', 1.5);
      key.position.set(-0.6, 0.8, 1);
      const rim = new THREE.DirectionalLight('#ffd9c8', 1.6);
      rim.position.set(1, 0.6, -0.8);
      scene.add(key, rim);
      const cam = new THREE.PerspectiveCamera(26, 1, 0.1, 100);
      this._thumb = { rt, scene, cam, bust: makeBust(), px: new Uint8Array(size * size * 4), size };
    }
    const T = this._thumb;
    const holder = new THREE.Group();
    holder.rotation.y = -0.38;
    T.scene.add(holder);
    let character = null;
    if (lens.kind === 'character') {
      character = buildCharacter(lens.character, this.placeholder);
      character.setThumbnail(true);
      holder.add(character.root);
      holder.rotation.y = -0.25;
      T.cam.position.set(0, 0.05, 8.6);
      T.cam.lookAt(0, -0.02, 0);
    } else {
      holder.add(T.bust);
      for (const spec of lens.parts) {
        if (spec.type === 'sparkles') continue;
        const part = buildPart(spec);
        const g = new THREE.Group();
        g.add(part.object);
        if (part.anchor === 'neck') {
          const c = CANONICAL.chin;
          g.position.set(c[0], c[1] - 0.32, c[2] + 0.12);
        }
        holder.add(g);
      }
      T.cam.position.set(0, 0.55, 10.2);
      T.cam.lookAt(0, 0.05, -0.6);
    }
    r.setRenderTarget(T.rt);
    r.setClearColor(0x000000, 0);
    r.clear(true, true, true);
    r.render(T.scene, T.cam);
    r.readRenderTargetPixels(T.rt, 0, 0, T.size, T.size, T.px);
    r.setRenderTarget(null);
    r.setClearColor(0x000000, 1);

    // Clean up everything except the reusable bust.
    holder.remove(T.bust);
    T.scene.remove(holder);
    if (character) character.dispose();
    else disposeTree(holder);

    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = T.size;
    const g = canvas.getContext('2d');
    const img = g.createImageData(T.size, T.size);
    const s = T.size;
    for (let y = 0; y < s; y++) img.data.set(T.px.subarray((s - 1 - y) * s * 4, (s - y) * s * 4), y * s * 4);
    g.putImageData(img, 0, 0);
    return canvas.toDataURL('image/png');
  }

  dispose() {
    this._clearLens();
    this.renderer.dispose();
  }
}

function makeBust() {
  const mat = new THREE.MeshPhysicalMaterial({ color: '#5E5866', roughness: 0.6, sheen: 0.6, sheenColor: new THREE.Color('#b8aec4') });
  const group = new THREE.Group();
  const head = new THREE.SphereGeometry(1, 64, 48);
  const p = head.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    const taper = 1 - 0.28 * Math.max(0, -y) ** 1.5;
    p.setX(i, p.getX(i) * taper);
    p.setZ(i, p.getZ(i) * (1 - 0.1 * Math.max(0, -y)));
  }
  head.computeVertexNormals();
  head.scale(HEAD.rx, HEAD.ry, HEAD.rz);
  head.translate(HEAD.cx, HEAD.cy, HEAD.cz);
  group.add(new THREE.Mesh(head, mat));
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.16, 24, 16), mat);
  nose.scale.set(0.8, 1.3, 1);
  nose.position.set(0, -0.38, 0.36);
  group.add(nose);
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, 1.4, 40), mat);
  neck.position.set(0, -1.5, -0.75);
  group.add(neck);
  const shoulders = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24, 0, Math.PI * 2, 0, Math.PI / 2), mat);
  shoulders.scale.set(1.9, 0.7, 0.9);
  shoulders.position.set(0, -2.5, -0.75);
  group.add(shoulders);
  return group;
}

function disposeTree(root) {
  root.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) for (const m of [].concat(o.material)) m.dispose();
  });
}
