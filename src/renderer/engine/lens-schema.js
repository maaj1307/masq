import { PART_TYPES } from './parts.js';
import { BODY_TYPES } from './characters.js';
import { SCENES, GRADES, BACKGROUND_CHOICES } from './scenes.js';

/**
 * Lenses are plain JSON data, validated against a strict allow-list before
 * use. Unknown keys, types, or out-of-range values are rejected, so a lens
 * file can never smuggle in code, URLs, or anything the engine doesn't expect.
 */

const COLOR = /^#[0-9a-fA-F]{6}$/;
const ID = /^[a-z0-9][a-z0-9-]{1,31}$/;

class LensError extends Error {}

function fail(path, msg) {
  throw new LensError(`${path}: ${msg}`);
}

function obj(v, path, allowed) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(path, 'must be an object');
  for (const k of Object.keys(v)) if (!allowed.includes(k)) fail(path, `unknown key "${k}"`);
  return v;
}
const str = (v, path, max = 80) => {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) fail(path, `must be a string up to ${max} chars`);
  if (/[<>]/.test(v)) fail(path, 'must not contain < or >');
  return v;
};
const color = (v, path) => (COLOR.test(v) ? v : fail(path, 'must be a #RRGGBB colour'));
const num = (v, path, min, max) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) fail(path, `must be a number in [${min}, ${max}]`);
  return v;
};
const oneOf = (v, path, list) => (list.includes(v) ? v : fail(path, `must be one of ${list.join(', ')}`));

// Allowed parameters per part type.
const PART_PARAMS = {
  'hair.swoop': { color },
  tie: { color, shirt: color, length: (v, p) => num(v, p, 1.4, 3.2) },
  'collar.suit': { color, shirt: color },
  'collar.ermine': { color },
  'glasses.aviator': { frame: color, lens: color },
  monocle: { frame: color },
  eyepatch: { color },
  'band.head': { color },
  bandage: {},
  earring: { color },
  mustache: { color, curl: (v, p) => num(v, p, -1, 1), width: (v, p) => num(v, p, 0.7, 1.4), thickness: (v, p) => num(v, p, 0.6, 2) },
  beard: { color, style: (v, p) => oneOf(v, p, ['short', 'long']) },
  'hat.top': { color, band: color, height: (v, p) => num(v, p, 0.9, 1.6) },
  'hat.tricorn': { color, trim: color },
  'hat.wizard': { color, accent: color },
  crown: { color, gem: color, velvet: color },
  sparkles: { color },
};

function part(v, path) {
  if (!v || typeof v.type !== 'string') fail(path, 'needs a "type"');
  oneOf(v.type, `${path}.type`, PART_TYPES);
  const params = PART_PARAMS[v.type];
  obj(v, path, ['type', ...Object.keys(params)]);
  const out = { type: v.type };
  for (const [k, check] of Object.entries(params)) if (k in v) out[k] = check(v[k], `${path}.${k}`);
  return out;
}

export function validateLens(raw) {
  const v = obj(raw, 'lens', [
    'id', 'name', 'kind', 'category', 'description', 'tags', 'swatch', 'face', 'parts', 'character', 'scene', 'grade', 'background',
  ]);
  const lens = {
    id: ID.test(v.id) ? v.id : fail('lens.id', 'lowercase letters, digits and dashes (2–32)'),
    name: str(v.name, 'lens.name', 32),
    kind: oneOf(v.kind, 'lens.kind', ['costume', 'character']),
    category: oneOf(v.category, 'lens.category', ['characters', 'costumes']),
    description: str(v.description, 'lens.description', 120),
    tags: [],
    swatch: [],
    parts: [],
    face: null,
    character: null,
    scene: null,
    background: 'camera',
    grade: { mode: 'none', grain: 0, vignette: 0.15, flicker: false },
  };

  if (v.tags !== undefined) {
    if (!Array.isArray(v.tags) || v.tags.length > 8) fail('lens.tags', 'must be an array of up to 8 strings');
    lens.tags = v.tags.map((t, i) => str(t, `lens.tags[${i}]`, 24));
  }
  if (!Array.isArray(v.swatch) || v.swatch.length < 2 || v.swatch.length > 3) fail('lens.swatch', 'must be 2–3 colours');
  lens.swatch = v.swatch.map((c, i) => color(c, `lens.swatch[${i}]`));

  if (v.parts !== undefined) {
    if (!Array.isArray(v.parts) || v.parts.length > 12) fail('lens.parts', 'must be an array of up to 12 parts');
    lens.parts = v.parts.map((p, i) => part(p, `lens.parts[${i}]`));
  }

  if (v.face !== undefined) {
    const f = obj(v.face, 'lens.face', ['tint', 'tintStrength', 'blush', 'blushStrength', 'stubble', 'stubbleStrength', 'eyeRings']);
    lens.face = {
      tint: f.tint ? color(f.tint, 'lens.face.tint') : '#ffffff',
      tintStrength: f.tintStrength !== undefined ? num(f.tintStrength, 'lens.face.tintStrength', 0, 1) : 0,
      blush: f.blush ? color(f.blush, 'lens.face.blush') : '#ff7a8a',
      blushStrength: f.blushStrength !== undefined ? num(f.blushStrength, 'lens.face.blushStrength', 0, 1) : 0,
      stubble: f.stubble ? color(f.stubble, 'lens.face.stubble') : '#2a2420',
      stubbleStrength: f.stubbleStrength !== undefined ? num(f.stubbleStrength, 'lens.face.stubbleStrength', 0, 1) : 0,
      eyeRings: f.eyeRings !== undefined ? num(f.eyeRings, 'lens.face.eyeRings', 0, 1) : 0,
    };
  }

  if (lens.kind === 'character') {
    const c = obj(v.character, 'lens.character', ['body', 'color']);
    lens.character = { body: oneOf(c.body, 'lens.character.body', BODY_TYPES) };
    if (c.color) lens.character.color = color(c.color, 'lens.character.color');
    lens.scene = oneOf(v.scene, 'lens.scene', Object.keys(SCENES));
  } else if (v.character !== undefined) {
    fail('lens.character', 'only allowed for character lenses');
  }

  if (v.background !== undefined) {
    lens.background = oneOf(v.background, 'lens.background', BACKGROUND_CHOICES.map((b) => b.id));
  }

  if (v.grade !== undefined) {
    const g = obj(v.grade, 'lens.grade', ['mode', 'grain', 'vignette', 'flicker']);
    lens.grade = {
      mode: g.mode ? oneOf(g.mode, 'lens.grade.mode', GRADES) : 'none',
      grain: g.grain !== undefined ? num(g.grain, 'lens.grade.grain', 0, 1) : 0,
      vignette: g.vignette !== undefined ? num(g.vignette, 'lens.grade.vignette', 0, 1) : 0.15,
      flicker: g.flicker === true,
    };
  }
  return Object.freeze(lens);
}

/** Loads and validates all built-in lenses. Invalid ones are skipped (and logged). */
export async function loadLenses() {
  const index = await (await fetch('./lenses/index.json')).json();
  if (!Array.isArray(index) || index.length > 200) throw new Error('Invalid lens index');
  const lenses = [];
  for (const id of index) {
    if (typeof id !== 'string' || !ID.test(id)) continue;
    try {
      const raw = await (await fetch(`./lenses/${id}.json`)).json();
      const lens = validateLens(raw);
      if (lens.id !== id) throw new LensError('id does not match file name');
      lenses.push(lens);
    } catch (err) {
      console.error(`Lens "${id}" rejected:`, err.message);
    }
  }
  return lenses;
}
