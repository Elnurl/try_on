import * as THREE from "three";
import { fillSkinSurface } from "./skin-surface.js?v=28";

// Combine observed skin with opening-aligned estimated wrist depth. Neither
// the observed sections nor the analytic fallback is a measured camera depth.
export function createSkinOcclusion() {
  // RED uploads require WebGL2. RGBA also works on mobile/WebGL1 renderers;
  // an unsupported RED upload silently left every rear strap fragment visible.
  let texture = new THREE.DataTexture(new Uint8Array([0, 128, 0, 255]), 1, 1, THREE.RGBAFormat);
  let currentMask = null;
  let surface = { usable: false, sections: 0 };
  const contactTexture = new THREE.DataTexture(new Uint8Array(32 * 4), 32, 1, THREE.RGBAFormat);
  contactTexture.minFilter = contactTexture.magFilter = THREE.LinearFilter;
  contactTexture.wrapS = THREE.RepeatWrapping;
  contactTexture.unpackAlignment = 1;
  let uploadedContact = null;
  const uniforms = {
    watchSkin: { value: texture }, watchSkinEnabled: { value: 0 },
    watchCrop: { value: new THREE.Vector2(1, 1) },
    watchViewport: { value: new THREE.Vector2(1, 1) },
    watchMirror: { value: 0 }, watchDepth: { value: 600 }, watchDepthMargin: { value: 0 },
    watchSkinDepthScale: { value: 0 },
    watchSkinTexel: { value: new THREE.Vector2(1, 1) },
    // A strap hugs the wrist, so band fragments outside the observed arm
    // silhouette are hidden. The case (watch-local z above watchBandZ) is not.
    watchInverse: { value: new THREE.Matrix4() },
    watchBandEnabled: { value: 0 }, watchBandZ: { value: 0 },
    watchWristEnabled: { value: 0 },
    watchWristCenter: { value: new THREE.Vector2() },
    watchWristRadii: { value: new THREE.Vector2(1, 1) },
    watchLocalCamera: { value: new THREE.Vector3() },
    watchContactProfile: { value: contactTexture }, watchContactEnabled: { value: 0 },
    watchCaseRegion: { value: new THREE.Vector3() },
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
uniform sampler2D watchContactProfile;
uniform float watchContactEnabled;
uniform vec3 watchCaseRegion;
uniform vec2 watchCrop, watchViewport, watchSkinTexel;`).replace("#include <alphatest_fragment>", `
if (watchWristEnabled > 0.5) {
  // Ray from this fragment TOWARD the camera, in the fitted opening's frame.
  // A positive intersection hides only geometry behind/inside the estimated
  // wrist. No "lower half of the model" cut: the clasp stays when palm-up.
  // Starting at the fragment avoids subtracting camera-distance-squared
  // values (which lost precision on mobile GPUs).
  vec2 q = (watchLocalXZ - watchWristCenter) / watchWristRadii;
  if (watchContactEnabled > 0.5) {
    bool rigidCase = watchLocalZ >= watchCaseRegion.z &&
      watchLocalXZ.x >= watchCaseRegion.x && watchLocalXZ.x <= watchCaseRegion.y;
    if (!rigidCase) {
      float angle = atan(q.y, q.x);
      float innerRadius = texture2D(watchContactProfile,
        vec2(angle / 6.28318530718 + 0.015625, 0.5)).r * 2.0;
      // Intentional BAND visibility trimming, not a measured-depth claim.
      // Test the actual INNER contact radius so clasp/metal thickness does
      // not get mistaken for a loose segment. The rigid case is held out.
      if (innerRadius > 1.06) discard;
    }
  }
  vec2 ray = (watchLocalCamera.xz - watchLocalXZ) / watchWristRadii;
  float cameraDistance = length(ray);
  if (cameraDistance > 0.0001) {
    vec2 direction = ray / cameraDistance;
    float b = dot(q, direction);
    float discriminant = b * b - dot(q, q) + 1.0;
    if (discriminant > 0.0) {
      float halfChord = sqrt(discriminant);
      float entry = -b - halfChord;
      float exitDistance = -b + halfChord;
      // 2% normalized surface tolerance avoids erasing contact faces.
      if (exitDistance > 0.02 && max(entry, 0.0) < cameraDistance) discard;
    }
  }
}
if (watchSkinEnabled > 0.5) {
  vec2 sourceUV = gl_FragCoord.xy / watchViewport;
  sourceUV.y = 1.0 - sourceUV.y;
  if (watchMirror > 0.5) sourceUV.x = 1.0 - sourceUV.x;
  sourceUV = (sourceUV - 0.5) * watchCrop + 0.5;
  vec4 skin = texture2D(watchSkin, sourceUV);
  float surfaceOffset = (skin.g * 255.0 - 128.0) / 127.0 * watchSkinDepthScale;
  if (skin.r > 0.5 && watchViewDepth > watchDepth - surfaceOffset + watchDepthMargin) discard;
  if (watchBandEnabled > 0.5 && watchLocalZ < watchBandZ) {
    // One mask texel of tolerance keeps the strap's own thickness at the edge.
    float arm = max(skin.r, max(
      max(texture2D(watchSkin, sourceUV + vec2(watchSkinTexel.x, 0.0)).r,
          texture2D(watchSkin, sourceUV - vec2(watchSkinTexel.x, 0.0)).r),
      max(texture2D(watchSkin, sourceUV + vec2(0.0, watchSkinTexel.y)).r,
          texture2D(watchSkin, sourceUV - vec2(0.0, watchSkinTexel.y)).r)));
    if (arm < 0.5) discard;
  }
}
#include <alphatest_fragment>`);
        };
        material.customProgramCacheKey = function () { return key.call(this) + "|watch-real-skin-surface-5"; };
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
        texture.flipY = false; // Raw rows and shader UV both use source top-left.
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
    // object: the watch group; bandZ: watch-local z below which geometry is strap.
    setBand(object, bandZ) {
      uniforms.watchBandEnabled.value = object && Number.isFinite(bandZ) ? 1 : 0;
      if (!uniforms.watchBandEnabled.value) return;
      object.updateMatrixWorld(true);
      uniforms.watchInverse.value.copy(object.matrixWorld).invert();
      uniforms.watchBandZ.value = bandZ;
    },
    // Estimated wrist depth, aligned with the EXACT displayed, filtered model.
    // It is not a measured camera depth map. Real mask depth remains additive.
    // opening coordinates must include the same pivot shift as the model.
    setWrist(object, opening, cameraPosition) {
      const valid = object && opening?.center?.length === 3 &&
        opening.center.every(Number.isFinite) &&
        Number.isFinite(opening.radiusX) && opening.radiusX > 0 &&
        Number.isFinite(opening.radiusZ) && opening.radiusZ > 0 &&
        cameraPosition?.isVector3;
      uniforms.watchWristEnabled.value = valid ? 1 : 0;
      uniforms.watchContactEnabled.value = 0;
      if (!valid) return;
      object.updateWorldMatrix(true, false);
      uniforms.watchInverse.value.copy(object.matrixWorld).invert();
      uniforms.watchLocalCamera.value.copy(cameraPosition).applyMatrix4(uniforms.watchInverse.value);
      uniforms.watchWristCenter.value.set(opening.center[0], opening.center[2]);
      uniforms.watchWristRadii.value.set(opening.radiusX, opening.radiusZ);
      const region = opening.caseRegion, profile = opening.contactRadii;
      if (region && [region.minX, region.maxX, region.backZ].every(Number.isFinite) &&
          region.minX < region.maxX && profile?.length === 32 &&
          profile.every((r) => Number.isFinite(r) && r > .5 && r < 2)) {
        uniforms.watchContactEnabled.value = 1;
        uniforms.watchCaseRegion.value.set(region.minX, region.maxX, region.backZ);
        if (uploadedContact !== profile) {
          for (let i = 0; i < 32; i++) {
            contactTexture.image.data[i * 4] = Math.round(profile[i] / 2 * 255);
            contactTexture.image.data[i * 4 + 3] = 255;
          }
          contactTexture.needsUpdate = true;
          uploadedContact = profile;
        }
      }
    },
    dispose() { texture.dispose(); contactTexture.dispose(); },
  };
}
