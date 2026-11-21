import { fuseRankedLists, loadSemanticSearchConfig } from 'src/repositories/semantic-search.repository.js';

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
