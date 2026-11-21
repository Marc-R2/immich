import { Injectable } from '@nestjs/common';
import { sql, type Kysely, type SqlBool } from 'kysely';
import { LRUMap } from 'mnemonist';
import { InjectKysely } from 'nestjs-kysely';
import { columns } from 'src/database.js';
import { AssetVisibility, VectorIndex } from 'src/enum.js';
import { probes } from 'src/repositories/database.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import type {
  AssetSearchBuilderV3Options,
  AssetSearchScope,
  SearchPaginationOptions,
  SmartSearchOptions,
} from 'src/repositories/search.repository.js';
import { DB } from 'src/schema/index.js';
import { anyUuid, searchAssetBuilder, searchAssetBuilderLegacy } from 'src/utils/database.js';
import { paginationHelper, type PaginationOptions } from 'src/utils/pagination.js';
import { SEARCH_DOCUMENT_VERSION, type SearchDocumentSource } from 'src/utils/search-document.js';
import { getSearchLocale, textMatchesAllTokens, textRelevance } from 'src/utils/text-search.js';

export type SemanticSearchConfig = {
  url: string;
  model: string;
  dimensions: number;
  clipWeight: number;
  locale: string;
};

export type SemanticSearchSource = SearchDocumentSource & { id: string; sourceHash: string };

type RankedList = { ids: string[]; weight: number };

const RECIPROCAL_RANK_CONSTANT = 60;
const LEXICAL_WEIGHT = 1;
const SEMANTIC_WEIGHT = 1;
const MAX_CANDIDATES = 2000;
const DOCUMENT_TIMEOUT_MS = 300_000;
const QUERY_TIMEOUT_MS = 60_000;
const FIELD_SEPARATOR = '\u{1F}';

const semanticTable = sql<{ assetId: string; embedding: string | null }>`smart_search_text`.as('semantic');

const parseNumber = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);
  return value !== undefined && value.trim() !== '' && Number.isFinite(parsed) ? parsed : fallback;
};

export const loadSemanticSearchConfig = (env: NodeJS.ProcessEnv = process.env): SemanticSearchConfig | null => {
  const url = env.IMMICH_SEMANTIC_SEARCH_URL?.trim();
  if (!url) {
    return null;
  }

  return {
    url: url.endsWith('/') ? url : `${url}/`,
    model: env.IMMICH_SEMANTIC_SEARCH_MODEL?.trim() || 'bge-m3',
    dimensions: parseNumber(env.IMMICH_SEMANTIC_SEARCH_DIMENSIONS, 1024),
    clipWeight: parseNumber(env.IMMICH_SEMANTIC_SEARCH_CLIP_WEIGHT, 0.5),
    locale: getSearchLocale(),
  };
};

export const fuseRankedLists = (lists: RankedList[]): string[] => {
  const scores = new Map<string, number>();
  for (const { ids, weight } of lists) {
    for (const [index, id] of ids.entries()) {
      scores.set(id, (scores.get(id) ?? 0) + weight / (RECIPROCAL_RANK_CONSTANT + index + 1));
    }
  }

  return [...scores]
    .toSorted(([idA, scoreA], [idB, scoreB]) => scoreB - scoreA || idA.localeCompare(idB))
    .map(([id]) => id);
};

const orderByIds = <T extends { id: string }>(items: T[], ids: string[]) => {
  const byId = new Map(items.map((item) => [item.id, item]));
  return ids.map((id) => byId.get(id)).filter((item): item is T => item !== undefined);
};

@Injectable()
export class SemanticSearchRepository {
  readonly config = loadSemanticSearchConfig();
  private queryCache = new LRUMap<string, string>(100);

  constructor(
    @InjectKysely() private db: Kysely<DB>,
    private logger: LoggingRepository,
  ) {
    this.logger.setContext(SemanticSearchRepository.name);
  }

  isEnabled() {
    return this.config !== null;
  }

  private getConfig(): SemanticSearchConfig {
    if (!this.config) {
      throw new Error('Semantic search is not configured');
    }
    return this.config;
  }

  async encode(text: string, timeoutMs = DOCUMENT_TIMEOUT_MS): Promise<string> {
    const { url, model, dimensions } = this.getConfig();
    const response = await fetch(new URL('v1/embeddings', url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: [text] }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      throw new Error(`Text embedding request failed with status ${response.status}: ${await response.text()}`);
    }

    const body = (await response.json()) as { data?: Array<{ embedding?: number[] }> };
    const embedding = body.data?.[0]?.embedding;
    if (!embedding || embedding.length !== dimensions) {
      throw new Error(
        `Text embedding model '${model}' returned ${embedding?.length ?? 0} dimensions, ${dimensions} expected`,
      );
    }

    return JSON.stringify(embedding);
  }

  private async encodeQuery(query: string): Promise<string | null> {
    const cached = this.queryCache.get(query);
    if (cached) {
      return cached;
    }

    try {
      const embedding = await this.encode(query, QUERY_TIMEOUT_MS);
      this.queryCache.set(query, embedding);
      return embedding;
    } catch (error) {
      this.logger.warn(`Falling back to CLIP search, text embedding failed: ${error}`);
      return null;
    }
  }

  async ensureTable(): Promise<boolean> {
    const { dimensions } = this.getConfig();
    return this.db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtext('smart_search_text'))`.execute(trx);
      const { rows } = await sql<{ dimensions: number }>`
        select atttypmod as dimensions from pg_attribute
        where attrelid = to_regclass('smart_search_text') and attname = 'embedding'
      `.execute(trx);

      if (rows[0]?.dimensions === dimensions) {
        return false;
      }

      if (rows.length > 0) {
        await sql`drop table smart_search_text`.execute(trx);
      }

      await sql`
        create table smart_search_text (
          "assetId" uuid primary key references asset (id) on update cascade on delete cascade,
          embedding vector(${sql.lit(dimensions)}),
          "sourceHash" text not null,
          "updatedAt" timestamp with time zone not null default now()
        )
      `.execute(trx);
      return true;
    });
  }

  private sources() {
    const { model, locale } = this.getConfig();
    const prefix = [model, SEARCH_DOCUMENT_VERSION, locale].join(FIELD_SEPARATOR);
    const source = this.db
      .selectFrom('asset')
      .leftJoin('asset_exif', 'asset_exif.assetId', 'asset.id')
      .select([
        'asset.id',
        'asset.localDateTime',
        'asset_exif.description',
        'asset_exif.city',
        'asset_exif.state',
        'asset_exif.country',
      ])
      .select(
        sql<string[]>`coalesce((
          select array_agg(distinct person.name order by person.name)
          from asset_face
          inner join person on person."personGroupId" = asset_face."personGroupId" and person."ownerId" = asset."ownerId"
          where asset_face."assetId" = asset.id
            and asset_face."deletedAt" is null
            and asset_face."isVisible"
            and not person."isHidden"
            and person.name <> ''
        ), '{}')`.as('people'),
      )
      .where('asset.deletedAt', 'is', null)
      .where('asset.visibility', '!=', AssetVisibility.Hidden);

    return this.db
      .selectFrom(source.as('source'))
      .selectAll('source')
      .select(
        sql<string>`md5(concat_ws(
          ${FIELD_SEPARATOR}::text,
          ${prefix}::text,
          coalesce(source.description, ''),
          coalesce(source.city, ''),
          coalesce(source.state, ''),
          coalesce(source.country, ''),
          coalesce(to_char(source."localDateTime" at time zone 'UTC', 'YYYY-MM'), ''),
          array_to_string(source.people, ${FIELD_SEPARATOR}::text)
        ))`.as('sourceHash'),
      );
  }

  getSource(assetId: string): Promise<SemanticSearchSource | undefined> {
    return this.sources().where('source.id', '=', assetId).executeTakeFirst();
  }

  async getSourceHash(assetId: string): Promise<string | undefined> {
    const { rows } = await sql<{ sourceHash: string }>`
      select "sourceHash" from smart_search_text where "assetId" = ${assetId}
    `.execute(this.db);
    return rows[0]?.sourceHash;
  }

  async getStaleAssetIds(limit: number): Promise<string[]> {
    const { rows } = await sql<{ id: string }>`
      select source.id
      from (${this.sources()}) as source
      left join smart_search_text on smart_search_text."assetId" = source.id
      where smart_search_text."sourceHash" is distinct from source."sourceHash"
      limit ${limit}
    `.execute(this.db);
    return rows.map(({ id }) => id);
  }

  async upsert(assetId: string, embedding: string | null, sourceHash: string): Promise<void> {
    await sql`
      insert into smart_search_text ("assetId", embedding, "sourceHash", "updatedAt")
      values (${assetId}, ${embedding}, ${sourceHash}, now())
      on conflict ("assetId") do update
      set embedding = excluded.embedding, "sourceHash" = excluded."sourceHash", "updatedAt" = excluded."updatedAt"
    `.execute(this.db);
  }

  async delete(assetId: string): Promise<void> {
    await sql`delete from smart_search_text where "assetId" = ${assetId}`.execute(this.db);
  }

  async searchSmart(pagination: SearchPaginationOptions, options: SmartSearchOptions, query: string) {
    const textEmbedding = await this.encodeQuery(query);
    if (!textEmbedding) {
      return null;
    }

    const { clipWeight } = this.getConfig();
    const offset = (pagination.page - 1) * pagination.size;
    const depth = Math.min(offset + pagination.size + 1, MAX_CANDIDATES);

    return this.db.transaction().execute(async (trx) => {
      await sql`set local vchordrq.probes = ${sql.lit(probes[VectorIndex.Clip])}`.execute(trx);
      const base = () =>
        searchAssetBuilderLegacy(trx, options)
          .where('asset.visibility', '!=', AssetVisibility.Hidden)
          .select('asset.id');

      const semantic = await base()
        .innerJoin(semanticTable, (join) => join.onRef('semantic.assetId', '=', 'asset.id'))
        .where(sql<SqlBool>`semantic.embedding is not null`)
        .orderBy(sql`semantic.embedding <=> ${textEmbedding}`)
        .limit(depth)
        .execute();
      const lexical = await base()
        .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
        .where(textMatchesAllTokens(sql.ref('asset_exif.description'), query))
        .orderBy(textRelevance(sql.ref('asset_exif.description'), query), 'desc')
        .orderBy('asset.id', 'asc')
        .limit(depth)
        .execute();
      const clip =
        clipWeight > 0
          ? await base()
              .innerJoin('smart_search', 'asset.id', 'smart_search.assetId')
              .orderBy(sql`smart_search.embedding <=> ${options.embedding}`)
              .limit(depth)
              .execute()
          : [];

      const ids = fuseRankedLists([
        { ids: semantic.map(({ id }) => id), weight: SEMANTIC_WEIGHT },
        { ids: lexical.map(({ id }) => id), weight: LEXICAL_WEIGHT },
        { ids: clip.map(({ id }) => id), weight: clipWeight },
      ]).slice(offset, offset + pagination.size + 1);

      if (ids.length === 0) {
        return paginationHelper([], pagination.size);
      }

      const items = await searchAssetBuilderLegacy(trx, options)
        .select(columns.searchAsset)
        .where('asset.id', '=', anyUuid(ids))
        .execute();
      return paginationHelper(orderByIds(items, ids), pagination.size);
    });
  }

  async searchSmartV3(
    pagination: PaginationOptions,
    options: Omit<AssetSearchBuilderV3Options, 'order'> & { embedding: string },
    scope: AssetSearchScope,
    query: string,
  ) {
    const textEmbedding = await this.encodeQuery(query);
    if (!textEmbedding) {
      return null;
    }

    const { clipWeight } = this.getConfig();
    const offset = pagination.skip ?? 0;
    const depth = Math.min(offset + pagination.take + 1, MAX_CANDIDATES);
    const { filter } = options;

    return this.db.transaction().execute(async (trx) => {
      await sql`set local vchordrq.probes = ${sql.lit(probes[VectorIndex.Clip])}`.execute(trx);
      const base = () =>
        searchAssetBuilder(trx, { filter }, scope)
          .where('asset.visibility', '!=', AssetVisibility.Hidden)
          .select('asset.id');

      const semantic = await base()
        .innerJoin(semanticTable, (join) => join.onRef('semantic.assetId', '=', 'asset.id'))
        .where(sql<SqlBool>`semantic.embedding is not null`)
        .orderBy(sql`semantic.embedding <=> ${textEmbedding}`)
        .limit(depth)
        .execute();
      const lexical = await base()
        .where(textMatchesAllTokens(sql.ref('asset_exif.description'), query))
        .orderBy(textRelevance(sql.ref('asset_exif.description'), query), 'desc')
        .orderBy('asset.id', 'asc')
        .limit(depth)
        .execute();
      const clip =
        clipWeight > 0
          ? await base()
              .innerJoin('smart_search', 'asset.id', 'smart_search.assetId')
              .orderBy(sql`smart_search.embedding <=> ${options.embedding}`)
              .limit(depth)
              .execute()
          : [];

      const ids = fuseRankedLists([
        { ids: semantic.map(({ id }) => id), weight: SEMANTIC_WEIGHT },
        { ids: lexical.map(({ id }) => id), weight: LEXICAL_WEIGHT },
        { ids: clip.map(({ id }) => id), weight: clipWeight },
      ]).slice(offset, offset + pagination.take + 1);

      if (ids.length === 0) {
        return paginationHelper([], pagination.take);
      }

      const items = await searchAssetBuilder(trx, { filter, withExif: options.withExif }, scope)
        .select(columns.searchAsset)
        .where('asset.id', '=', anyUuid(ids))
        .execute();
      return paginationHelper(orderByIds(items, ids), pagination.take);
    });
  }
}
