import * as THREE from '../vendor/three/three.module.js';
import { latheProfile, smax, canvasTexture, fbm3, rng, shade, sweep, ni, mergeGeometries, softBlobTexture } from './geometry.js';

/**
 * Character lenses: a procedural body plus your real eyes and mouth, cut from
 * the camera frame with soft edges and placed onto the character.
 */

// ---------------------------------------------------------------------------
// Bodies. Each returns { mesh, eyes: [x,y], spacing, mouthY, featureScale, extras? }
// in body units (body roughly spans -1.3..1.3 vertically).
// ---------------------------------------------------------------------------
function mottledTexture(base, seed, { spots = 0, speckle = 1800, dark = -0.12, light = 0.08 } = {}) {
  return canvasTexture(1024, 512, (g, w, h) => {
    g.fillStyle = base;
    g.fillRect(0, 0, w, h);
    const r = rng(seed);
    for (let i = 0; i < 260; i++) {
      const rad = 20 + r() * 90;
      const x = r() * w, y = r() * h;
      const grd = g.createRadialGradient(x, y, 0, x, y, rad);
      const c = shade(base, r() < 0.5 ? dark * r() : light * r());
      grd.addColorStop(0, c);
      grd.addColorStop(1, `${c}00`);
      g.fillStyle = grd;
      g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
    for (let i = 0; i < spots; i++) {
      const x = r() * w, y = h * (0.15 + r() * 0.7);
      g.fillStyle = shade(base, -0.22);
      g.beginPath();
      g.ellipse(x, y, 5 + r() * 6, 3 + r() * 4, r() * 3, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = shade(base, 0.05);
      g.beginPath();
      g.ellipse(x + 2, y - 2, 3, 2, 0, 0, Math.PI * 2);
      g.fill();
    }
    for (let i = 0; i < speckle; i++) {
      g.fillStyle = shade(base, (r() - 0.6) * 0.3);
      g.fillRect(r() * w, r() * h, 1 + r() * 2, 1 + r() * 2);
    }
  });
}

function potato(spec) {
  const color = spec.color || '#B98A58';
  const geo = new THREE.SphereGeometry(1, 128, 96);
  const pos = geo.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n = 1 + 0.07 * fbm3(v.x * 1.6, v.y * 1.6, v.z * 1.6, 3, 4) + 0.025 * fbm3(v.x * 6, v.y * 6, v.z * 6, 2, 9);
    v.multiplyScalar(n);
    pos.setXYZ(i, v.x * 1.0, v.y * 1.22, v.z * 0.86);
  }
  geo.computeVertexNormals();
  const tex = mottledTexture(color, 3, { spots: 26 });
  const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', map: tex, bumpMap: tex, bumpScale: 1.4, roughness: 0.82 });
  const mesh = new THREE.Mesh(geo, mat);

  // A couple of sprouts on top for charm.
  const sproutMat = new THREE.MeshStandardMaterial({ color: '#7FB24A', roughness: 0.6 });
  const sprouts = new THREE.Group();
  for (const [x, lean] of [[-0.12, -0.5], [0.1, 0.4]]) {
    const pts = [new THREE.Vector3(x, 1.16, 0), new THREE.Vector3(x + lean * 0.08, 1.3, 0.02), new THREE.Vector3(x + lean * 0.2, 1.38, 0.05)];
    sprouts.add(new THREE.Mesh(sweep(pts, (t) => 0.035 * (1 - 0.5 * t), { segments: 12, radial: 8 }), sproutMat));
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.08, 16, 10), sproutMat);
    leaf.scale.set(1.4, 0.45, 0.8);
    leaf.position.set(x + lean * 0.27, 1.4, 0.05);
    leaf.rotation.z = lean;
    sprouts.add(leaf);
  }
  mesh.add(sprouts);
  return { mesh, eyeY: 0.32, spacing: 0.3, mouthY: -0.2, featureScale: 1.0, socket: shade(color, -0.3) };
}

function peanut(spec) {
  const color = spec.color || '#D8B07C';
  const rOf = (y) => {
    const lower = Math.sqrt(Math.max(0, 0.8 ** 2 - (y + 0.55) ** 2));
    const upper = Math.sqrt(Math.max(0, 0.72 ** 2 - (y - 0.62) ** 2));
    return smax(lower, upper, 0.35) * 0.98;
  };
  const geo = latheProfile(-1.349, 1.339, rOf, 160, 96);
  geo.scale(1, 1, 0.88);
  const tex = canvasTexture(1024, 1024, (g, w, h) => {
    g.fillStyle = color;
    g.fillRect(0, 0, w, h);
    const cols = 22, rows = 26;
    for (let i = 0; i < cols; i++) {
      for (let j = 0; j < rows; j++) {
        const x = (i + (j % 2) * 0.5) * (w / cols), y = j * (h / rows);
        g.fillStyle = shade(color, -0.1);
        g.beginPath();
        g.ellipse(x, y + h / rows / 2, w / cols * 0.32, h / rows * 0.36, 0, 0, Math.PI * 2);
        g.fill();
      }
    }
    g.strokeStyle = shade(color, 0.08);
    g.lineWidth = 6;
    for (let i = 0; i < cols; i++) {
      g.beginPath();
      g.moveTo(i * (w / cols), 0);
      g.lineTo(i * (w / cols) + 10, h);
      g.stroke();
    }
    const r = rng(9);
    for (let i = 0; i < 2500; i++) {
      g.fillStyle = shade(color, (r() - 0.5) * 0.18);
      g.fillRect(r() * w, r() * h, 2, 2);
    }
  });
  const mat = new THREE.MeshStandardMaterial({ map: tex, bumpMap: tex, bumpScale: 2.2, roughness: 0.9 });
  return { mesh: new THREE.Mesh(geo, mat), eyeY: 0.78, spacing: 0.24, mouthY: 0.4, featureScale: 0.82, socket: shade(color, -0.32) };
}

function avocado(spec) {
  const skin = spec.color || '#2F4A1C';
  const rOf = (y) => {
    const lower = Math.sqrt(Math.max(0, 1.0 ** 2 - (y + 0.32) ** 2));
    const upper = Math.sqrt(Math.max(0, 0.55 ** 2 - (y - 0.72) ** 2));
    return smax(lower, upper, 0.6);
  };
  const geo = latheProfile(-1.319, 1.269, rOf, 160, 128);
  const FRONT = 0.2;
  const pos = geo.attributes.position;
  const colors = [];
  const cSkin = new THREE.Color(skin), cRim = new THREE.Color('#9CC447'), cFlesh = new THREE.Color('#E9E58C');
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i);
    let z = pos.getZ(i) * 0.8;
    const r = rOf(y);
    if (z > FRONT) {
      z = FRONT;
      const half = Math.sqrt(Math.max(1e-4, r * r - (FRONT / 0.8) ** 2));
      const d = Math.min(1, Math.abs(x) / half);
      const edge = Math.max(d, 1 - Math.min(1, (r - 0.05) / 0.25));
      if (edge > 0.93) tmp.copy(cSkin);
      else tmp.copy(cFlesh).lerp(cRim, Math.pow(edge, 3.2));
    } else {
      tmp.copy(cSkin).multiplyScalar(0.85 + 0.25 * (0.5 + 0.5 * fbm3(x * 9, y * 9, z * 9, 2, 3)));
    }
    pos.setZ(i, z);
    colors.push(tmp.r, tmp.g, tmp.b);
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65 });
  const mesh = new THREE.Mesh(geo, mat);
  const pit = new THREE.Mesh(
    new THREE.SphereGeometry(0.4, 48, 32),
    new THREE.MeshPhysicalMaterial({ color: '#7A4A2A', roughness: 0.35, clearcoat: 0.8, clearcoatRoughness: 0.2 }),
  );
  pit.scale.set(1, 1.08, 0.7);
  pit.scale.multiplyScalar(0.85);
  pit.position.set(0, -0.66, FRONT - 0.06);
  mesh.add(pit);
  return { mesh, eyeY: 0.55, spacing: 0.21, mouthY: 0.2, featureScale: 0.7, socket: '#6E8E2E' };
}

function egg(spec) {
  const color = spec.color || '#F4ECDF';
  const rOf = (y) => 0.82 * Math.sqrt(Math.max(0, 1 - (y / 1.18) ** 2)) * (1 - 0.13 * (y / 1.18));
  const geo = latheProfile(-1.179, 1.179, rOf, 128, 96);
  geo.scale(1, 1, 0.92);
  const tex = mottledTexture(color, 13, { speckle: 2600, dark: -0.05, light: 0.03 });
  const mat = new THREE.MeshPhysicalMaterial({ map: tex, roughness: 0.38, clearcoat: 0.5, clearcoatRoughness: 0.3 });
  const mesh = new THREE.Mesh(geo, mat);

  // Cracked shell cap worn like a hat.
  const NT = 96, NV = 10, pts = [], idx = [];
  for (let i = 0; i <= NT; i++) {
    const th = (i / NT) * Math.PI * 2;
    const cut = 0.62 + 0.09 * (i % 8 < 4 ? (i % 4) / 4 : 1 - (i % 4) / 4) * 2;
    for (let j = 0; j <= NV; j++) {
      const y = cut + (1.18 - cut) * (j / NV);
      const r = rOf(Math.min(1.179, y)) * 1.04;
      pts.push(r * Math.sin(th), y, r * Math.cos(th) * 0.92);
    }
  }
  for (let i = 0; i < NT; i++) {
    for (let j = 0; j < NV; j++) {
      const a = i * (NV + 1) + j, b = a + NV + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const capGeo = new THREE.BufferGeometry();
  capGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  capGeo.setIndex(idx);
  capGeo.computeVertexNormals();
  const cap = new THREE.Mesh(capGeo, new THREE.MeshPhysicalMaterial({ color, roughness: 0.38, clearcoat: 0.5, side: THREE.DoubleSide }));
  cap.position.set(0.12, 0.3, -0.02);
  cap.rotation.z = -0.32;
  mesh.add(cap);
  return { mesh, eyeY: 0.22, spacing: 0.27, mouthY: -0.22, featureScale: 0.92, socket: shade(color, -0.25) };
}

const BODIES = { potato, peanut, avocado, egg };
export const BODY_TYPES = Object.keys(BODIES);

// ---------------------------------------------------------------------------
// Live features: polygons cut from the camera image
// ---------------------------------------------------------------------------
const FEATURE_VERT = /* glsl */ `
  attribute float alpha;
  varying vec2 vUv;
  varying float vAlpha;
  void main() {
    vUv = uv;
    vAlpha = alpha;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

const FEATURE_FRAG = /* glsl */ `
  uniform sampler2D uVideo;
  uniform float uOpacity;
  uniform vec3 uTint;
  varying vec2 vUv;
  varying float vAlpha;
  vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
  void main() {
    vec3 c = toLinear(texture2D(uVideo, vUv).rgb);
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(l), c, 1.12) * uTint;
    float a = smoothstep(0.0, 1.0, vAlpha) * uOpacity;
    if (a < 0.003) discard;
    gl_FragColor = vec4(c, a);
  }`;

class Feature {
  constructor(n, video, expand) {
    this.n = n;
    this.expand = expand; // [ex0, ey0, ex1, ey1]
    const count = 2 * n + 1;
    this.pos = new Float32Array(count * 3);
    this.uv = new Float32Array(count * 2);
    const alpha = new Float32Array(count);
    alpha[0] = 1;
    for (let k = 0; k < n; k++) {
      alpha[1 + k] = 1;
      alpha[1 + n + k] = 0;
    }
    const idx = [];
    for (let k = 0; k < n; k++) {
      const a = 1 + k, b = 1 + ((k + 1) % n);
      idx.push(0, a, b);
      const a1 = a + n, b1 = b + n;
      idx.push(a, a1, b, b, a1, b1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(this.uv, 2));
    geo.setAttribute('alpha', new THREE.BufferAttribute(alpha, 1));
    geo.setIndex(idx);
    this.material = new THREE.ShaderMaterial({
      vertexShader: FEATURE_VERT,
      fragmentShader: FEATURE_FRAG,
      uniforms: { uVideo: { value: video }, uOpacity: { value: 1 }, uTint: { value: new THREE.Vector3(1, 1, 1) } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this._v = new THREE.Vector3();
    this._w = new THREE.Vector3();
  }

  /**
   * @param loop pose loop state {local[], center}
   * @param pose HeadPose (for local→world)
   * @param worldToUv function(world, outVec2)
   * @param anchor THREE.Vector3 placement in body units
   * @param scale body units per head unit
   */
  update(loop, pose, worldToUv, anchor, scale) {
    const [ex0, ey0, ex1, ey1] = this.expand;
    const C = loop.center;
    const uvTmp = new THREE.Vector2();
    const write = (i, lx, ly, lz) => {
      const ox = lx - C.x, oy = ly - C.y;
      this.pos[i * 3] = anchor.x + ox * scale;
      this.pos[i * 3 + 1] = anchor.y + oy * scale;
      this.pos[i * 3 + 2] = anchor.z;
      this._v.set(lx, ly, lz).multiplyScalar(pose.unit).applyQuaternion(pose.quaternion).add(pose.origin);
      worldToUv(this._v, uvTmp);
      this.uv[i * 2] = uvTmp.x;
      this.uv[i * 2 + 1] = uvTmp.y;
    };
    write(0, C.x, C.y, C.z);
    for (let k = 0; k < this.n; k++) {
      const L = loop.local[k];
      const dx = L.x - C.x, dy = L.y - C.y;
      write(1 + k, C.x + dx * ex0, C.y + dy * ey0, L.z);
      write(1 + this.n + k, C.x + dx * ex1, C.y + dy * ey1, L.z);
    }
    const g = this.mesh.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.uv.needsUpdate = true;
  }
}

function socketMesh(color, w, h) {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    new THREE.MeshBasicMaterial({ color, map: softBlobTexture(), transparent: true, opacity: 0.55, depthWrite: false }),
  );
  m.renderOrder = 4;
  return m;
}

function cartoonEye() {
  const g = new THREE.Group();
  const white = new THREE.Mesh(new THREE.CircleGeometry(0.13, 32), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
  white.scale.y = 1.2;
  const pupil = new THREE.Mesh(new THREE.CircleGeometry(0.07, 32), new THREE.MeshBasicMaterial({ color: '#1b1418' }));
  pupil.position.set(0.01, -0.01, 0.002);
  const shine = new THREE.Mesh(new THREE.CircleGeometry(0.022, 16), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
  shine.position.set(0.035, 0.03, 0.004);
  g.add(white, pupil, shine);
  return g;
}

function cartoonMouth() {
  const pts = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    pts.push(new THREE.Vector3((t - 0.5) * 0.34, -0.09 * Math.sin(Math.PI * t), 0));
  }
  return new THREE.Mesh(sweep(pts, 0.022, { segments: 24, radial: 8 }), new THREE.MeshBasicMaterial({ color: '#3a1d1a' }));
}

/**
 * Builds a character rig.
 * @returns {{ root, body, update(pose, worldToUv, t, dt), setThumbnail(bool), dispose() }}
 */
export function buildCharacter(spec, videoTexture) {
  const make = BODIES[spec.body];
  if (!make) throw new Error(`Unknown body: ${spec.body}`);
  const info = make(spec);
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  body.add(info.mesh);

  // Find the body surface at each feature anchor.
  const ray = new THREE.Raycaster();
  info.mesh.updateMatrixWorld(true);
  const surfaceZ = (x, y) => {
    ray.set(new THREE.Vector3(x, y, 5), new THREE.Vector3(0, 0, -1));
    const hit = ray.intersectObject(info.mesh, false)[0];
    return hit ? hit.point.z : 0.8;
  };
  const anchors = {
    eyeA: new THREE.Vector3(-info.spacing, info.eyeY, 0),
    eyeB: new THREE.Vector3(info.spacing, info.eyeY, 0),
    lips: new THREE.Vector3(0, info.mouthY, 0),
  };
  for (const a of Object.values(anchors)) a.z = surfaceZ(a.x, a.y) + 0.03;

  const live = new THREE.Group();
  const features = {
    eyeA: new Feature(16, videoTexture, [1.3, 1.9, 1.75, 2.9]),
    eyeB: new Feature(16, videoTexture, [1.3, 1.9, 1.75, 2.9]),
    lips: new Feature(20, videoTexture, [1.12, 1.3, 1.38, 1.8]),
  };
  for (const [k, f] of Object.entries(features)) live.add(f.mesh);
  const sockets = [];
  for (const k of ['eyeA', 'eyeB']) {
    const s = socketMesh(info.socket, 0.52 * info.featureScale, 0.4 * info.featureScale);
    s.position.copy(anchors[k]).add(new THREE.Vector3(0, 0, -0.012));
    live.add(s);
    sockets.push(s);
  }
  body.add(live);

  // Cheeks that blush when you smile.
  const blushMat = new THREE.MeshBasicMaterial({ color: '#FF6F8E', map: softBlobTexture(), transparent: true, opacity: 0, depthWrite: false });
  for (const s of [-1, 1]) {
    const b = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.22), blushMat);
    b.position.set(s * (info.spacing + 0.14), (info.eyeY + info.mouthY) / 2 - 0.02, 0);
    b.position.z = surfaceZ(b.position.x, b.position.y) + 0.02;
    b.renderOrder = 4;
    body.add(b);
  }

  // Static cartoon face used for gallery thumbnails.
  const cartoon = new THREE.Group();
  for (const k of ['eyeA', 'eyeB']) {
    const e = cartoonEye();
    e.position.copy(anchors[k]);
    e.scale.setScalar(info.featureScale);
    cartoon.add(e);
  }
  const m = cartoonMouth();
  m.position.copy(anchors.lips);
  m.scale.setScalar(info.featureScale);
  cartoon.add(m);
  cartoon.position.z = 0.04; // clear the bumpy skin so no surface pokes through
  cartoon.visible = false;
  body.add(cartoon);

  // Soft contact shadow under the body (not rotated with the head).
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(2.2, 0.5),
    new THREE.MeshBasicMaterial({ color: '#000000', map: softBlobTexture(), transparent: true, opacity: 0.28, depthWrite: false }),
  );
  shadow.position.set(0, -1.38, -1.2);
  shadow.renderOrder = 1;
  root.add(shadow);

  let featureOpacity = 0;
  let thumbnail = false;
  return {
    root,
    body,
    eyeLine: info.eyeY,
    setThumbnail(on) {
      thumbnail = on;
      cartoon.visible = on;
      live.visible = !on;
      shadow.visible = !on;
    },
    update(pose, worldToUv, t, dt) {
      featureOpacity += ((pose.found ? 1 : 0) - featureOpacity) * Math.min(1, dt * 8);
      for (const f of Object.values(features)) f.material.uniforms.uOpacity.value = featureOpacity;
      // With nobody in front of the camera, show a friendly cartoon face
      // instead of empty eye sockets.
      if (!thumbnail) {
        const idle = featureOpacity < 0.3;
        cartoon.visible = idle;
        for (const sk of sockets) sk.visible = !idle;
      }
      if (pose.found) {
        const s = info.featureScale;
        features.eyeA.update(pose.loops.eyeA, pose, worldToUv, anchors.eyeA, s);
        features.eyeB.update(pose.loops.eyeB, pose, worldToUv, anchors.eyeB, s);
        features.lips.update(pose.loops.lips, pose, worldToUv, anchors.lips, s);
      }
      blushMat.opacity = Math.min(0.55, pose.blend.smile * 0.8);
      const breathe = 1 + 0.012 * Math.sin(t * 2.2);
      const jaw = pose.blend.jawOpen;
      body.scale.set(breathe * (1 - 0.03 * jaw), breathe * (1 + 0.05 * jaw), breathe);
    },
    dispose() {
      root.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) {
          for (const mm of [].concat(o.material)) {
            for (const v of Object.values(mm)) if (v && v.isTexture && v !== videoTexture && v !== softBlobTexture()) v.dispose();
            mm.dispose();
          }
        }
      });
    },
  };
}
