// Select by device, not by viewport. A narrow or touch-enabled PC still uses v36.
export function watchEntry(device = globalThis.navigator) {
  const ua = device?.userAgent || "";
  const mobile = device?.userAgentData?.mobile === true || /Android|iPhone|iPad|iPod/i.test(ua) ||
    ((device?.platform === "MacIntel" || /Macintosh/i.test(ua)) && device?.maxTouchPoints > 1);
  return mobile ? "./mobile-v32/main.js?v=32.8" : "./main.js?v=36";
}

if (typeof document !== "undefined") {
  const entry = watchEntry();
  if (entry.startsWith("./mobile-v32/")) {
    const performanceLabel = document.getElementById("performance");
    if (performanceLabel) performanceLabel.textContent = "v32.8 · Kamera açıldıqdan sonra ölçülür.";
  }
  await import(entry);
}
