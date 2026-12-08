import * as THREE from '../vendor/three/three.module.js';
import { mergeGeometries } from '../vendor/three/addons/BufferGeometryUtils.js';

export { mergeGeometries };

// ---------------------------------------------------------------------------
// Noise (deterministic value noise — enough for organic lumps and textures)
// ---------------------------------------------------------------------------
function hash3(x, y, z, seed) {
  let h = (x * 374761393 + y * 668265263 + z * 1274126177 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}
const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a, b, t) => a + (b - a) * t;

export function noise3(x, y, z, seed = 1) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = fade(xf), v = fade(yf), w = fade(zf);
  const c = (dx, dy, dz) => hash3(xi + dx, yi + dy, zi + dz, seed);
  return lerp(
    lerp(lerp(c(0, 0, 0), c(1, 0, 0), u), lerp(c(0, 1, 0), c(1, 1, 0), u), v),
    lerp(lerp(c(0, 0, 1), c(1, 0, 1), u), lerp(c(0, 1, 1), c(1, 1, 1), u), v),
    w,
  ) * 2 - 1;
}

export function fbm3(x, y, z, octaves = 4, seed = 1) {
  let sum = 0, amp = 0.5, f = 1;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise3(x * f, y * f, z * f, seed + i * 17);
    f *= 2.03;
    amp *= 0.5;
  }
  return sum;
}

/** Small seeded PRNG for repeatable decoration. */
export function rng(seed = 1) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Head surface helper. Head ellipsoid in head-local units (see pose.js).
// u: azimuth (0 = front of face, +PI/2 = image-right side), v: elevation.
// ---------------------------------------------------------------------------
export const HEAD = Object.freeze({ cx: 0, cy: 0.05, cz: -0.74, rx: 0.88, ry: 1.28, rz: 1.08 });

export function surf(u, v, lift = 1) {
  return new THREE.Vector3(
    HEAD.cx + HEAD.rx * Math.cos(v) * Math.sin(u) * lift,
    HEAD.cy + HEAD.ry * Math.sin(v) * lift,
    HEAD.cz + HEAD.rz * Math.cos(v) * Math.cos(u) * lift,
  );
}

// ---------------------------------------------------------------------------
// Sweep: a tube along a smooth curve with a varying (optionally elliptical)
// cross-section and rounded end caps. Used for hair, mustaches, bands, frames.
// ---------------------------------------------------------------------------
export function sweep(points, radius, opts = {}) {
  const {
    segments = 64,
    radial = 16,
    closed = false,
    ellipse = [1, 1],
    caps = true,
    twist = 0,
    tension = 0.5,
  } = opts;
  const curve = new THREE.CatmullRomCurve3(points, closed, 'catmullrom', tension);
  const frames = curve.computeFrenetFrames(segments, closed);
  const rAt = typeof radius === 'function' ? radius : () => radius;

  const pos = [];
  const nor = [];
  const uvs = [];
  const idx = [];
  const P = new THREE.Vector3();
  const N = new THREE.Vector3();
  const rings = segments + 1;

  for (let i = 0; i < rings; i++) {
    const t = i / segments;
    curve.getPointAt(t, P);
    const n = frames.normals[i];
    const bn = frames.binormals[i];
    const r = rAt(t);
    const tw = twist * t;
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2 + tw;
      const ca = Math.cos(a) * ellipse[0];
      const sa = Math.sin(a) * ellipse[1];
      N.set(0, 0, 0).addScaledVector(n, ca).addScaledVector(bn, sa);
      pos.push(P.x + N.x * r, P.y + N.y * r, P.z + N.z * r);
      // Normal of an ellipse cross-section
      N.set(0, 0, 0)
        .addScaledVector(n, Math.cos(a) / ellipse[0])
        .addScaledVector(bn, Math.sin(a) / ellipse[1])
        .normalize();
      nor.push(N.x, N.y, N.z);
      uvs.push(t, j / radial);
    }
  }
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * (radial + 1) + j;
      const b = a + radial + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);

  if (!caps || closed) return geo;
  const parts = [geo];
  const ends = caps === 'end' ? [1] : caps === 'start' ? [0] : [0, 1];
  for (const end of ends) {
    const r = rAt(end);
    if (r < 1e-4) continue;
    const cap = new THREE.SphereGeometry(r, radial, Math.max(4, radial / 2));
    cap.scale(1, 1, 1);
    curve.getPointAt(end, P);
    cap.translate(P.x, P.y, P.z);
    parts.push(cap);
  }
  return mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false) || geo;
}

// ---------------------------------------------------------------------------
// Lathe from a radius profile r(y). Returns geometry around the Y axis.
// ---------------------------------------------------------------------------
export function latheProfile(y0, y1, rOf, steps = 64, radial = 64) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const y = y0 + ((y1 - y0) * i) / steps;
    pts.push(new THREE.Vector2(Math.max(0, rOf(y)), y));
  }
  return new THREE.LatheGeometry(pts, radial);
}

/** Smooth maximum, used to blend lobes into one silhouette. */
export function smax(a, b, k) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(a, b) + h * h * k * 0.25;
}

// ---------------------------------------------------------------------------
// Procedural canvas textures
// ---------------------------------------------------------------------------
export function canvasTexture(w, h, draw, { srgb = true, repeat = null } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d');
  draw(g, w, h);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 8;
  if (repeat) {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat[0], repeat[1]);
  }
  return tex;
}

export function hexToRgb(hex) {
  const c = new THREE.Color(hex);
  return [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)];
}

export function shade(hex, amount) {
  const c = new THREE.Color(hex);
  const hsl = {};
  c.getHSL(hsl);
  c.setHSL(hsl.h, hsl.s, Math.min(1, Math.max(0, hsl.l + amount)));
  return `#${c.getHexString()}`;
}

/** Soft radial blob texture (alpha), handy for shadows and glows. */
let blobTex = null;
export function softBlobTexture() {
  if (blobTex) return blobTex;
  blobTex = canvasTexture(128, 128, (g, w, h) => {
    const grd = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.5, 'rgba(255,255,255,0.45)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, w, h);
  }, { srgb: false });
  return blobTex;
}

/** Returns a non-indexed version (no warning if it already is). */
export const ni = (g) => (g.index ? g.toNonIndexed() : g);
