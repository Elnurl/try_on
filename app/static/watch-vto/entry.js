// Select by device, not by viewport. A narrow or touch-enabled PC still uses v36.
// ?phone=1 forces the phone pipeline on desktop localhost for photo/video checks.
export function watchEntry(device = globalThis.navigator, location = globalThis.location) {
  const forcePhone = typeof location?.search === "string" &&
    new URLSearchParams(location.search).get("phone") === "1";
  const ua = device?.userAgent || "";
  const mobile = forcePhone || device?.userAgentData?.mobile === true ||
    /Android|iPhone|iPad|iPod/i.test(ua) ||
    ((device?.platform === "MacIntel" || /Macintosh/i.test(ua)) && device?.maxTouchPoints > 1);
  return mobile ? "./mobile-v31/main.js?v=31.8.1" : "./main.js?v=36";
}

if (typeof document !== "undefined") {
  const entry = watchEntry();
  if (entry.startsWith("./mobile-v31/")) {
    const performanceLabel = document.getElementById("performance");
    if (performanceLabel) performanceLabel.textContent = "v31.8.1 · Kamera, şəkil və video.";
  }
  await import(entry);
}
