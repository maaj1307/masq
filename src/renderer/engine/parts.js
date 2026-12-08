import * as THREE from '../vendor/three/three.module.js';
import {
  sweep, latheProfile, HEAD, canvasTexture, fbm3, rng, shade, mergeGeometries, ni,
} from './geometry.js';

/**
 * Procedural part library. Every part is built in code from parameters that a
 * lens's JSON supplies (colours, sizes) — lenses never contain executable code.
 *
 * A builder returns { object, anchor, update? }:
 *   anchor: name of a head anchor (see landmarks.js CANONICAL) or "neck".
 *   update(pose, t, dt): optional per-frame animation.
 * Geometry is authored in canonical head-local units (1 = outer eye-corner distance).
 */

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const mirrorX = (pts) => pts.map((p) => V(-p.x, p.y, p.z));

// ---------------------------------------------------------------------------
// Materials & textures
// ---------------------------------------------------------------------------
const texCache = new Map();
function cached(key, make) {
  if (!texCache.has(key)) texCache.set(key, make());
  return texCache.get(key);
}

function strandTexture(vertical = false) {
  return cached(`strand-${vertical}`, () =>
    canvasTexture(512, 512, (g, w, h) => {
      g.fillStyle = '#808080';
      g.fillRect(0, 0, w, h);
      const r = rng(7);
      for (let i = 0; i < 900; i++) {
        const p = r() * (vertical ? w : h);
        const l = 90 + r() * 120;
        g.strokeStyle = `rgb(${l},${l},${l})`;
        g.globalAlpha = 0.35 + r() * 0.4;
        g.lineWidth = 0.6 + r() * 2.2;
        g.beginPath();
        if (vertical) {
          g.moveTo(p, 0);
          g.bezierCurveTo(p + (r() - 0.5) * 30, h * 0.33, p + (r() - 0.5) * 30, h * 0.66, p + (r() - 0.5) * 20, h);
        } else {
          g.moveTo(0, p);
          g.bezierCurveTo(w * 0.33, p + (r() - 0.5) * 30, w * 0.66, p + (r() - 0.5) * 30, w, p + (r() - 0.5) * 20);
        }
        g.stroke();
      }
    }, { srgb: false, repeat: [1, 1] }),
  );
}

function hairMaterial(color, { rough = 0.55, vertical = false, sheen = 0.4 } = {}) {
  const tex = strandTexture(vertical);
  return new THREE.MeshPhysicalMaterial({
    color,
    roughness: rough,
    metalness: 0.0,
    roughnessMap: tex,
    bumpMap: tex,
    bumpScale: 0.6,
    sheen,
    sheenRoughness: 0.5,
    sheenColor: new THREE.Color(shade(color, 0.25)),
  });
}

const gold = (color = '#E3B654') =>
  new THREE.MeshStandardMaterial({ color, metalness: 1, roughness: 0.22, envMapIntensity: 1.2 });

const cloth = (color, rough = 0.85, sheen = 0.6) =>
  new THREE.MeshPhysicalMaterial({ color, roughness: rough, sheen, sheenRoughness: 0.6, sheenColor: new THREE.Color(shade(color, 0.3)) });

const gloss = (color, rough = 0.3) =>
  new THREE.MeshPhysicalMaterial({ color, roughness: rough, clearcoat: 0.6, clearcoatRoughness: 0.25 });

function gem(color) {
  return new THREE.MeshPhysicalMaterial({
    color,
    roughness: 0.05,
    metalness: 0.0,
    clearcoat: 1,
    clearcoatRoughness: 0.02,
    emissive: new THREE.Color(color).multiplyScalar(0.12),
    envMapIntensity: 2.0,
  });
}

// ---------------------------------------------------------------------------
// Hair
// ---------------------------------------------------------------------------
/**
 * Sculpted hair shell: the head ellipsoid inflated where hair grows, with an
 * asymmetric pompadour swept across the forehead. Below the hairline the shell
 * sinks inside the head, where the invisible head occluder hides it.
 */
function hairSwoop(p) {
  const color = p.color || '#E8B64A';
  const mat = hairMaterial(color, { rough: 0.4, sheen: 0.8, vertical: true });
  mat.bumpScale = 1.2;
  const geo = new THREE.SphereGeometry(1, 160, 120);
  const pos = geo.attributes.position;
  const v3 = new THREE.Vector3();
  const smooth = (e0, e1, x) => {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  for (let i = 0; i < pos.count; i++) {
    v3.fromBufferAttribute(pos, i); // unit sphere direction
    const u = Math.atan2(v3.x, v3.z); // 0 = front, +PI/2 = image-right
    const el = Math.asin(Math.max(-1, Math.min(1, v3.y))); // elevation
    const back = (1 - Math.cos(u)) / 2; // 0 front .. 1 back
    const side = Math.abs(Math.sin(u));
    // Diagonal hairline: higher on the parted (image-left) side.
    const frontLine = 0.7 - 0.12 * Math.tanh(u * 1.5);
    const hairline = frontLine * (1 - back) - 0.32 * back - 0.26 * side * (1 - back);
    const grow = smooth(hairline - 0.03, hairline + 0.14, el);
    // Far below the hairline the shell sinks deep inside the head (hidden).
    let r = 0.5 + 0.36 * smooth(hairline - 0.35, hairline - 0.03, el);
    r += grow * (0.24 + 0.06 * smooth(0.3, 1.2, el));
    // Overhanging front volume, fullest on the parted side, sweeping across.
    const sweepK = 1 + 0.45 * Math.tanh(-u * 1.4);
    const front = Math.exp(-((u + 0.1) ** 2) / 0.9) * Math.exp(-((el - (frontLine + 0.12)) ** 2) / 0.05);
    r += grow * front * 0.26 * sweepK;
    // Crown lift
    r += grow * 0.08 * Math.exp(-((el - 1.1) ** 2) / 0.12) * (1 - back * 0.5);
    // Side part crease
    r -= grow * 0.035 * Math.exp(-((u + 0.85) ** 2) / 0.006) * smooth(0.5, 0.9, el);
    // Flip over the image-right temple
    r += grow * 0.09 * Math.exp(-((u - 1.2) ** 2) / 0.05) * Math.exp(-((el - 0.45) ** 2) / 0.04);
    r += grow * 0.008 * Math.sin(u * 14 + el * 6);
    pos.setXYZ(i, HEAD.cx + v3.x * HEAD.rx * r, HEAD.cy + v3.y * HEAD.ry * r, HEAD.cz + v3.z * HEAD.rz * r);
  }
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, mat);
  const pivot = new THREE.Group();
  pivot.position.set(0, 0.6, -1.4);
  mesh.position.set(0, -0.6, 1.4);
  pivot.add(mesh);
  const root = new THREE.Group();
  root.add(pivot);
  return {
    object: root,
    anchor: 'forehead',
    update(pose, t) {
      const wind = pose.blend.jawOpen;
      pivot.rotation.x = -0.1 * wind - 0.035 * wind * Math.sin(t * 24);
      pivot.rotation.z = 0.03 * wind * Math.sin(t * 19);
    },
  };
}

// ---------------------------------------------------------------------------
// Neckwear (attached to the "neck" anchor, which follows the head loosely)
// ---------------------------------------------------------------------------
function extruded(shape, depth, bevel = 0.015) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 3,
    curveSegments: 16,
  });
  g.translate(0, 0, -depth / 2);
  return g;
}

function tie(p) {
  const color = p.color || '#C1121F';
  const len = Math.min(3.2, Math.max(1.4, p.length || 2.6));
  const weave = cached(`weave-${color}`, () =>
    canvasTexture(256, 256, (g, w, h) => {
      g.fillStyle = color;
      g.fillRect(0, 0, w, h);
      g.strokeStyle = shade(color, 0.07);
      g.lineWidth = 10;
      for (let x = -h; x < w + h; x += 36) {
        g.beginPath();
        g.moveTo(x, 0);
        g.lineTo(x + h, h);
        g.stroke();
      }
    }, { repeat: [1, 3] }),
  );
  const mat = new THREE.MeshPhysicalMaterial({
    color: '#ffffff',
    map: weave,
    roughness: 0.42,
    sheen: 1,
    sheenRoughness: 0.35,
    sheenColor: new THREE.Color(shade(color, 0.3)),
    side: THREE.DoubleSide,
  });
  const group = new THREE.Group();

  // Blade: a gently domed fabric surface that widens, then comes to a point.
  const NU = 16, NV = 64;
  const widthAt = (v) => {
    const y = v * len;
    const tipStart = len - 0.3;
    const w = 0.075 + (0.19 - 0.075) * Math.min(1, y / tipStart);
    return y <= tipStart ? w : 0.19 * (1 - (y - tipStart) / 0.3);
  };
  const pos = [], uv = [], idx = [];
  for (let j = 0; j <= NV; j++) {
    const v = j / NV;
    const y = -0.13 - v * (len - 0.13);
    const w = widthAt(v);
    for (let i = 0; i <= NU; i++) {
      const u = (i / NU) * 2 - 1;
      const x = u * w;
      const z = 0.11 + 0.05 * v * v + 0.045 * (1 - u * u) * (w / 0.19);
      pos.push(x, y, z);
      uv.push(i / NU, v);
    }
  }
  for (let j = 0; j < NV; j++) {
    for (let i = 0; i < NU; i++) {
      const a = j * (NU + 1) + i, b = a + NU + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const blade = new THREE.BufferGeometry();
  blade.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  blade.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  blade.setIndex(idx);
  blade.computeVertexNormals();
  group.add(new THREE.Mesh(blade, mat));

  // Knot
  const knotGeo = new THREE.SphereGeometry(0.1, 24, 16);
  const kp = knotGeo.attributes.position;
  for (let i = 0; i < kp.count; i++) {
    const y = kp.getY(i);
    kp.setX(i, kp.getX(i) * (1.25 + y * 3.2));
  }
  knotGeo.computeVertexNormals();
  const knot = new THREE.Mesh(knotGeo, mat);
  knot.scale.set(1, 1.15, 0.55);
  knot.position.set(0, -0.05, 0.13);
  group.add(knot);

  // Crisp white collar points either side of the knot.
  const shirt = cloth(p.shirt || '#F6F3EC', 0.65, 0.3);
  for (const s of [-1, 1]) {
    const wing = new THREE.Shape();
    wing.moveTo(0.05 * s, 0.06);
    wing.lineTo(0.42 * s, 0.17);
    wing.lineTo(0.3 * s, -0.36);
    wing.closePath();
    const w = new THREE.Mesh(extruded(wing, 0.025, 0.012), shirt);
    w.position.z = 0.08;
    w.rotation.y = -0.25 * s;
    group.add(w);
  }
  return { object: group, anchor: 'neck' };
}

function suitCollar(p) {
  const suit = cloth(p.color || '#1B2336', 0.75, 0.5);
  const shirt = cloth(p.shirt || '#F4F1EA', 0.7, 0.3);
  const group = new THREE.Group();

  const plate = new THREE.Shape();
  plate.moveTo(-0.42, 0.05);
  plate.lineTo(0.42, 0.05);
  plate.lineTo(0.42, -2.9);
  plate.lineTo(-0.42, -2.9);
  plate.closePath();
  const sp = new THREE.Mesh(new THREE.ShapeGeometry(plate), shirt);
  sp.position.z = 0.0;
  group.add(sp);

  for (const s of [-1, 1]) {
    const wing = new THREE.Shape();
    wing.moveTo(0, -0.1);
    wing.lineTo(0.46 * s, 0.14);
    wing.lineTo(0.52 * s, -0.04);
    wing.lineTo(0.16 * s, -0.42);
    wing.closePath();
    const w = new THREE.Mesh(extruded(wing, 0.03, 0.01), shirt);
    w.position.z = 0.1;
    w.rotation.x = -0.15;
    group.add(w);

    const lapel = new THREE.Shape();
    lapel.moveTo(0.18 * s, -0.4);
    lapel.lineTo(0.56 * s, 0.05);
    lapel.lineTo(1.7 * s, -0.35);
    lapel.lineTo(1.75 * s, -3.0);
    lapel.lineTo(0.3 * s, -3.0);
    lapel.lineTo(0.42 * s, -1.6);
    lapel.lineTo(0.7 * s, -0.9);
    lapel.closePath();
    const l = new THREE.Mesh(extruded(lapel, 0.04, 0.015), suit);
    l.position.z = 0.05;
    group.add(l);
  }
  return { object: group, anchor: 'neck' };
}

function ermineCollar(p) {
  const furTex = cached('ermine', () =>
    canvasTexture(512, 256, (g, w, h) => {
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, w, h);
      const r = rng(11);
      g.fillStyle = '#141414';
      for (let i = 0; i < 26; i++) {
        const x = r() * w, y = r() * h;
        g.beginPath();
        g.moveTo(x, y);
        g.bezierCurveTo(x - 7, y + 10, x - 3, y + 22, x, y + 26);
        g.bezierCurveTo(x + 3, y + 22, x + 7, y + 10, x, y);
        g.fill();
      }
    }, { repeat: [3, 1] }),
  );
  const fur = new THREE.MeshPhysicalMaterial({ color: '#ffffff', map: furTex, roughness: 0.9, sheen: 1, sheenColor: new THREE.Color('#ffffff'), sheenRoughness: 0.8, emissive: new THREE.Color('#ffffff'), emissiveIntensity: 0.18, emissiveMap: furTex });
  const velvet = cloth(p.color || '#8E1330', 0.8, 1.0);
  const group = new THREE.Group();
  for (const s of [-1, 1]) {
    const path = [V(0.32, -1.8, 0.12), V(0.56, -1.0, 0.2), V(1.0, -0.65, 0.0), V(1.65, -0.75, -0.4)];
    const pts = s > 0 ? path : mirrorX(path);
    const g = sweep(pts, (t) => 0.3 + 0.04 * Math.sin(t * 9), { segments: 48, radial: 18 });
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const n = fbm3(pos.getX(i) * 6, pos.getY(i) * 6, pos.getZ(i) * 6, 3, 5) * 0.05;
      pos.setXYZ(i, pos.getX(i) * (1 + n), pos.getY(i) * (1 + n), pos.getZ(i) + n);
    }
    g.computeVertexNormals();
    group.add(new THREE.Mesh(g, fur));
    const cape = sweep(pts.map((v) => v.clone().add(V(0.25 * s, -0.35, -0.2))), 0.42, { segments: 40, radial: 14, ellipse: [1.3, 0.5] });
    group.add(new THREE.Mesh(cape, velvet));
  }
  return { object: group, anchor: 'neck' };
}

// ---------------------------------------------------------------------------
// Eyewear & face accessories
// ---------------------------------------------------------------------------
function aviatorOutline(s) {
  const sh = new THREE.Shape();
  sh.moveTo(0.06 * s, 0.11);
  sh.bezierCurveTo(0.25 * s, 0.15, 0.48 * s, 0.15, 0.63 * s, 0.11);
  sh.bezierCurveTo(0.68 * s, 0.0, 0.62 * s, -0.24, 0.45 * s, -0.31);
  sh.bezierCurveTo(0.3 * s, -0.36, 0.14 * s, -0.27, 0.08 * s, -0.12);
  sh.bezierCurveTo(0.05 * s, -0.04, 0.05 * s, 0.06, 0.06 * s, 0.11);
  return sh;
}

function bendZ(geo, z0, k) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    pos.setZ(i, pos.getZ(i) + z0 - k * x * x);
  }
  geo.computeVertexNormals();
  return geo;
}

function aviators(p) {
  const frame = gold(p.frame || '#D8B06A');
  const lensMat = new THREE.MeshPhysicalMaterial({
    color: p.lens || '#B8762E',
    metalness: 0.85,
    roughness: 0.06,
    clearcoat: 1,
    envMapIntensity: 1.6,
    transparent: true,
    opacity: 0.94,
    side: THREE.DoubleSide,
  });
  const group = new THREE.Group();
  for (const s of [-1, 1]) {
    const shape = aviatorOutline(s);
    const lens = new THREE.Mesh(bendZ(new THREE.ShapeGeometry(shape, 32), 0.44, 0.22), lensMat);
    group.add(lens);
    const outline = shape.getSpacedPoints(80).map((q) => V(q.x, q.y, 0.445 - 0.22 * q.x * q.x));
    outline.pop();
    group.add(new THREE.Mesh(sweep(outline, 0.017, { closed: true, segments: 120, radial: 8 }), frame));
    const arm = [V(0.63 * s, 0.08, 0.36), V(0.86 * s, 0.07, 0.05), V(0.92 * s, 0.05, -0.45), V(0.86 * s, -0.18, -0.72)];
    group.add(new THREE.Mesh(sweep(arm, 0.016, { segments: 32, radial: 8 }), frame));
  }
  group.add(new THREE.Mesh(sweep([V(-0.07, 0.12, 0.46), V(0, 0.15, 0.47), V(0.07, 0.12, 0.46)], 0.016, { segments: 12, radial: 8 }), frame));
  group.add(new THREE.Mesh(sweep([V(-0.075, 0.01, 0.45), V(0, 0.05, 0.47), V(0.075, 0.01, 0.45)], 0.013, { segments: 12, radial: 8 }), frame));
  return { object: group, anchor: 'bridge' };
}

function monocle(p) {
  const frame = gold(p.frame || '#E0BA62');
  const group = new THREE.Group();
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.022, 12, 64), frame);
  ring.position.set(0.33, -0.01, 0.36);
  group.add(ring);
  const glass = new THREE.Mesh(
    new THREE.CircleGeometry(0.195, 48),
    new THREE.MeshPhysicalMaterial({ color: '#ffffff', roughness: 0.02, metalness: 0.2, transparent: true, opacity: 0.16, envMapIntensity: 2.5 }),
  );
  glass.position.copy(ring.position);
  group.add(glass);
  const chain = [V(0.49, -0.12, 0.34), V(0.62, -0.55, 0.27), V(0.6, -1.05, 0.18), V(0.42, -1.65, 0.06)];
  group.add(new THREE.Mesh(sweep(chain, 0.009, { segments: 48, radial: 6 }), frame));
  return { object: group, anchor: 'eyeB' };
}

function eyepatch(p) {
  const leather = gloss(p.color || '#141214', 0.55);
  const group = new THREE.Group();
  const patchGeo = new THREE.SphereGeometry(0.5, 32, 16, 0, Math.PI * 2, 0, 0.62);
  patchGeo.rotateX(Math.PI / 2);
  patchGeo.scale(0.52, 0.44, 0.35);
  const patch = new THREE.Mesh(patchGeo, leather);
  patch.position.set(-0.33, 0.0, 0.17);
  group.add(patch);
  const straps = [
    [V(-0.18, 0.12, 0.36), V(0.15, 0.48, 0.31), V(0.6, 0.72, 0.03), V(0.88, 0.6, -0.5), V(0.82, 0.45, -1.1)],
    [V(-0.52, 0.0, 0.25), V(-0.86, 0.05, -0.2), V(-0.93, 0.05, -0.8), V(-0.75, 0.1, -1.3)],
  ];
  for (const s of straps) group.add(new THREE.Mesh(sweep(s, 0.026, { segments: 48, radial: 8, ellipse: [0.45, 1.4] }), leather));
  return { object: group, anchor: 'eyeA' };
}

function headband(p) {
  const mat = cloth(p.color || '#C8102E', 0.8, 0.7);
  mat.side = THREE.DoubleSide;
  const group = new THREE.Group();
  const loop = [];
  for (let i = 0; i < 64; i++) {
    const th = (i / 64) * Math.PI * 2;
    loop.push(V(0.86 * Math.sin(th), 0.66 - 0.06 * Math.cos(th), -0.74 + 1.04 * Math.cos(th)));
  }
  group.add(new THREE.Mesh(sweep(loop, 0.14, { closed: true, segments: 160, radial: 16, ellipse: [0.22, 1] }), mat));
  // Knot and two ribbon tails behind the image-left ear.
  const knot = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 12), mat);
  knot.position.set(-0.72, 0.72, -1.38);
  group.add(knot);
  const tails = new THREE.Group();
  tails.position.copy(knot.position);
  const ribbons = [
    [V(0, 0, 0), V(-0.22, -0.25, -0.05), V(-0.3, -0.62, 0.05), V(-0.26, -1.0, 0.12)],
    [V(0, 0, 0), V(-0.3, -0.18, -0.02), V(-0.48, -0.5, 0.08), V(-0.56, -0.86, 0.16)],
  ];
  for (const pts of ribbons) {
    tails.add(new THREE.Mesh(sweep(pts, (t) => 0.1 * (1 - 0.3 * t), { segments: 32, radial: 10, ellipse: [0.18, 1], caps: false }), mat));
  }
  group.add(tails);
  return {
    object: group,
    anchor: 'forehead',
    update(_pose, t) {
      tails.rotation.z = 0.1 * Math.sin(t * 3.1);
      tails.rotation.x = 0.07 * Math.sin(t * 2.3 + 1);
    },
  };
}

function bandage() {
  const tex = cached('bandage', () =>
    canvasTexture(256, 64, (g, w, h) => {
      g.clearRect(0, 0, w, h);
      const r = 26;
      g.fillStyle = '#E9C9A3';
      g.beginPath();
      g.roundRect(2, 2, w - 4, h - 4, r);
      g.fill();
      g.fillStyle = '#F4E3CE';
      g.beginPath();
      g.roundRect(w * 0.36, 8, w * 0.28, h - 16, 6);
      g.fill();
      g.fillStyle = 'rgba(150,110,80,0.45)';
      for (let x = 20; x < w - 16; x += 14) {
        if (x > w * 0.34 && x < w * 0.66) continue;
        for (const y of [18, 32, 46]) {
          g.beginPath();
          g.arc(x, y, 1.6, 0, Math.PI * 2);
          g.fill();
        }
      }
    }),
  );
  const mat = new THREE.MeshStandardMaterial({ map: tex, transparent: true, alphaTest: 0.5, roughness: 0.8, side: THREE.DoubleSide });
  const group = new THREE.Group();
  for (const a of [0.6, -0.6]) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.105), mat);
    m.rotation.z = a;
    m.position.z = a > 0 ? 0 : 0.004;
    group.add(m);
  }
  group.position.set(0.5, -0.42, 0.26);
  group.lookAt(V(0.5, -0.42, 0.26).add(V(0.55, 0.05, 0.85)));
  return { object: group, anchor: 'cheekB' };
}

function earring(p) {
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.014, 10, 40), gold(p.color || '#E5BE5C'));
  ring.position.set(0.88, -0.72, -0.6);
  ring.rotation.y = Math.PI / 2;
  return { object: ring, anchor: 'earLowB' };
}

// ---------------------------------------------------------------------------
// Facial hair
// ---------------------------------------------------------------------------
function mustache(p) {
  const color = p.color || '#2B1D14';
  const curl = Math.max(-1, Math.min(1, p.curl ?? 1));
  const width = Math.max(0.7, Math.min(1.4, p.width || 1));
  const mat = hairMaterial(color, { rough: 0.6, sheen: 0.3 });
  const half = [V(0.0, -0.73, 0.43), V(0.17 * width, -0.77, 0.42), V(0.34 * width, -0.83, 0.37), V(0.5 * width, -0.8, 0.29)];
  if (curl >= 0) {
    half.push(V(0.6 * width, -0.8 + 0.18 * curl, 0.25), V(0.58 * width, -0.8 + 0.3 * curl, 0.24));
    if (curl > 0.6) half.push(V(0.5 * width, -0.66, 0.25));
  } else {
    half.push(V(0.56 * width, -0.95 + 0.0, 0.27), V(0.6 * width, -1.0 + 0.45 * curl, 0.24), V(0.6 * width, -1.05 + 0.75 * curl, 0.2));
  }
  const thick = Math.max(0.6, Math.min(2, p.thickness || 1));
  const r = (t) => Math.max(0.006, 0.085 * thick * Math.pow(Math.sin(Math.PI * (0.18 + t * 0.8)), 0.9) * (1 - 0.7 * t));
  const geo = mergeGeometries([
    ni(sweep(half, r, { segments: 48, radial: 12, ellipse: [1, 0.72], caps: 'end' })),
    ni(sweep(mirrorX(half), r, { segments: 48, radial: 12, ellipse: [1, 0.72], caps: 'end' })),
  ]);
  return { object: new THREE.Mesh(geo, mat), anchor: 'upperLip' };
}

function beard(p) {
  const color = p.color || '#2B1D14';
  const long = p.style === 'long';
  const L = long ? 2.3 : 0.38;
  const mat = hairMaterial(color, { rough: 0.85, vertical: true, sheen: 0.7 });
  mat.side = THREE.DoubleSide;
  mat.bumpScale = 2.0;
  const NS = 64, NW = long ? 48 : 20;
  const pos = [], uv = [], idx = [];
  const smooth = (e0, e1, x) => {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  for (let i = 0; i <= NS; i++) {
    const s = (i / NS) * 2 - 1;
    const a = s * 1.45;
    const side = smooth(0.3, 1.45, Math.abs(a));
    const yTop = -1.08 + 1.0 * side;
    const ragged = 0.06 * Math.sin(i * 1.7) + 0.05 * Math.sin(i * 0.63 + 1) + (long ? 0.12 * Math.sin(i * 0.31) : 0);
    const yBot = -1.36 - L * Math.pow(Math.cos(a * 0.95), long ? 3 : 1.5) * (1 - side * 0.9) - (long ? 0 : 0.05) - ragged * (1 - side);
    for (let j = 0; j <= NW; j++) {
      const w = j / NW;
      const y = yTop + (yBot - yTop) * w;
      const narrow = long ? 1.08 - 0.72 * Math.pow(w, 1.5) : 1 - 0.15 * w;
      const bulge = 0.1 * Math.sin(Math.PI * Math.min(1, w * 1.2));
      const x = 0.84 * Math.sin(a) * narrow;
      let z = -0.6 + 0.72 * Math.cos(a) + bulge;
      if (long) z -= 0.28 * w * w;
      const clump = fbm3(x * 4, y * 4, z * 4, 3, 3) * (long ? 0.09 : 0.06) + 0.025 * Math.sin(i * 2.1) * w;
      const n = clump + fbm3(x * 14, y * 14, z * 14, 2, 8) * 0.015;
      pos.push(x * (1 + n), y + n * 0.5, z + n * 1.4);
      uv.push(i / NS, w);
    }
  }
  for (let i = 0; i < NS; i++) {
    for (let j = 0; j < NW; j++) {
      const a = i * (NW + 1) + j, b = a + NW + 1;
      idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return { object: new THREE.Mesh(geo, mat), anchor: 'chin' };
}

// ---------------------------------------------------------------------------
// Headwear
// ---------------------------------------------------------------------------
function topHat(p) {
  const silk = new THREE.MeshPhysicalMaterial({
    color: p.color || '#121114',
    roughness: 0.32,
    sheen: 1,
    sheenColor: new THREE.Color('#5a5560'),
    sheenRoughness: 0.35,
    clearcoat: 0.3,
  });
  const band = cloth(p.band || '#3A0F17', 0.4, 1);
  const H = Math.max(0.9, Math.min(1.6, p.height || 1.25));
  const pts = [
    [0, H], [0.58, H], [0.62, H - 0.03], [0.6, H * 0.6], [0.6, 0.06],
    [0.98, 0.07], [1.07, 0.15], [1.1, 0.12], [1.02, 0.02], [0.6, -0.01], [0, -0.01],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const geo = new THREE.LatheGeometry(pts, 96);
  const group = new THREE.Group();
  group.add(new THREE.Mesh(geo, silk));
  const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.606, 0.606, 0.2, 96, 1, true), band);
  ring.position.y = 0.17;
  group.add(ring);
  group.scale.set(1, 1, 1.12);
  group.position.set(0, 0.98, -0.72);
  group.rotation.set(-0.12, 0, 0.08);
  const root = new THREE.Group();
  root.add(group);
  return {
    object: root,
    anchor: 'forehead',
    update(pose) {
      group.position.y = 0.98 + 0.12 * pose.blend.browUp;
    },
  };
}

function tricorn(p) {
  const felt = cloth(p.color || '#1C1A1F', 0.9, 0.5);
  felt.side = THREE.DoubleSide;
  const trim = gold(p.trim || '#D9AE52');
  const group = new THREE.Group();
  const crown = new THREE.SphereGeometry(0.66, 48, 24, 0, Math.PI * 2, 0, Math.PI / 2);
  crown.scale(1, 0.72, 1.08);
  group.add(new THREE.Mesh(crown, felt));

  const NT = 144, NR = 14;
  const pos = [], idx = [];
  const fold = (th) => 0.5 - 0.5 * Math.cos(3 * th);
  const edge = [];
  for (let i = 0; i <= NT; i++) {
    const th = (i / NT) * Math.PI * 2;
    const f = fold(th);
    const rMax = 1.12 + 0.22 * (1 - f);
    for (let j = 0; j <= NR; j++) {
      const w = j / NR;
      const r = 0.6 + (rMax - 0.6) * w;
      const lift = 0.62 * f * Math.pow(w, 1.6);
      const x = r * Math.sin(th) * (1 - 0.35 * f * Math.pow(w, 2));
      const z = r * Math.cos(th) * (1 - 0.35 * f * Math.pow(w, 2)) * 1.08;
      pos.push(x, lift, z);
      if (j === NR && i < NT) edge.push(V(x, lift, z));
    }
  }
  for (let i = 0; i < NT; i++) {
    for (let j = 0; j < NR; j++) {
      const a = i * (NR + 1) + j, b = a + NR + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const brim = new THREE.BufferGeometry();
  brim.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  brim.setIndex(idx);
  brim.computeVertexNormals();
  group.add(new THREE.Mesh(brim, felt));
  group.add(new THREE.Mesh(sweep(edge, 0.028, { closed: true, segments: 240, radial: 8 }), trim));

  group.position.set(0, 0.96, -0.72);
  group.rotation.x = -0.1;
  return { object: group, anchor: 'forehead' };
}

function wizardHat(p) {
  const tex = cached(`wizard-${p.color}`, () =>
    canvasTexture(1024, 512, (g, w, h) => {
      g.fillStyle = p.color || '#1D2A6B';
      g.fillRect(0, 0, w, h);
      const r = rng(21);
      g.fillStyle = p.accent || '#F2CF6B';
      const star = (x, y, s) => {
        g.beginPath();
        for (let k = 0; k < 10; k++) {
          const a = (k / 10) * Math.PI * 2 - Math.PI / 2;
          const rr = k % 2 ? s * 0.42 : s;
          g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
        }
        g.closePath();
        g.fill();
      };
      for (let i = 0; i < 70; i++) star(r() * w, r() * h, 6 + r() * 12);
      for (let i = 0; i < 10; i++) {
        const x = r() * w, y = r() * h, s = 14 + r() * 8;
        g.beginPath();
        g.arc(x, y, s, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = p.color || '#1D2A6B';
        g.beginPath();
        g.arc(x + s * 0.45, y - s * 0.2, s, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = p.accent || '#F2CF6B';
      }
    }),
  );
  const mat = new THREE.MeshPhysicalMaterial({ map: tex, roughness: 0.75, sheen: 0.8, sheenColor: new THREE.Color('#8fa0ff'), side: THREE.DoubleSide });
  const group = new THREE.Group();
  const geo = latheProfile(0.0, 2.3, (y) => 0.64 * Math.pow(1 - y / 2.3, 1.15), 64, 64);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const b = Math.max(0, y - 0.7);
    pos.setXYZ(i, pos.getX(i) + 0.12 * b * b, y - 0.05 * b * b, pos.getZ(i) - 0.22 * b * b);
  }
  geo.computeVertexNormals();
  group.add(new THREE.Mesh(geo, mat));
  const brimGeo = new THREE.RingGeometry(0.55, 1.3, 96, 4);
  brimGeo.rotateX(-Math.PI / 2);
  const bp = brimGeo.attributes.position;
  for (let i = 0; i < bp.count; i++) {
    const r = Math.hypot(bp.getX(i), bp.getZ(i));
    bp.setY(i, -0.12 * Math.pow(Math.max(0, r - 0.6) / 0.7, 2));
  }
  brimGeo.computeVertexNormals();
  group.add(new THREE.Mesh(brimGeo, mat));
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.635, 0.645, 0.14, 64, 1, true), gold(p.accent || '#F2CF6B'));
  band.position.y = 0.08;
  group.add(band);
  group.scale.set(1, 1, 1.1);
  group.position.set(0, 0.95, -0.72);
  group.rotation.x = -0.08;
  return { object: group, anchor: 'forehead' };
}

function crown(p) {
  const metal = gold(p.color || '#E9C25E');
  metal.side = THREE.DoubleSide;
  const group = new THREE.Group();
  const NT = 192;
  const pos = [], idx = [];
  const tips = [];
  const points = 8;
  for (let i = 0; i <= NT; i++) {
    const th = (i / NT) * Math.PI * 2;
    const spike = Math.pow(Math.max(0, Math.cos(points * th / 2) ** 2), 6);
    const h = 0.26 + 0.34 * spike;
    const x = 0.64 * Math.sin(th), z = 0.64 * Math.cos(th) * 1.1;
    pos.push(x, 0, z, x, h, z);
    if (i < NT && spike > 0.999) tips.push(V(x, h + 0.04, z));
  }
  for (let i = 0; i < NT; i++) {
    const a = i * 2;
    idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
  const band = new THREE.BufferGeometry();
  band.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  band.setIndex(idx);
  band.computeVertexNormals();
  group.add(new THREE.Mesh(band, metal));
  const rim = [];
  for (let i = 0; i < 96; i++) {
    const th = (i / 96) * Math.PI * 2;
    rim.push(V(0.65 * Math.sin(th), 0.02, 0.65 * Math.cos(th) * 1.1));
  }
  group.add(new THREE.Mesh(sweep(rim, 0.035, { closed: true, segments: 192, radial: 10 }), metal));
  const pearl = new THREE.MeshPhysicalMaterial({ color: '#fbf6ee', roughness: 0.18, clearcoat: 1, sheen: 0.5 });
  for (const t of tips) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(0.05, 16, 12), pearl);
    s.position.copy(t);
    group.add(s);
  }
  const gems = [p.gem || '#C3102F', '#1B4FD8', '#0F8F5A', '#1B4FD8', '#0F8F5A'];
  [0, 0.55, -0.55, 1.1, -1.1].forEach((th, k) => {
    const g = new THREE.Mesh(new THREE.SphereGeometry(0.075, 20, 14), gem(gems[k]));
    g.scale.set(1, 1, 0.55);
    g.position.set(0.66 * Math.sin(th), 0.14, 0.66 * Math.cos(th) * 1.1);
    g.lookAt(g.position.clone().multiplyScalar(2));
    group.add(g);
  });
  const cap = new THREE.SphereGeometry(0.6, 40, 20, 0, Math.PI * 2, 0, Math.PI / 2);
  cap.scale(1, 0.7, 1.08);
  group.add(new THREE.Mesh(cap, cloth(p.velvet || '#8E1330', 0.8, 1)));
  group.position.set(0, 1.0, -0.72);
  group.rotation.set(-0.1, 0, -0.06);
  return {
    object: group,
    anchor: 'forehead',
    update(pose, t) {
      group.position.y = 1.0 + 0.14 * pose.blend.browUp + 0.01 * Math.sin(t * 2);
    },
  };
}

// ---------------------------------------------------------------------------
// Particles
// ---------------------------------------------------------------------------
function sparkles(p) {
  const N = 220;
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(N * 3);
  const life = new Float32Array(N);
  const vel = new Float32Array(N * 3);
  const size = new Float32Array(N);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('life', new THREE.BufferAttribute(life, 1));
  geo.setAttribute('size', new THREE.BufferAttribute(size, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uColor: { value: new THREE.Color(p.color || '#FFE6A6') }, uScale: { value: 100 } },
    vertexShader: `
      attribute float life; attribute float size; varying float vLife; uniform float uScale;
      void main(){ vLife = life; vec4 mv = modelViewMatrix * vec4(position,1.0);
        gl_Position = projectionMatrix * mv; gl_PointSize = size * uScale * (0.4 + 0.6*life); }`,
    fragmentShader: `
      uniform vec3 uColor; varying float vLife;
      void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d);
        float star = max(0.0, 1.0 - abs(d.x*d.y)*90.0) * smoothstep(0.5, 0.0, r);
        float core = smoothstep(0.22, 0.0, r);
        float a = (core + star*0.6) * vLife; if (a < 0.01) discard;
        gl_FragColor = vec4(uColor * a, a); }`,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  let next = 0;
  const r = rng(5);
  const spawn = (x, y, z, speed, s) => {
    const i = next;
    next = (next + 1) % N;
    pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
    const a = r() * Math.PI * 2, e = (r() - 0.3) * 1.4;
    vel[i * 3] = Math.cos(a) * speed; vel[i * 3 + 1] = Math.abs(e) * speed + 0.3; vel[i * 3 + 2] = Math.sin(a) * speed * 0.6;
    life[i] = 1;
    size[i] = s * (0.6 + r() * 0.8);
  };
  let idleT = 0;
  return {
    object: points,
    anchor: 'origin',
    update(pose, t, dt, unit) {
      mat.uniforms.uScale.value = unit;
      idleT += dt;
      if (idleT > 0.12) {
        idleT = 0;
        const a = r() * Math.PI * 2;
        spawn(Math.cos(a) * 1.1, 0.9 + r() * 1.6, -0.6 + Math.sin(a) * 0.9, 0.15, 0.07);
      }
      if (pose.blend.jawOpen > 0.3) {
        const m = pose.anchors.mouth;
        for (let k = 0; k < 4; k++) spawn(m.x, m.y, m.z + 0.2, 0.9 + pose.blend.jawOpen, 0.09);
      }
      for (let i = 0; i < N; i++) {
        if (life[i] <= 0) continue;
        life[i] = Math.max(0, life[i] - dt * 0.8);
        pos[i * 3] += vel[i * 3] * dt;
        pos[i * 3 + 1] += vel[i * 3 + 1] * dt;
        pos[i * 3 + 2] += vel[i * 3 + 2] * dt;
        vel[i * 3 + 1] -= dt * 0.25;
      }
      geo.attributes.position.needsUpdate = true;
      geo.attributes.life.needsUpdate = true;
      geo.attributes.size.needsUpdate = true;
    },
  };
}

export const PARTS = Object.freeze({
  'hair.swoop': hairSwoop,
  tie,
  'collar.suit': suitCollar,
  'collar.ermine': ermineCollar,
  'glasses.aviator': aviators,
  monocle,
  eyepatch,
  'band.head': headband,
  bandage,
  earring,
  mustache,
  beard,
  'hat.top': topHat,
  'hat.tricorn': tricorn,
  'hat.wizard': wizardHat,
  crown,
  sparkles,
});

export const PART_TYPES = Object.keys(PARTS);

export function buildPart(spec) {
  const make = PARTS[spec.type];
  if (!make) throw new Error(`Unknown part type: ${spec.type}`);
  return make(spec);
}
