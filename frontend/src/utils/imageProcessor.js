import { extractPaletteFromPixels } from './paletteExtractor.js';

const MAX_SAMPLE_SIZE = 150;

function fitDimensions(width, height, maxSize) {
  if (width <= 0 || height <= 0) {
    return { width: 1, height: 1 };
  }
  const maxDim = Math.max(width, height);
  if (maxDim <= maxSize) {
    return { width: Math.round(width), height: Math.round(height) };
  }
  const scale = maxSize / maxDim;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function createCanvas(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') {
    return {
      canvas: new OffscreenCanvas(width, height),
      isOffscreen: true,
    };
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return {
      canvas,
      isOffscreen: false,
    };
  }
  throw new Error('Canvas API is not available in this environment');
}

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      resolve({ img, objectUrl });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(`Failed to decode image: ${file && file.name ? file.name : 'unknown'}`));
    };
    img.src = objectUrl;
  });
}

function canvasToBlob(canvas, mimeType, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error(`Canvas toBlob returned null for ${mimeType}`));
        }
      },
      mimeType,
      quality
    );
  });
}

async function encodeThumbnail(canvas, isOffscreen, quality) {
  if (isOffscreen) {
    try {
      const webp = await canvas.convertToBlob({ type: 'image/webp', quality });
      if (webp) return webp;
    } catch {
      // Fall back to JPEG below.
    }
    return canvas.convertToBlob({ type: 'image/jpeg', quality });
  }

  try {
    return await canvasToBlob(canvas, 'image/webp', quality);
  } catch {
    return canvasToBlob(canvas, 'image/jpeg', quality);
  }
}

/**
 * Decode an image File, generate a resized thumbnail Blob, and extract its dominant colour palette.
 *
 * @param {File|Blob} file
 * @param {object} [options]
 * @param {number} [options.maxThumbSize=480]
 * @param {number} [options.colourCount=5]
 * @param {number} [options.quality=0.72]
 * @returns {Promise<{ width: number, height: number, palette: [number, number, number][], thumbnailBlob: Blob }>}
 */
export async function processImageFile(
  file,
  { maxThumbSize = 480, colourCount = 5, quality = 0.72 } = {}
) {
  let bitmap = null;
  let objectUrl = null;
  let source = null;
  let width = 0;
  let height = 0;

  try {
    let decodedWithBitmap = false;
    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(file);
        source = bitmap;
        width = bitmap.width;
        height = bitmap.height;
        decodedWithBitmap = true;
      } catch (err) {
        if (
          typeof Image === 'undefined' ||
          typeof URL === 'undefined' ||
          typeof URL.createObjectURL !== 'function'
        ) {
          throw err;
        }
      }
    }

    if (!decodedWithBitmap) {
      if (
        typeof Image === 'undefined' ||
        typeof URL === 'undefined' ||
        typeof URL.createObjectURL !== 'function'
      ) {
        throw new Error('No image decoding API is available in this environment');
      }
      const loaded = await loadImageElement(file);
      source = loaded.img;
      objectUrl = loaded.objectUrl;
      width = loaded.img.naturalWidth || loaded.img.width;
      height = loaded.img.naturalHeight || loaded.img.height;
    }

    if (!width || !height || width <= 0 || height <= 0) {
      throw new Error(`Image has invalid dimensions: ${width}x${height}`);
    }

    const thumbDims = fitDimensions(width, height, maxThumbSize);
    const { canvas: thumbCanvas, isOffscreen: thumbOffscreen } = createCanvas(
      thumbDims.width,
      thumbDims.height
    );
    const thumbCtx = thumbCanvas.getContext('2d');
    if (!thumbCtx) {
      throw new Error('Failed to acquire 2D canvas context for thumbnail');
    }
    thumbCtx.drawImage(source, 0, 0, thumbDims.width, thumbDims.height);

    const sampleDims = fitDimensions(width, height, MAX_SAMPLE_SIZE);
    const { canvas: sampleCanvas } = createCanvas(sampleDims.width, sampleDims.height);
    const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
    if (!sampleCtx) {
      throw new Error('Failed to acquire 2D canvas context for palette sampling');
    }
    sampleCtx.drawImage(source, 0, 0, sampleDims.width, sampleDims.height);
    const imageData = sampleCtx.getImageData(0, 0, sampleDims.width, sampleDims.height);
    const palette = extractPaletteFromPixels(
      imageData.data,
      sampleDims.width * sampleDims.height,
      colourCount,
      2
    );

    const thumbnailBlob = await encodeThumbnail(thumbCanvas, thumbOffscreen, quality);

    return {
      width,
      height,
      palette,
      thumbnailBlob,
    };
  } finally {
    if (bitmap && typeof bitmap.close === 'function') {
      bitmap.close();
    }
    if (objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
  }
}
