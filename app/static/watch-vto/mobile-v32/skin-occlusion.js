import * as THREE from "three";
import { fillSkinSurface } from "../skin-surface.js?v=28";

// Viewed from the clasp end (-Z). Side views are left to the original mask.
export function isClaspFacing(camera, center, dialNormal) {
  const ray = camera.clone().sub(center);
  return ray.lengthSq() > 0 && ray.normalize().dot(dialNormal) < -0.8;
}

// The real skin silhouette determines where to occlude. Its observed sections
// supply an approximate front surface, not a measured RGB-camera depth map.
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
    // A strap hugs the wrist, so band fragments outside the observed arm
    // silhouette are hidden. The case (watch-local z above watchBandZ) is not.
    watchInverse: { value: new THREE.Matrix4() },
    watchBandEnabled: { value: 0 }, watchBandZ: { value: 0 },
    watchClaspFacing: { value: 0 }, watchOpeningZ: { value: 0 },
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
uniform mat4 watchInverse;`)
            .replace("#include <project_vertex>", `#include <project_vertex>
watchViewDepth = -mvPosition.z;
watchLocalZ = (watchInverse * modelMatrix * vec4(transformed, 1.0)).z;`);
          shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>
varying float watchViewDepth;
varying float watchLocalZ;
uniform sampler2D watchSkin;
uniform float watchSkinEnabled, watchMirror, watchDepth, watchDepthMargin, watchSkinDepthScale;
uniform float watchBandEnabled, watchBandZ;
uniform float watchClaspFacing, watchOpeningZ;
uniform vec2 watchCrop, watchViewport, watchSkinTexel;`).replace("#include <alphatest_fragment>", `
// Only the distant case region gets a new cut. Preserve the near-side
// clasp when the mask is missing or has holes; don't trim front links.
if (watchClaspFacing > 0.5 && watchLocalZ >= watchBandZ) discard;
if (watchSkinEnabled > 0.5 && !(watchClaspFacing > 0.5 && watchLocalZ <= watchOpeningZ)) {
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
        material.customProgramCacheKey = function () { return key.call(this) + "|watch-mobile-clasp-1"; };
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
    setBand(object, bandZ, claspFacing = false, openingZ = 0) {
      uniforms.watchBandEnabled.value = object && Number.isFinite(bandZ) ? 1 : 0;
      uniforms.watchClaspFacing.value = uniforms.watchBandEnabled.value && claspFacing ? 1 : 0;
      uniforms.watchOpeningZ.value = openingZ;
      if (!uniforms.watchBandEnabled.value) return;
      object.updateMatrixWorld(true);
      uniforms.watchInverse.value.copy(object.matrixWorld).invert();
      uniforms.watchBandZ.value = bandZ;
    },
    dispose() { texture.dispose(); },
  };
}
