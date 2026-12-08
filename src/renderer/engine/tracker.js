import { FilesetResolver, FaceLandmarker, ImageSegmenter } from '../vendor/mediapipe/vision_bundle.mjs';

// Everything is loaded from the app bundle — never from a CDN.
const WASM_BASE = new URL('../vendor/mediapipe/wasm', import.meta.url).href;
const FACE_MODEL = new URL('/models/face_landmarker.task', import.meta.url).href;
const SEG_MODEL = new URL('/models/selfie_segmenter.tflite', import.meta.url).href;

async function withGpuFallback(create) {
  try {
    return await create('GPU');
  } catch (err) {
    console.warn('GPU delegate unavailable, falling back to CPU', err);
    return create('CPU');
  }
}

export class Tracker {
  constructor() {
    this.face = null;
    this.segmenter = null;
    this.fileset = null;
    this.lastTs = -1;
    this.segLoading = null;
  }

  async init() {
    this.fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
    this.face = await withGpuFallback((delegate) =>
      FaceLandmarker.createFromOptions(this.fileset, {
        baseOptions: { modelAssetPath: FACE_MODEL, delegate },
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: false,
        minFaceDetectionConfidence: 0.5,
        minFacePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      }),
    );
  }

  /** The segmenter is only needed for background effects, so load it on demand. */
  ensureSegmenter() {
    if (this.segmenter) return Promise.resolve(this.segmenter);
    if (!this.segLoading) {
      this.segLoading = withGpuFallback((delegate) =>
        ImageSegmenter.createFromOptions(this.fileset, {
          baseOptions: { modelAssetPath: SEG_MODEL, delegate },
          runningMode: 'VIDEO',
          outputCategoryMask: false,
          outputConfidenceMasks: true,
        }),
      ).then((s) => (this.segmenter = s));
    }
    return this.segLoading;
  }

  _ts(nowMs) {
    // MediaPipe requires strictly increasing timestamps.
    const ts = Math.max(this.lastTs + 1, Math.round(nowMs));
    this.lastTs = ts;
    return ts;
  }

  detect(source, nowMs) {
    if (!this.face) return null;
    const res = this.face.detectForVideo(source, this._ts(nowMs));
    if (!res || !res.faceLandmarks || !res.faceLandmarks.length) return { landmarks: null, blendshapes: null };
    return {
      landmarks: res.faceLandmarks[0],
      blendshapes: res.faceBlendshapes && res.faceBlendshapes[0] ? res.faceBlendshapes[0].categories : null,
    };
  }

  /**
   * Returns the person mask as {data: Float32Array, width, height} (1 = person), or null.
   */
  segment(source, nowMs) {
    if (!this.segmenter) return null;
    let out = null;
    this.segmenter.segmentForVideo(source, this._ts(nowMs), (result) => {
      const masks = result.confidenceMasks;
      if (masks && masks.length) {
        const m = masks[masks.length - 1];
        out = { data: m.getAsFloat32Array().slice(), width: m.width, height: m.height };
      }
    });
    return out;
  }

  close() {
    this.face?.close();
    this.segmenter?.close();
  }
}
