/**
 * Client-side file loading and export utilities for image-colour-organizer.
 *
 * Produced LoadedFileItem shape:
 * { file: File, relativePath: string, name: string, fileHandle?: FileSystemFileHandle }
 */

const SUPPORTED_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.bmp',
  '.avif',
  '.svg',
]);

const EXCLUDED_EXTENSIONS = new Set([
  '.tif',
  '.tiff',
  '.psd',
  '.photoshop',
  '.heic',
  '.heif',
  '.raw',
]);

const EXCLUDED_MIME_PATTERN =
  /^image\/(tiff|tiff-fx|vnd\.adobe\.photoshop|x-photoshop|photoshop|heic|heif|heic-sequence|heif-sequence|raw|x-raw|x-dcraw)\b/i;

const EXCLUDED_MIME_TYPES = new Set([
  'image/tiff',
  'image/vnd.adobe.photoshop',
  'application/photoshop',
  'application/x-photoshop',
]);

const IGNORED_SEGMENT_NAMES = new Set(['node_modules']);

/**
 * Extract a lower-cased file extension (including the dot), or '' if none.
 * @param {string} filename
 * @returns {string}
 */
function getExtension(filename) {
  const name = String(filename || '');
  const dotIndex = name.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === name.length - 1) {
    return '';
  }
  return name.slice(dotIndex).toLowerCase();
}

/**
 * Return true if a single directory or file entry name should be skipped.
 * @param {string} name
 * @returns {boolean}
 */
function isIgnoredSegment(name) {
  return !name || name.startsWith('.') || IGNORED_SEGMENT_NAMES.has(name);
}

/**
 * Return true if any segment in a relative path should be skipped.
 * @param {string} relativePath
 * @returns {boolean}
 */
function hasIgnoredPathSegment(relativePath) {
  const segments = String(relativePath || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((segment) => segment.length > 0);
  return segments.some(isIgnoredSegment);
}

/**
 * Check whether the File System Access API directory picker is available.
 * @returns {boolean}
 */
export function isFileSystemAccessSupported() {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

/**
 * Determine whether a file is a supported browser-renderable image format.
 * Excludes formats browsers cannot reliably decode (TIFF, PSD, HEIC/HEIF, RAW).
 * @param {string} filename
 * @param {string} [mimeType='']
 * @returns {boolean}
 */
export function isSupportedImageFile(filename, mimeType = '') {
  const ext = getExtension(filename);
  const mime = String(mimeType || '')
    .trim()
    .toLowerCase()
    .split(';')[0]
    .trim();

  if (ext && EXCLUDED_EXTENSIONS.has(ext)) {
    return false;
  }

  if (mime && (EXCLUDED_MIME_TYPES.has(mime) || EXCLUDED_MIME_PATTERN.test(mime))) {
    return false;
  }

  if (ext && SUPPORTED_EXTENSIONS.has(ext)) {
    return true;
  }

  if (mime.startsWith('image/')) {
    return true;
  }

  return false;
}

/**
 * Recursively traverse a FileSystemDirectoryHandle and collect supported image files.
 * @param {FileSystemDirectoryHandle} dirHandle
 * @param {string} prefix
 * @param {Array<{ file: File, relativePath: string, name: string, fileHandle: FileSystemFileHandle }>} out
 * @returns {Promise<void>}
 */
async function traverseDirectoryHandle(dirHandle, prefix, out) {
  for await (const [entryName, entry] of dirHandle.entries()) {
    if (isIgnoredSegment(entryName)) {
      continue;
    }

    const relativePath = prefix ? `${prefix}/${entryName}` : entryName;

    if (entry.kind === 'directory') {
      await traverseDirectoryHandle(entry, relativePath, out);
    } else if (entry.kind === 'file') {
      if (EXCLUDED_EXTENSIONS.has(getExtension(entryName))) {
        continue;
      }

      const file = await entry.getFile();
      const name = file.name || entryName;
      if (!isSupportedImageFile(name, file.type)) {
        continue;
      }

      out.push({
        file,
        relativePath,
        name,
        fileHandle: entry,
      });
    }
  }
}

/**
 * Read supported images recursively from an existing FileSystemDirectoryHandle.
 * @param {FileSystemDirectoryHandle} handle
 * @param {boolean} [requestPermission=true]
 * @returns {Promise<{ folderName: string, handle: FileSystemDirectoryHandle, files: Array<{ file: File, relativePath: string, name: string, fileHandle: FileSystemFileHandle }> }>}
 */
export async function readDirectoryHandle(handle, requestPermission = true) {
  if (!handle) {
    throw new TypeError('readDirectoryHandle requires a FileSystemDirectoryHandle.');
  }

  if (typeof handle.queryPermission === 'function') {
    let permission = await handle.queryPermission({ mode: 'read' });
    if (permission !== 'granted' && requestPermission && typeof handle.requestPermission === 'function') {
      permission = await handle.requestPermission({ mode: 'read' });
    }
    if (permission !== 'granted') {
      throw new Error(
        `Read permission was not granted for folder "${handle.name || 'selected folder'}".`
      );
    }
  }

  const files = [];
  await traverseDirectoryHandle(handle, '', files);
  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  return {
    folderName: handle.name || 'Selected folder',
    handle,
    files,
  };
}

/**
 * Prompt the user to pick a directory via the File System Access API and load its images.
 * Returns null if the user cancels the picker.
 * @returns {Promise<{ folderName: string, handle: FileSystemDirectoryHandle, files: Array<{ file: File, relativePath: string, name: string, fileHandle: FileSystemFileHandle }> } | null>}
 */
export async function pickDirectoryWithFSAPI() {
  if (!isFileSystemAccessSupported()) {
    throw new Error('File System Access API is not supported in this browser.');
  }

  let handle;
  try {
    handle = await window.showDirectoryPicker({ mode: 'read' });
  } catch (err) {
    if (err?.name === 'AbortError') {
      return null;
    }
    throw err;
  }

  return readDirectoryHandle(handle, false);
}

/**
 * Infer a single common top-level folder name from a list of relative paths.
 * @param {string[]} paths
 * @param {string} fallback
 * @returns {string}
 */
function inferCommonFolderName(paths, fallback) {
  let common = null;

  for (const rawPath of paths) {
    const normalized = String(rawPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const slashIndex = normalized.indexOf('/');
    if (slashIndex <= 0) {
      return fallback;
    }
    const topSegment = normalized.slice(0, slashIndex);
    if (common === null) {
      common = topSegment;
    } else if (common !== topSegment) {
      return fallback;
    }
  }

  return common || fallback;
}

/**
 * Load supported image files from an `<input type="file">` FileList
 * (supports both `webkitdirectory` and plain `multiple` selections).
 * @param {FileList | File[]} fileList
 * @returns {{ folderName: string, files: Array<{ file: File, relativePath: string, name: string }> }}
 */
export function loadFromFileList(fileList) {
  const inputFiles = Array.from(fileList || []);
  const files = [];
  const allRelativePaths = [];

  for (const file of inputFiles) {
    if (!file) {
      continue;
    }

    const relativePath = file.webkitRelativePath || file.name;
    if (relativePath) {
      allRelativePaths.push(relativePath);
    }

    if (hasIgnoredPathSegment(relativePath)) {
      continue;
    }

    if (!isSupportedImageFile(file.name, file.type)) {
      continue;
    }

    files.push({
      file,
      relativePath,
      name: file.name,
    });
  }

  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  const folderName = inferCommonFolderName(
    files.length > 0 ? files.map((item) => item.relativePath) : allRelativePaths,
    'Selected files'
  );

  return { folderName, files };
}

/**
 * Wrap FileSystemFileEntry.file() in a Promise.
 * @param {FileSystemFileEntry} fileEntry
 * @returns {Promise<File>}
 */
function entryToFile(fileEntry) {
  return new Promise((resolve, reject) => {
    fileEntry.file(resolve, reject);
  });
}

/**
 * Read all entries from a FileSystemDirectoryReader.
 * Loops until readEntries returns an empty array (Chromium caps each batch at 100 entries).
 * @param {FileSystemDirectoryReader} reader
 * @returns {Promise<FileSystemEntry[]>}
 */
async function readAllDirectoryEntries(reader) {
  const allEntries = [];

  while (true) {
    const batch = await new Promise((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (!batch || batch.length === 0) {
      break;
    }
    allEntries.push(...batch);
  }

  return allEntries;
}

/**
 * Recursively traverse a WebKit FileSystemEntry tree and collect supported images.
 * @param {FileSystemEntry} entry
 * @param {string} prefix
 * @param {Array<{ file: File, relativePath: string, name: string }>} out
 * @returns {Promise<void>}
 */
async function traverseWebkitEntry(entry, prefix, out) {
  if (!entry || isIgnoredSegment(entry.name)) {
    return;
  }

  const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;

  if (entry.isFile) {
    if (EXCLUDED_EXTENSIONS.has(getExtension(entry.name))) {
      return;
    }

    const file = await entryToFile(entry);
    const name = file.name || entry.name;
    if (!isSupportedImageFile(name, file.type)) {
      return;
    }

    out.push({
      file,
      relativePath,
      name,
    });
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    const children = await readAllDirectoryEntries(reader);
    for (const child of children) {
      await traverseWebkitEntry(child, relativePath, out);
    }
  }
}

/**
 * Load supported image files from a Drag & Drop DataTransfer object.
 * Captures all webkitGetAsEntry() handles synchronously before any await.
 * @param {DataTransfer} dataTransfer
 * @returns {Promise<{ folderName: string, files: Array<{ file: File, relativePath: string, name: string }> }>}
 */
export async function loadFromDataTransfer(dataTransfer) {
  if (!dataTransfer) {
    return { folderName: 'Dropped files', files: [] };
  }

  // Must capture webkitGetAsEntry() synchronously before any await;
  // browsers clear DataTransferItemList after the current event turn.
  const entries = [];
  if (dataTransfer.items && dataTransfer.items.length > 0) {
    for (let i = 0; i < dataTransfer.items.length; i += 1) {
      const item = dataTransfer.items[i];
      if (!item || item.kind !== 'file') {
        continue;
      }
      if (typeof item.webkitGetAsEntry === 'function') {
        const entry = item.webkitGetAsEntry();
        if (entry) {
          entries.push(entry);
        }
      }
    }
  }

  if (entries.length === 0) {
    const fallback = loadFromFileList(dataTransfer.files);
    return {
      folderName: fallback.folderName === 'Selected files' ? 'Dropped files' : fallback.folderName,
      files: fallback.files,
    };
  }

  const files = [];
  for (const entry of entries) {
    await traverseWebkitEntry(entry, '', files);
  }
  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  const folderName =
    entries.length === 1 && entries[0].isDirectory ? entries[0].name : 'Dropped files';

  return { folderName, files };
}

/**
 * Strip directory segments from a filename to ensure a safe single path segment.
 * @param {string} rawName
 * @returns {string}
 */
function sanitizeExportFilename(rawName) {
  const base = String(rawName || '')
    .replace(/\\/g, '/')
    .split('/')
    .pop();
  return base && base.trim() ? base.trim() : 'image';
}

/**
 * Pick a unique filename in `usedLowerNames`, appending `-1`, `-2`, ... before the extension on collision.
 * @param {string} filename
 * @param {Set<string>} usedLowerNames
 * @returns {string}
 */
function resolveUniqueFilename(filename, usedLowerNames) {
  const cleanName = sanitizeExportFilename(filename);
  if (!usedLowerNames.has(cleanName.toLowerCase())) {
    usedLowerNames.add(cleanName.toLowerCase());
    return cleanName;
  }

  const dotIndex = cleanName.lastIndexOf('.');
  const stem = dotIndex > 0 ? cleanName.slice(0, dotIndex) : cleanName;
  const ext = dotIndex > 0 ? cleanName.slice(dotIndex) : '';

  let counter = 1;
  while (true) {
    const candidate = `${stem}-${counter}${ext}`;
    const lower = candidate.toLowerCase();
    if (!usedLowerNames.has(lower)) {
      usedLowerNames.add(lower);
      return candidate;
    }
    counter += 1;
  }
}

/**
 * Copy a list of file entries into a user-selected directory using the File System Access API.
 * Deduplicates name collisions (including against existing files in the target directory)
 * using `-1`, `-2`, ... suffixes before the extension.
 * Returns null if the user cancels the directory picker.
 * @param {Array<{ file?: File, name?: string }>} entries
 * @returns {Promise<{ exported: number, skipped: number } | null>}
 */
export async function exportFilesToDirectory(entries) {
  if (!isFileSystemAccessSupported()) {
    throw new Error('File System Access API is not supported in this browser.');
  }

  let targetDir;
  try {
    targetDir = await window.showDirectoryPicker({ mode: 'readwrite' });
  } catch (err) {
    if (err?.name === 'AbortError') {
      return null;
    }
    throw err;
  }

  const usedLowerNames = new Set();
  if (typeof targetDir.keys === 'function') {
    for await (const existingName of targetDir.keys()) {
      usedLowerNames.add(existingName.toLowerCase());
    }
  }

  let exported = 0;
  let skipped = 0;

  for (const entry of entries || []) {
    const file = entry?.file;
    if (!file) {
      skipped += 1;
      continue;
    }

    const desiredName = entry.name || file.name || 'image';
    const targetName = resolveUniqueFilename(desiredName, usedLowerNames);

    try {
      const destHandle = await targetDir.getFileHandle(targetName, { create: true });
      const writable = await destHandle.createWritable();
      try {
        await writable.write(file);
        await writable.close();
      } catch (writeErr) {
        if (typeof writable.abort === 'function') {
          await writable.abort().catch(() => {});
        }
        throw writeErr;
      }
      exported += 1;
    } catch (err) {
      if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
        throw err;
      }
      skipped += 1;
    }
  }

  return { exported, skipped };
}
