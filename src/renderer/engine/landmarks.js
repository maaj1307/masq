// MediaPipe Face Mesh landmark indices used by Masq.
// "A" = the eye/side on the LEFT of the (unmirrored) camera image,
// "B" = the one on the RIGHT. Keeping it image-relative avoids left/right confusion.

export const LM = Object.freeze({
  eyeOuterA: 33,
  eyeOuterB: 263,
  forehead: 10,
  chin: 152,
  noseTip: 1,
  noseBase: 2,
  bridge: 168,
  upperLip: 0,
  lowerLip: 17,
  lipTopInner: 13,
  lipBottomInner: 14,
  mouthCornerA: 61,
  mouthCornerB: 291,
  templeA: 127,
  templeB: 356,
  cheekA: 205,
  cheekB: 425,
  earLowA: 132,
  earLowB: 361,
});

// Closed contour loops (ordered) for the eye openings and outer lips.
export const EYE_LOOP_A = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
export const EYE_LOOP_B = [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466];
export const LIPS_LOOP = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185];

// Face outline, ordered clockwise starting at the top of the forehead.
export const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
  152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];

// Canonical anchor positions in head-local units (see pose.js) for a neutral
// average face. Parts are authored against these, and the live anchor offset
// (actual - canonical) adapts each part to the real face.
export const CANONICAL = Object.freeze({
  origin: [0, 0, 0],
  forehead: [0, 0.86, 0.12],
  bridge: [0, 0.02, 0.24],
  noseTip: [0, -0.52, 0.5],
  upperLip: [0, -0.8, 0.34],
  mouth: [0, -0.92, 0.3],
  chin: [0, -1.36, 0.1],
  eyeA: [-0.33, 0.0, 0.1],
  eyeB: [0.33, 0.0, 0.1],
  templeA: [-0.82, 0.1, -0.42],
  templeB: [0.82, 0.1, -0.42],
  cheekA: [-0.5, -0.55, 0.18],
  cheekB: [0.5, -0.55, 0.18],
  earLowA: [-0.8, -0.55, -0.6],
  earLowB: [0.8, -0.55, -0.6],
});
