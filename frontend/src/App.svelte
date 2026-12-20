<script>
	import { onDestroy, onMount } from 'svelte';
	import GridImageElement from './GridImageElement.svelte';
	import Lightbox from './Lightbox.svelte';
	import {
		clearLastDirectoryHandle,
		clearThumbnailCache,
		getCacheStats,
		getFavoriteSet,
		getLastDirectoryHandle,
		saveLastDirectoryHandle,
		setFavorite,
	} from './utils/cacheStore.js';
	import {
		hexToRgb,
		minPaletteDeltaE,
		rgb2lab,
		rgbToHex,
	} from './utils/colourUtil.js';
	import {
		exportFilesToDirectory,
		isFileSystemAccessSupported,
		loadFromDataTransfer,
		loadFromFileList,
		pickDirectoryWithFSAPI,
		readDirectoryHandle,
	} from './utils/fileLoader.js';
	import { indexFiles } from './utils/workerPool.js';

	const fsApiSupported = isFileSystemAccessSupported();

	let entries = $state([]);
	let folderName = $state('');
	let lastDir = $state.raw(null);
	let lastDirError = $state('');

	let indexing = $state(false);
	let progress = $state({ completed: 0, total: 0, fromCache: 0, failed: 0 });
	let isDragOver = $state(false);
	let dragDepth = 0;

	let filterColour = $state(false);
	let targetHex = $state('#b01bcf');
	let allowedColourDifference = $state(12.2);
	let sortMode = $state('name');
	let searchQuery = $state('');
	let heartedOnly = $state(false);

	let selectedEntryId = $state(null);

	let cacheStats = $state({
		entryCount: 0,
		storageUsedBytes: null,
		storageQuotaBytes: null,
		thumbnailBackend: 'cache-api',
	});

	let statusMessage = $state('');
	let statusIsError = $state(false);
	let toastMessage = $state('');

	let folderInputEl = $state(null);
	let filesInputEl = $state(null);

	let abortController = null;
	let activeRunId = 0;
	let trackedUrls = [];
	let toastTimer = null;

	let targetLab = $derived(rgb2lab(hexToRgb(targetHex)));

	let heartedCount = $derived(
		entries.reduce((count, entry) => count + (entry.hearted ? 1 : 0), 0),
	);

	let filteredEntries = $derived.by(() => {
		const query = searchQuery.trim().toLowerCase();
		const needsDistance = filterColour || sortMode === 'colour';
		const results = [];

		for (const entry of entries) {
			if (heartedOnly && !entry.hearted) continue;

			if (query) {
				const matchesPath = entry.relativePath.toLowerCase().includes(query);
				const matchesName = entry.name.toLowerCase().includes(query);
				if (!matchesPath && !matchesName) continue;
			}

			let distance = Infinity;
			if (needsDistance) {
				distance =
					entry.palette && entry.palette.length > 0
						? minPaletteDeltaE(targetLab, entry.palette)
						: Infinity;
			}

			if (filterColour && distance > allowedColourDifference) {
				continue;
			}

			results.push({ entry, distance });
		}

		results.sort((a, b) => {
			if (sortMode === 'colour') {
				if (a.distance !== b.distance) return a.distance - b.distance;
			} else if (sortMode === 'hearted') {
				if (a.entry.hearted !== b.entry.hearted) {
					return a.entry.hearted ? -1 : 1;
				}
			}
			return a.entry.relativePath.localeCompare(b.entry.relativePath, undefined, {
				numeric: true,
				sensitivity: 'base',
			});
		});

		return results.map((item) => item.entry);
	});

	let selectedIndex = $derived(
		selectedEntryId === null
			? -1
			: filteredEntries.findIndex((entry) => entry.id === selectedEntryId),
	);

	let selectedEntry = $derived(
		selectedIndex >= 0 ? filteredEntries[selectedIndex] : null,
	);

	let progressPercent = $derived(
		progress.total > 0
			? Math.min(100, Math.round((progress.completed / progress.total) * 100))
			: 0,
	);

	function formatBytes(bytes) {
		if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
			return null;
		}
		if (bytes === 0) return '0 B';
		const units = ['B', 'KB', 'MB', 'GB', 'TB'];
		const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
		const value = bytes / 1024 ** exp;
		return `${exp === 0 ? value : value.toFixed(value >= 100 ? 0 : 1)} ${units[exp]}`;
	}

	function showToast(message) {
		toastMessage = message;
		if (toastTimer) clearTimeout(toastTimer);
		toastTimer = setTimeout(() => {
			toastMessage = '';
		}, 2800);
	}

	function setStatus(message, isError = false) {
		statusMessage = message;
		statusIsError = isError;
	}

	function revokeAllTrackedUrls() {
		for (const url of trackedUrls) {
			if (url) {
				try {
					URL.revokeObjectURL(url);
				} catch {
					// ignore invalid URLs
				}
			}
		}
		trackedUrls = [];
	}

	async function refreshCacheStats() {
		try {
			cacheStats = await getCacheStats();
		} catch (err) {
			console.warn('Could not read cache stats:', err);
		}
	}

	onMount(async () => {
		const [savedDir] = await Promise.all([
			getLastDirectoryHandle().catch(() => null),
			refreshCacheStats(),
		]);
		if (savedDir && savedDir.handle) {
			lastDir = savedDir;
		}
	});

	onDestroy(() => {
		activeRunId += 1;
		if (abortController) {
			abortController.abort();
			abortController = null;
		}
		if (toastTimer) clearTimeout(toastTimer);
		revokeAllTrackedUrls();
	});

	async function startIndexing(loadedFiles, nextFolderName) {
		const runId = ++activeRunId;
		if (abortController) {
			abortController.abort();
			abortController = null;
		}

		revokeAllTrackedUrls();
		entries = [];
		selectedEntryId = null;
		folderName = nextFolderName || '';
		setStatus('');
		lastDirError = '';

		if (!loadedFiles || loadedFiles.length === 0) {
			indexing = false;
			progress = { completed: 0, total: 0, fromCache: 0, failed: 0 };
			setStatus('No supported image files found.');
			return;
		}

		const controller = new AbortController();
		abortController = controller;
		indexing = true;
		progress = { completed: 0, total: loadedFiles.length, fromCache: 0, failed: 0 };

		const seenIndexById = new Map();
		let favoriteSet = new Set();

		try {
			favoriteSet = await getFavoriteSet();
		} catch (err) {
			console.warn('Could not load favorites:', err);
		}

		if (runId !== activeRunId || controller.signal.aborted) {
			return;
		}

		try {
			await indexFiles(loadedFiles, {
				colourCount: 5,
				maxThumbSize: 400,
				signal: controller.signal,
				workerUrl: './build/indexer.worker.js',
				favoriteSet,
				onEntry: (entry) => {
					if (runId !== activeRunId || controller.signal.aborted) {
						if (entry?.thumbnailUrl) URL.revokeObjectURL(entry.thumbnailUrl);
						return;
					}
					if (entry.thumbnailUrl) {
						trackedUrls.push(entry.thumbnailUrl);
					}
					const existingIdx = seenIndexById.get(entry.id);
					if (existingIdx !== undefined) {
						const oldUrl = entries[existingIdx]?.thumbnailUrl;
						if (oldUrl && oldUrl !== entry.thumbnailUrl) {
							try {
								URL.revokeObjectURL(oldUrl);
							} catch {
								// ignore
							}
						}
						entries[existingIdx] = entry;
					} else {
						seenIndexById.set(entry.id, entries.length);
						entries.push(entry);
					}
				},
				onProgress: (nextProgress) => {
					if (runId !== activeRunId) return;
					progress = nextProgress;
				},
			});

			if (runId === activeRunId) {
				showToast(
					`Indexed ${progress.completed} image${progress.completed === 1 ? '' : 's'}${progress.fromCache > 0 ? ` (${progress.fromCache} cached)` : ''}`,
				);
			}
		} catch (err) {
			if (runId === activeRunId) {
				if (err?.name === 'AbortError' || controller.signal.aborted) {
					showToast('Indexing cancelled.');
				} else {
					console.error('Indexing failed:', err);
					setStatus(`Indexing failed: ${err?.message || 'Unexpected error'}`, true);
				}
			}
		} finally {
			if (runId === activeRunId) {
				indexing = false;
				abortController = null;
				refreshCacheStats();
			}
		}
	}

	function cancelIndexing() {
		if (abortController) {
			abortController.abort();
		}
	}

	async function handleChooseFolder() {
		if (fsApiSupported) {
			try {
				const result = await pickDirectoryWithFSAPI();
				if (!result) return;
				lastDirError = '';
				try {
					await saveLastDirectoryHandle(result.handle, result.folderName);
					lastDir = { handle: result.handle, folderName: result.folderName };
				} catch (err) {
					console.warn('Could not persist directory handle:', err);
				}
				await startIndexing(result.files, result.folderName);
			} catch (err) {
				if (err?.name === 'AbortError') return;
				console.error('Folder selection failed:', err);
				setStatus(`Could not open folder: ${err?.message || 'Access denied'}`, true);
			}
		} else {
			folderInputEl?.click();
		}
	}

	function handleChooseFiles() {
		filesInputEl?.click();
	}

	async function handleReopenLastFolder() {
		if (!lastDir?.handle) return;
		lastDirError = '';
		try {
			const result = await readDirectoryHandle(lastDir.handle, true);
			await startIndexing(result.files, result.folderName || lastDir.folderName);
		} catch (err) {
			console.warn('Failed to reopen last folder:', err);
			lastDirError =
				err?.name === 'NotAllowedError'
					? `Permission was denied for "${lastDir.folderName}". Choose the folder again or clear the saved shortcut.`
					: `Could not reopen "${lastDir.folderName}". It may have been moved or deleted.`;
		}
	}

	async function handleForgetLastDir() {
		try {
			await clearLastDirectoryHandle();
		} catch (err) {
			console.warn('Could not clear saved directory handle:', err);
		}
		lastDir = null;
		lastDirError = '';
	}

	async function handleFolderInputChange(event) {
		const input = event.currentTarget;
		const fileList = input.files;
		if (!fileList || fileList.length === 0) return;
		const result = loadFromFileList(fileList);
		input.value = '';
		await startIndexing(result.files, result.folderName);
	}

	async function handleFilesInputChange(event) {
		const input = event.currentTarget;
		const fileList = input.files;
		if (!fileList || fileList.length === 0) return;
		const result = loadFromFileList(fileList);
		input.value = '';
		await startIndexing(result.files, result.folderName);
	}

	function handleDragEnter(event) {
		event.preventDefault();
		dragDepth += 1;
		isDragOver = true;
	}

	function handleDragOver(event) {
		event.preventDefault();
		if (event.dataTransfer) {
			event.dataTransfer.dropEffect = 'copy';
		}
		isDragOver = true;
	}

	function handleDragLeave(event) {
		event.preventDefault();
		dragDepth = Math.max(0, dragDepth - 1);
		if (dragDepth === 0) {
			isDragOver = false;
		}
	}

	async function handleDrop(event) {
		event.preventDefault();
		dragDepth = 0;
		isDragOver = false;
		if (!event.dataTransfer) return;
		try {
			const result = await loadFromDataTransfer(event.dataTransfer);
			if (!result.files || result.files.length === 0) {
				setStatus('No supported image files found in dropped items.');
				return;
			}
			await startIndexing(result.files, result.folderName);
		} catch (err) {
			console.error('Drop handling failed:', err);
			setStatus(`Could not read dropped files: ${err?.message || 'Unknown error'}`, true);
		}
	}

	async function handleToggleHeart(entry) {
		const next = !entry.hearted;
		entries = entries.map((item) =>
			item.id === entry.id ? { ...item, hearted: next } : item,
		);
		try {
			await setFavorite(entry.relativePath, next);
		} catch (err) {
			console.warn('Could not persist favorite:', err);
			setStatus('Could not save favorite status to browser storage.', true);
		}
	}

	function handlePickColor(rgb) {
		targetHex = rgbToHex(rgb);
		filterColour = true;
		showToast(`Filtering by ${targetHex}`);
	}

	function handleOpenLightbox(entry) {
		selectedEntryId = entry.id;
	}

	function handleCloseLightbox() {
		selectedEntryId = null;
	}

	function handlePrevImage() {
		if (selectedIndex > 0) {
			selectedEntryId = filteredEntries[selectedIndex - 1].id;
		}
	}

	function handleNextImage() {
		if (selectedIndex >= 0 && selectedIndex < filteredEntries.length - 1) {
			selectedEntryId = filteredEntries[selectedIndex + 1].id;
		}
	}

	async function handleCopyPaths() {
		if (filteredEntries.length === 0) return;
		const text = filteredEntries.map((entry) => entry.relativePath).join('\n');
		try {
			await navigator.clipboard.writeText(text);
			showToast(
				`Copied ${filteredEntries.length} path${filteredEntries.length === 1 ? '' : 's'} to clipboard.`,
			);
		} catch {
			setStatus('Could not access clipboard. Check browser permissions.', true);
		}
	}

	function handleExportJson() {
		if (filteredEntries.length === 0) return;
		const payload = filteredEntries.map((entry) => ({
			relativePath: entry.relativePath,
			name: entry.name,
			size: entry.size,
			lastModified: entry.lastModified,
			width: entry.width,
			height: entry.height,
			palette: entry.palette,
			hearted: entry.hearted,
		}));
		const blob = new Blob([JSON.stringify(payload, null, 2)], {
			type: 'application/json',
		});
		const url = URL.createObjectURL(blob);
		const link = document.createElement('a');
		link.href = url;
		link.download = 'image-colour-export.json';
		document.body.appendChild(link);
		link.click();
		link.remove();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
		showToast(`Exported ${payload.length} entries as JSON.`);
	}

	async function handleCopyToFolder() {
		if (filteredEntries.length === 0 || !fsApiSupported) return;
		try {
			const result = await exportFilesToDirectory(filteredEntries);
			if (!result) return;
			const skippedText = result.skipped > 0 ? `, ${result.skipped} skipped` : '';
			showToast(`Copied ${result.exported} image${result.exported === 1 ? '' : 's'}${skippedText}.`);
		} catch (err) {
			if (err?.name === 'AbortError') return;
			console.error('Export to folder failed:', err);
			setStatus(`Export failed: ${err?.message || 'Could not write files'}`, true);
		}
	}

	async function handleClearCache() {
		try {
			await clearThumbnailCache();
			await refreshCacheStats();
			showToast('Thumbnail cache cleared. Favorites preserved.');
		} catch (err) {
			console.error('Failed to clear cache:', err);
			setStatus(`Could not clear cache: ${err?.message || 'Unknown error'}`, true);
		}
	}

	function resetFilters() {
		filterColour = false;
		heartedOnly = false;
		searchQuery = '';
		allowedColourDifference = 12.2;
		sortMode = 'name';
	}
</script>

<div class="app-shell">
	<header class="app-header">
		<div class="app-title-group">
			<h1 class="app-title">Image Colour Organizer</h1>
			{#if folderName}
				<span class="folder-label">Current source: {folderName}</span>
			{/if}
		</div>
		<div class="privacy-badge">
			<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
				<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
				<path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
			</svg>
			<span>100% local — your images never leave your browser.</span>
		</div>
	</header>

	<input
		bind:this={folderInputEl}
		type="file"
		class="hidden-input"
		webkitdirectory
		multiple
		accept="image/*"
		onchange={handleFolderInputChange}
	/>
	<input
		bind:this={filesInputEl}
		type="file"
		class="hidden-input"
		multiple
		accept="image/*"
		onchange={handleFilesInputChange}
	/>

	<div
		class={['dropzone', { compact: entries.length > 0 || indexing, 'drag-over': isDragOver }]}
		role="region"
		aria-label="Folder and file dropzone"
		ondragenter={handleDragEnter}
		ondragover={handleDragOver}
		ondragleave={handleDragLeave}
		ondrop={handleDrop}
	>
		<div>
			{#if entries.length === 0 && !indexing}
				<h2 class="dropzone-title">Drop a folder or images here</h2>
				<p class="dropzone-subtitle">
					Select a local folder to index dominant colour palettes right in your browser.
				</p>
			{:else}
				<p class="dropzone-subtitle">
					Drop another folder or images to replace the current view.
				</p>
			{/if}
		</div>

		<div class="dropzone-actions">
			<button type="button" class="btn btn-primary" onclick={handleChooseFolder}>
				Choose Folder
			</button>
			<button type="button" class="btn" onclick={handleChooseFiles}>
				Choose Files
			</button>

			{#if lastDir}
				<div class="reopen-group">
					<button type="button" class="btn btn-sm" onclick={handleReopenLastFolder}>
						Reopen <strong>{lastDir.folderName}</strong>
					</button>
					<button
						type="button"
						class="btn btn-sm btn-ghost"
						onclick={handleForgetLastDir}
						title="Forget saved folder"
						aria-label={`Forget saved folder ${lastDir.folderName}`}
					>
						×
					</button>
				</div>
			{/if}
		</div>
	</div>

	{#if lastDirError}
		<div class="status-banner" role="alert">
			<span>{lastDirError}</span>
			<div class="status-banner-actions">
				<button type="button" class="btn btn-sm" onclick={handleForgetLastDir}>
					Clear Saved Folder
				</button>
				<button
					type="button"
					class="btn btn-sm btn-ghost"
					onclick={() => (lastDirError = '')}
					aria-label="Dismiss message"
				>
					×
				</button>
			</div>
		</div>
	{/if}

	{#if statusMessage}
		<div class={['status-banner', { error: statusIsError }]} role={statusIsError ? 'alert' : 'status'}>
			<span>{statusMessage}</span>
			<button
				type="button"
				class="btn btn-sm btn-ghost"
				onclick={() => (statusMessage = '')}
				aria-label="Dismiss message"
			>
				×
			</button>
		</div>
	{/if}

	{#if indexing}
		<section class="progress-panel" aria-live="polite">
			<div class="progress-header">
				<span class="progress-text">
					Indexed {progress.completed} / {progress.total} images ({progress.fromCache} from cache){#if progress.failed > 0}
						<span class="progress-failed"> · {progress.failed} failed</span>
					{/if}
				</span>
				<button type="button" class="btn btn-sm btn-danger" onclick={cancelIndexing}>
					Cancel
				</button>
			</div>
			<div
				class="progress-track"
				role="progressbar"
				aria-valuemin="0"
				aria-valuemax={progress.total}
				aria-valuenow={progress.completed}
			>
				<div class="progress-fill" style={`width: ${progressPercent}%`}></div>
			</div>
		</section>
	{/if}

	<section class="toolbar" aria-label="Filter, sort, and export controls">
		<div class="toolbar-row">
			<label class="checkbox-label">
				<input type="checkbox" bind:checked={filterColour} />
				<span>Filter colour</span>
			</label>

			<div class="color-input-wrap">
				<input
					type="color"
					class="color-input"
					aria-label="Target colour"
					bind:value={targetHex}
					oninput={() => {
						filterColour = true;
					}}
				/>
				<span class="mono">{targetHex}</span>
			</div>

			<div class="range-wrap">
				<label class="range-label" for="delta-e-range">ΔE</label>
				<input
					id="delta-e-range"
					type="range"
					class="range-input"
					min="0"
					max="60"
					step="0.5"
					bind:value={allowedColourDifference}
				/>
				<span class="range-value">{Number(allowedColourDifference).toFixed(1)}</span>
			</div>

			<div class="control-group">
				<label class="sr-only" for="sort-select">Sort images</label>
				<select id="sort-select" class="select-input" bind:value={sortMode}>
					<option value="name">Name (A–Z)</option>
					<option value="colour">Closest to colour</option>
					<option value="hearted">Hearted first</option>
				</select>
			</div>

			<div class="control-group">
				<label class="sr-only" for="search-input">Search filename or path</label>
				<input
					id="search-input"
					type="search"
					class="text-input"
					placeholder="Search name or path…"
					bind:value={searchQuery}
				/>
			</div>

			<label class="checkbox-label">
				<input type="checkbox" bind:checked={heartedOnly} />
				<span>Only hearted ({heartedCount})</span>
			</label>
		</div>

		<div class="toolbar-row toolbar-row-bottom">
			<span class="count-readout">
				Showing {filteredEntries.length} of {entries.length} image{entries.length === 1 ? '' : 's'}
			</span>

			<div class="export-actions">
				<button
					type="button"
					class="btn btn-sm"
					disabled={filteredEntries.length === 0}
					onclick={handleCopyPaths}
				>
					Copy Paths
				</button>
				<button
					type="button"
					class="btn btn-sm"
					disabled={filteredEntries.length === 0}
					onclick={handleExportJson}
				>
					Export JSON
				</button>
				{#if fsApiSupported}
					<button
						type="button"
						class="btn btn-sm"
						disabled={filteredEntries.length === 0}
						onclick={handleCopyToFolder}
					>
						Copy to Folder…
					</button>
				{/if}
			</div>
		</div>
	</section>

	{#if filteredEntries.length > 0}
		<main class="image-grid">
			{#each filteredEntries as entry (entry.id)}
				<GridImageElement
					{entry}
					onToggleHeart={handleToggleHeart}
					onOpen={handleOpenLightbox}
					onPickColor={handlePickColor}
				/>
			{/each}
		</main>
	{:else if entries.length > 0}
		<div class="empty-state">
			<p>No images match the current filters.</p>
			<button type="button" class="btn btn-sm" onclick={resetFilters}>
				Reset Filters
			</button>
		</div>
	{/if}

	<footer class="cache-footer">
		<div class="cache-stats">
			<span class="cache-badge">
				{cacheStats.thumbnailBackend === 'cache-api' ? 'Cache API' : 'IndexedDB'}
			</span>
			<span>
				{cacheStats.entryCount} cached entr{cacheStats.entryCount === 1 ? 'y' : 'ies'}
			</span>
			{#if formatBytes(cacheStats.storageUsedBytes) !== null}
				<span>
					Storage used: {formatBytes(cacheStats.storageUsedBytes)}
					{#if formatBytes(cacheStats.storageQuotaBytes) !== null}
						/ {formatBytes(cacheStats.storageQuotaBytes)}
					{/if}
				</span>
			{/if}
		</div>
		<button type="button" class="btn btn-sm btn-danger" onclick={handleClearCache}>
			Clear Cache
		</button>
	</footer>
</div>

{#if selectedEntry}
	<Lightbox
		entry={selectedEntry}
		hasPrev={selectedIndex > 0}
		hasNext={selectedIndex < filteredEntries.length - 1}
		onClose={handleCloseLightbox}
		onPrev={handlePrevImage}
		onNext={handleNextImage}
		onToggleHeart={handleToggleHeart}
		onPickColor={handlePickColor}
	/>
{/if}

{#if toastMessage}
	<div class="toast" role="status" aria-live="polite">
		{toastMessage}
	</div>
{/if}
