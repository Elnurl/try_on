import * as THREE from "three";
import { fillSkinSurface } from "../skin-surface.js?v=28";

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
            .replace("#include <common>", "#include <common>\nvarying float watchViewDepth;")
            .replace("#include <project_vertex>", "#include <project_vertex>\nwatchViewDepth = -mvPosition.z;");
          shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>
varying float watchViewDepth;
uniform sampler2D watchSkin;
uniform float watchSkinEnabled, watchMirror, watchDepth, watchDepthMargin, watchSkinDepthScale;
uniform vec2 watchCrop, watchViewport;`).replace("#include <alphatest_fragment>", `
if (watchSkinEnabled > 0.5) {
  vec2 sourceUV = gl_FragCoord.xy / watchViewport;
  sourceUV.y = 1.0 - sourceUV.y;
  if (watchMirror > 0.5) sourceUV.x = 1.0 - sourceUV.x;
  sourceUV = (sourceUV - 0.5) * watchCrop + 0.5;
  vec4 skin = texture2D(watchSkin, sourceUV);
  float surfaceOffset = (skin.g * 255.0 - 128.0) / 127.0 * watchSkinDepthScale;
  if (skin.r > 0.5 && watchViewDepth > watchDepth - surfaceOffset + watchDepthMargin) discard;
}
#include <alphatest_fragment>`);
        };
        material.customProgramCacheKey = function () { return key.call(this) + "|watch-real-skin-surface-2"; };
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
    dispose() { texture.dispose(); },
  };
}
