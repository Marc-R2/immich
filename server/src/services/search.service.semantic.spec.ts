import { vitest, type Mocked } from 'vitest';
import type { SemanticSearchRepository } from 'src/repositories/semantic-search.repository.js';
import { SearchService } from 'src/services/search.service.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { authStub } from 'test/fixtures/auth.stub.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

describe(`${SearchService.name} with semantic search`, () => {
  let sut: SearchService;
  let mocks: ServiceMocks;
  let semanticSearch: Mocked<SemanticSearchRepository>;

  const setup = (enabled: boolean) => {
    ({ sut, mocks } = newTestService(SearchService));
    semanticSearch = {
      isEnabled: vitest.fn().mockReturnValue(enabled),
      searchSmart: vitest.fn().mockResolvedValue({ hasNextPage: true, items: [] }),
      searchSmartV3: vitest.fn().mockResolvedValue({ hasNextPage: false, items: [] }),
    } as unknown as Mocked<SemanticSearchRepository>;
    Object.assign(sut, { semanticSearchRepository: semanticSearch });

    mocks.partner.getAll.mockResolvedValue([]);
    mocks.machineLearning.encodeText.mockResolvedValue('[1, 2, 3]');
    mocks.search.searchSmart.mockResolvedValue({ hasNextPage: false, items: [] });
    mocks.search.searchSmartV3.mockResolvedValue({ hasNextPage: false, items: [] });
    mocks.search.getEmbedding.mockResolvedValue({ assetId: 'asset-1', embedding: '[1, 2, 3]' });
  };

  beforeEach(() => setup(true));

  it('should use the hybrid search for a text query', async () => {
    const response = await sut.searchSmart(authStub.user1, { size: 50, page: 2, query: 'Cora am Strand' });

    expect(semanticSearch.searchSmart).toHaveBeenCalledWith(
      { page: 2, size: 50 },
      expect.objectContaining({ embedding: '[1, 2, 3]', userIds: [authStub.user1.user.id], visibility: 'not-locked' }),
      'Cora am Strand',
      undefined,
    );
    expect(mocks.search.searchSmart).not.toHaveBeenCalled();
    expect(response.assets.nextPage).toBe('3');
  });

  it('should take the strictness from the query and strip it', async () => {
    await sut.searchSmart(authStub.user1, { size: 50, query: 'Cora am Strand 80%' });

    expect(mocks.machineLearning.encodeText).toHaveBeenCalledWith('Cora am Strand', expect.anything());
    expect(semanticSearch.searchSmart).toHaveBeenCalledWith(
      { page: 1, size: 50 },
      expect.objectContaining({ query: 'Cora am Strand' }),
      'Cora am Strand',
      0.8,
    );
  });

  it('should pass the strictness for the filter shape', async () => {
    await sut.searchSmart(AuthFactory.create(), { size: 100, filter: {}, query: '30% Strand' });

    expect(semanticSearch.searchSmartV3).toHaveBeenCalledWith(
      { take: 100 },
      expect.anything(),
      expect.anything(),
      'Strand',
      0.3,
    );
  });

  it('should keep a percent sign in the query when semantic search is disabled', async () => {
    setup(false);

    await sut.searchSmart(authStub.user1, { size: 50, query: 'Rabatt 80%' });

    expect(mocks.machineLearning.encodeText).toHaveBeenCalledWith('Rabatt 80%', expect.anything());
  });

  it('should fall back to clip when the text embedding fails', async () => {
    semanticSearch.searchSmart.mockResolvedValue(null);

    await sut.searchSmart(authStub.user1, { size: 50, query: 'Cora am Strand' });

    expect(mocks.search.searchSmart).toHaveBeenCalledWith(
      { page: 1, size: 50 },
      expect.objectContaining({ embedding: '[1, 2, 3]' }),
    );
  });

  it('should keep clip for similar asset searches', async () => {
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));

    await sut.searchSmart(authStub.user1, { size: 50, queryAssetId: 'asset-1' });

    expect(semanticSearch.searchSmart).not.toHaveBeenCalled();
    expect(mocks.search.searchSmart).toHaveBeenCalled();
  });

  it('should keep clip when semantic search is disabled', async () => {
    setup(false);

    await sut.searchSmart(authStub.user1, { size: 50, query: 'Cora am Strand' });

    expect(semanticSearch.searchSmart).not.toHaveBeenCalled();
    expect(mocks.search.searchSmart).toHaveBeenCalled();
  });

  it('should use the hybrid search for the filter shape', async () => {
    const auth = AuthFactory.create();

    await sut.searchSmart(auth, { size: 100, filter: {}, query: 'Strand' });

    expect(semanticSearch.searchSmartV3).toHaveBeenCalledWith(
      { take: 100 },
      expect.objectContaining({ embedding: '[1, 2, 3]' }),
      expect.objectContaining({ userIds: [auth.user.id] }),
      'Strand',
      undefined,
    );
    expect(mocks.search.searchSmartV3).not.toHaveBeenCalled();
  });

  it('should fall back to clip for the filter shape', async () => {
    semanticSearch.searchSmartV3.mockResolvedValue(null);

    await sut.searchSmart(AuthFactory.create(), { size: 100, filter: {}, query: 'Strand' });

    expect(mocks.search.searchSmartV3).toHaveBeenCalled();
  });
});
