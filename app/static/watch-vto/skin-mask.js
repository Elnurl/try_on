// MediaPipe selfie-multiclass: background, hair, body-skin, face-skin,
// clothes, others. Discover the body label from model metadata when available.
export function bodySkinIndex(labels = []) {
  const found = labels.findIndex((label) => /body.?skin|skin.?body/i.test(label));
  return found >= 0 ? found : 2;
}

export function copySkinMask(result, index = 2) {
  const confidence = result.confidenceMasks?.[index];
  const category = result.categoryMask;
  const mask = confidence || category;
  if (!mask) return null;
  const output = new Uint8Array(mask.width * mask.height);
  if (confidence) {
    const values = confidence.getAsFloat32Array();
    for (let i = 0; i < output.length; i++) output[i] = Math.round(Math.max(0, Math.min(1, values[i])) * 255);
  } else {
    const values = category.getAsUint8Array();
    for (let i = 0; i < output.length; i++) output[i] = values[i] === index ? 255 : 0;
  }
  return { data: output, width: mask.width, height: mask.height };
}

export function closeSegmentation(result) {
  if (typeof result.close === "function") result.close();
  else {
    result.categoryMask?.close();
    result.confidenceMasks?.forEach((mask) => mask.close());
  }
}

// The network is 256px. Do not upscale its output/readback to the full video
// resolution on every frame; normalized source coordinates stay unchanged.
export function createMaskSource(canvas) {
  const context = canvas.getContext("2d", { alpha: false });
  return (source) => {
    const width = source.videoWidth || source.width, height = source.videoHeight || source.height;
    const factor = Math.min(1, 256 / Math.max(width, height));
    const w = Math.max(1, Math.round(width * factor)), h = Math.max(1, Math.round(height * factor));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    context.drawImage(source, 0, 0, w, h);
    return canvas;
  };
}
