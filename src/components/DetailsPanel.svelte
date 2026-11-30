<script lang="ts">
  import type { Tree, RawDetails } from '../lib/tree';
  import { ancestors, hasChildren, loadDetails, KIND_LANGUAGE } from '../lib/tree';
  import { kindLabel } from '../lib/describe';
  import { fmtCount, plural } from '../lib/format';
  import { AES_LABELS } from '../lib/colors';
  import { wikipediaSummary, walsInfo, type WikiSummary, type WalsInfo } from '../lib/live';

  let {
    tree,
    idx,
    base,
    color,
    onnavigate,
    onexpand,
    onfocus,
    onclose,
  }: {
    tree: Tree;
    idx: number;
    base: string;
    color: string;
    onnavigate: (i: number) => void;
    onexpand: (i: number) => void;
    onfocus: (i: number) => void;
    onclose: () => void;
  } = $props();

  let details = $state<RawDetails | null>(null);
  let wiki = $state<WikiSummary | null | 'loading'>(null);
  let wals = $state<WalsInfo | null>(null);

  $effect(() => {
    loadDetails(base).then((d) => (details = d)).catch(() => (details = null));
  });

  // live lookups whenever the selection changes
  $effect(() => {
    const i = idx;
    const d = details;
    wiki = null;
    wals = null;
    if (!d) return;
    const title = d.wiki[i];
    if (title) {
      wiki = 'loading';
      wikipediaSummary(title).then((s) => { if (idx === i) wiki = s; });
    }
    walsInfo(d.wals[String(i)]).then((w) => { if (idx === i) wals = w; });
  });

  const path = $derived(ancestors(tree, idx).filter((a) => a !== 0));
  const isLang = $derived(tree.kind[idx] === KIND_LANGUAGE);
  const srcLabel = (s: string) => (s === 'wd' ? 'Wikidata' : s === 'wp' ? 'Wikipedia infobox' : '');
</script>

<aside class="panel" style:--c={color}>
  <header>
    <div class="kind">{kindLabel(tree, idx)}</div>
    <h2>{tree.name[idx]}</h2>
    {#if tree.alt[idx]}<div class="aka">also: {tree.alt[idx]}</div>{/if}
    <button class="close" onclick={onclose} aria-label="Close details">×</button>
  </header>

  {#if path.length}
    <nav class="path" aria-label="Classification">
      {#each path as a, k (a)}
        <button onclick={() => onnavigate(a)}>{tree.name[a]}</button>{#if k < path.length - 1}<span>›</span>{/if}
      {/each}
    </nav>
  {/if}

  <dl class="stats">
    {#if !isLang}
      <div><dt>Languages</dt><dd>{tree.nLang[idx].toLocaleString('en-US')}</dd></div>
    {/if}
    <div>
      <dt>{isLang ? 'L1 speakers' : 'L1 speakers (sum)'}</dt>
      <dd>
        {tree.spk[idx] > 0 ? fmtCount(tree.spk[idx]) : 'unknown'}
        {#if isLang && details && details.spkSrc[idx]}
          <small>{srcLabel(details.spkSrc[idx])}{details.spkYear[idx] ? `, ${details.spkYear[idx]}` : ''}</small>
        {/if}
        {#if !isLang && tree.nLang[idx] > 1}
          <small>data for {plural(tree.spkKnown[idx], 'language')} of {tree.nLang[idx].toLocaleString('en-US')}</small>
        {/if}
      </dd>
    </div>
    {#if isLang && details && details.l2[idx]}
      <div><dt>L2 speakers</dt><dd>{fmtCount(details.l2[idx])} <small>Wikidata</small></dd></div>
    {/if}
    {#if isLang}
      <div><dt>Status</dt><dd>{AES_LABELS[tree.aes[idx]]}</dd></div>
    {/if}
    {#if tree.iso[idx]}
      <div><dt>ISO 639-3</dt><dd><code>{tree.iso[idx]}</code></dd></div>
    {/if}
    {#if !tree.id[idx].startsWith('_')}
      <div>
        <dt>Glottocode</dt>
        <dd><a href={`https://glottolog.org/resource/languoid/id/${tree.id[idx]}`} target="_blank" rel="noopener"><code>{tree.id[idx]}</code></a></dd>
      </div>
    {/if}
    {#if details && details.category[idx] && !isLang}
      <div><dt>Category</dt><dd>{details.category[idx].replace(/_/g, ' ')}</dd></div>
    {/if}
    {#if tree.meta.areas[tree.area[idx]]}
      <div><dt>Macroarea</dt><dd>{tree.meta.areas[tree.area[idx]]}</dd></div>
    {/if}
  </dl>

  <div class="actions">
    {#if hasChildren(tree, idx)}
      <button onclick={() => onexpand(idx)}>Expand whole branch</button>
    {/if}
    <button onclick={() => onfocus(idx)}>Zoom to</button>
  </div>

  {#if wals}
    <section class="wals">
      <h3>WALS <span class="badge" class:live={wals.live}>{wals.live ? 'live' : 'static dump'}</span></h3>
      <p>
        Genus <b>{wals.genus}</b>{#if wals.subfamily}, subfamily <b>{wals.subfamily}</b>{/if}, family <b>{wals.family}</b>.
        <a href={wals.url} target="_blank" rel="noopener">Typological features ↗</a>
      </p>
    </section>
  {/if}

  {#if wiki === 'loading'}
    <section class="wiki"><div class="skeleton"></div><div class="skeleton short"></div></section>
  {:else if wiki}
    <section class="wiki">
      {#if wiki.thumbnail}<img src={wiki.thumbnail} alt="" loading="lazy" />{/if}
      <p>{wiki.extract}</p>
      <a href={wiki.url} target="_blank" rel="noopener">Read on Wikipedia ↗</a>
    </section>
  {:else if details && details.wiki[idx]}
    <section class="wiki">
      <a href={`https://en.wikipedia.org/wiki/${encodeURIComponent(details.wiki[idx])}`} target="_blank" rel="noopener">Wikipedia article ↗</a>
      <small class="note">(live summary unavailable)</small>
    </section>
  {/if}
</aside>

<style>
  .panel {
    position: relative;
    width: 100%;
    max-height: 100%;
    overflow-y: auto;
    background: var(--panel-solid);
    border: 1px solid var(--line);
    border-top: 3px solid var(--c);
    border-radius: 14px;
    padding: 16px 18px 18px;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
  }
  header {
    padding-right: 26px;
  }
  .kind {
    font-size: 11.5px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--c);
    font-weight: 600;
  }
  h2 {
    margin: 2px 0 0;
    font-size: 22px;
    line-height: 1.2;
  }
  .aka {
    color: var(--muted);
    font-size: 13px;
  }
  .close {
    position: absolute;
    top: 10px;
    right: 10px;
    background: none;
    border: 0;
    color: var(--muted);
    font-size: 22px;
    cursor: pointer;
  }
  .close:hover {
    color: var(--text);
  }
  .path {
    margin: 10px 0 4px;
    font-size: 12.5px;
    line-height: 1.7;
    color: var(--muted);
  }
  .path button {
    background: none;
    border: 0;
    padding: 0;
    color: var(--text);
    opacity: 0.82;
    font: inherit;
    cursor: pointer;
  }
  .path button:hover {
    color: var(--accent);
    opacity: 1;
    text-decoration: underline;
  }
  .path span {
    margin: 0 5px;
    opacity: 0.5;
  }
  .stats {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px 14px;
    margin: 14px 0;
  }
  .stats div {
    min-width: 0;
  }
  dt {
    font-size: 11.5px;
    color: var(--muted);
  }
  dd {
    margin: 1px 0 0;
    font-size: 15px;
    font-variant-numeric: tabular-nums;
  }
  dd small {
    display: block;
    font-size: 11px;
    color: var(--muted);
  }
  code {
    font-size: 13px;
  }
  a {
    color: var(--accent);
  }
  .actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .actions button {
    background: var(--hover);
    border: 1px solid var(--line);
    color: var(--text);
    border-radius: 8px;
    padding: 6px 11px;
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .actions button:hover {
    border-color: var(--accent);
  }
  section {
    margin-top: 16px;
    padding-top: 14px;
    border-top: 1px solid var(--line);
    font-size: 13.5px;
    line-height: 1.55;
  }
  h3 {
    margin: 0 0 4px;
    font-size: 13px;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .badge {
    font-size: 10.5px;
    font-weight: 500;
    padding: 1px 7px;
    border-radius: 99px;
    background: var(--hover);
    color: var(--muted);
  }
  .badge.live {
    background: rgba(97, 192, 139, 0.18);
    color: #8fe0b1;
  }
  .wals p,
  .wiki p {
    margin: 0 0 6px;
  }
  .wiki img {
    float: right;
    max-width: 96px;
    max-height: 110px;
    margin: 0 0 8px 12px;
    border-radius: 6px;
  }
  .note {
    color: var(--muted);
    margin-left: 6px;
  }
  .skeleton {
    height: 12px;
    border-radius: 6px;
    background: linear-gradient(90deg, var(--hover), rgba(255, 255, 255, 0.1), var(--hover));
    background-size: 200% 100%;
    animation: shimmer 1.2s infinite;
    margin: 6px 0;
  }
  .skeleton.short {
    width: 60%;
  }
  @keyframes shimmer {
    to {
      background-position: -200% 0;
    }
  }
</style>
