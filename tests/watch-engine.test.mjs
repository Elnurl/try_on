// Real Three.js math + GLTFLoader; only GPU/DOM/camera/inference boundaries are
// replaced. Install vendored Three first via app.vendor_assets.ensure_three().
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { makeGlb, makeHand, makeBraceletGlb } from "./fixtures/watch-glb.mjs";
import { DEFAULT_PROFILE, prepareGlb } from "../app/static/watch-vto/model-profile.js";

const threeUrl = new URL("../app/static/vendor/three/build/three.module.js", import.meta.url).href;
const data = (source) => "data:text/javascript," + encodeURIComponent(source);
const threeStub = data(`
  export * from ${JSON.stringify(threeUrl)};
  import { Texture } from ${JSON.stringify(threeUrl)};
  export class WebGLRenderer {
    constructor() { globalThis.__watch.renderer = this; }
    setPixelRatio(value) { this.pixelRatio = value; } setSize() {} clearDepth() {}
    render(scene) {
      globalThis.__watch.beforeRender?.(scene);
      this.renderCalls = (this.renderCalls || 0) + 1;
      if (scene.children[0]?.geometry?.type === "PlaneGeometry") this.backgroundScene = scene;
      this.scene = scene;
    }
    dispose() { this.disposed = true; }
  }
  export class PMREMGenerator {
    fromScene() { return { texture: new Texture(), dispose() {} }; }
    dispose() {}
  }
`);
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "three") return { url: threeStub, shortCircuit: true };
    if (specifier === "three/addons/controls/OrbitControls.js") {
      return { shortCircuit: true, url: data(`
        import { Vector3 } from ${JSON.stringify(threeUrl)};
        import { EventDispatcher } from ${JSON.stringify(threeUrl)};
        export class OrbitControls extends EventDispatcher {
          constructor(camera) { super(); this.target = new Vector3(); this.camera = camera; globalThis.__watch.controls = this; }
          update() { this.camera.lookAt(this.target); }
          dispose() {}
        }
      `) };
    }
    if (specifier.startsWith("three/addons/")) {
      return { shortCircuit: true, url: new URL("../app/static/vendor/three/examples/jsm/" + specifier.slice("three/addons/".length), import.meta.url).href };
    }
    if (specifier.includes("hand-tracker.js?")) {
      return { shortCircuit: true, url: data("export const createHandTracker = () => globalThis.__watch.createHands();") };
    }
    if (specifier.includes("arm-tracker.js?")) {
      return { shortCircuit: true, url: data("export const createArmTracker = () => globalThis.__watch.createArm();") };
    }
    return next(specifier, context);
  },
});
const { createWatchTryOn, isMobileTryOnDevice } = await import("../app/static/watch-vto/watch-engine.js");
const { createWatchTryOn: createMobileV32 } = await import("../app/static/watch-vto/mobile-v32/watch-engine.js");
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≠ ${b}`);
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};
async function setup({ mobile = false, deviceRatio = 1, createEngine = createWatchTryOn } = {}) {
  const state = {
    detections: [makeHand()], calls: 0, closed: 0, stopped: 0,
    videos: [], tracks: [], statuses: [], fail: false,
  };
  state.createHands = async () => ({
    detectVideo() {
      state.calls++;
      if (state.fail) throw new Error("test inference failure");
      return state.detections;
    },
    close() { state.closed++; },
  });
  state.createArm = async () => ({
    detectForearm() { return null; }, close() {},
  });
  globalThis.__watch = state;
  globalThis.devicePixelRatio = deviceRatio;
  globalThis.requestAnimationFrame = (callback) => { state.next = callback; return 1; };
  globalThis.cancelAnimationFrame = () => { state.next = null; };
  globalThis.document = Object.assign(new EventTarget(), {
    hidden: false,
    createElement(type) {
      if (type === "canvas") return {
        width: 1, height: 1,
        getContext: () => ({ drawImage(frame) { state.presentedFrame = frame; } }),
      };
      const video = {
        readyState: 4, currentTime: 0, videoWidth: 1280, videoHeight: 720,
        srcObject: null,
        play: async () => {},
      };
      state.videos.push(video);
      return video;
    },
  });
  state.makeStream = (facingMode = "environment") => {
    const track = Object.assign(new EventTarget(), {
      stop() { state.stopped++; },
      getSettings() { return { facingMode }; },
    });
    state.tracks.push(track);
    return { getTracks: () => [track], getVideoTracks: () => [track] };
  };
  state.getMedia = async (options) => state.makeStream(options.video.facingMode.ideal);
  Object.defineProperty(globalThis, "navigator", {
    configurable: true, value: { userAgent: mobile ? "Android test" : "Node test",
      mediaDevices: { getUserMedia: (options) => state.getMedia(options) } },
  });
  const canvas = Object.assign(new EventTarget(), { clientWidth: 640, clientHeight: 480 });
  state.canvas = canvas;
  canvas.addEventListener("watch-status", (event) => state.statuses.push(event.detail));
  state.engine = await createEngine(canvas);
  state.tick = (time, freshVideo = true) => {
    if (freshVideo) state.videos.forEach((v) => { v.currentTime += 1 / 30; });
    const next = state.next;
    assert.ok(next, "render loop is scheduled");
    next(time);
  };
  state.watch = () => state.renderer.scene.children.find((n) => n.type === "Group");
  return state;
}

test("phone selection never uses desktop window size, pixel ratio or Windows touch support", () => {
  for (const device of [
    { userAgent: "Mozilla/5.0 (Linux; Android 15) Chrome/142" },
    { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" },
    { userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)" },
    { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)", platform: "MacIntel", maxTouchPoints: 5 },
    { userAgentData: { mobile: true } },
  ]) assert.equal(isMobileTryOnDevice(device), true, JSON.stringify(device));
  for (const device of [
    undefined, {}, { userAgent: "Node test" },
    { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", maxTouchPoints: 10 },
    { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)", platform: "MacIntel", maxTouchPoints: 0 },
    { userAgent: "Mozilla/5.0 (X11; Linux x86_64)", userAgentData: { mobile: false } },
  ]) assert.equal(isMobileTryOnDevice(device), false, JSON.stringify(device));
});

test("v32.3 applies 3D wrist-volume occlusion across all mobile rotations and clears it in preview", async () => {
  for (const [facingMode, turn] of [
    ["environment", 0], ["environment", Math.PI / 2],
    ["environment", Math.PI], ["user", Math.PI],
  ]) {
    const s = await setup({ mobile: true, createEngine: createMobileV32 });
    try {
      await s.engine.setModel(makeBraceletGlb());
      s.tick(1000, false);
      const mesh = s.watch().children.find((n) => n.type === "Group").children[0].children[0];
      const shader = { uniforms: {}, vertexShader: "#include <common>\n#include <project_vertex>",
        fragmentShader: "#include <common>\n#include <alphatest_fragment>" };
      mesh.material.onBeforeCompile(shader);
      await s.engine.startCamera({ facingMode });
      s.detections = [makeHand(turn)];
      s.tick(2000);
      assert.equal(shader.uniforms.watchWristEnabled.value, 1, `${facingMode}, turn ${turn}`);
      assert.equal(shader.uniforms.watchBandEnabled.value, 0);
      if (facingMode === "environment") assert.equal(shader.uniforms.watchSkinEnabled.value, 0);
      assert.match(shader.fragmentShader, /acrossCam < silhouette\) discard/);
      s.engine.stopCamera();
      assert.equal(shader.uniforms.watchWristEnabled.value, 0);
    } finally { s.engine.dispose(); }
  }
});

test("v32.3 prevents edge-on size collapse and diagonal forearm-axis drift on mobile", async () => {
  for (const facingMode of ["environment", "user"]) {
    const s = await setup({ mobile: true, createEngine: createMobileV32 });
    try {
      await s.engine.setModel(makeBraceletGlb());
      await s.engine.startCamera({ facingMode });
      for (let i = 0; i < 10; i++) s.tick(2000 + i * 100);
      const startScale = s.watch().scale.y;
      const startUp = s.watch().up.clone().set(0, 1, 0).applyQuaternion(s.watch().quaternion);
      const turned = makeHand(70 * Math.PI / 180);
      for (const i of [5, 17]) {
        turned.landmarks[i].y = .6 + (turned.landmarks[i].y - .6) * .52;
      }
      // Simulate radial knuckle arch tilting 0->9 sideways during a wrist turn.
      turned.landmarks[9].x += 0.08;
      s.detections = [turned];
      for (let i = 0; i < 20; i++) s.tick(3000 + i * 100);
      assert.equal(s.watch().visible, true);
      const ratio = s.watch().scale.y / startScale;
      assert.ok(ratio > 0.8 && ratio < 1.2, `${facingMode}: ${ratio}`);
      const endUp = s.watch().up.clone().set(0, 1, 0).applyQuaternion(s.watch().quaternion);
      assert.ok(startUp.dot(endUp) > 0.94, `${facingMode} axis dot: ${startUp.dot(endUp)}`);
    } finally { s.engine.dispose(); }
  }
});

test("legacy and prepared GLBs load through the real loader with normalized transforms", async () => {
  const s = await setup();
  try {
    const result = await s.engine.setModel(makeGlb());
    assert.equal(result.prepared, false);
    assert.equal(s.engine.getStatus().mode, "preview");
    s.tick(1000);
    let mount = s.watch().children.find((n) => n.type === "Group");
    near(mount.scale.x, 0.5);
    const profile = { ...DEFAULT_PROFILE, rotation: [90, 0, 0], pivot: [0, 0, 0.1] };
    const loaded = await s.engine.setModel(prepareGlb(makeGlb(), profile));
    assert.equal(loaded.prepared, true);
    s.tick(1100);
    mount = s.watch().children.find((n) => n.type === "Group");
    near(mount.rotation.x, Math.PI / 2);
    near(mount.position.z, -0.1);
    assert.deepEqual(s.engine.getProfile(), profile);
  } finally { s.engine.dispose(); }
});
test("a failed replacement keeps the old model and camera usable", async () => {
  const s = await setup();
  try {
    await s.engine.setModel(makeGlb());
    await s.engine.startCamera();
    await assert.rejects(() => s.engine.setModel(new ArrayBuffer(4)));
    assert.equal(s.engine.getStatus().mode, "live");
    assert.equal(s.stopped, 0);
    s.tick(2000);
    assert.equal(s.watch().visible, true);
  } finally { s.engine.dispose(); }
});
test("fist-related palm-depth errors do not resize or flip the live bracelet", async () => {
  const s = await setup();
  try {
    await s.engine.setModel(makeBraceletGlb());
    await s.engine.startCamera();
    for (let frame = 0; frame < 12; frame++) s.tick(2000 + frame * 1000 / 12);
    const watch = s.watch(), initialPosition = watch.position.clone();
    const initialScale = watch.scale.clone(), initialRotation = watch.quaternion.clone();
    let timestamp = 3000;
    for (const degrees of [20, 40, 60, 75, 88, 90, 100, 120, 88, 60, 0]) {
      const hand = makeHand(), angle = degrees * Math.PI / 180;
      hand.worldLandmarks = hand.worldLandmarks.map((p) => ({
        x: p.x, y: p.y * Math.cos(angle), z: p.y * Math.sin(angle),
      }));
      s.detections = [hand];
      s.tick(timestamp += 1000 / 12);
      assert.equal(watch.visible, true);
      assert.equal(s.engine.getStatus().status, "hand");
      assert.ok(watch.quaternion.angleTo(initialRotation) < 0.01);
      assert.ok(Math.abs(watch.scale.x / initialScale.x - 1) < 0.02);
      assert.ok(watch.position.distanceTo(initialPosition) < initialScale.x * 0.02);
    }
  } finally { s.engine.dispose(); }
});
test("each video frame is inferred once and brief loss holds for at most 180ms", async () => {
  const s = await setup();
  try {
    await s.engine.setModel(makeGlb());
    await s.engine.startCamera();
    s.tick(2000);
    assert.equal(s.calls, 1);
    assert.equal(s.watch().visible, true);
    s.tick(2010, false);
    assert.equal(s.calls, 1, "duplicate animation frame does not rerun inference");
    s.detections = [];
    s.tick(2100);
    assert.equal(s.watch().visible, true);
    assert.equal(s.engine.getStatus().status, "holding");
    s.tick(2200);
    assert.equal(s.watch().visible, false);
    assert.equal(s.engine.getStatus().status, "no-hand");
    s.detections = [makeHand(Math.PI)];
    s.tick(2300);
    assert.equal(s.watch().visible, false, "a single flipped observation is not trusted");
    s.tick(2340); s.tick(2380);
    assert.equal(s.watch().visible, true);
    assert.ok(s.watch().quaternion.y ** 2 > 0.9, "reacquired palm-up is not frozen facing camera");
  } finally { s.engine.dispose(); }
});
test("cancel while camera permission is pending releases the eventual stream", async () => {
  const s = await setup();
  try {
    await s.engine.setModel(makeGlb());
    const gate = deferred();
    s.getMedia = () => gate.promise;
    const start = s.engine.startCamera();
    await new Promise((resolve) => setImmediate(resolve));
    s.engine.stopCamera();
    gate.resolve(s.makeStream());
    assert.equal(await start, false);
    assert.equal(s.stopped, 1);
    assert.equal(s.engine.getStatus().mode, "preview");
  } finally { s.engine.dispose(); }
});
test("a rejected video.play stops its camera stream", async () => {
  const s = await setup();
  try {
    await s.engine.setModel(makeGlb());
    document.createElement = () => ({ srcObject: null, play: async () => { throw new Error("play rejected"); } });
    await assert.rejects(() => s.engine.startCamera(), /play rejected/);
    assert.equal(s.stopped, 1);
    assert.equal(s.engine.getStatus().mode, "preview");
  } finally { s.engine.dispose(); }
});
test("three consecutive inference errors stop the stream and surface the error", async () => {
  const s = await setup();
  try {
    await s.engine.setModel(makeGlb());
    await s.engine.startCamera();
    s.fail = true;
    s.tick(2000); s.tick(2040); s.tick(2080);
    assert.equal(s.stopped, 1);
    assert.equal(s.engine.getStatus().mode, "preview");
    assert.equal(s.engine.getStatus().status, "error");
  } finally { s.engine.dispose(); }
});
test("tab hiding stops capture; disposal closes tracker and renderer exactly once", async () => {
  const s = await setup();
  await s.engine.setModel(makeGlb());
  await s.engine.startCamera();
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(s.stopped, 1);
  assert.equal(s.engine.getStatus().mode, "preview");
  s.engine.dispose();
  s.engine.dispose();
  assert.equal(s.closed, 1);
  assert.equal(s.renderer.disposed, true);
  assert.equal(s.next, null);
});
test("a tracker finishing initialization after disposal is immediately closed", async () => {
  const s = await setup();
  await s.engine.setModel(makeGlb());
  const gate = deferred();
  s.createHands = () => gate.promise;
  const start = s.engine.startCamera();
  s.engine.dispose();
  gate.resolve({ close() { s.closed++; } });
  await assert.rejects(() => start, /bağlanıb/);
  assert.equal(s.closed, 1);
  assert.equal(s.tracks.length, 0);
});
test("a frozen video stream expires the hold without rerunning inference", async () => {
  const s = await setup();
  try {
    await s.engine.setModel(makeGlb());
    await s.engine.startCamera();
    s.tick(2000);
    s.tick(2800, false);
    assert.equal(s.calls, 1);
    assert.equal(s.watch().visible, false);
    assert.equal(s.engine.getStatus().status, "no-hand");
  } finally { s.engine.dispose(); }
});
test("optional forearm failure falls back to hand tracking without stopping capture", async () => {
  const s = await setup();
  try {
    await s.engine.setModel(makeGlb());
    s.createArm = async () => ({
      detectForearm() { throw new Error("pose failure"); }, close() {},
    });
    s.engine.setOptions({ useForearm: true });
    await s.engine.startCamera();
    s.tick(2000);
    s.tick(2150);
    assert.equal(s.engine.getStatus().status, "hand");
    assert.equal(s.stopped, 0);
    assert.equal(s.watch().visible, true);
  } finally { s.engine.dispose(); }
});
test("automatic selection does not jump to the other wrist during a short loss", async () => {
  const s = await setup();
  try {
    await s.engine.setModel(makeGlb());
    await s.engine.startCamera();
    s.tick(2000);
    s.detections = [makeHand(0, true)];
    s.tick(2250);
    assert.equal(s.watch().visible, false);
    s.tick(2800);
    s.tick(2850);
    assert.equal(s.watch().visible, true, "a sustained other hand takes over without restarting the camera");
    s.detections = [makeHand()];
    s.tick(2900);
    s.tick(3100);
    assert.equal(s.watch().visible, false, "the new wrist is now held through a short loss");
    s.detections = [makeHand(0, true)];
    s.engine.setOptions({ hand: "Right" });
    s.tick(3150);
    assert.equal(s.watch().visible, false, "an explicit hand filter rejects the other wrist");
    s.detections = [makeHand()];
    s.tick(3200);
    assert.equal(s.watch().visible, true, "an explicit hand selection releases the identity lock");
  } finally { s.engine.dispose(); }
});
test("front camera mirrors model geometry and video together; preview resets reflection", async () => {
  const s = await setup();
  try {
    await s.engine.setModel(makeGlb());
    await s.engine.startCamera({ facingMode: "user" });
    s.tick(2000);
    assert.ok(s.watch().scale.x < 0);
    assert.ok(s.watch().scale.y > 0);
    s.engine.stopCamera();
    assert.ok(s.watch().scale.x > 0);
    await s.engine.startCamera({ facingMode: "environment" });
    s.tick(3000);
    assert.ok(s.watch().scale.x > 0);
    assert.equal(s.stopped, 1, "old camera stream was released before restart");
  } finally { s.engine.dispose(); }
});
test("dial-axis quarter turn preserves physical model size, pivot and existing tilt", async () => {
  const s = await setup();
  try {
    await s.engine.setModel(makeGlb());
    s.engine.configure({ ...DEFAULT_PROFILE, rotation: [90, 0, 0], pivot: [0.1, 0.05, 0.03] });
    s.tick(1000);
    const mount = s.watch().children.find((n) => n.type === "Group");
    const before = s.engine.getProfile();
    mount.updateMatrix();
    const point = new mount.position.constructor(0.3, 0.4, 0.5).applyMatrix4(mount.matrix).multiplyScalar(before.modelWidthMm);
    const after = s.engine.rotateModel(90);
    mount.updateMatrix();
    const turned = new mount.position.constructor(0.3, 0.4, 0.5).applyMatrix4(mount.matrix).multiplyScalar(after.modelWidthMm);
    near(turned.x, -point.y);
    near(turned.y, point.x);
    near(turned.z, point.z);
    near(after.modelWidthMm, 96);
    const restored = s.engine.rotateModel(-90);
    near(restored.modelWidthMm, before.modelWidthMm);
    restored.pivot.forEach((v, i) => near(v, before.pivot[i]));
    await s.engine.setModel(prepareGlb(makeGlb(), after));
    s.tick(1100);
    near(s.engine.getProfile().modelWidthMm, 96);
  } finally { s.engine.dispose(); }
});
test("direction correction works while tracking without rotating the wrist frame", async () => {
  const s = await setup();
  try {
    await s.engine.setModel(makeGlb());
    await s.engine.startCamera();
    s.tick(2000);
    const rotation = s.watch().quaternion.clone();
    s.engine.rotateModel(90);
    s.tick(2040);
    near(s.watch().quaternion.angleTo(rotation), 0);
    assert.equal(s.engine.getStatus().mode, "live");
    assert.equal(s.stopped, 0);
  } finally { s.engine.dispose(); }
});
test("a solid case is not mistaken for an empty bracelet opening", async () => {
  const s = await setup();
  try {
    await s.engine.setModel(makeGlb());
    assert.equal(s.engine.hasOpening(), false);
  } finally { s.engine.dispose(); }
});
test("asymmetric case does not pull the bracelet hole off the wrist when turning", async () => {
  const s = await setup();
  try {
    await s.engine.setModel(makeBraceletGlb());
    assert.equal(s.engine.hasOpening(), true);
    s.engine.configure({ ...DEFAULT_PROFILE, pivot: [0.05, 0, 0.1] });
    await s.engine.startCamera();
    for (const [i, angle] of [0, Math.PI / 2, Math.PI].entries()) {
      s.detections = [makeHand(angle)];
      s.tick(2000 + i * 100);
      const watch = s.watch();
      watch.updateMatrixWorld(true);
      const mount = watch.children.find((n) => n.type === "Group");
      const geometry = mount.children[0].children[0];
      const worldCenter = new mount.position.constructor(0, 0, 0.12).applyMatrix4(geometry.matrixWorld);
      const anchor = new mount.position.constructor(...s.engine.getWristAnchor());
      assert.ok(worldCenter.distanceTo(anchor) < watch.scale.y * 0.01,
        `hole center error ${worldCenter.distanceTo(anchor)}`);
      assert.equal(s.renderer.scene.children.some((n) => n.geometry?.type === "CylinderGeometry"), false,
        "a synthetic cylinder must never clip the strap");
      near(Math.abs(watch.scale.x), watch.scale.y);
      assert.ok(Math.abs(watch.scale.z / watch.scale.y - 0.65) < 0.01, "depth matches elliptical wrist without making dial oval");
    }
    const material = s.watch().children.find((n) => n.type === "Group").children[0].children[0].material;
    assert.equal(material.side, 0, "ray inspection restores GLB material side");
  } finally { s.engine.dispose(); }
});
test("phone camera rotation recomputes video crop even if canvas dimensions stay unchanged", async () => {
  const s = await setup();
  try {
    await s.engine.setModel(makeGlb());
    await s.engine.startCamera();
    s.tick(2000);
    const texture = s.renderer.backgroundScene.children[0].material.map;
    near(texture.repeat.x, 0.75);
    near(texture.repeat.y, 1);
    s.videos[0].videoWidth = 720;
    s.videos[0].videoHeight = 1280;
    s.tick(2040);
    near(texture.repeat.x, 1);
    near(texture.repeat.y, 0.421875);
    near(texture.offset.y, (1 - 0.421875) / 2);
  } finally { s.engine.dispose(); }
});
test("import aligns the bracelet hole AND dial face, not just the first visible axis", async () => {
  const s = await setup();
  try {
    // Hole points along X and dial along -Y in the source file.
    const raw = makeBraceletGlb({ nodes: [{ mesh: 0, rotation: [0.5, 0.5, -0.5, 0.5] }] });
    const result = await s.engine.setModel(raw);
    assert.equal(result.profile.alignmentVersion, 1);
    assert.equal(s.engine.hasOpening(), true);
    s.tick(1000);
    s.watch().updateMatrixWorld(true);
    const mount = s.watch().children.find((n) => n.type === "Group");
    const mesh = mount.children[0].children[0];
    const forward = new mount.position.constructor(0, 0, 1).transformDirection(mesh.matrixWorld);
    const along = new mount.position.constructor(0, 1, 0).transformDirection(mesh.matrixWorld);
    assert.ok(forward.z > 0.99, "dial faces outward +Z");
    assert.ok(Math.abs(along.y) > 0.99, "strap-hole axis follows forearm Y");
    const defaultProfile = s.engine.getDefaultProfile();
    s.engine.rotateModel(90);
    s.engine.configure(defaultProfile);
    assert.deepEqual(s.engine.getProfile(), result.profile, "reset retains the inferred alignment");
    const prepared = prepareGlb(raw, result.profile);
    await s.engine.setModel(prepared);
    assert.deepEqual(s.engine.getProfile(), result.profile, "aligned exported profile is not rotated again");
  } finally { s.engine.dispose(); }
});

test("processed camera frame, landmarks and real skin mask are presented atomically", async () => {
  const s = await setup();
  let packet = null, closes = 0, discarded = 0;
  s.createHands = async () => ({
    submitFrame() { return true; },
    takeFrame() { const value = packet; packet = null; return value; },
    discardFrames() { discarded++; packet?.frame?.close(); packet = null; },
    close() {},
  });
  try {
    await s.engine.setModel(makeGlb());
    await s.engine.startCamera();
    s.tick(2000);
    assert.equal(s.watch().visible, false, "never put a new pose over an unmatched camera frame");
    const bitmap = { width: 640, height: 360, close() { closes++; } };
    packet = {
      timestamp: 2000, frame: bitmap, hands: [makeHand()],
      skin: { width: 64, height: 36, data: new Uint8Array(64 * 36).fill(255) },
    };
    s.tick(2040, false);
    assert.equal(s.presentedFrame, bitmap);
    assert.equal(closes, 1);
    assert.equal(s.watch().visible, true);
    const material = s.watch().children.find((n) => n.type === "Group").children[0].children[0].material;
    const shader = { uniforms: {}, vertexShader: "#include <common>\n#include <project_vertex>",
      fragmentShader: "#include <common>\n#include <alphatest_fragment>" };
    material.onBeforeCompile(shader);
    assert.match(shader.fragmentShader, /texture2D\(watchSkin, sourceUV\)/);
    assert.match(shader.fragmentShader, /watchViewDepth > watchDepth/);
    assert.equal(shader.uniforms.watchSkinEnabled.value, 1);
    assert.equal(shader.uniforms.watchSkin.value.image.data[0], 255);
    const { RGBAFormat } = await import(threeUrl);
    assert.equal(shader.uniforms.watchSkin.value.format, RGBAFormat, "mask upload must also work on WebGL1 phones");
    assert.equal(shader.uniforms.watchSkin.value.image.data.length, 64 * 36 * 4);
    assert.equal(shader.uniforms.watchSkin.value.image.data[3], 255);
    s.engine.stopCamera();
    assert.equal(shader.uniforms.watchSkinEnabled.value, 0, "preview never clips against an old camera mask");
    assert.ok(discarded > 0);
  } finally { s.engine.dispose(); }
});

test("unchanged matched camera frames do not repeatedly draw the live model", async () => {
  const s = await setup();
  let packet;
  s.createHands = async () => ({
    submitFrame() { return true; },
    takeFrame() { const value = packet; packet = null; return value; },
    discardFrames() { packet = null; }, close() {},
  });
  const deliver = (timestamp) => { packet = {
    timestamp, hands: [makeHand()],
    frame: { width: 640, height: 360, close() {} },
  }; };
  try {
    await s.engine.setModel(makeGlb());
    await s.engine.startCamera();
    deliver(2000); s.tick(2033);
    const calls = s.renderer.renderCalls;
    s.tick(2049, false); s.tick(2066); s.tick(2083);
    assert.equal(s.renderer.renderCalls, calls, "GPU work must wait for changed presentation content");
    deliver(2100); s.tick(2133);
    assert.equal(s.renderer.renderCalls, calls + 2, "one fresh packet draws background and watch once");
    s.tick(2400);
    assert.ok(s.renderer.renderCalls > calls + 2, "stalled inference still redraws live camera fallback");
    s.engine.stopCamera(); s.tick(2433);
    assert.equal(s.watch().visible, true, "full preview remains usable after gated live rendering");
  } finally { s.engine.dispose(); }
});

test("phone live rendering preserves the desktop resolution and correct mask viewport", async () => {
  const s = await setup({ mobile: true, deviceRatio: 3 });
  try {
    await s.engine.setModel(makeGlb());
    assert.equal(s.renderer.pixelRatio, 2);
    await s.engine.startCamera();
    assert.equal(s.renderer.pixelRatio, 2, "phone must not silently lower live model resolution");
    s.canvas.clientWidth = 439; s.canvas.clientHeight = 567;
    s.tick(2000);
    assert.equal(s.watch().visible, true);
    const material = s.watch().children.find((n) => n.type === "Group").children[0].children[0].material;
    const shader = { uniforms: {}, vertexShader: "", fragmentShader: "" };
    material.onBeforeCompile(shader);
    assert.deepEqual(shader.uniforms.watchViewport.value.toArray(), [878, 1134],
      "mask UVs use the integer drawing buffer, not fractional CSS×DPR dimensions");
    s.engine.stopCamera();
    assert.equal(s.renderer.pixelRatio, 2);
    s.tick(2100);
    assert.equal(s.watch().visible, true);
  } finally { s.engine.dispose(); }
});

test("phone preserves full original geometry and materials across camera, reconfiguration and preview", async () => {
  const s = await setup({ mobile: true });
  const segments = 255, positions = new Float32Array((segments + 1) ** 2 * 3);
  const indices = new Uint16Array(segments * segments * 6);
  for (let y = 0; y <= segments; y++) for (let x = 0; x <= segments; x++) {
    const i = (y * (segments + 1) + x) * 3;
    positions.set([x / segments - .5, y / segments - .5,
      .08 * Math.sin(x / segments * Math.PI) * Math.cos(y / segments * Math.PI)], i);
  }
  let k = 0;
  for (let y = 0; y < segments; y++) for (let x = 0; x < segments; x++) {
    const a = y * (segments + 1) + x, b = a + 1, c = a + segments + 1, d = c + 1;
    indices.set([a, b, d, a, d, c], k); k += 6;
  }
  let originalDisposals = 0;
  try {
    const profile = { ...DEFAULT_PROFILE, alignmentVersion: 1, autoFit: false };
    await s.engine.setModel(prepareGlb(makeGlb({}, { positions, indices }), profile));
    s.tick(1000);
    const mesh = s.watch().children.find((n) => n.type === "Group").children[0].children[0];
    const original = mesh.geometry;
    const material = mesh.material;
    original.addEventListener("dispose", () => originalDisposals++);
    await s.engine.startCamera();
    const live = mesh.geometry;
    assert.equal(live, original, "no automatic geometry simplification on a phone");
    assert.equal(mesh.material, material, "PBR and texture references stay original");
    s.engine.configure(profile);
    assert.equal(mesh.geometry, original);
    assert.deepEqual(s.engine.getProfile(), profile);
    assert.equal(originalDisposals, 0);
    s.engine.stopCamera();
    assert.equal(mesh.geometry, original);
    s.engine.dispose();
    assert.equal(originalDisposals, 1);
  } finally { s.engine.dispose(); }
});

test("static full-detail preview is drawn on changes, including wheel zoom and controls damping", async () => {
  const s = await setup({ mobile: true });
  try {
    await s.engine.setModel(makeGlb());
    s.tick(1000);
    const calls = s.renderer.renderCalls;
    s.tick(1016); s.tick(1033); s.tick(1050);
    assert.equal(s.renderer.renderCalls, calls, "idle preview does not compete with GPU inference warmup");
    s.controls.dispatchEvent({ type: "change" });
    s.tick(1066);
    assert.equal(s.renderer.renderCalls, calls + 2, "wheel zoom without a model change still draws");
    s.tick(1083);
    assert.equal(s.renderer.renderCalls, calls + 2);
    s.canvas.clientWidth = 439;
    s.tick(1100);
    assert.equal(s.renderer.renderCalls, calls + 4, "resize invalidates preview");
    s.engine.setOptions({ showAxes: true });
    s.tick(1116);
    assert.equal(s.renderer.renderCalls, calls + 6);
  } finally { s.engine.dispose(); }
});

test("without a real mask the model is not clipped by invented arm geometry", async () => {
  const s = await setup();
  try {
    await s.engine.setModel(makeGlb()); await s.engine.startCamera(); s.tick(2000);
    const material = s.watch().children.find((n) => n.type === "Group").children[0].children[0].material;
    const shader = { uniforms: {}, vertexShader: "", fragmentShader: "" };
    material.onBeforeCompile(shader);
    assert.equal(shader.uniforms.watchSkinEnabled.value, 0);
    assert.equal(shader.uniforms.watchWristEnabled, undefined, "desktop never installs the mobile wrist shader");
    assert.equal(s.renderer.scene.children.some((n) => n.geometry?.type === "CylinderGeometry"), false);
  } finally { s.engine.dispose(); }
});

test("rear wrist width readback runs only on a phone rear camera, never on a desktop or selfie camera", async () => {
  for (const mobile of [false,true]) for (const facingMode of ["user","environment"]) {
    const s=await setup({mobile});
    let reads=0;
    const original=document.createElement;
    document.createElement=(type)=>type==="canvas"?{getContext:()=>({
      setTransform(){},drawImage(){},getImageData(){reads++;return {data:new Uint8Array(96*5*4)};}
    })}:original(type);
    try {
      await s.engine.setModel(makeBraceletGlb());
      await s.engine.startCamera({facingMode});
      s.tick(2000);
      assert.equal(reads,mobile&&facingMode==="environment"?1:0);
    } finally {s.engine.dispose();}
  }
});

test("estimated wrist occlusion follows the displayed opening without changing its pose", async () => {
  for (const facingMode of ["environment", "user"]) {
    const s = await setup({ mobile: true });
    try {
      await s.engine.setModel(makeBraceletGlb());
      const profile = { ...s.engine.getProfile(), pivot: [.08, .04, -.03] };
      s.engine.configure(profile);
      s.tick(1800, false);
      const mesh = s.watch().children.find((n) => n.type === "Group").children[0].children[0];
      const geometry = mesh.geometry, material = mesh.material;
      const shader = { uniforms: {}, vertexShader: "", fragmentShader: "" };
      material.onBeforeCompile(shader);
      const u = shader.uniforms;
      assert.equal(u.watchWristEnabled.value, 0, "full original model remains visible in preview");
      await s.engine.startCamera({ facingMode });
      s.tick(2000);
      assert.equal(s.watch().visible, true, "missing semantic mask must not hide the watch");
      assert.equal(u.watchSkinEnabled.value, 0);
      assert.equal(u.watchBandEnabled.value, 0, "absence of skin is not a reason to cut foreground metal");
      assert.equal(u.watchWristEnabled.value, 1, "rear depth still works without a skin mask");
      const THREE = await import(threeUrl);
      const localCenter = new THREE.Vector3(u.watchWristCenter.value.x, -profile.pivot[1],
        u.watchWristCenter.value.y).applyMatrix4(s.watch().matrixWorld);
      localCenter.toArray().forEach((value, i) => near(value, s.engine.getWristAnchor()[i]));
      const camera = u.watchLocalCamera.value.clone().applyMatrix4(s.watch().matrixWorld);
      camera.toArray().forEach((value, i) => near(value, [0, 0, 600][i]));
      assert.equal(mesh.geometry, geometry);
      assert.equal(mesh.material, material);
      s.engine.configure({ ...profile, autoFit: false });
      s.tick(2050);
      assert.equal(u.watchWristEnabled.value, 0, "manual non-wrist placement preserves existing behavior");
      s.engine.configure(profile);
      s.tick(2100);
      assert.equal(u.watchWristEnabled.value, 1);
      s.engine.stopCamera();
      assert.equal(u.watchWristEnabled.value, 0, "preview never inherits camera-only clipping");
      assert.equal(s.watch().visible, true);
    } finally { s.engine.dispose(); }
  }
});

test("desktop front/rear cameras never cut the foreground band by silhouette or inferred skin surface", async () => {
  for (const facingMode of ["user", "environment"]) {
    const s = await setup({ deviceRatio: 3 });
    try {
      await s.engine.setModel(makeBraceletGlb());
      s.tick(1800, false);
      const mesh = s.watch().children.find((n) => n.type === "Group").children[0].children[0];
      const geometry = mesh.geometry, material = mesh.material;
      const shader = { uniforms: {}, vertexShader: "#include <common>\n#include <project_vertex>",
        fragmentShader: "#include <common>\n#include <alphatest_fragment>" };
      material.onBeforeCompile(shader);
      // Independent snapshots compiled from the original v32 implementation.
      assert.equal(createHash("sha256").update(shader.vertexShader).digest("hex"),
        "2e0b601f50a72c2dd4c3904bd113f69cba40904b5601e90499fabb7bb3c30321");
      assert.equal(createHash("sha256").update(shader.fragmentShader).digest("hex"),
        "dfdd89e82b1e77711363d56c3575e8fe97122979d6b69eb53edafb4a1ec5809e");
      assert.equal(shader.uniforms.watchWristEnabled, undefined);
      assert.equal(shader.uniforms.watchContactProfile, undefined);
      assert.equal(shader.fragmentShader.includes("watchWrist"), false);
      assert.equal(shader.fragmentShader.includes("watchContact"), false);
      assert.ok(material.customProgramCacheKey().endsWith("|watch-real-skin-surface-3"));
      await s.engine.startCamera({ facingMode });
      s.tick(2000);
      assert.equal(s.watch().visible, true);
      assert.equal(shader.uniforms.watchBandEnabled.value, 0);
      assert.equal(shader.uniforms.watchSkinDepthScale.value, 0);
      assert.ok(Number.isFinite(shader.uniforms.watchBandZ.value));
      s.engine.resize(320, 640);
      s.tick(2100);
      assert.equal(shader.uniforms.watchWristEnabled, undefined, "a narrow desktop window remains desktop");
      assert.equal(mesh.geometry, geometry);
      assert.equal(mesh.material, material);
      s.engine.configure({ ...s.engine.getProfile(), autoFit: false });
      s.tick(2200);
      assert.equal(shader.uniforms.watchBandEnabled.value, 0, "manual fit keeps the original v32 behavior");
      s.engine.stopCamera();
      s.tick(2300, false);
      assert.equal(s.watch().visible, true);
    } finally { s.engine.dispose(); }
  }
});

test("realistic page mode never presents landmark-only placement as a worn watch", async () => {
  const s = await setup();
  let packet, debug;
  s.createHands = async () => ({
    submitFrame() { return true; }, takeFrame() { const value = packet; packet = null; return value; },
    discardFrames() { packet = null; }, close() {},
  });
  s.canvas.addEventListener("watch-debug-frame", ({ detail }) => { debug = detail; });
  const deliver = (timestamp, skin) => {
    packet = { timestamp, hands: [makeHand()], skin,
      frame: { width: 640, height: 360, close() {} } };
    s.tick(timestamp + 20);
  };
  const observed = () => {
    const data = new Uint8Array(640 * 360);
    for (let y = 180; y < 360; y++) for (let x = 283; x <= 357; x++) data[y * 640 + x] = 255;
    return { data, width: 640, height: 360 };
  };
  try {
    s.engine.setOptions({ requireContour: true, debugFrames: true });
    await s.engine.setModel(makeBraceletGlb());
    await s.engine.startCamera();
    deliver(2000, null);
    assert.equal(s.watch().visible, false);
    assert.equal(s.engine.getStatus().status, "aligning");
    deliver(2050, observed());
    assert.equal(s.watch().visible, true);
    assert.ok(debug.contour);
    assert.equal(debug.surface.usable, true, "visible placement has a usable real-mask front surface");
    const mask = observed();
    const x = Math.round(debug.contour.center[0]), y = Math.round(debug.contour.center[1]);
    for (let yy = y - 1; yy <= y + 1; yy++) for (let xx = x - 1; xx <= x + 1; xx++)
      mask.data[yy * 640 + xx] = 0;
    deliver(2100, mask);
    assert.equal(s.watch().visible, true);
    assert.equal(mask.data[y * 640 + x], 0, "source mask is immutable");
    assert.equal(debug.skin.data[y * 640 + x], 255, "bounded enclosed wrist holes cannot expose the rear strap");
    assert.ok(debug.skin.repairedPixels >= 9);
    const missingWrist = observed();
    for (let yy = y - 15; yy <= y + 15; yy++) missingWrist.data.fill(0, yy * 640, (yy + 1) * 640);
    deliver(2125, missingWrist);
    assert.ok(debug.contour, "an intact adjacent arm can still recover the wrist anchor");
    assert.equal(debug.surface.usable, false, "the current wrist surface remains genuinely unknown");
    assert.equal(s.watch().visible, false, "a neighboring contour alone must not expose a floating strap");
    assert.equal(s.engine.getStatus().status, "aligning");
    deliver(2150, { data: new Uint8Array(640 * 360).fill(255), width: 640, height: 360 });
    assert.equal(s.watch().visible, false, "do not freeze an old fitted watch over an unsupported new body mask");
    deliver(2200, observed());
    assert.equal(s.watch().visible, true, "actual observed wrist reacquires without restarting the camera");
  } finally { s.engine.dispose(); }
});

test("short hand loss follows observed arm motion instead of pinning the watch in space", async () => {
  const s = await setup();
  let packet;
  s.createHands = async () => ({
    submitFrame() { return true; }, takeFrame() { const value = packet; packet = null; return value; },
    discardFrames() { packet = null; }, close() {},
  });
  const deliver = (timestamp, x, hands) => {
    const data = new Uint8Array(640 * 360);
    for (let y = 100; y < 360; y++) for (let i = x - 37; i <= x + 37; i++) data[y * 640 + i] = 255;
    packet = { timestamp, hands, skin: { data, width: 640, height: 360 },
      frame: { width: 640, height: 360, close() {} } };
  };
  try {
    await s.engine.setModel(makeGlb()); await s.engine.startCamera();
    deliver(2000, 320, [makeHand()]); s.tick(2033);
    const before = s.engine.getWristAnchor()[0];
    deliver(2033, 332, []); s.tick(2066);
    deliver(2266, 338, []); s.tick(2300);
    assert.equal(s.watch().visible, true);
    assert.equal(s.engine.getStatus().status, "holding");
    assert.ok(s.engine.getWristAnchor()[0] > before + 5, "real contour moves the attachment with the arm");
    deliver(2366, 338, []); s.tick(2400);
    assert.equal(s.watch().visible, false, "an uncertain orientation is not held indefinitely");
  } finally { s.engine.dispose(); }
});

test("processed-frame size changes replace GPU texture storage instead of shrinking video into a corner", async () => {
  const s = await setup();
  let packet;
  s.createHands = async () => ({
    submitFrame() { return true; }, takeFrame() { const value = packet; packet = null; return value; },
    discardFrames() { packet = null; }, close() {},
  });
  const deliver = (timestamp, width, height) => {
    packet = { timestamp, hands: [], frame: { width, height, close() {} } };
    s.tick(timestamp + 10);
  };
  const texture = () => s.renderer.backgroundScene.children[0].material.map;
  try {
    await s.engine.setModel(makeGlb()); await s.engine.startCamera(); s.tick(2000);
    const original = texture();
    let originalDisposed = false;
    original.addEventListener("dispose", () => { originalDisposed = true; });
    deliver(2033, 640, 360);
    const processed = texture();
    assert.notEqual(processed, original, "WebGL allocation must match the new canvas size");
    assert.equal(originalDisposed, false, "live preview remains available during inference stalls");
    assert.deepEqual([processed.image.width, processed.image.height], [640, 360]);
    deliver(2066, 640, 360);
    assert.equal(texture(), processed, "stable dimensions reuse the same allocation");
    let processedDisposed = false;
    processed.addEventListener("dispose", () => { processedDisposed = true; });
    deliver(2100, 360, 640);
    assert.notEqual(texture(), processed, "phone rotation also replaces the allocation");
    assert.equal(processedDisposed, true);
    near(texture().repeat.x, 1);
    near(texture().repeat.y, 0.421875);
    s.engine.stopCamera();
    assert.equal(originalDisposed, true);
  } finally { s.engine.dispose(); }
});

test("immutable worker bitmaps upload directly, stay alive until render and retain correct crop/reflection", async () => {
  const previous = globalThis.ImageBitmap;
  globalThis.ImageBitmap = class ImageBitmap {
    constructor(width, height) { this.width = width; this.height = height; this.closes = 0; }
    close() { this.closes++; this.width = this.height = 0; }
  };
  const s = await setup();
  let packet;
  s.createHands = async () => ({
    submitFrame() { return true; }, takeFrame() { const value = packet; packet = null; return value; },
    discardFrames() { packet?.frame?.close(); packet = null; }, close() {},
  });
  try {
    await s.engine.setModel(makeGlb());
    await s.engine.startCamera({ facingMode: "user" });
    const bitmap = new ImageBitmap(360, 640);
    packet = { timestamp: 2000, hands: [makeHand()], frame: bitmap };
    s.beforeRender = (scene) => {
      const map = scene.children[0]?.material?.map;
      if (map?.image === bitmap) assert.equal(bitmap.closes, 0, "bitmap remains alive through actual upload");
    };
    s.tick(2033);
    const texture = s.renderer.backgroundScene.children[0].material.map;
    assert.equal(texture.image, bitmap, "no intermediate canvas copy");
    assert.equal(s.presentedFrame, undefined);
    assert.equal(bitmap.closes, 1);
    near(texture.repeat.x, -1);
    near(texture.repeat.y, -.421875);
    near(texture.offset.y, (1 + .421875) / 2);
    s.canvas.clientWidth = 480; s.canvas.clientHeight = 640;
    s.beforeRender = null;
    s.tick(2050, false);
    near(texture.repeat.y, -.75, "crop uses retained dimensions after ImageBitmap.close()");
    assert.equal(bitmap.closes, 1);
  } finally {
    s.engine.dispose();
    if (previous === undefined) delete globalThis.ImageBitmap;
    else globalThis.ImageBitmap = previous;
  }
});

test("GPU warmup and stalled inference never freeze the live camera preview", async () => {
  const s = await setup();
  let packet;
  s.createHands = async () => ({
    submitFrame() { return true; }, takeFrame() { const value = packet; packet = null; return value; },
    discardFrames() { packet = null; }, close() {},
  });
  const texture = () => s.renderer.backgroundScene.children[0].material.map;
  const result = (timestamp, totalMs) => {
    let closed = false;
    packet = { timestamp, hands: [makeHand()], timing: { totalMs },
      frame: { width: 640, height: 360, close() { closed = true; } } };
    return () => closed;
  };
  try {
    await s.engine.setModel(makeGlb()); await s.engine.startCamera(); s.tick(2000);
    const live = texture();
    assert.equal(live.isVideoTexture, true);
    const coldClosed = result(2000, 1600);
    s.tick(3600);
    assert.equal(texture(), live, "do not replace live video with a stale warmup frame");
    assert.equal(coldClosed(), true);
    assert.equal(s.watch().visible, false);
    result(3630, 30); s.tick(3670);
    const matched = texture();
    assert.equal(matched.isCanvasTexture, true);
    assert.equal(s.watch().visible, true);
    s.tick(3950);
    assert.equal(texture(), live, "keep camera moving when inference stops returning frames");
    assert.equal(s.watch().visible, false, "never float an old pose over unmatched live video");
    result(4020, 30); s.tick(4050);
    assert.equal(texture(), matched);
    assert.equal(s.watch().visible, true);
  } finally { s.engine.dispose(); }
});
