import * as THREE from '../vendor/three/three.module.js';
import { OneEuroVec } from './filters.js';
import { LM, EYE_LOOP_A, EYE_LOOP_B, LIPS_LOOP, FACE_OVAL, CANONICAL } from './landmarks.js';

/**
 * Head pose in "head-local" units.
 *
 * World space = output image in pixels (x right, y up, z toward the viewer).
 * Head-local space: origin between the outer eye corners, x toward image-right,
 * y up the face, z out of the face. One unit = distance between the outer eye
 * corners (~9 cm on an adult), so every part scales with the face.
 */

const SMOOTHING = {
  low: { pos: [2.2, 0.02], rot: [2.5, 0.8], anchor: [3.0, 0.8] },
  balanced: { pos: [1.2, 0.008], rot: [1.5, 0.5], anchor: [2.0, 0.5] },
  high: { pos: [0.6, 0.004], rot: [0.8, 0.3], anchor: [1.2, 0.3] },
};

const ANCHOR_SOURCES = {
  forehead: [LM.forehead],
  bridge: [LM.bridge],
  noseTip: [LM.noseTip],
  upperLip: [LM.upperLip, LM.noseBase],
  mouth: [LM.lipTopInner, LM.lipBottomInner],
  chin: [LM.chin],
  eyeA: EYE_LOOP_A,
  eyeB: EYE_LOOP_B,
  templeA: [LM.templeA],
  templeB: [LM.templeB],
  cheekA: [LM.cheekA],
  cheekB: [LM.cheekB],
  earLowA: [LM.earLowA],
  earLowB: [LM.earLowB],
};
const ANCHOR_NAMES = Object.keys(ANCHOR_SOURCES);

const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpC = new THREE.Vector3();
const tmpM = new THREE.Matrix4();

function makeLoopState(n) {
  return {
    local: Array.from({ length: n }, () => new THREE.Vector3()),
    uv: Array.from({ length: n }, () => new THREE.Vector2()),
    center: new THREE.Vector3(),
    centerUv: new THREE.Vector2(),
  };
}

export class HeadPose {
  constructor() {
    this.found = false;
    this.presence = 0;
    this.origin = new THREE.Vector3();
    this.quaternion = new THREE.Quaternion();
    this.inverse = new THREE.Quaternion();
    this.unit = 100;
    this.roll = 0;
    this.chinWorld = new THREE.Vector3();
    this.anchors = {};
    for (const name of ANCHOR_NAMES) this.anchors[name] = new THREE.Vector3().fromArray(CANONICAL[name]);
    this.loops = {
      eyeA: makeLoopState(EYE_LOOP_A.length),
      eyeB: makeLoopState(EYE_LOOP_B.length),
      lips: makeLoopState(LIPS_LOOP.length),
    };
    this.oval = {
      world: Array.from({ length: FACE_OVAL.length }, () => new THREE.Vector3()),
      local: Array.from({ length: FACE_OVAL.length }, () => new THREE.Vector3()),
      center: new THREE.Vector3(),
      centerLocal: new THREE.Vector3(),
    };
    this.blend = { jawOpen: 0, smile: 0, browUp: 0, blinkA: 0, blinkB: 0, pucker: 0 };

    this.posFilter = new OneEuroVec(4, 1.2, 0.008, 1.0);
    this.rotFilter = new OneEuroVec(6, 1.5, 0.5, 1.0);
    this.anchorFilter = new OneEuroVec(ANCHOR_NAMES.length * 3, 2.0, 0.5, 1.0);
    this.blendFilter = new OneEuroVec(6, 3.0, 1.0, 1.0);
    this.lostAt = 0;
    this.setSmoothing('balanced');
  }

  setSmoothing(level) {
    const s = SMOOTHING[level] || SMOOTHING.balanced;
    this.posFilter.set(...s.pos);
    this.rotFilter.set(...s.rot);
    this.anchorFilter.set(...s.anchor);
  }

  /** Converts a world point to head-local units. */
  toLocal(world, out) {
    return out.copy(world).sub(this.origin).applyQuaternion(this.inverse).divideScalar(this.unit);
  }

  /**
   * @param {Array<{x:number,y:number,z:number}>|null} lms normalized landmarks
   * @param {(lm, out: THREE.Vector3) => THREE.Vector3} toWorld
   * @param {Array<{categoryName:string,score:number}>|null} blendshapes
   * @param {number} t seconds
   * @param {number} dt seconds since last update
   */
  update(lms, toWorld, blendshapes, t, dt) {
    if (!lms || lms.length < 468) {
      if (this.found) this.lostAt = t;
      this.found = false;
      this.presence = Math.max(0, this.presence - dt * 4);
      if (t - this.lostAt > 0.6) {
        this.posFilter.reset();
        this.rotFilter.reset();
        this.anchorFilter.reset();
      }
      return;
    }
    this.found = true;
    this.presence = Math.min(1, this.presence + dt * 5);

    const P = (i, out) => toWorld(lms[i], out);

    // --- Orientation from eye corners (x) and forehead→chin (y) ---------------
    const a = P(LM.eyeOuterA, tmpA);
    const b = P(LM.eyeOuterB, tmpB);
    const unit = a.distanceTo(b);
    const origin = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
    const xAxis = new THREE.Vector3().subVectors(b, a).normalize();
    const top = P(LM.forehead, tmpA).clone();
    const bottom = P(LM.chin, tmpB);
    const up = top.sub(bottom);
    const zAxis = new THREE.Vector3().crossVectors(xAxis, up).normalize();
    const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();

    const pos = this.posFilter.filter([origin.x, origin.y, origin.z, unit], t);
    const rot = this.rotFilter.filter([xAxis.x, xAxis.y, xAxis.z, yAxis.x, yAxis.y, yAxis.z], t);

    this.origin.set(pos[0], pos[1], pos[2]);
    this.unit = Math.max(4, pos[3]);
    const sx = new THREE.Vector3(rot[0], rot[1], rot[2]).normalize();
    let sy = new THREE.Vector3(rot[3], rot[4], rot[5]);
    sy.sub(tmpC.copy(sx).multiplyScalar(sx.dot(sy))).normalize();
    const sz = new THREE.Vector3().crossVectors(sx, sy).normalize();
    tmpM.makeBasis(sx, sy, sz);
    this.quaternion.setFromRotationMatrix(tmpM);
    this.inverse.copy(this.quaternion).invert();
    this.roll = Math.atan2(sx.y, sx.x);

    // --- Anchors (local) --------------------------------------------------------
    const raw = new Array(ANCHOR_NAMES.length * 3);
    ANCHOR_NAMES.forEach((name, k) => {
      const idx = ANCHOR_SOURCES[name];
      tmpC.set(0, 0, 0);
      for (const i of idx) tmpC.add(P(i, tmpA));
      tmpC.divideScalar(idx.length);
      this.toLocal(tmpC, tmpB);
      raw[k * 3] = tmpB.x;
      raw[k * 3 + 1] = tmpB.y;
      raw[k * 3 + 2] = tmpB.z;
    });
    const sm = this.anchorFilter.filter(raw, t);
    ANCHOR_NAMES.forEach((name, k) => this.anchors[name].set(sm[k * 3], sm[k * 3 + 1], sm[k * 3 + 2]));
    P(LM.chin, this.chinWorld);

    // --- Feature loops (for character lenses) ----------------------------------
    this._loop(lms, toWorld, EYE_LOOP_A, this.loops.eyeA);
    this._loop(lms, toWorld, EYE_LOOP_B, this.loops.eyeB);
    this._loop(lms, toWorld, LIPS_LOOP, this.loops.lips);

    // --- Face oval (for face paint) --------------------------------------------
    const oc = this.oval.center.set(0, 0, 0);
    FACE_OVAL.forEach((i, k) => {
      P(i, this.oval.world[k]);
      oc.add(this.oval.world[k]);
      this.toLocal(this.oval.world[k], this.oval.local[k]);
    });
    oc.divideScalar(FACE_OVAL.length);
    this.toLocal(oc, this.oval.centerLocal);

    // --- Expressions -------------------------------------------------------------
    if (blendshapes && blendshapes.length) {
      const get = (n) => {
        const c = blendshapes.find((x) => x.categoryName === n);
        return c ? c.score : 0;
      };
      const v = this.blendFilter.filter(
        [
          get('jawOpen'),
          (get('mouthSmileLeft') + get('mouthSmileRight')) / 2,
          (get('browInnerUp') + get('browOuterUpLeft') + get('browOuterUpRight')) / 3,
          get('eyeBlinkRight'), // MediaPipe names are from the subject's view: their right = image-left (A)
          get('eyeBlinkLeft'),
          get('mouthPucker'),
        ],
        t,
      );
      const b = this.blend;
      [b.jawOpen, b.smile, b.browUp, b.blinkA, b.blinkB, b.pucker] = Array.from(v, (x) => Math.min(1, Math.max(0, x)));
    }
  }

  _loop(lms, toWorld, indices, state) {
    state.center.set(0, 0, 0);
    state.centerUv.set(0, 0);
    indices.forEach((i, k) => {
      const lm = lms[i];
      toWorld(lm, tmpA);
      this.toLocal(tmpA, state.local[k]);
      state.uv[k].set(lm.x, 1 - lm.y);
      state.center.add(state.local[k]);
      state.centerUv.add(state.uv[k]);
    });
    state.center.divideScalar(indices.length);
    state.centerUv.divideScalar(indices.length);
  }
}
