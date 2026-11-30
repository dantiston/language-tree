<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { loadTree, loadLand, hasChildren, ancestors, type Tree } from './lib/tree';
  import { buildPalette, AES_LABELS, type Palette } from './lib/colors';
  import { buildIndex, search, type SearchIndex, type Resolved } from './lib/search';
  import { TreeRenderer, type ColorBy } from './lib/renderer';
  import type { LayoutMode, WidthBy } from './lib/layout';
  import { kindLabel, familyName, readHash, writeHash } from './lib/describe';
  import { fmtCount, plural } from './lib/format';
  import SearchBar from './components/SearchBar.svelte';
  import DetailsPanel from './components/DetailsPanel.svelte';
  import Legend from './components/Legend.svelte';

  const base = import.meta.env.BASE_URL;

  let canvas: HTMLCanvasElement;
  let tree = $state.raw<Tree | null>(null);
  let palette = $state.raw<Palette | null>(null);
  let index = $state.raw<SearchIndex | null>(null);
  let renderer: TreeRenderer | null = null;
  let error = $state('');

  let query = $state('');
  let resolved = $state<Resolved[]>([]);
  let choices: Record<string, number> = {};
  let selected = $state(-1);
  let mode = $state<LayoutMode>('grove');
  let widthBy = $state<WidthBy>('speakers');
  let colorBy = $state<ColorBy>('family');
  let visibleCount = $state(0);
  let located = $state(0);
  let hover = $state<{ i: number; x: number; y: number } | null>(null);

  onMount(() => {
    let disposed = false;
    loadTree(base)
      .then(async (t) => {
        if (disposed) return;
        tree = t;
        palette = buildPalette(t);
        index = buildIndex(t);
        await tick(); // let the header / toolbar render so the first fit can measure them
        renderer = new TreeRenderer(canvas, t, palette, {
          onHover: (i, x, y) => (hover = i >= 0 ? { i, x, y } : null),
          onClick: onNodeClick,
        });
        (window as unknown as { __languageTree: TreeRenderer }).__languageTree = renderer;
        updateInsets();
        const h = readHash();
        if (h.width === 'languages') setWidthBy('languages');
        if (h.color === 'region' || h.color === 'vitality') setColorBy(h.color);
        if (h.mode === 'wheel' || h.mode === 'map') setMode(h.mode);
        if (h.q) {
          query = h.q;
          applySearch(h.q, false);
        } else {
          refreshCount();
          renderer.fitAll(false);
        }
        if (h.sel && t.byId.has(h.sel)) select(t.byId.get(h.sel)!, true);
      })
      .catch((e) => (error = String(e?.message || e)));
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.key === '/') {
        e.preventDefault();
        document.querySelector<HTMLInputElement>('.search input')?.focus();
      } else if (e.key === 'Escape') select(-1);
      else if (e.key === 'f') renderer?.fitAll();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      disposed = true;
      window.removeEventListener('keydown', onKey);
      renderer?.destroy();
    };
  });

  function refreshCount() {
    if (!renderer) return;
    visibleCount = renderer.layout.visible.length;
    located = renderer.layout.map?.located ?? 0;
  }

  function syncHash() {
    if (!tree) return;
    writeHash({ q: query.trim(), sel: selected >= 0 ? tree.id[selected] : '', mode, width: widthBy, color: colorBy });
  }

  // ------------------------------------------------------------- expansion
  function setExpanded(ex: Uint8Array, anchor = -1) {
    renderer!.setExpanded(ex, true, anchor);
    refreshCount();
  }

  function collapseAll() {
    if (!tree || !renderer) return;
    clearSearch(false);
    setExpanded(new Uint8Array(tree.n));
    renderer.fitAll();
  }

  function expandAll() {
    if (!tree || !renderer) return;
    setExpanded(new Uint8Array(tree.n).fill(1));
    renderer.fitAll();
  }

  /** open every currently visible collapsed branch by one level */
  function expandLevel() {
    if (!tree || !renderer) return;
    const ex = renderer.expanded.slice();
    const L = renderer.layout;
    for (const i of L.visible) if (L.isTip[i] && hasChildren(tree, i)) ex[i] = 1;
    setExpanded(ex);
    renderer.fitAll();
  }

  function expandBranch(i: number) {
    if (!tree || !renderer) return;
    const ex = renderer.expanded.slice();
    for (let j = i; j < tree.end[i]; j++) ex[j] = 1;
    for (const a of ancestors(tree, i)) ex[a] = 1;
    setExpanded(ex);
    const tips = branchTips(i);
    // small branches: zoom until their language names are legible
    renderer.fitNodes(tips, true, false, tips.length <= 150);
  }

  function branchTips(i: number): number[] {
    const L = renderer!.layout;
    const out: number[] = [];
    for (let j = i; j < tree!.end[i]; j++) if (L.isVisible[j] && L.isTip[j]) out.push(j);
    return out.length ? out : [i];
  }

  function reveal(i: number) {
    if (!tree || !renderer) return;
    const ex = renderer.expanded.slice();
    let changed = false;
    for (const a of ancestors(tree, i)) if (!ex[a]) { ex[a] = 1; changed = true; }
    if (changed) setExpanded(ex);
  }

  function onNodeClick(i: number, e: MouseEvent) {
    if (!tree || !renderer) return;
    if (i < 0) {
      select(-1);
      return;
    }
    // the map shows every language already: clicking a dot just selects it
    if (hasChildren(tree, i) && i !== 0 && mode !== 'map') {
      if (e.shiftKey || e.altKey) expandBranch(i);
      else {
        const ex = renderer.expanded.slice();
        if (ex[i]) {
          // collapsing: also forget expansion state below, so re-opening is shallow
          for (let j = i; j < tree.end[i]; j++) ex[j] = 0;
        } else ex[i] = 1;
        setExpanded(ex, i);
      }
    }
    select(i);
  }

  function select(i: number, focus = false) {
    selected = i;
    renderer?.setSelected(i);
    updateInsets();
    if (i >= 0 && focus) {
      reveal(i);
      renderer?.fitNodes([i], true, false, true);
    } else if (i >= 0) renderer?.ensureVisible(i);
    syncHash();
  }

  // ------------------------------------------------------------- search
  function applySearch(q: string, animate = true) {
    if (!tree || !renderer || !index) return;
    const res = search(index, q);
    const r: Resolved[] = res.map((x) => {
      const key = x.term.toLowerCase();
      const alts = x.matches.map((m) => m.idx);
      const chosen = choices[key];
      const idx = chosen !== undefined ? chosen : (alts[0] ?? -1);
      if (chosen !== undefined && !alts.includes(chosen)) alts.unshift(chosen);
      return { term: x.term, idx, alternatives: alts };
    });
    resolved = r;
    const matches = [...new Set(r.map((x) => x.idx).filter((i) => i >= 0))];
    if (!matches.length) {
      renderer.setHighlight([]);
      syncHash();
      return;
    }
    // show exactly the paths to the matches (with their siblings for context)
    const ex = new Uint8Array(tree.n);
    for (const m of matches) for (const a of ancestors(tree, m)) ex[a] = 1;
    renderer.setHighlight(matches);
    renderer.setExpanded(ex, animate);
    refreshCount();
    if (matches.length === 1) {
      selected = matches[0];
      renderer.setSelected(matches[0]);
    }
    syncHash();
    // fit once the result chips / details panel have rendered, so the camera avoids them
    tick().then(() => {
      updateInsets();
      renderer?.fitNodes(matches, animate, true);
    });
  }

  function pick(term: string, idx: number) {
    choices[term.toLowerCase()] = idx;
    applySearch(query);
  }

  function clearSearch(updateHash = true) {
    resolved = [];
    choices = {};
    query = '';
    renderer?.setHighlight([]);
    if (updateHash) syncHash();
  }

  function setMode(m: LayoutMode) {
    const was = mode;
    mode = m;
    if (m === 'map') {
      loadLand(base)
        .then((rings) => renderer?.setLand(rings))
        .catch(() => {}); // no coastline: the dots alone still make the map
    }
    renderer?.setMode(m);
    refreshCount();
    // the map and the trees have very different extents: refit when crossing between them
    if ((was === 'map') !== (m === 'map') && renderer) {
      const matches = resolved.map((r) => r.idx).filter((i) => i >= 0);
      if (matches.length) renderer.fitNodes(matches, true, true);
      else renderer.fitAll();
    }
    syncHash();
  }

  function setWidthBy(w: WidthBy) {
    widthBy = w;
    renderer?.setWidthBy(w);
    syncHash();
  }

  function setColorBy(c: ColorBy) {
    colorBy = c;
    renderer?.setColorBy(c);
    syncHash();
  }

  /** Keep camera fits clear of the side panel (desktop) and the bottom toolbar. */
  function updateInsets() {
    if (!renderer) return;
    const wide = window.innerWidth > 900;
    const top = document.querySelector('.top')?.getBoundingClientRect().bottom ?? 76;
    const bar = document.querySelector('.toolbar')?.getBoundingClientRect().top ?? window.innerHeight - 64;
    renderer.insets = {
      top: top + 6,
      right: selected >= 0 && wide ? 400 : 20,
      // on phones the details sheet covers the lower half
      bottom: selected >= 0 && !wide ? window.innerHeight * 0.55 + 76 : window.innerHeight - bar + 6,
      left: 20,
    };
  }
  $effect(() => {
    void selected;
    void resolved;
    untrack(updateInsets);
  });

  const hoverInfo = $derived.by(() => {
    if (!hover || !tree) return null;
    const t = tree;
    const i = hover.i;
    const fam = familyName(t, i);
    return {
      name: t.name[i],
      kind: kindLabel(t, i),
      fam,
      langs: t.kind[i] !== 3 ? plural(t.nLang[i], 'language') : '',
      spk: t.spk[i] > 0 ? `${fmtCount(t.spk[i])} speakers` : 'speakers: no data',
      aes: t.kind[i] === 3 && t.aes[i] ? AES_LABELS[t.aes[i]] : '',
      color: palette!.color[i],
      x: hover.x,
      y: hover.y,
    };
  });
</script>

<main>
  <canvas bind:this={canvas} aria-label="Tree of the world's language families"></canvas>

  {#if error}
    <div class="center error">Could not load data: {error}</div>
  {:else if !tree}
    <div class="center loading"><div class="spinner"></div>Loading 13,000 languoids…</div>
  {/if}

  <div class="top">
    <div class="brand">
      <h1>Language Tree</h1>
      {#if tree}
        <p>
          {plural(tree.meta.counts.languages, 'language')} · {tree.meta.counts.families} families · {tree.meta.counts.isolates} isolates
        </p>
      {/if}
    </div>
    {#if tree && index}
      <SearchBar {tree} {index} bind:query {resolved} onsubmit={(q) => applySearch(q)} onpick={pick} onclear={() => clearSearch()} />
    {/if}
  </div>

  {#if tree}
    <div class="toolbar" role="toolbar" aria-label="View controls">
      {#if mode !== 'map'}
        <button onclick={collapseAll} title="Show only top-level families">Families</button>
        <button onclick={expandLevel} title="Open every visible branch by one level">+1 level</button>
        <button onclick={expandAll} title="Show all {tree.n.toLocaleString('en-US')} nodes">Expand all</button>
        <span class="sep"></span>
      {/if}
      <button class:on={mode === 'grove'} onclick={() => setMode('grove')} title="Each family as its own tree, grouped by region">Grove</button>
      <button class:on={mode === 'wheel'} onclick={() => setMode('wheel')} title="All families around one root">Wheel</button>
      <button class:on={mode === 'map'} onclick={() => setMode('map')} title="Every language as a dot where it is spoken">Map</button>
      {#if mode === 'wheel'}
        <button class="icon" onclick={() => renderer?.flick(-2.4)} aria-label="Spin anticlockwise" title="Spin anticlockwise (or Shift + drag, Shift + scroll)">↺</button>
        <button class="icon" onclick={() => renderer?.flick(2.4)} aria-label="Spin clockwise" title="Spin clockwise (or Shift + drag, Shift + scroll)">↻</button>
      {/if}
      <span class="sep"></span>
      {#if mode === 'map'}
        <span class="label">Colour</span>
        {#each [['family', 'Family'], ['region', 'Region'], ['vitality', 'Vitality']] as const as [c, label]}
          <button class:on={colorBy === c} onclick={() => setColorBy(c)}>{label}</button>
        {/each}
      {:else}
        <button
          onclick={() => setWidthBy(widthBy === 'speakers' ? 'languages' : 'speakers')}
          title="What branch thickness shows (canopies then show the other)">Thickness: {widthBy}</button
        >
      {/if}
      <span class="sep"></span>
      <button onclick={() => renderer?.zoomBy(1.6)} aria-label="Zoom in">+</button>
      <button onclick={() => renderer?.zoomBy(1 / 1.6)} aria-label="Zoom out">−</button>
      <button onclick={() => renderer?.fitAll()} title="Fit to screen (f)">Fit</button>
      {#if mode === 'map'}
        <span class="count">{located.toLocaleString('en-US')} / {tree.meta.counts.languages.toLocaleString('en-US')} languages located</span>
      {:else}
        <span class="count">{visibleCount.toLocaleString('en-US')} / {tree.n.toLocaleString('en-US')} nodes</span>
      {/if}
    </div>

    <div class="legend-wrap"><Legend areas={tree.meta.areas} {mode} {widthBy} {colorBy} /></div>

    {#if selected >= 0 && palette}
      <div class="details">
        <DetailsPanel
          {tree}
          idx={selected}
          {base}
          color={palette.color[selected]}
          onnavigate={(i) => select(i, true)}
          onexpand={expandBranch}
          onfocus={(i) => select(i, true)}
          onclose={() => select(-1)}
        />
      </div>
    {/if}

    <footer>
      Data: <a href="https://glottolog.org" target="_blank" rel="noopener">Glottolog</a> (tree),
      <a href="https://wals.info" target="_blank" rel="noopener">WALS</a>,
      <a href="https://www.wikidata.org" target="_blank" rel="noopener">Wikidata</a> &amp;
      <a href="https://en.wikipedia.org" target="_blank" rel="noopener">Wikipedia</a> (speakers) · built {tree.meta.generated.slice(0, 10)}
    </footer>
  {/if}

  {#if hoverInfo}
    <div class="tip" style:left="{hoverInfo.x + 14}px" style:top="{hoverInfo.y + 14}px" style:--c={hoverInfo.color}>
      <div class="tip-kind">{hoverInfo.kind}{hoverInfo.fam ? ` · ${hoverInfo.fam}` : ''}</div>
      <div class="tip-name">{hoverInfo.name}</div>
      <div class="tip-meta">
        {#if hoverInfo.langs}<span>{hoverInfo.langs}</span>{/if}
        <span>{hoverInfo.spk}</span>
        {#if hoverInfo.aes}<span>{hoverInfo.aes}</span>{/if}
      </div>
    </div>
  {/if}
</main>

<style>
  main {
    position: fixed;
    inset: 0;
    overflow: hidden;
  }
  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
    cursor: grab;
    touch-action: none;
  }
  canvas:active {
    cursor: grabbing;
  }
  .top {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    display: flex;
    align-items: flex-start;
    gap: 24px;
    padding: calc(14px + env(safe-area-inset-top, 0px)) 18px 0;
    pointer-events: none;
  }
  .top > :global(*) {
    pointer-events: auto;
  }
  .brand {
    flex: none;
  }
  h1 {
    margin: 0;
    font-size: 19px;
    letter-spacing: 0.01em;
    font-weight: 700;
    background: linear-gradient(90deg, #ffd27a, #f08a6d 50%, #7fc4f0);
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
  }
  .brand p {
    margin: 2px 0 0;
    font-size: 12px;
    color: var(--muted);
  }
  .toolbar {
    position: absolute;
    left: 18px;
    bottom: calc(16px + env(safe-area-inset-bottom, 0px));
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 5px;
    backdrop-filter: blur(12px);
    max-width: calc(100% - 36px);
  }
  .toolbar button {
    background: none;
    border: 1px solid transparent;
    color: var(--text);
    border-radius: 8px;
    padding: 6px 10px;
    font: inherit;
    font-size: 13px;
    cursor: pointer;
    min-width: 32px;
  }
  .toolbar button.icon {
    font-size: 17px;
    line-height: 1;
    padding: 4px 8px;
  }
  .toolbar button:hover {
    background: var(--hover);
  }
  .toolbar button.on {
    border-color: var(--line);
    background: var(--hover);
    color: var(--accent);
  }
  .sep {
    width: 1px;
    height: 20px;
    background: var(--line);
    margin: 0 4px;
  }
  .label {
    font-size: 11.5px;
    color: var(--muted);
    padding: 0 2px 0 6px;
  }
  .count {
    font-size: 11.5px;
    color: var(--muted);
    padding: 0 8px;
    font-variant-numeric: tabular-nums;
  }
  .legend-wrap {
    position: absolute;
    right: 18px;
    bottom: calc(40px + env(safe-area-inset-bottom, 0px));
  }
  .details {
    position: absolute;
    top: 76px;
    right: 18px;
    bottom: 18px;
    width: min(370px, calc(100% - 36px));
    display: flex;
    align-items: flex-start;
    z-index: 5;
  }
  footer {
    position: absolute;
    right: 18px;
    bottom: calc(12px + env(safe-area-inset-bottom, 0px));
    font-size: 11px;
    color: var(--muted);
  }
  footer a {
    color: inherit;
  }
  .center {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
    color: var(--muted);
    pointer-events: none;
  }
  .error {
    color: #ffb4b4;
  }
  .spinner {
    width: 18px;
    height: 18px;
    border-radius: 50%;
    border: 2px solid var(--line);
    border-top-color: var(--accent);
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .tip {
    position: fixed;
    z-index: 30;
    pointer-events: none;
    background: var(--panel-solid);
    border: 1px solid var(--line);
    border-left: 3px solid var(--c);
    border-radius: 10px;
    padding: 8px 11px;
    max-width: 280px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
  }
  .tip-kind {
    font-size: 11px;
    color: var(--muted);
  }
  .tip-name {
    font-weight: 650;
    font-size: 14.5px;
  }
  .tip-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 10px;
    font-size: 12px;
    color: var(--muted);
    margin-top: 2px;
  }
  @media (max-width: 900px) {
    .top {
      flex-direction: column;
      gap: 8px;
    }
    .details {
      top: auto;
      bottom: 70px;
      max-height: 55%;
    }
    .legend-wrap {
      display: none;
    }
    footer {
      display: none;
    }
  }
</style>
