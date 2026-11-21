import { sql, type RawBuilder, type SqlBool } from 'kysely';

const TEXT_SEARCH_CONFIGS: Record<string, string> = {
  da: 'danish',
  de: 'german',
  en: 'english',
  es: 'spanish',
  fi: 'finnish',
  fr: 'french',
  it: 'italian',
  nl: 'dutch',
  no: 'norwegian',
  pt: 'portuguese',
  ru: 'russian',
  sv: 'swedish',
};

const FUZZY_MIN_TOKEN_LENGTH = 5;

export const getSearchLocale = () => process.env.IMMICH_SEARCH_LOCALE?.trim().toLowerCase() || 'en';

export const getTextSearchConfig = (locale = getSearchLocale()) =>
  TEXT_SEARCH_CONFIGS[locale.split('-', 1)[0]] ?? 'simple';

export const splitSearchTokens = (query: string) => query.split(/\s+/).filter((token) => token.length > 0);

const tokenMatches = (column: RawBuilder<unknown>, token: string, config: string) => {
  const fuzzy =
    token.length >= FUZZY_MIN_TOKEN_LENGTH ? sql<SqlBool>` or f_unaccent(${token}) <<% f_unaccent(${column})` : sql``;
  return sql<SqlBool>`(f_unaccent(${column}) ilike ('%' || f_unaccent(${token}) || '%') or to_tsvector(${config}::regconfig, ${column}) @@ plainto_tsquery(${config}::regconfig, ${token})${fuzzy})`;
};

export const textMatchesAllTokens = (column: RawBuilder<unknown>, query: string): RawBuilder<SqlBool> => {
  const config = getTextSearchConfig();
  const tokens = splitSearchTokens(query);
  if (tokens.length === 0) {
    return sql<SqlBool>`true`;
  }
  return sql<SqlBool>`(${sql.join(
    tokens.map((token) => tokenMatches(column, token, config)),
    sql` and `,
  )})`;
};

export const textRelevance = (column: RawBuilder<unknown>, query: string): RawBuilder<number> => {
  const config = getTextSearchConfig();
  return sql<number>`(ts_rank_cd(to_tsvector(${config}::regconfig, coalesce(${column}, '')), plainto_tsquery(${config}::regconfig, ${query})) + word_similarity(f_unaccent(${query}), f_unaccent(coalesce(${column}, ''))))`;
};
