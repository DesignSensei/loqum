// scripts/assets/optimize-images.cjs

"use strict";

const sharp = require("sharp");
const path = require("node:path");
const fs = require("node:fs/promises");

// ───────────────────── DIRECTORY CONFIGURATION ─────────────────────

const IMAGE_DIRECTORY = path.resolve(__dirname, "../../public/assets/images");

// ───────────────────── IMAGE CONFIGURATION ─────────────────────

const IMAGES = [
  {
    input: "auth-bg.png",
    output: "auth-bg.webp",
    quality: 82,
  },
];

// ───────────────────── IMAGE OPTIMISATION ─────────────────────

async function optimizeImages() {
  console.log("===== Starting image optimisation =====");

  for (const image of IMAGES) {
    const inputPath = path.join(IMAGE_DIRECTORY, image.input);
    const outputPath = path.join(IMAGE_DIRECTORY, image.output);

    const original = await fs.stat(inputPath);

    const result = await sharp(inputPath)
      .webp({
        quality: image.quality,
        effort: 6,
        smartSubsample: true,
      })
      .toFile(outputPath);

    const reduction = ((1 - result.size / original.size) * 100).toFixed(2);

    console.log(`\nImage: ${image.input}`);
    console.log(`Output: ${image.output}`);
    console.log(`Dimensions: ${result.width} x ${result.height}`);
    console.log(`Original size: ${(original.size / 1024).toFixed(2)} KB`);
    console.log(`Optimised size: ${(result.size / 1024).toFixed(2)} KB`);
    console.log(`Reduction: ${reduction}%`);
  }

  console.log("\n===== Image optimisation completed =====");
}

// ───────────────────── EXECUTION ─────────────────────

optimizeImages().catch((error) => {
  console.error("Image optimisation failed:", error.message);
  process.exitCode = 1;
});
