// Local test harness only. Measure inference itself, not background-tab timers.
self.onmessage = async ({ data: { frame } }) => {
  const results = {};
  try {
    const mp = await import("/static/vendor/mediapipe/vision_bundle.mjs");
    const { createMaskSource, copySkinMask, closeSegmentation } = await import("/static/watch-vto/skin-mask.js?v=26");
    const vision = await mp.FilesetResolver.forVisionTasks("/static/vendor/mediapipe/wasm");
    const source = createMaskSource(new OffscreenCanvas(1, 1))(frame);
    for (const delegate of ["GPU", "CPU"]) {
      let segmenter;
      try {
        segmenter = await mp.ImageSegmenter.createFromOptions(vision, {
          canvas: new OffscreenCanvas(1, 1),
          baseOptions: {
            modelAssetPath: "/static/vendor/mediapipe/selfie_multiclass_256x256.tflite", delegate,
          },
          runningMode: "VIDEO", outputCategoryMask: true, outputConfidenceMasks: false,
        });
        const samples = [];
        for (let i = 0; i < 6; i++) {
          const start = performance.now();
          const output = segmenter.segmentForVideo(source, i * 33);
          try { copySkinMask(output, 2); } finally { closeSegmentation(output); }
          if (i > 0) samples.push(performance.now() - start);
        }
        results[delegate] = { samples, meanMs: samples.reduce((a, b) => a + b, 0) / samples.length };
      } catch (error) { results[delegate] = { error: error.message || String(error) }; }
      finally { segmenter?.close(); }
    }
    frame.close();
    self.postMessage(results);
  } catch (error) { frame.close(); self.postMessage({ error: error.message || String(error) }); }
};
