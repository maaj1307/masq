// One Euro filter (Casiez et al., CHI 2012): low jitter when still,
// low lag when moving fast. Ideal for face tracking.

class LowPass {
  constructor() {
    this.y = null;
  }
  filter(x, alpha) {
    this.y = this.y === null ? x : alpha * x + (1 - alpha) * this.y;
    return this.y;
  }
}

const alphaFor = (cutoff, dt) => {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
};

export class OneEuro {
  constructor(minCutoff = 1.0, beta = 0.01, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.x = new LowPass();
    this.dx = new LowPass();
    this.prev = null;
    this.lastT = null;
  }
  reset() {
    this.x = new LowPass();
    this.dx = new LowPass();
    this.prev = null;
    this.lastT = null;
  }
  filter(value, tSeconds) {
    const dt = this.lastT === null ? 1 / 30 : Math.max(1e-3, tSeconds - this.lastT);
    this.lastT = tSeconds;
    const d = this.prev === null ? 0 : (value - this.prev) / dt;
    this.prev = value;
    const ed = this.dx.filter(d, alphaFor(this.dCutoff, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(ed);
    return this.x.filter(value, alphaFor(cutoff, dt));
  }
}

/** A fixed-size vector of One Euro filters. */
export class OneEuroVec {
  constructor(size, minCutoff, beta, dCutoff) {
    this.f = Array.from({ length: size }, () => new OneEuro(minCutoff, beta, dCutoff));
    this.out = new Float64Array(size);
  }
  set(minCutoff, beta) {
    for (const f of this.f) {
      f.minCutoff = minCutoff;
      f.beta = beta;
    }
  }
  reset() {
    for (const f of this.f) f.reset();
  }
  filter(values, t) {
    for (let i = 0; i < this.f.length; i++) this.out[i] = this.f[i].filter(values[i], t);
    return this.out;
  }
}
