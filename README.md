# language-tree

Website for viewing and interacting with public sources for language genealogies.

An interactive grove of the world's language families (each family drawn as its own tree), with a radial "wheel" view and a world map of every language. It covers **8,243 languages** in **237 families** (plus 183 isolates and the non-genealogical groups: sign languages, pidgins, mixed and artificial languages), with every intermediate subgroup. That's **13,122 nodes** in total, and all of them can be drawn at once at 60 fps. It's a static site built for GitHub Pages.

## What you see

Every top-level family is a tree standing on the ground. Trees are grouped into one terrace per macroarea (Eurasia | Africa, Papunesia | Australia, North | South America, then isolates and other groups), with the biggest trees in the middle.

| Encoding | Meaning |
|---|---|
| **Trunk and branch thickness** | native (L1) speakers of the branch: cross-section ∝ speakers, so at every fork the parent's cross-section is the sum of its children's (Leonardo's rule for real trees). Zoomed out, a limb is never thinner on screen than 1.6 px per √100 M speakers. Branches with no speaker data at all are pale and dashed |
| **Canopy** (a closed branch) | number of languages: area ∝ languages, so the trunk shows speakers and the crown shows diversity. The trunk of a closed family is in proportion to its canopy |
| **Leaf** (at the tip of a twig) | one language; leaf area ∝ its native (L1) speakers |
| **Blossom** | a leaf seen from afar: zoomed out, a leaf is drawn as a disc whose *on-screen* area ∝ its speakers (9 px radius per √100 M), so the big languages stay visible and named even with every node open |
| **Leaf fill** | vitality (Glottolog AES): solid = safe … faint = nearly extinct; outline only = extinct or no speaker data |
| **Foliage hue** | macroarea: Africa amber, Eurasia crimson, Papunesia green, Australia gold, North America teal, South America violet. Each family has its own shade; branches are bark tinted with it |

So *thick* means many speakers and *bushy* means many languages. Indo-European (about 3.3 billion speakers) has the thickest trunk; Atlantic-Congo (about 1,400 languages) the widest crown. The **Thickness** button swaps the two: thickness by number of languages, with canopies then sized by all their leaves (languages *and* speakers).

The **Map** button switches from genealogy to geography: every language is a dot at its location in Glottolog, on an equal-area (Equal Earth) map with the Natural Earth coastline. Dot area ∝ native speakers (fixed on-screen size, like the blossoms); a ring means no speaker data or extinct. **Colour** shows family, region or vitality. Searching or selecting a family lights up its languages and dims the rest. Each dot is a language's *traditional* location, not where all its speakers live (Spanish sits in Spain). The 162 languages without coordinates are lined up below the map.

The **Wheel** button switches to a radial dendrogram of all families around one root, with the same glyphs. Spin it with **Shift + drag** (let go while moving to send it spinning), **Shift + scroll**, or the ↺ ↻ buttons.

The **default view** shows just the top-level families, each as a closed tree. From there:

- **Click** a canopy, branch or trunk to grow it open or close it again. The details panel shows the classification path, counts, speakers, ISO/Glottocode, WALS info and a live Wikipedia summary.
- **Shift/Alt-click**, or *Expand whole branch* in the panel, opens a whole branch.
- **+1 level** opens every visible branch by one level. **Expand all** shows all 13,122 nodes.
- **Grove / Wheel / Map** switches the view. On the map, clicking a dot selects it (there is nothing to expand).
- **Search** for several things at once: `French, Japanese` shows and highlights both paths from the root and dims everything else. Terms match names, Wikidata labels, ISO 639-3 codes (`fra`) and Glottocodes (`stan1290`). Each result chip has a ▾ menu to pick a different match (e.g. the *family* "Quechuan" vs. one Quechua language).
- **URLs are shareable:** `#q=French,Japanese`, `#sel=stan1290`, `#mode=map&color=vitality`, `#mode=wheel`, `#width=languages`.
- **Keyboard:** `/` focuses search, `f` fits the view, `Esc` clears the selection or search.

## Data

| Source | Used for | How |
|---|---|---|
| [Glottolog](https://glottolog.org) CLDF | the tree (families, subgroups, languages), names, ISO codes, macroareas, endangerment | build time → static JSON |
| [WALS](https://wals.info) CLDF | WALS code, genus, subfamily (joined on Glottocode) | build time → static JSON; live lookup attempted in the browser |
| [Wikidata](https://www.wikidata.org) | L1/L2 speaker counts (`P1098`), English labels, Wikipedia titles | build time (SPARQL) |
| English [Wikipedia](https://en.wikipedia.org) | speaker counts from `{{Infobox language}}` where Wikidata has none; article summaries | build time (infoboxes) and **live** in the browser (summaries) |
| [Natural Earth](https://www.naturalearthdata.com) 1:110m land (via the `world-atlas` package) | the map's coastline (public domain) | build time → `land.json` (46 KB) |

**Why Glottolog for the tree rather than WALS?** WALS covers about 2,700 languages and only two levels of genealogy (family → genus), and it has no JSON API that browsers may call. Glottolog comes from the same Max Planck project family, covers every known language, and gives the full classification path, which is what a tree of *all* languages needs. WALS data is still joined in and shown for every language it covers.

**Live vs. static.** The app always loads the bundled dump (`public/data/tree.json` is about 730 KB, roughly 220 KB gzipped; `details.json` is lazy-loaded when you open a language). Live calls happen only when you open a language's details:

- **Wikipedia summaries** come from the REST API, which allows cross-origin requests. If that fails, the panel shows a plain link instead.
- **WALS:** the browser tries `wals.info/…json` first. wals.info sends no CORS headers, so browsers block this today, and the panel falls back to the bundled WALS data (labelled "static dump"). It is tried once per session. Expect one CORS error in the console.
- **Refreshing the dump:** the deploy workflow re-fetches every source monthly. If a source is down, it uses the committed dump.

**Speaker coverage.** 5,809 of the 8,243 languages have a count (about 1,700 from Wikidata, about 4,100 parsed from Wikipedia infoboxes). Branch totals are sums over the languages that have data, and the panel says how many that is ("data for 412 languages of 574"). Infobox counts are parsed heuristically. Counts are dropped when the article is reached via a redirect, or when it is shared by several Glottolog languages, to avoid double counting.

## Architecture

```
scripts/build-data.mjs   download + join sources → public/data/{tree,details}.json (cached in .cache/)
scripts/speakers.mjs     Wikipedia infobox speaker-count parser
src/lib/tree.ts          columnar tree (typed arrays, preorder ⇒ subtree = index range, CSR children)
src/lib/layout.ts        grove layout (one tree per family: crowns in an upward cone, terraces by macroarea), wheel layout, and the map (Equal Earth projection, one dot per language)
src/lib/renderer.ts      Canvas2D renderer + d3-zoom: batching, culling, LOD labels, animation, hit-testing
src/lib/search.ts        multi-term search (names, labels, ISO, Glottocode)
src/lib/live.ts          live Wikipedia / WALS lookups with fallbacks
src/App.svelte, src/components/   Svelte 5 UI (search, details panel, legend, toolbar)
```

The stack is **Vite + Svelte 5 + TypeScript**. It compiles to a static `dist/` of plain files (about 53 KB of gzipped JS), with no server or Jekyll needed.

**Performance.** With all 13,122 nodes visible, a frame takes about 5 ms to draw (about 1.3 ms for the default view), measured in headless Chrome by `scripts/smoke.mjs`. The main techniques:

- One canvas transform for everything.
- Links batched into one path per (colour, width bucket).
- Off-screen geometry culled.
- Tip labels drawn only where the arc between tips has room; internal labels placed with a screen-space occupancy grid.
- Hit-testing through a spatial hash.
- Layout runs in linear time over typed arrays.
- Canopies use fewer lobes when small on screen.
- Expand/collapse animates every node to its new place, and the clicked node stays anchored on screen.

## Development

```sh
npm install
npm run dev            # local dev server
npm test               # unit tests (data invariants, search, layout, speaker parser)
npm run check          # svelte-check / TypeScript
npm run build          # static site → dist/
npm run data           # rebuild public/data from sources (uses .cache/; --refresh re-downloads)

# browser smoke test + screenshots (needs Google Chrome installed)
npm run build && npx vite preview --port 4173 &
node scripts/smoke.mjs http://localhost:4173/ screenshots
```

## Deploying to GitHub Pages

1. Push to GitHub.
2. In the repository, go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. `.github/workflows/deploy.yml` tests, builds and deploys on every push to `main`. It also runs monthly with a data refresh, which you can trigger by hand with *Run workflow → refresh*.

The site uses relative asset paths, so it works under `https://<user>.github.io/<repo>/` or a custom domain without configuration.

## Licences of the data

Glottolog and WALS: CC BY 4.0. Wikidata: CC0. Wikipedia text: CC BY-SA 4.0. Please keep the attribution in the page footer.
