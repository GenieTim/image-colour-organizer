<script>
	import { rgbToHex } from './utils/colourUtil.js';

	let { entry, onToggleHeart, onOpen, onPickColor } = $props();
</script>

<article class="image-card">
	<div class="card-media">
		<button
			type="button"
			class="card-img-btn"
			onclick={() => onOpen?.(entry)}
			aria-label={`Open preview for ${entry.relativePath}`}
		>
			<img
				src={entry.thumbnailUrl}
				alt={entry.relativePath}
				loading="lazy"
			/>
		</button>
		<button
			type="button"
			class={['heart-btn', { hearted: entry.hearted }]}
			onclick={() => onToggleHeart?.(entry)}
			aria-label={entry.hearted
				? `Remove ${entry.name} from favorites`
				: `Add ${entry.name} to favorites`}
			aria-pressed={entry.hearted}
			title={entry.hearted ? 'Remove from favorites' : 'Add to favorites'}
		>
			{#if entry.hearted}❤️{:else}♡{/if}
		</button>
	</div>

	<div class="card-body">
		<p class="card-filename" title={entry.relativePath}>{entry.name}</p>

		{#if entry.palette && entry.palette.length > 0}
			<div class="swatch-row" role="group" aria-label="Dominant colours">
				{#each entry.palette as colour, index (index)}
					<button
						type="button"
						class="swatch-btn"
						style={`background-color: ${rgbToHex(colour)}`}
						title={rgbToHex(colour)}
						aria-label={`Filter by colour ${rgbToHex(colour)}`}
						onclick={() => onPickColor?.(colour)}
					></button>
				{/each}
			</div>
		{/if}
	</div>
</article>
