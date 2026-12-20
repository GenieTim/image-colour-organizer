/**
 * Client-side storage layer for image-colour-organizer.
 *
 * Uses IndexedDB for image metadata, favorites, directory handles, and fallback
 * thumbnail blobs, and uses the Cache API for thumbnail blobs when available
 * on http:/https: origins.
 */

const DB_NAME = 'image-colour-organizer-db';
const DB_VERSION = 1;

const STORE_IMAGES = 'images';
const STORE_THUMBNAILS = 'thumbnails';
const STORE_FAVORITES = 'favorites';
const STORE_HANDLES = 'handles';
const LAST_DIRECTORY_ID = 'lastDirectory';

const CACHE_NAME = 'ico-thumbnails-v1';
const CACHE_URL_PREFIX = '/__ico_thumb__/';

let dbPromise = null;
let cacheApiFailed = false;

/**
 * Return whether the Cache API can be used in the current environment.
 * @returns {boolean}
 */
function isCacheApiAvailable() {
  return (
    typeof caches !== 'undefined' &&
    typeof self !== 'undefined' &&
    Boolean(self.location) &&
    (self.location.protocol === 'http:' || self.location.protocol === 'https:')
  );
}

/**
 * Return whether thumbnail operations should currently attempt the Cache API.
 * @returns {boolean}
 */
function shouldUseCacheApi() {
  return isCacheApiAvailable() && !cacheApiFailed;
}

/**
 * Build the synthetic same-origin URL used to key thumbnails in the Cache API.
 * @param {string} key
 * @returns {string}
 */
function getThumbnailCacheUrl(key) {
  return new URL(CACHE_URL_PREFIX + encodeURIComponent(key), self.location.origin).href;
}

/**
 * Wrap an IDBRequest in a Promise.
 * @template T
 * @param {IDBRequest<T>} request
 * @returns {Promise<T>}
 */
function reqToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
  });
}

/**
 * Wait for an IDBTransaction to finish committing (or reject on error/abort).
 * @param {IDBTransaction} tx
 * @returns {Promise<void>}
 */
function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

/**
 * Open (and lazily upgrade) the application IndexedDB database.
 * @returns {Promise<IDBDatabase>}
 */
function openDB() {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is not available in this environment.'));
  }

  if (dbPromise) {
    return dbPromise;
  }

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_IMAGES)) {
        db.createObjectStore(STORE_IMAGES, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_THUMBNAILS)) {
        db.createObjectStore(STORE_THUMBNAILS, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_FAVORITES)) {
        db.createObjectStore(STORE_FAVORITES, { keyPath: 'relativePath' });
      }
      if (!db.objectStoreNames.contains(STORE_HANDLES)) {
        db.createObjectStore(STORE_HANDLES, { keyPath: 'id' });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(request.error || new Error('Failed to open IndexedDB.'));
    };

    request.onblocked = () => {
      dbPromise = null;
      reject(new Error('IndexedDB open request was blocked.'));
    };
  });

  return dbPromise;
}

/**
 * Read a thumbnail blob from the Cache API, returning null on miss or failure.
 * @param {string} key
 * @returns {Promise<Blob | null>}
 */
async function readThumbnailFromCacheApi(key) {
  if (!shouldUseCacheApi()) {
    return null;
  }

  try {
    const cache = await caches.open(CACHE_NAME);
    const response = await cache.match(getThumbnailCacheUrl(key));
    if (!response) {
      return null;
    }
    const blob = await response.blob();
    return blob && blob.size > 0 ? blob : null;
  } catch {
    cacheApiFailed = true;
    return null;
  }
}

/**
 * Write a thumbnail blob to the Cache API.
 * @param {string} key
 * @param {Blob} blob
 * @returns {Promise<boolean>} True if stored in Cache API, false if caller should fall back to IndexedDB.
 */
async function writeThumbnailToCacheApi(key, blob) {
  if (!shouldUseCacheApi()) {
    return false;
  }

  try {
    const cache = await caches.open(CACHE_NAME);
    const response = new Response(blob, {
      headers: { 'Content-Type': blob.type || 'image/webp' },
    });
    await cache.put(getThumbnailCacheUrl(key), response);
    return true;
  } catch {
    cacheApiFailed = true;
    return false;
  }
}

/**
 * Build a stable cache key for an image version.
 * @param {string} relativePath
 * @param {number} size
 * @param {number} lastModified
 * @returns {string}
 */
export function makeCacheKey(relativePath, size, lastModified) {
  return `${relativePath}::${size}::${lastModified}`;
}

/**
 * Retrieve cached image metadata and thumbnail blob for a cache key.
 * Returns null if either metadata or thumbnail blob is missing.
 * @param {string} key
 * @returns {Promise<{ meta: object, thumbnailBlob: Blob } | null>}
 */
export async function getCachedEntry(key) {
  let db;
  try {
    db = await openDB();
  } catch {
    return null;
  }

  let meta;
  try {
    const tx = db.transaction(STORE_IMAGES, 'readonly');
    meta = await reqToPromise(tx.objectStore(STORE_IMAGES).get(key));
  } catch {
    return null;
  }

  if (!meta) {
    return null;
  }

  let thumbnailBlob = await readThumbnailFromCacheApi(key);

  if (!thumbnailBlob) {
    try {
      const tx = db.transaction(STORE_THUMBNAILS, 'readonly');
      const record = await reqToPromise(tx.objectStore(STORE_THUMBNAILS).get(key));
      if (record && record.blob && record.blob.size > 0) {
        thumbnailBlob = record.blob;
      }
    } catch {
      return null;
    }
  }

  if (!thumbnailBlob) {
    return null;
  }

  return { meta, thumbnailBlob };
}

/**
 * Persist image metadata and its thumbnail blob.
 * @param {string} key
 * @param {object} meta
 * @param {Blob} thumbnailBlob
 * @returns {Promise<void>}
 */
export async function putCachedEntry(key, meta, thumbnailBlob) {
  if (!key) {
    throw new TypeError('putCachedEntry requires a non-empty cache key.');
  }
  if (!thumbnailBlob) {
    throw new TypeError('putCachedEntry requires a thumbnail Blob.');
  }

  const db = await openDB();
  const storedInCacheApi = await writeThumbnailToCacheApi(key, thumbnailBlob);

  const imageRecord = {
    ...meta,
    key,
    updatedAt: Date.now(),
  };

  if (storedInCacheApi) {
    const tx = db.transaction(STORE_IMAGES, 'readwrite');
    tx.objectStore(STORE_IMAGES).put(imageRecord);
    await txDone(tx);
  } else {
    const tx = db.transaction([STORE_IMAGES, STORE_THUMBNAILS], 'readwrite');
    tx.objectStore(STORE_IMAGES).put(imageRecord);
    tx.objectStore(STORE_THUMBNAILS).put({ key, blob: thumbnailBlob });
    await txDone(tx);
  }
}

/**
 * Return the set of favorited image relative paths.
 * @returns {Promise<Set<string>>}
 */
export async function getFavoriteSet() {
  const db = await openDB();
  const tx = db.transaction(STORE_FAVORITES, 'readonly');
  const keys = await reqToPromise(tx.objectStore(STORE_FAVORITES).getAllKeys());
  return new Set(keys);
}

/**
 * Add or remove an image relative path from favorites.
 * @param {string} relativePath
 * @param {boolean} hearted
 * @returns {Promise<void>}
 */
export async function setFavorite(relativePath, hearted) {
  const db = await openDB();
  const tx = db.transaction(STORE_FAVORITES, 'readwrite');
  const store = tx.objectStore(STORE_FAVORITES);

  if (hearted) {
    store.put({ relativePath, updatedAt: Date.now() });
  } else {
    store.delete(relativePath);
  }

  await txDone(tx);
}

/**
 * Persist the last opened FileSystemDirectoryHandle and its display name.
 * @param {FileSystemDirectoryHandle} handle
 * @param {string} folderName
 * @returns {Promise<void>}
 */
export async function saveLastDirectoryHandle(handle, folderName) {
  const db = await openDB();
  const tx = db.transaction(STORE_HANDLES, 'readwrite');
  tx.objectStore(STORE_HANDLES).put({
    id: LAST_DIRECTORY_ID,
    handle,
    folderName,
    updatedAt: Date.now(),
  });
  await txDone(tx);
}

/**
 * Retrieve the last opened directory handle, or null if none is saved.
 * @returns {Promise<{ handle: FileSystemDirectoryHandle, folderName: string } | null>}
 */
export async function getLastDirectoryHandle() {
  const db = await openDB();
  const tx = db.transaction(STORE_HANDLES, 'readonly');
  const record = await reqToPromise(tx.objectStore(STORE_HANDLES).get(LAST_DIRECTORY_ID));

  if (!record || !record.handle) {
    return null;
  }

  return {
    handle: record.handle,
    folderName: record.folderName,
  };
}

/**
 * Remove the saved last directory handle.
 * @returns {Promise<void>}
 */
export async function clearLastDirectoryHandle() {
  const db = await openDB();
  const tx = db.transaction(STORE_HANDLES, 'readwrite');
  tx.objectStore(STORE_HANDLES).delete(LAST_DIRECTORY_ID);
  await txDone(tx);
}

/**
 * Report cached entry count, storage estimate, and active thumbnail backend.
 * @returns {Promise<{ entryCount: number, storageUsedBytes: number | null, storageQuotaBytes: number | null, thumbnailBackend: 'cache-api' | 'indexeddb' }>}
 */
export async function getCacheStats() {
  const db = await openDB();
  const tx = db.transaction(STORE_IMAGES, 'readonly');
  const entryCount = await reqToPromise(tx.objectStore(STORE_IMAGES).count());

  let storageUsedBytes = null;
  let storageQuotaBytes = null;

  if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.estimate === 'function') {
    try {
      const estimate = await navigator.storage.estimate();
      if (typeof estimate?.usage === 'number') {
        storageUsedBytes = estimate.usage;
      }
      if (typeof estimate?.quota === 'number') {
        storageQuotaBytes = estimate.quota;
      }
    } catch {
      // Leave usage/quota as null when estimate is unavailable or denied.
    }
  }

  return {
    entryCount,
    storageUsedBytes,
    storageQuotaBytes,
    thumbnailBackend: shouldUseCacheApi() ? 'cache-api' : 'indexeddb',
  };
}

/**
 * Clear cached image metadata and thumbnails while preserving favorites and saved handles.
 * @returns {Promise<void>}
 */
export async function clearThumbnailCache() {
  const db = await openDB();
  const tx = db.transaction([STORE_IMAGES, STORE_THUMBNAILS], 'readwrite');
  tx.objectStore(STORE_IMAGES).clear();
  tx.objectStore(STORE_THUMBNAILS).clear();
  await txDone(tx);

  if (isCacheApiAvailable()) {
    try {
      await caches.delete(CACHE_NAME);
      cacheApiFailed = false;
    } catch {
      // Ignore Cache API deletion errors when blocked or unsupported.
    }
  }
}
