import { makeCacheKey, getCachedEntry, putCachedEntry } from './cacheStore.js';
import { processImageFile } from './imageProcessor.js';

function isSvgFile(file) {
  if (!file) return false;
  if (file.type === 'image/svg+xml') return true;
  return typeof file.name === 'string' && /\.svg$/i.test(file.name);
}

function makeAbortError() {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Indexing aborted', 'AbortError');
  }
  const err = new Error('Indexing aborted');
  err.name = 'AbortError';
  return err;
}

function buildEntry({ key, item, width, height, palette, thumbnailBlob, favoriteSet }) {
  const entry = {
    id: key,
    relativePath: item.relativePath,
    name: item.name,
    size: item.file.size,
    lastModified: item.file.lastModified,
    width,
    height,
    palette: palette || [],
    hearted: favoriteSet.has(item.relativePath),
    thumbnailUrl: URL.createObjectURL(thumbnailBlob),
    file: item.file,
  };
  if (item.fileHandle !== undefined) {
    entry.fileHandle = item.fileHandle;
  }
  return entry;
}

function createWorkerClient(workerUrl) {
  const worker = new Worker(workerUrl);
  const pending = new Map();
  let nextId = 1;
  let dead = false;
  let everSucceeded = false;

  const rejectAll = (err) => {
    for (const entry of pending.values()) {
      entry.reject(err);
    }
    pending.clear();
  };

  worker.onmessage = (event) => {
    const data = event.data;
    if (!data || !pending.has(data.id)) return;
    const task = pending.get(data.id);
    pending.delete(data.id);
    if (data.ok) {
      everSucceeded = true;
      task.resolve(data.result);
    } else {
      const err = new Error(data.error || 'Worker failed to process image');
      err.isImageError = true;
      task.reject(err);
    }
  };

  worker.onerror = (event) => {
    dead = true;
    const message = event && event.message ? event.message : 'Worker encountered a fatal error';
    const err = new Error(message);
    err.isWorkerFatal = true;
    err.isStartupFailure = !everSucceeded;
    rejectAll(err);
  };

  return {
    get dead() {
      return dead;
    },
    run(file, options) {
      if (dead) {
        const err = new Error('Worker is no longer active');
        err.isWorkerFatal = true;
        return Promise.reject(err);
      }
      return new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        try {
          worker.postMessage({ id, file, options });
        } catch (err) {
          pending.delete(id);
          dead = true;
          const wrapped = err instanceof Error ? err : new Error(String(err));
          wrapped.isWorkerFatal = true;
          reject(wrapped);
        }
      });
    },
    abort() {
      dead = true;
      rejectAll(makeAbortError());
      worker.terminate();
    },
    terminate() {
      dead = true;
      rejectAll(new Error('Worker terminated'));
      worker.terminate();
    },
  };
}

/**
 * Index loaded image files with IndexedDB caching and Web Worker processing.
 *
 * @param {Array<{ file: File, relativePath: string, name: string, fileHandle?: FileSystemFileHandle }>} loadedFiles
 * @param {object} [options]
 * @returns {Promise<Array<object>>}
 */
export async function indexFiles(loadedFiles, options = {}) {
  const {
    colourCount = 5,
    maxThumbSize = 480,
    signal,
    workerUrl = './build/indexer.worker.js',
    concurrency = Math.min(
      (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4,
      4
    ),
    favoriteSet = new Set(),
    onEntry,
    onProgress,
  } = options;

  const files = Array.isArray(loadedFiles) ? loadedFiles : [];
  const entries = [];
  const progress = {
    completed: 0,
    total: files.length,
    fromCache: 0,
    failed: 0,
  };

  const emitProgress = () => {
    if (typeof onProgress === 'function') {
      onProgress({ ...progress });
    }
  };

  if (files.length === 0) {
    emitProgress();
    return entries;
  }

  emitProgress();

  const misses = [];

  for (let i = 0; i < files.length; i++) {
    if (signal && signal.aborted) {
      return entries;
    }

    const item = files[i];
    const key = makeCacheKey(item.relativePath, item.file.size, item.file.lastModified);

    let cached = null;
    try {
      cached = await getCachedEntry(key);
    } catch {
      cached = null;
    }

    if (signal && signal.aborted) {
      return entries;
    }

    if (cached && cached.meta && cached.thumbnailBlob) {
      const entry = buildEntry({
        key,
        item,
        width: cached.meta.width,
        height: cached.meta.height,
        palette: cached.meta.palette,
        thumbnailBlob: cached.thumbnailBlob,
        favoriteSet,
      });
      entries.push(entry);
      progress.completed += 1;
      progress.fromCache += 1;
      if (typeof onEntry === 'function') {
        onEntry(entry);
      }
      emitProgress();
    } else {
      misses.push({ item, key });
    }
  }

  if (misses.length === 0 || (signal && signal.aborted)) {
    return entries;
  }

  const processOptions = { maxThumbSize, colourCount };
  const poolSize = Math.max(1, Math.min(concurrency, misses.length));
  const workers = [];
  let workersDisabled =
    typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined';

  if (!workersDisabled) {
    for (let i = 0; i < poolSize; i++) {
      try {
        workers.push(createWorkerClient(workerUrl));
      } catch {
        workersDisabled = true;
        break;
      }
    }
    if (workers.length === 0) {
      workersDisabled = true;
    }
  }

  const onAbort = () => {
    for (let i = 0; i < workers.length; i++) {
      workers[i].abort();
    }
  };

  if (signal && typeof signal.addEventListener === 'function') {
    signal.addEventListener('abort', onAbort, { once: true });
  }

  let nextMissIndex = 0;

  const runSlot = async (slotIndex) => {
    while (true) {
      if (signal && signal.aborted) {
        return;
      }
      const idx = nextMissIndex++;
      if (idx >= misses.length) {
        return;
      }

      const { item, key } = misses[idx];
      const svg = isSvgFile(item.file);
      const canFallbackToMainThread = typeof document !== 'undefined';

      let result = null;
      let succeeded = false;

      try {
        const useWorker =
          !workersDisabled &&
          workers[slotIndex] &&
          !workers[slotIndex].dead &&
          !(svg && item.file.type === 'image/svg+xml' && canFallbackToMainThread);

        if (useWorker) {
          try {
            result = await workers[slotIndex].run(item.file, processOptions);
            succeeded = true;
          } catch (err) {
            if (signal && signal.aborted) {
              return;
            }
            if (err && err.isWorkerFatal) {
              if (err.isStartupFailure) {
                workersDisabled = true;
              }
              result = await processImageFile(item.file, processOptions);
              succeeded = true;
            } else if (svg && canFallbackToMainThread) {
              result = await processImageFile(item.file, processOptions);
              succeeded = true;
            } else {
              throw err;
            }
          }
        } else {
          result = await processImageFile(item.file, processOptions);
          succeeded = true;
        }
      } catch {
        if (signal && signal.aborted) {
          return;
        }
        progress.completed += 1;
        progress.failed += 1;
        emitProgress();
        continue;
      }

      if (!succeeded || !result || (signal && signal.aborted)) {
        return;
      }

      const meta = {
        width: result.width,
        height: result.height,
        palette: result.palette,
      };

      try {
        await putCachedEntry(key, meta, result.thumbnailBlob);
      } catch {
        // Quota or IndexedDB errors must not abort indexing.
      }

      if (signal && signal.aborted) {
        return;
      }

      const entry = buildEntry({
        key,
        item,
        width: result.width,
        height: result.height,
        palette: result.palette,
        thumbnailBlob: result.thumbnailBlob,
        favoriteSet,
      });
      entries.push(entry);
      progress.completed += 1;
      if (typeof onEntry === 'function') {
        onEntry(entry);
      }
      emitProgress();
    }
  };

  try {
    const slotCount = workersDisabled ? poolSize : workers.length;
    const runners = [];
    for (let i = 0; i < slotCount; i++) {
      runners.push(runSlot(i));
    }
    await Promise.all(runners);
  } finally {
    if (signal && typeof signal.removeEventListener === 'function') {
      signal.removeEventListener('abort', onAbort);
    }
    for (let i = 0; i < workers.length; i++) {
      workers[i].terminate();
    }
  }

  return entries;
}
