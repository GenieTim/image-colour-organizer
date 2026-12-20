<script>
	import { rgbToHex } from './utils/colourUtil.js';

	let {
		entry,
		hasPrev = false,
		hasNext = false,
		onClose,
		onPrev,
		onNext,
		onToggleHeart,
		onPickColor,
	} = $props();

	let fullResUrl = $state('');
	let copied = $state(false);
	let pickedHex = $state('');
	let dialogEl = $state(null);

	let copyTimer = null;
	let pickTimer = null;

	$effect(() => {
		const file = entry?.file;
		copied = false;
		pickedHex = '';
		if (!file) {
			fullResUrl = '';
			return;
		}
		const url = URL.createObjectURL(file);
		fullResUrl = url;
		return () => {
			URL.revokeObjectURL(url);
		};
	});

	$effect(() => {
		if (dialogEl) {
			dialogEl.focus({ preventScroll: true });
		}
	});

	$effect(() => {
		return () => {
			if (copyTimer) clearTimeout(copyTimer);
			if (pickTimer) clearTimeout(pickTimer);
		};
	});

	function formatBytes(bytes) {
		if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
			return 'Unknown';
		}
		if (bytes === 0) return '0 B';
		const units = ['B', 'KB', 'MB', 'GB', 'TB'];
		const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
		const value = bytes / 1024 ** exp;
		return `${exp === 0 ? value : value.toFixed(value >= 100 ? 0 : 1)} ${units[exp]}`;
	}

	function handleKeydown(event) {
		if (event.key === 'Escape') {
			event.preventDefault();
			onClose?.();
		} else if (event.key === 'ArrowLeft' && hasPrev) {
			event.preventDefault();
			onPrev?.();
		} else if (event.key === 'ArrowRight' && hasNext) {
			event.preventDefault();
			onNext?.();
		}
	}

	function handleBackdropClick(event) {
		if (event.target === event.currentTarget) {
			onClose?.();
		}
	}

	async function handleCopyPath() {
		try {
			await navigator.clipboard.writeText(entry.relativePath);
			copied = true;
			if (copyTimer) clearTimeout(copyTimer);
			copyTimer = setTimeout(() => {
				copied = false;
			}, 1800);
		} catch {
			copied = false;
		}
	}

	function handleSwatchClick(colour, hex) {
		onPickColor?.(colour);
		pickedHex = hex;
		if (pickTimer) clearTimeout(pickTimer);
		pickTimer = setTimeout(() => {
			pickedHex = '';
		}, 1800);
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<div class="lightbox-backdrop" role="presentation" onclick={handleBackdropClick}>
	<div
		bind:this={dialogEl}
		class="lightbox-dialog"
		role="dialog"
		aria-modal="true"
		aria-label={entry.relativePath}
		tabindex="-1"
	>
		<div class="lightbox-stage">
			{#if fullResUrl}
				<img
					src={fullResUrl}
					alt={entry.relativePath}
					class="lightbox-img"
				/>
			{/if}

			<button
				type="button"
				class="lightbox-nav-btn prev"
				onclick={() => onPrev?.()}
				disabled={!hasPrev}
				aria-label="Previous image"
				title="Previous image (←)"
			>
				‹
			</button>

			<button
				type="button"
				class="lightbox-nav-btn next"
				onclick={() => onNext?.()}
				disabled={!hasNext}
				aria-label="Next image"
				title="Next image (→)"
			>
				›
			</button>
		</div>

		<aside class="lightbox-sidebar">
			<div class="lightbox-header">
				<h2 class="lightbox-path">{entry.relativePath}</h2>
				<button
					type="button"
					class="lightbox-close-btn"
					onclick={() => onClose?.()}
					aria-label="Close preview"
					title="Close (Esc)"
				>
					×
				</button>
			</div>

			<dl class="lightbox-meta">
				<dt>Resolution</dt>
				<dd>
					{#if entry.width > 0 && entry.height > 0}
						{entry.width} × {entry.height}
					{:else}
						Unknown
					{/if}
				</dd>

				<dt>Size</dt>
				<dd>{formatBytes(entry.size)}</dd>
			</dl>

			{#if entry.palette && entry.palette.length > 0}
				<div>
					<h3 class="lightbox-section-title">Dominant Palette</h3>
					<div class="lightbox-swatches">
						{#each entry.palette as colour, index (index)}
							<button
								type="button"
								class="lightbox-swatch-btn"
								title={rgbToHex(colour)}
								onclick={() => handleSwatchClick(colour, rgbToHex(colour))}
							>
								<span
									class="lightbox-swatch-chip"
									style={`background-color: ${rgbToHex(colour)}`}
								></span>
								<span class="mono">{rgbToHex(colour)}</span>
								<span class="lightbox-swatch-hint">
									{pickedHex === rgbToHex(colour) ? 'Filtered!' : 'Filter'}
								</span>
							</button>
						{/each}
					</div>
				</div>
			{/if}

			<div class="lightbox-actions">
				<button
					type="button"
					class="btn"
					onclick={() => onToggleHeart?.(entry)}
					aria-pressed={entry.hearted}
				>
					<span>{#if entry.hearted}❤️{:else}♡{/if}</span>
					<span>{entry.hearted ? 'Hearted' : 'Add to Favorites'}</span>
				</button>

				<button type="button" class="btn" onclick={handleCopyPath}>
					{copied ? 'Copied!' : 'Copy Path'}
				</button>
			</div>
		</aside>
	</div>
</div>
