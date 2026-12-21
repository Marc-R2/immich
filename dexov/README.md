# Dexov patches on top of Immich

The `dexov` branch of `Marc-R2/immich` is the latest stable upstream release (checked weekly; `main` also works) plus a small patch set. It is built into
`ghcr.io/marc-r2/immich-server:<tag>-dexov` (and an immutable `<tag>-dexov-<commit>`) by
`.github/workflows/dexov-image.yml` and deployed by `dexov-infra` (`kubernetes/homelab/apps/immich/`).
The web, mobile and machine-learning parts are untouched: the image is built from the dexov sources with
upstream's own `server/Dockerfile` (server, web, cli, plugins from the same commit, so an API change
cannot leave an older web UI or missing `node_modules` behind), and the official machine-learning image is used
as is.

## What the patches change

**Smart search over the photo descriptions** (`POST /api/search/smart` with `query`, both request shapes):

- Every asset gets a text document: the description (`asset_exif.description`, written by the VLM enricher),
  the names of the people in it, city/state/country and the month, year and season it was taken
  (`src/utils/search-document.ts`).
- The document is embedded by an OpenAI-compatible embeddings endpoint (`POST <url>/v1/embeddings`), by
  default `bge-m3` (1024 dimensions, multilingual), and stored in the table `smart_search_text`. The table
  is created at startup, outside Immich's migrations, and is recreated when the dimension changes. The CLIP
  table `smart_search` is untouched, so duplicate detection and "similar photos" keep working.
- A query is answered by reciprocal rank fusion of three rankings with the same filters: text embedding
  (weight 1), all query words found in the description (weight 1, catches OCR text and names) and CLIP
  (weight `IMMICH_SEMANTIC_SEARCH_CLIP_WEIGHT`, only for photos without a text embedding). If the embedding
  service is unreachable, the search falls back to plain CLIP.
- Vector search scores every photo, so both vector rankings are cut per query: a photo stays if its
  similarity is at least `median + cutoff × (best − median)` of that query and at least the absolute minimum
  (`IMMICH_SEMANTIC_SEARCH_MIN_SIMILARITY`, `..._CLIP_MIN_SIMILARITY`). A token like `80%` at the start or
  end of the query (`Hund 80%`) sets the cutoff for that search and drops the absolute minimums: `0%` keeps
  everything above the median, `100%` only the best match. The word ranking is never cut.
- Re-indexing: `AssetMetadataExtracted` (upload, description/date/location edits through the API) queues
  the job `SmartSearchText` for the asset; every 5 minutes the microservices worker compares a hash of each
  asset's inputs (model, document version, description, people, place, month) with the stored one and
  queues the changed assets, which covers renamed or newly recognised people and the initial backfill.
  The jobs run on the Smart Search queue.

**Description search** (`POST /api/search/metadata` with `description`): the query is split at
whitespace, every word has to match (in any order) as a substring, as a stemmed word
(`to_tsvector(<IMMICH_SEARCH_LOCALE>)`) or, for words of 5+ characters, by strict trigram similarity.
Results are ordered by relevance, then by date. The filter-shape `description.like` keeps its plain
substring semantics.

| Environment variable | Default | Meaning |
|---|---|---|
| `IMMICH_SEMANTIC_SEARCH_URL` | unset (feature off) | base URL of the embeddings service, e.g. `http://immich-text-embedding:11434` (Ollama) |
| `IMMICH_SEMANTIC_SEARCH_MODEL` | `bge-m3` | model name sent to the service |
| `IMMICH_SEMANTIC_SEARCH_DIMENSIONS` | `1024` | embedding size; a change recreates `smart_search_text` |
| `IMMICH_SEMANTIC_SEARCH_CLIP_WEIGHT` | `0.5` | weight of the CLIP ranking, `0` disables it |
| `IMMICH_SEMANTIC_SEARCH_RELATIVE_CUTOFF` | `0.5` | default cutoff between median and best match (what `50%` in a query means) |
| `IMMICH_SEMANTIC_SEARCH_MIN_SIMILARITY` | `0.4` | absolute minimum cosine similarity for the text ranking |
| `IMMICH_SEMANTIC_SEARCH_CLIP_MIN_SIMILARITY` | `0.25` | absolute minimum for the CLIP ranking |
| `IMMICH_SEARCH_LOCALE` | `en` | labels of the search document and the Postgres text search configuration (`de` → `german`) |

Changing the model, the locale or the document format re-embeds every asset automatically.

## Files

New: `server/src/repositories/semantic-search.repository.ts`, `server/src/services/semantic-search.service.ts`,
`server/src/utils/search-document.ts`, `server/src/utils/text-search.ts` and their specs, `dexov/`,
`.github/workflows/dexov-image.yml`. Touched upstream files (keep these hunks small, they are what can
conflict on a rebase): `server/src/enum.ts` and `server/src/types.ts` (job name), `server/src/repositories/index.ts`
and `server/src/services/index.ts` (registration), `server/src/services/search.service.ts` (hybrid search
with CLIP fallback), `server/src/repositories/search.repository.ts` (relevance order) and
`server/src/utils/database.ts` (description filter). The new repository is property-injected
(`@Inject`), so `BaseService` and the test helpers stay unchanged. The OpenAPI spec is not regenerated:
the only API-visible change is the extra `JobName` value.

## Updating to a new release

```bash
dexov/update.sh          # the latest stable upstream release (the weekly scheduled task does the same)
dexov/update.sh v4.0.1   # a given tag, or `main`
```

The patches are the commits of `dexov` that are on neither upstream `main` nor a release tag; the script
rebases them onto the target, runs `dexov/test.sh` (prettier, typecheck, lint and unit tests in the Immich build
image; `@immich/native-core` is built first with the `native` stage of `server/Dockerfile`), pushes the result to
`dexov-sync-<date>`, the old `dexov` to `dexov-backup-<date>` and force-pushes `dexov`. If nothing changed it pushes
nothing.

CI minutes are kept to a minimum: `.github/workflows/dexov-image.yml` runs only on a push to `dexov-sync-*` (or by
hand), once per update. A single job builds native-core once (GitHub Actions cache, shared with the image build),
runs the tests and only then builds and pushes `ghcr.io/marc-r2/immich-server:v<server/package.json version>-dexov`
and the immutable `-dexov-<sha7>`. Pushing `dexov` starts no run. All upstream workflows are disabled in the fork
(Actions → workflow → "Disable workflow"; a workflow file upstream adds later starts out enabled, so disable it
too), `main` of the fork is not synced, and there are no PRs in the fork, because a PR would start upstream's PR
workflows.

Only stable releases go into `dexov-infra`: bump the server image (`…:v4.0.0-dexov`) and the
machine-learning image (`v4.0.0`) together; Renovate's machine-learning PR is the reminder that a release is out.
On a rebase conflict, resolve it, `git rebase --continue` and run the script again.

To drop the patches, deploy the official server image again; `DROP TABLE smart_search_text` removes the
only database change.
