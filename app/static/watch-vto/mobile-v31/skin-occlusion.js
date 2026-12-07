import * as THREE from "three";
import { fillSkinSurface } from "../skin-surface.js?v=28";

// Phone bracelet visibility: the measured opening ellipse hides the rear strap
// relative to the camera. The observed arm silhouette only clips strap pieces
// that leave the arm, and supplies a depth fallback when no opening exists.
export function createSkinOcclusion() {
  // RED uploads require WebGL2. RGBA also works on mobile/WebGL1 renderers;
  // an unsupported RED upload silently left every rear strap fragment visible.
  let texture = new THREE.DataTexture(new Uint8Array([0, 128, 0, 255]), 1, 1, THREE.RGBAFormat);
  let currentMask = null;
  let surface = { usable: false, sections: 0 };
  const uniforms = {
    watchSkin: { value: texture }, watchSkinEnabled: { value: 0 },
    watchCrop: { value: new THREE.Vector2(1, 1) },
    watchViewport: { value: new THREE.Vector2(1, 1) },
    watchMirror: { value: 0 }, watchDepth: { value: 600 }, watchDepthMargin: { value: 0 },
    watchSkinDepthScale: { value: 0 },
    watchSkinTexel: { value: new THREE.Vector2(1, 1) },
    watchInverse: { value: new THREE.Matrix4() },
    watchBandEnabled: { value: 0 }, watchBandZ: { value: 0 },
    watchWristEnabled: { value: 0 },
    watchWristCenter: { value: new THREE.Vector2() },
    watchWristRadii: { value: new THREE.Vector2(1, 1) },
    watchLocalCamera: { value: new THREE.Vector3() },
  };
  const installed = new WeakSet();
  function install(root) {
    root.traverse((node) => {
      if (!node.isMesh) return;
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        if (!material || installed.has(material)) continue;
        installed.add(material);
        const compile = material.onBeforeCompile, key = material.customProgramCacheKey;
        material.onBeforeCompile = function (shader, renderer) {
          compile.call(this, shader, renderer);
          Object.assign(shader.uniforms, uniforms);
          shader.vertexShader = shader.vertexShader
            .replace("#include <common>", `#include <common>
varying float watchViewDepth;
varying float watchLocalZ;
varying vec2 watchLocalXZ;
uniform mat4 watchInverse;`)
            .replace("#include <project_vertex>", `#include <project_vertex>
watchViewDepth = -mvPosition.z;
vec3 watchLocalPosition = (watchInverse * modelMatrix * vec4(transformed, 1.0)).xyz;
watchLocalZ = watchLocalPosition.z;
watchLocalXZ = watchLocalPosition.xz;`);
          shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>
varying float watchViewDepth;
varying float watchLocalZ;
varying vec2 watchLocalXZ;
uniform sampler2D watchSkin;
uniform float watchSkinEnabled, watchMirror, watchDepth, watchDepthMargin, watchSkinDepthScale;
uniform float watchBandEnabled, watchBandZ;
uniform float watchWristEnabled;
uniform vec2 watchWristCenter, watchWristRadii;
uniform vec3 watchLocalCamera;
uniform vec2 watchCrop, watchViewport, watchSkinTexel;`).replace("#include <alphatest_fragment>", `
if (watchWristEnabled > 0.5) {
  // Fragment-to-camera ray hides the bracelet arc behind the wrist.
  vec2 q = (watchLocalXZ - watchWristCenter) / watchWristRadii;
  vec2 ray = (watchLocalCamera.xz - watchLocalXZ) / watchWristRadii;
  float cameraDistance = length(ray);
  if (cameraDistance > 0.0001) {
    if (dot(q, ray / cameraDistance) < -0.035) discard;
  }
}
if (watchWristEnabled < 0.5 && watchSkinEnabled > 0.5) {
  vec2 sourceUV = gl_FragCoord.xy / watchViewport;
  sourceUV.y = 1.0 - sourceUV.y;
  if (watchMirror > 0.5) sourceUV.x = 1.0 - sourceUV.x;
  sourceUV = (sourceUV - 0.5) * watchCrop + 0.5;
  vec4 skin = texture2D(watchSkin, sourceUV);
  float surfaceOffset = (skin.g * 255.0 - 128.0) / 127.0 * watchSkinDepthScale;
  if (skin.r > 0.5 && watchViewDepth > watchDepth - surfaceOffset + watchDepthMargin) discard;
}
if (watchSkinEnabled > 0.5 && watchBandEnabled > 0.5 && watchLocalZ < watchBandZ) {
  // Strap fragments that leave the observed arm are not worn on it.
  vec2 sourceUV = gl_FragCoord.xy / watchViewport;
  sourceUV.y = 1.0 - sourceUV.y;
  if (watchMirror > 0.5) sourceUV.x = 1.0 - sourceUV.x;
  sourceUV = (sourceUV - 0.5) * watchCrop + 0.5;
  float arm = max(texture2D(watchSkin, sourceUV).r, max(
    max(texture2D(watchSkin, sourceUV + vec2(watchSkinTexel.x, 0.0)).r,
        texture2D(watchSkin, sourceUV - vec2(watchSkinTexel.x, 0.0)).r),
    max(texture2D(watchSkin, sourceUV + vec2(0.0, watchSkinTexel.y)).r,
        texture2D(watchSkin, sourceUV - vec2(0.0, watchSkinTexel.y)).r)));
  if (arm < 0.5) discard;
}
#include <alphatest_fragment>`);
        };
        material.customProgramCacheKey = function () { return key.call(this) + "|watch-phone-wrist-arc-1"; };
        material.needsUpdate = true;
      }
    });
  }
  return {
    install, uniforms,
    setMask(mask) {
      currentMask = mask;
      surface = { usable: false, sections: 0 };
      uniforms.watchSkinDepthScale.value = 0;
      uniforms.watchSkinEnabled.value = mask ? 1 : 0;
      if (!mask) return;
      if (texture.image.width !== mask.width || texture.image.height !== mask.height) {
        texture.dispose();
        texture = new THREE.DataTexture(new Uint8Array(mask.width * mask.height * 4),
          mask.width, mask.height, THREE.RGBAFormat);
        texture.minFilter = texture.magFilter = THREE.LinearFilter;
        texture.flipY = false;
        texture.unpackAlignment = 1;
        uniforms.watchSkin.value = texture;
        uniforms.watchSkinTexel.value.set(1 / mask.width, 1 / mask.height);
      }
      const pixels = texture.image.data;
      for (let i = 0; i < mask.data.length; i++) {
        pixels[i * 4] = mask.data[i];
        pixels[i * 4 + 1] = 128;
        pixels[i * 4 + 3] = 255;
      }
      texture.needsUpdate = true;
    },
    setSurface(pose, view) {
      if (!currentMask || !pose) return surface;
      // Geometric wrist arc already hides the rear strap; keep G neutral then.
      if (uniforms.watchWristEnabled.value > 0.5) {
        for (let i = 1; i < texture.image.data.length; i += 4) texture.image.data[i] = 128;
        surface = { usable: true, sections: 0, geometric: true };
        uniforms.watchSkinDepthScale.value = 0;
        texture.needsUpdate = true;
        return surface;
      }
      surface = fillSkinSurface(texture.image.data, currentMask, pose, view);
      uniforms.watchSkinDepthScale.value = surface.usable ? pose.unitsPerMm * pose.wristMm : 0;
      if (surface.usable && Number.isFinite(view.centerDepth)) uniforms.watchDepth.value = view.centerDepth;
      texture.needsUpdate = true;
      return surface;
    },
    getSurface: () => surface,
    setView(crop, mirror, width, height, depth, margin) {
      uniforms.watchCrop.value.set(crop.x, crop.y);
      uniforms.watchMirror.value = mirror ? 1 : 0;
      uniforms.watchViewport.value.set(width, height);
      uniforms.watchDepth.value = depth;
      uniforms.watchDepthMargin.value = margin;
    },
    setBand(object, bandZ) {
      uniforms.watchBandEnabled.value = object && Number.isFinite(bandZ) ? 1 : 0;
      if (!uniforms.watchBandEnabled.value) return;
      object.updateMatrixWorld(true);
      uniforms.watchInverse.value.copy(object.matrixWorld).invert();
      uniforms.watchBandZ.value = bandZ;
    },
    // Opening coordinates already include the displayed model's pivot shift.
    setWrist(object, opening, cameraPosition) {
      const valid = object && opening?.center?.length === 3 &&
        opening.center.every(Number.isFinite) &&
        Number.isFinite(opening.radiusX) && opening.radiusX > 0 &&
        Number.isFinite(opening.radiusZ) && opening.radiusZ > 0 &&
        cameraPosition?.isVector3;
      uniforms.watchWristEnabled.value = valid ? 1 : 0;
      if (!valid) return;
      object.updateWorldMatrix(true, false);
      uniforms.watchInverse.value.copy(object.matrixWorld).invert();
      uniforms.watchLocalCamera.value.copy(cameraPosition).applyMatrix4(uniforms.watchInverse.value);
      uniforms.watchWristCenter.value.set(opening.center[0], opening.center[2]);
      uniforms.watchWristRadii.value.set(opening.radiusX, opening.radiusZ);
    },
    dispose() { texture.dispose(); },
  };
}
