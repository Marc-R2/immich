import {
  fuseRankedLists,
  loadSemanticSearchConfig,
  parseSearchStrictness,
  relevanceThreshold,
} from 'src/repositories/semantic-search.repository.js';

describe(loadSemanticSearchConfig.name, () => {
  it('should be disabled without a url', () => {
    expect(loadSemanticSearchConfig({})).toBeNull();
    expect(loadSemanticSearchConfig({ IMMICH_SEMANTIC_SEARCH_URL: '  ' })).toBeNull();
  });

  it('should use defaults', () => {
    expect(loadSemanticSearchConfig({ IMMICH_SEMANTIC_SEARCH_URL: 'http://embedding:11434' })).toEqual({
      url: 'http://embedding:11434/',
      model: 'bge-m3',
      dimensions: 1024,
      clipWeight: 0.5,
      minSimilarity: 0.4,
      clipMinSimilarity: 0.25,
      relativeCutoff: 0.5,
      locale: expect.any(String),
    });
  });

  it('should read overrides', () => {
    expect(
      loadSemanticSearchConfig({
        IMMICH_SEMANTIC_SEARCH_URL: 'http://embedding:8080/api/',
        IMMICH_SEMANTIC_SEARCH_MODEL: 'multilingual-e5',
        IMMICH_SEMANTIC_SEARCH_DIMENSIONS: '768',
        IMMICH_SEMANTIC_SEARCH_CLIP_WEIGHT: '0',
      }),
    ).toMatchObject({ url: 'http://embedding:8080/api/', model: 'multilingual-e5', dimensions: 768, clipWeight: 0 });
  });

  it('should ignore invalid numbers', () => {
    expect(
      loadSemanticSearchConfig({
        IMMICH_SEMANTIC_SEARCH_URL: 'http://embedding',
        IMMICH_SEMANTIC_SEARCH_DIMENSIONS: 'abc',
        IMMICH_SEMANTIC_SEARCH_CLIP_WEIGHT: '',
      }),
    ).toMatchObject({ dimensions: 1024, clipWeight: 0.5 });
  });
});

describe(fuseRankedLists.name, () => {
  it('should rank items found by several lists first', () => {
    expect(
      fuseRankedLists([
        { ids: ['a', 'b', 'c'], weight: 1 },
        { ids: ['c', 'd'], weight: 1 },
      ]),
    ).toEqual(['c', 'a', 'b', 'd']);
  });

  it('should respect weights', () => {
    expect(
      fuseRankedLists([
        { ids: ['text'], weight: 1 },
        { ids: ['clip'], weight: 0.5 },
      ]),
    ).toEqual(['text', 'clip']);
  });

  it('should keep items of zero weight lists behind weighted ones', () => {
    expect(
      fuseRankedLists([
        { ids: ['b'], weight: 1 },
        { ids: ['a'], weight: 0 },
      ]),
    ).toEqual(['b', 'a']);
  });

  it('should break ties by id', () => {
    expect(
      fuseRankedLists([
        { ids: ['b'], weight: 1 },
        { ids: ['a'], weight: 1 },
      ]),
    ).toEqual(['a', 'b']);
  });
});

describe(parseSearchStrictness.name, () => {
  it.each([
    ['Hund 80%', 'Hund', 0.8],
    ['80% Hund', 'Hund', 0.8],
    ['Cora am Strand 0%', 'Cora am Strand', 0],
    ['  Hund   150% ', 'Hund', 1],
  ])('should read %s', (input, query, strictness) => {
    expect(parseSearchStrictness(input)).toEqual({ query, strictness });
  });

  it.each(['Hund', '80%', 'Hund 80% Strand', 'Hund 8.5%', 'Hund %'])('should leave %s alone', (input) => {
    expect(parseSearchStrictness(input)).toEqual({ query: input });
  });
});

describe(relevanceThreshold.name, () => {
  it('should keep nothing without candidates', () => {
    expect(relevanceThreshold([], 0.5, 0)).toBe(Infinity);
  });

  it('should cut between median and top', () => {
    expect(relevanceThreshold([0.2, 0.6, 0.4, 0.3, 0.5], 0.5, 0)).toBeCloseTo(0.5);
  });

  it('should respect the floor', () => {
    expect(relevanceThreshold([0.2, 0.3, 0.25], 0.5, 0.4)).toBe(0.4);
  });

  it('should go from the median to the top', () => {
    expect(relevanceThreshold([0.6, 0.4, 0.2], 0, 0)).toBeCloseTo(0.4);
    expect(relevanceThreshold([0.6, 0.4, 0.2], 1, 0)).toBeCloseTo(0.6);
  });
});
