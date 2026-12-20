/**
 * Pure JavaScript Median Cut colour quantization.
 * Works in Web Workers, browsers, and Node.
 */

function collectPixels(rgbaPixels, pixelCount, step, skipNearWhite) {
  const pixels = [];
  for (let i = 0; i < pixelCount; i += step) {
    const offset = i * 4;
    const a = rgbaPixels[offset + 3];
    if (a < 125) continue;

    const r = rgbaPixels[offset];
    const g = rgbaPixels[offset + 1];
    const b = rgbaPixels[offset + 2];
    if (skipNearWhite && r > 250 && g > 250 && b > 250) continue;

    pixels.push([r, g, b]);
  }
  return pixels;
}

function measureBucket(pixels) {
  let minR = 255;
  let maxR = 0;
  let minG = 255;
  let maxG = 0;
  let minB = 255;
  let maxB = 0;

  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    if (p[0] < minR) minR = p[0];
    if (p[0] > maxR) maxR = p[0];
    if (p[1] < minG) minG = p[1];
    if (p[1] > maxG) maxG = p[1];
    if (p[2] < minB) minB = p[2];
    if (p[2] > maxB) maxB = p[2];
  }

  const rRange = maxR - minR;
  const gRange = maxG - minG;
  const bRange = maxB - minB;

  let channel = 0;
  let range = rRange;
  if (gRange > range) {
    channel = 1;
    range = gRange;
  }
  if (bRange > range) {
    channel = 2;
    range = bRange;
  }

  return { pixels, channel, range };
}

function bucketCentroid(pixels) {
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  const count = pixels.length;

  for (let i = 0; i < count; i++) {
    const p = pixels[i];
    sumR += p[0];
    sumG += p[1];
    sumB += p[2];
  }

  return [
    Math.max(0, Math.min(255, Math.round(sumR / count))),
    Math.max(0, Math.min(255, Math.round(sumG / count))),
    Math.max(0, Math.min(255, Math.round(sumB / count))),
  ];
}

/**
 * Extract a dominant colour palette from raw RGBA pixel data using Median Cut.
 *
 * @param {Uint8ClampedArray|Uint8Array|number[]} rgbaPixels
 * @param {number} pixelCount
 * @param {number} [colourCount=5]
 * @param {number} [quality=4]
 * @returns {[number, number, number][]}
 */
export function extractPaletteFromPixels(
  rgbaPixels,
  pixelCount,
  colourCount = 5,
  quality = 4
) {
  const maxColours = Math.floor(colourCount);
  if (!rgbaPixels || !pixelCount || pixelCount <= 0 || maxColours <= 0) {
    return [];
  }

  const availablePixels = Math.min(
    Math.floor(pixelCount),
    Math.floor(rgbaPixels.length / 4)
  );
  if (availablePixels <= 0) {
    return [];
  }

  const step = Math.max(1, Math.floor(quality) || 1);

  let pixels = collectPixels(rgbaPixels, availablePixels, step, true);
  if (pixels.length < maxColours) {
    pixels = collectPixels(rgbaPixels, availablePixels, step, false);
  }
  if (pixels.length === 0) {
    return [];
  }

  const buckets = [measureBucket(pixels)];

  while (buckets.length < maxColours) {
    let splitIndex = -1;
    let bestRange = 0;
    let bestSize = 0;

    for (let i = 0; i < buckets.length; i++) {
      const bucket = buckets[i];
      if (bucket.pixels.length <= 1 || bucket.range === 0) continue;
      if (
        bucket.range > bestRange ||
        (bucket.range === bestRange && bucket.pixels.length > bestSize)
      ) {
        bestRange = bucket.range;
        bestSize = bucket.pixels.length;
        splitIndex = i;
      }
    }

    if (splitIndex === -1) {
      break;
    }

    const target = buckets[splitIndex];
    const ch = target.channel;
    target.pixels.sort((a, b) => a[ch] - b[ch]);

    const mid = Math.floor(target.pixels.length / 2);
    const left = measureBucket(target.pixels.slice(0, mid));
    const right = measureBucket(target.pixels.slice(mid));

    buckets.splice(splitIndex, 1, left, right);
  }

  buckets.sort((a, b) => b.pixels.length - a.pixels.length);

  return buckets.map((bucket) => bucketCentroid(bucket.pixels));
}
