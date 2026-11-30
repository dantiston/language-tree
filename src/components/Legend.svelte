<script lang="ts">
  import { AREA_SWATCH, AES_ALPHA, AES_LABELS, VITALITY_COLORS } from '../lib/colors';
  import { branchWidth, speakerWidth, leafRadius, type LayoutMode, type WidthBy } from '../lib/layout';
  import type { ColorBy } from '../lib/renderer';

  let { areas, mode, widthBy, colorBy }: { areas: string[]; mode: LayoutMode; widthBy: WidthBy; colorBy: ColorBy } = $props();

  // open on first visit; afterwards remember the viewer's choice
  const KEY = 'language-tree:legend';
  let open = $state(readPref());
  function readPref() {
    try {
      return localStorage.getItem(KEY) !== 'closed';
    } catch {
      return true;
    }
  }
  $effect(() => {
    try {
      localStorage.setItem(KEY, open ? 'open' : 'closed');
    } catch {
      /* storage unavailable */
    }
  });

  // legend glyphs are drawn at 0.5× world scale
  const S = 0.5;
  const trunks = $derived(
    widthBy === 'speakers'
      ? { w: [1e6, 1e8, 1e9, 3.3e9].map((s) => speakerWidth(s) * S), label: '1M · 100M · 1B · 3.3B' }
      : { w: [1, 30, 300, 1400].map((n) => branchWidth(n) * S), label: '1 · 30 · 300 · 1,400' },
  );
  const leaves = [1e7, 1e8, 1e9].map((s) => leafRadius(s) * S * 1.4);
  // blossoms and map dots at their real on-screen size (renderer: 9 px per √(100 M speakers))
  const px = (s: number) => Math.max(1.8, 9 * Math.sqrt(s / 1e8));
  const blossoms = [1e7, 1e8, 5e8].map((s, k) => ({ r: px(s), x: [6, 20, 54][k] }));
  const dots = [1e6, 1e7, 1e8, 5e8].map((s, k) => ({ r: px(s), x: [4, 13, 29, 58][k] }));
  const BARK = 'hsl(28 26% 50%)';
  const LEAF = 'hsl(130 58% 52%)';
  const leaf = (x: number, y: number, r: number) => {
    const L = 2.4 * r, W = 1.05 * r;
    return `M${x},${y} Q${x + W},${y - L / 2} ${x},${y - L} Q${x - W},${y - L / 2} ${x},${y}Z`;
  };
  const puff = (cx: number, cy: number, r: number) =>
    [0, 1, 2, 3, 4].map((j) => {
      const th = (j * Math.PI * 2) / 5 - Math.PI / 2;
      return { x: cx + Math.cos(th) * r * 0.48, y: cy + Math.sin(th) * r * 0.48, r: r * 0.46 };
    });
</script>

<div class="legend" class:open>
  <button class="toggle" onclick={() => (open = !open)} aria-expanded={open}>
    {open ? 'Hide key' : 'Key'}
  </button>
  {#if open}
    <div class="body">
      {#if mode === 'map'}
        <div class="row">
          <svg width="78" height="40" aria-hidden="true">
            {#each dots as d}
              <circle cx={d.x + d.r} cy={38 - d.r} r={d.r} fill={LEAF} fill-opacity={d.r >= 5 ? 0.5 : 0.9} stroke={LEAF} stroke-width="1" />
            {/each}
          </svg>
          <div><b>Dot</b> = one language; area = native speakers<br /><small>1M · 10M · 100M · 500M</small></div>
        </div>
        <div class="row">
          <svg width="78" height="14" aria-hidden="true"><circle cx="39" cy="7" r="4" fill="none" stroke={LEAF} stroke-opacity="0.85" /></svg>
          <div><b>Ring</b> = no speaker data, or extinct</div>
        </div>
        <p class="note">
          Each dot is the language's traditional location in Glottolog, not where all its speakers live: Spanish sits in Spain, English in England.
        </p>
        {#if colorBy === 'vitality'}
          <div class="areas">
            {#each AES_LABELS as a, k}
              <span><i style:background={VITALITY_COLORS[k]}></i>{k === 0 ? 'No data' : a}</span>
            {/each}
          </div>
        {:else}
          <div class="areas">
            {#if colorBy === 'family'}<span class="cap">Colour = family, in shades of its region:</span>{/if}
            {#each areas.slice(0, 6) as a, k}
              <span><i style:background={AREA_SWATCH[k]}></i>{a}</span>
            {/each}
          </div>
        {/if}
      {:else}
        <div class="row">
          <svg width="78" height="40" aria-hidden="true">
            {#each trunks.w as w, k}
              <line x1={8 + k * 18 + (k === 3 ? 8 : 0)} y1="38" x2={8 + k * 18 + (k === 3 ? 8 : 0)} y2={30 - k * 7} stroke={BARK} stroke-width={Math.max(0.8, w)} stroke-linecap="round" />
            {/each}
          </svg>
          <div>
            <b>Trunk &amp; branch thickness</b> = {widthBy === 'speakers' ? 'native speakers' : 'number of languages'}<br /><small>{trunks.label}</small>
          </div>
        </div>
        {#if widthBy === 'speakers'}
          <div class="row">
            <svg width="78" height="14" aria-hidden="true"><line x1="10" y1="7" x2="68" y2="7" stroke={BARK} stroke-opacity="0.45" stroke-width="1.5" stroke-dasharray="3 3" /></svg>
            <div><b>Pale, dashed</b> = no speaker data for that branch</div>
          </div>
        {/if}
        <div class="row">
          <svg width="78" height="46" aria-hidden="true">
            {#each leaves as r, k}
              <path d={leaf([10, 30, 58][k], 44, r)} fill={LEAF} fill-opacity="0.9" />
            {/each}
          </svg>
          <div><b>Leaf size</b> = native speakers of a language<br /><small>10M · 100M · 1B</small></div>
        </div>
        <div class="row">
          <svg width="78" height="44" aria-hidden="true">
            {#each blossoms as b}
              <circle cx={b.x} cy={42 - b.r} r={b.r} fill={LEAF} fill-opacity="0.9" stroke="hsl(130 70% 72%)" stroke-opacity="0.75" stroke-width="1.2" />
            {/each}
          </svg>
          <div><b>Blossom</b> = a leaf seen from afar: the same size on screen at any zoom, so big languages stand out even when everything is open<br /><small>10M · 100M · 500M</small></div>
        </div>
        <div class="row">
          <svg width="78" height="34" aria-hidden="true">
            <line x1="39" y1="34" x2="39" y2="18" stroke={BARK} stroke-width="3" stroke-linecap="round" />
            <circle cx="39" cy="14" r="6" fill={LEAF} fill-opacity="0.9" />
            {#each puff(39, 14, 11) as c}<circle cx={c.x} cy={c.y} r={c.r} fill={LEAF} fill-opacity="0.9" />{/each}
          </svg>
          <div>
            <b>Canopy</b> = a closed branch;
            {#if widthBy === 'speakers'}size = number of languages.{:else}all its leaves together (more languages or more speakers = bigger).{/if}
            Click to grow it.
          </div>
        </div>
        <div class="row">
          <svg width="78" height="24" aria-hidden="true">
            {#each [1, 3, 5] as a, k}
              <path d={leaf(10 + k * 20, 22, 7)} fill={LEAF} fill-opacity={AES_ALPHA[a]} />
            {/each}
            <path d={leaf(70, 22, 7)} fill="none" stroke={LEAF} stroke-opacity="0.8" />
          </svg>
          <div><b>Leaf fill</b> = vitality <small>(safe → nearly extinct; outline = extinct / no data)</small></div>
        </div>
        <div class="areas">
          {#each areas.slice(0, 6) as a, k}
            <span><i style:background={AREA_SWATCH[k]}></i>{a}</span>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .legend {
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 12px;
    backdrop-filter: blur(12px);
    font-size: 12.5px;
    color: var(--text);
    max-width: 310px;
  }
  .toggle {
    background: none;
    border: 0;
    color: var(--muted);
    font: inherit;
    font-size: 12px;
    padding: 7px 12px;
    cursor: pointer;
    width: 100%;
    text-align: left;
  }
  .toggle:hover {
    color: var(--text);
  }
  .body {
    padding: 0 12px 12px;
    display: grid;
    gap: 8px;
  }
  .row {
    display: flex;
    gap: 10px;
    align-items: center;
    line-height: 1.35;
  }
  .row svg {
    flex: none;
  }
  small,
  .note {
    color: var(--muted);
  }
  .note {
    margin: 0;
    font-size: 12px;
    line-height: 1.4;
  }
  .areas {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 10px;
    padding-top: 6px;
    border-top: 1px solid var(--line);
  }
  .areas span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--muted);
  }
  .areas .cap {
    width: 100%;
  }
  .areas i {
    width: 9px;
    height: 9px;
    border-radius: 50%;
  }
</style>
