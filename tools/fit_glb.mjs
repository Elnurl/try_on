#!/usr/bin/env node
/**
 * Compress a .glb just enough to fit under a size budget (default 25 MB).
 * Avoids aggressive simplify that warps thin metal frames.
 *
 * Usage: node tools/fit_glb.mjs input.glb [output.glb] [maxMb=25]
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const input = process.argv[2];
const maxMb = Number(process.argv[4] || 25);
const output =
  process.argv[3] ||
  path.join(path.dirname(input || ""), `${path.basename(input || "model", ".glb")}-fit.glb`);

if (!input || !fs.existsSync(input)) {
  console.error("Usage: node tools/fit_glb.mjs input.glb [output.glb] [maxMb=25]");
  process.exit(1);
}

const limit = maxMb * 1024 * 1024;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fit-glb-"));
const run = (args) => {
  const r = spawnSync("gltf-transform", args, { encoding: "utf8", shell: true });
  if (r.status !== 0) {
    console.error(r.stderr || r.stdout || "gltf-transform failed");
    process.exit(r.status || 1);
  }
};

const srcMb = fs.statSync(input).size / (1024 * 1024);
console.log(`source ${srcMb.toFixed(2)} MB → budget ${maxMb} MB`);

if (fs.statSync(input).size <= limit) {
  fs.copyFileSync(input, output);
  console.log(`already under budget → ${output}`);
  process.exit(0);
}

// 1) Prefer texture downscale + dedup before touching mesh (keeps metal edges).
let cur = path.join(tmp, "step.glb");
fs.copyFileSync(input, cur);
run(["resize", cur, cur, "--width", "2048", "--height", "2048"]);
run(["dedup", cur, cur]);

if (fs.statSync(cur).size <= limit) {
  fs.copyFileSync(cur, output);
  console.log(`fit by textures only → ${(fs.statSync(output).size / 1e6).toFixed(2)} MB`);
  process.exit(0);
}

// 2) Mild binary-search simplify — stop at first ratio that fits (don't overshoot).
let lo = 0.04;
let hi = 0.45;
let best = null;
for (let i = 0; i < 8; i += 1) {
  const ratio = (lo + hi) / 2;
  const out = path.join(tmp, `r${i}.glb`);
  run(["simplify", cur, out, "--ratio", String(ratio), "--error", "0.0008"]);
  const size = fs.statSync(out).size;
  console.log(`  ratio ${ratio.toFixed(3)} → ${(size / 1e6).toFixed(2)} MB`);
  if (size <= limit) {
    best = out;
    lo = ratio; // try keeping more detail
  } else {
    hi = ratio;
  }
}

if (!best) {
  // Last resort: stronger simplify then draco
  best = path.join(tmp, "last.glb");
  run(["simplify", cur, best, "--ratio", "0.05", "--error", "0.001"]);
  if (fs.statSync(best).size > limit) {
    const draco = path.join(tmp, "draco.glb");
    run(["draco", best, draco]);
    best = draco;
  }
}

fs.copyFileSync(best, output);
console.log(`wrote ${output} (${(fs.statSync(output).size / 1e6).toFixed(2)} MB)`);
