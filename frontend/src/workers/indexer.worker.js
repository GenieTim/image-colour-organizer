import { processImageFile } from '../utils/imageProcessor.js';

self.onmessage = async (event) => {
  const { id, file, options } = event.data || {};
  try {
    const result = await processImageFile(file, options);
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
};
