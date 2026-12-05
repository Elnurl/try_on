// A prepared GLB carries its setup in asset.extras.watchTryOn. Geometry stays
// byte-for-byte unchanged, so the customer needs only this one exported file.
export const DEFAULT_PROFILE = Object.freeze({
  version: 1,
  rotation: Object.freeze([0, 0, 0]),
  pivot: Object.freeze([0, 0, 0]),
  modelWidthMm: 64,
  wristWidthMm: 0,
  wristDepthRatio: 0.65,
  offsetMm: 0,
  autoFit: true,
  alignmentVersion: 0,
});
const MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const MAX_BYTES = 100 * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function validateProfile(value) {
  if (!value || value.version !== 1) throw new Error("Saat ayarlarının versiyası dəstəklənmir.");
  const result = {};
  for (const [key, fallback] of Object.entries(DEFAULT_PROFILE)) {
    const v = value[key] ?? fallback;
    if (Array.isArray(fallback)) {
      if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) {
        throw new Error(`Yanlış model ayarı: ${key}`);
      }
      const limit = key === "pivot" ? 2 : 3600;
      if (v.some((n) => Math.abs(n) > limit)) throw new Error(`Ayar həddi aşılıb: ${key}`);
      result[key] = [...v];
    } else if (typeof fallback === "boolean") {
      if (typeof v !== "boolean") throw new Error(`Yanlış model ayarı: ${key}`);
      result[key] = v;
    } else {
      if (!Number.isFinite(v)) throw new Error(`Yanlış model ayarı: ${key}`);
      result[key] = v;
    }
  }
  if (result.modelWidthMm < 1 || result.modelWidthMm > 200 ||
      ![0, 1].includes(result.alignmentVersion) ||
      (result.wristWidthMm !== 0 && (result.wristWidthMm < 25 || result.wristWidthMm > 120)) ||
      result.wristDepthRatio < 0.3 || result.wristDepthRatio > 1 ||
      Math.abs(result.offsetMm) > 60) throw new Error("Model ölçüləri icazə verilən həddə deyil.");
  return result;
}

export function resolveModelProfile(loaded, saved) {
  const current = validateProfile(loaded);
  if (!saved) return current;
  const previous = validateProfile(saved);
  if (previous.alignmentVersion === 0 && current.alignmentVersion === 1) {
    return { ...previous, rotation: current.rotation, pivot: current.pivot, alignmentVersion: 1 };
  }
  return previous;
}

function readGlb(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 20 || buffer.byteLength > MAX_BYTES) {
    throw new Error("Etibarlı GLB seç (maksimum 100 MB).");
  }
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== MAGIC || view.getUint32(4, true) !== 2 ||
      view.getUint32(8, true) !== buffer.byteLength ||
      view.getUint32(16, true) !== JSON_CHUNK) throw new Error("GLB 2.0 faylı tələb olunur.");
  const jsonLength = view.getUint32(12, true);
  if (jsonLength % 4 || 20 + jsonLength > buffer.byteLength) throw new Error("GLB JSON hissəsi zədəlidir.");
  let offset = 20 + jsonLength;
  while (offset < buffer.byteLength) {
    if (offset + 8 > buffer.byteLength) throw new Error("GLB hissəsi yarımçıqdır.");
    const size = view.getUint32(offset, true);
    if (size % 4 || offset + 8 + size > buffer.byteLength) throw new Error("GLB hissəsi zədəlidir.");
    offset += 8 + size;
  }
  const json = JSON.parse(decoder.decode(new Uint8Array(buffer, 20, jsonLength)).trim());
  // Uploaded GLBs must be self-contained. Do not fetch arbitrary external
  // buffer/texture URLs from a file supplied by a customer.
  for (const resource of [...(json.buffers || []), ...(json.images || [])]) {
    if (resource.uri && !/^data:/i.test(resource.uri)) {
      throw new Error("Tekstura və həndəsə GLB-nin daxilində olmalıdır.");
    }
  }
  return { json, tail: new Uint8Array(buffer, 20 + jsonLength) };
}

export function inspectGlb(buffer) {
  const { json } = readGlb(buffer);
  const embedded = json.asset?.extras?.watchTryOn;
  return embedded ? validateProfile(embedded) : null;
}

export function prepareGlb(buffer, profile) {
  const { json, tail } = readGlb(buffer);
  json.asset ||= { version: "2.0" };
  json.asset.extras = {
    ...json.asset.extras,
    watchTryOn: { ...validateProfile(profile), wristWidthMm: 0 },
  };
  const text = encoder.encode(JSON.stringify(json));
  const paddedLength = Math.ceil(text.length / 4) * 4;
  if (20 + paddedLength + tail.length > MAX_BYTES) {
    throw new Error("Ayarlar əlavə ediləndə GLB 100 MB həddini aşır. Modeli kiçilt.");
  }
  const result = new ArrayBuffer(20 + paddedLength + tail.length);
  const view = new DataView(result);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, result.byteLength, true);
  view.setUint32(12, paddedLength, true);
  view.setUint32(16, JSON_CHUNK, true);
  new Uint8Array(result, 20, paddedLength).fill(0x20);
  new Uint8Array(result, 20, text.length).set(text);
  new Uint8Array(result, 20 + paddedLength).set(tail);
  return result;
}
