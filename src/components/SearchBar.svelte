<script lang="ts">
  import type { Tree } from '../lib/tree';
  import { searchTerm, splitTerms, type SearchIndex, type Resolved } from '../lib/search';
  import { kindLabel, familyName } from '../lib/describe';
  import { fmtShort } from '../lib/format';

  let {
    tree,
    index,
    query = $bindable(''),
    resolved = [],
    onsubmit,
    onpick,
    onclear,
  }: {
    tree: Tree;
    index: SearchIndex;
    query: string;
    resolved: Resolved[];
    onsubmit: (q: string) => void;
    onpick: (term: string, idx: number) => void;
    onclear: () => void;
  } = $props();

  let focused = $state(false);
  let active = $state(0);
  let openChip = $state(-1);
  let input: HTMLInputElement;

  // suggestions for the term currently being typed (after the last separator)
  const current = $derived(query.split(/[,;|]/).pop()?.trim() ?? '');
  const suggestions = $derived(current.length >= 2 ? searchTerm(index, current, 7).map((m) => m.idx) : []);

  function describe(i: number) {
    const fam = familyName(tree, i);
    const bits = [kindLabel(tree, i)];
    if (fam) bits.push(fam);
    if (tree.kind[i] !== 3) bits.push(`${tree.nLang[i]} lang.`);
    if (tree.spk[i] > 0) bits.push(`${fmtShort(tree.spk[i])} speakers`);
    return bits.join(' · ');
  }

  /** a term that resolves back to exactly this node: its name if unambiguous, else its glottocode */
  function termFor(i: number) {
    const top = searchTerm(index, tree.name[i], 1)[0];
    return top && top.idx === i ? tree.name[i] : tree.id[i];
  }

  function choose(i: number) {
    const parts = splitTerms(query.replace(/[^,;|]*$/, ''));
    parts.push(termFor(i));
    query = parts.join(', ');
    active = 0;
    onsubmit(query);
    input?.focus();
  }

  function onkeydown(e: KeyboardEvent) {
    const open = focused && suggestions.length > 0;
    if (e.key === 'ArrowDown' && open) {
      active = (active + 1) % suggestions.length;
      e.preventDefault();
    } else if (e.key === 'ArrowUp' && open) {
      active = (active - 1 + suggestions.length) % suggestions.length;
      e.preventDefault();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // Enter submits the whole query; Tab / click picks a suggestion
      focused = false;
      input.blur();
      onsubmit(query);
    } else if (e.key === 'Tab' && open && current) {
      e.preventDefault();
      choose(suggestions[active]);
    } else if (e.key === 'Escape') {
      if (query) clear();
      input.blur();
    }
  }

  function clear() {
    query = '';
    openChip = -1;
    onclear();
  }
</script>

<div class="search">
  <div class="field" class:has-value={query.length > 0}>
    <svg class="icon" viewBox="0 0 20 20" aria-hidden="true"
      ><circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="2" /><path
        d="M13 13l4.5 4.5"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
      /></svg
    >
    <input
      bind:this={input}
      bind:value={query}
      onfocus={() => (focused = true)}
      onblur={() => setTimeout(() => (focused = false), 150)}
      oninput={() => (active = 0)}
      {onkeydown}
      placeholder="Search languages or families — e.g. French, Japanese, Quechua"
      aria-label="Search languages, comma-separated"
      autocomplete="off"
      spellcheck="false"
    />
    {#if query}
      <button class="clear" onclick={clear} aria-label="Clear search">×</button>
    {/if}
  </div>

  {#if focused && suggestions.length}
    <ul class="suggest" role="listbox">
      {#each suggestions as i, k (i)}
        <li role="option" aria-selected={k === active}>
          <button class:active={k === active} onmousedown={(e) => { e.preventDefault(); choose(i); }}>
            <span class="name">{tree.name[i]}{#if tree.alt[i]}<span class="alt"> ({tree.alt[i]})</span>{/if}</span>
            <span class="meta">{describe(i)}</span>
          </button>
        </li>
      {/each}
      <li class="hint">Enter to show all paths · Tab to pick · separate terms with commas</li>
    </ul>
  {/if}

  {#if resolved.length && !focused}
    <div class="chips">
      {#each resolved as r, k (r.term + k)}
        <div class="chip-wrap">
          <button
            class="chip"
            class:miss={r.idx < 0}
            onclick={() => (openChip = openChip === k ? -1 : k)}
            title={r.idx >= 0 ? describe(r.idx) : 'No match'}
          >
            {#if r.idx >= 0}
              <span class="dot"></span>{tree.name[r.idx]}
              {#if r.alternatives.length > 1}<span class="more">▾</span>{/if}
            {:else}
              “{r.term}” — no match
            {/if}
          </button>
          {#if openChip === k && r.alternatives.length > 1}
            <ul class="alts">
              {#each r.alternatives as a (a)}
                <li>
                  <button class:current={a === r.idx} onclick={() => { openChip = -1; onpick(r.term, a); }}>
                    <span class="name">{tree.name[a]}</span>
                    <span class="meta">{describe(a)}</span>
                  </button>
                </li>
              {/each}
            </ul>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .search {
    position: relative;
    width: min(560px, 100%);
  }
  .field {
    display: flex;
    align-items: center;
    gap: 8px;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 0 10px 0 12px;
    backdrop-filter: blur(12px);
    transition: border-color 0.15s;
  }
  .field:focus-within {
    border-color: var(--accent);
  }
  .icon {
    width: 17px;
    height: 17px;
    color: var(--muted);
    flex: none;
  }
  input {
    flex: 1;
    min-width: 0;
    background: none;
    border: 0;
    outline: 0;
    color: var(--text);
    font: inherit;
    font-size: 15px;
    padding: 11px 0;
  }
  input::placeholder {
    color: var(--muted);
  }
  .clear {
    background: none;
    border: 0;
    color: var(--muted);
    font-size: 20px;
    cursor: pointer;
    padding: 0 4px;
  }
  .clear:hover {
    color: var(--text);
  }
  .suggest,
  .alts {
    position: absolute;
    z-index: 20;
    left: 0;
    right: 0;
    margin: 6px 0 0;
    padding: 4px;
    list-style: none;
    background: var(--panel-solid);
    border: 1px solid var(--line);
    border-radius: 12px;
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
  }
  .alts {
    min-width: 300px;
    right: auto;
  }
  li button {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    width: 100%;
    background: none;
    border: 0;
    border-radius: 8px;
    padding: 7px 10px;
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  li button:hover,
  li button.active {
    background: var(--hover);
  }
  li button.current .name::after {
    content: ' ✓';
    color: var(--accent);
  }
  .name {
    font-weight: 600;
  }
  .alt {
    font-weight: 400;
    color: var(--muted);
  }
  .meta {
    font-size: 12px;
    color: var(--muted);
  }
  .hint {
    font-size: 11.5px;
    color: var(--muted);
    padding: 6px 10px 4px;
    border-top: 1px solid var(--line);
    margin-top: 4px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 8px;
  }
  .chip-wrap {
    position: relative;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: rgba(255, 210, 122, 0.12);
    border: 1px solid rgba(255, 210, 122, 0.45);
    color: #ffe3a8;
    border-radius: 999px;
    padding: 4px 11px;
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .chip.miss {
    background: rgba(255, 120, 120, 0.1);
    border-color: rgba(255, 120, 120, 0.45);
    color: #ffb4b4;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #ffd27a;
  }
  .more {
    opacity: 0.7;
    font-size: 11px;
  }
</style>
