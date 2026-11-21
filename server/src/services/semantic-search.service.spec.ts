import { Mocked, vitest } from 'vitest';
import { JobName, JobStatus, QueueName } from 'src/enum.js';
import type { SemanticSearchConfig, SemanticSearchRepository } from 'src/repositories/semantic-search.repository.js';
import { SemanticSearchService } from 'src/services/semantic-search.service.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

const config: SemanticSearchConfig = {
  url: 'http://embedding:11434/',
  model: 'bge-m3',
  dimensions: 1024,
  clipWeight: 0.5,
  minSimilarity: 0.4,
  clipMinSimilarity: 0.25,
  relativeCutoff: 0.5,
  locale: 'de',
};

const source = {
  id: 'asset-1',
  description: 'Cora steht am Strand.',
  people: ['Cora'],
  city: 'Hamburg',
  state: null,
  country: 'Deutschland',
  localDateTime: new Date('2024-07-14T12:00:00Z'),
  sourceHash: 'hash-new',
};

const newSemanticSearchRepository = (value: SemanticSearchConfig | null) =>
  ({
    config: value,
    isEnabled: vitest.fn().mockReturnValue(value !== null),
    ensureTable: vitest.fn().mockResolvedValue(false),
    encode: vitest.fn().mockResolvedValue('[0.1,0.2]'),
    getSource: vitest.fn().mockResolvedValue(source),
    getSourceHash: vitest.fn().mockResolvedValue('hash-old'),
    getStaleAssetIds: vitest.fn().mockResolvedValue([]),
    upsert: vitest.fn().mockResolvedValue(undefined),
    delete: vitest.fn().mockResolvedValue(undefined),
  }) as unknown as Mocked<SemanticSearchRepository>;

describe(SemanticSearchService.name, () => {
  let sut: SemanticSearchService;
  let mocks: ServiceMocks;
  let semanticSearch: Mocked<SemanticSearchRepository>;

  const setup = (value: SemanticSearchConfig | null = config) => {
    ({ sut, mocks } = newTestService(SemanticSearchService));
    semanticSearch = newSemanticSearchRepository(value);
    Object.assign(sut, { semanticSearchRepository: semanticSearch });
    mocks.job.getJobCounts.mockResolvedValue({ active: 0, completed: 0, failed: 0, delayed: 0, waiting: 0 });
  };

  beforeEach(() => setup());

  describe('onBootstrap', () => {
    it('should create the table when enabled', async () => {
      await sut.onBootstrap();
      expect(semanticSearch.ensureTable).toHaveBeenCalledOnce();
    });

    it('should do nothing when disabled', async () => {
      setup(null);
      await sut.onBootstrap();
      expect(semanticSearch.ensureTable).not.toHaveBeenCalled();
    });
  });

  describe('onConfigInit', () => {
    it('should schedule the reconciliation', () => {
      mocks.cron.create.mockReturnValue();
      sut.onConfigInit();
      expect(mocks.cron.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'semanticSearchReconcile' }));
    });

    it('should not schedule anything when disabled', () => {
      setup(null);
      sut.onConfigInit();
      expect(mocks.cron.create).not.toHaveBeenCalled();
    });
  });

  describe('onAssetMetadataExtracted', () => {
    it('should queue the asset', async () => {
      await sut.onAssetMetadataExtracted({ assetId: 'asset-1', userId: 'user-1' });
      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.SmartSearchText, data: { id: 'asset-1' } });
    });

    it('should not queue when disabled', async () => {
      setup(null);
      await sut.onAssetMetadataExtracted({ assetId: 'asset-1', userId: 'user-1' });
      expect(mocks.job.queue).not.toHaveBeenCalled();
    });
  });

  describe('queueStale', () => {
    it('should wait while the smart search queue is busy', async () => {
      mocks.job.getJobCounts.mockResolvedValue({ active: 1, completed: 0, failed: 0, delayed: 0, waiting: 0 });
      await sut.queueStale();
      expect(mocks.job.getJobCounts).toHaveBeenCalledWith(QueueName.SmartSearch);
      expect(semanticSearch.getStaleAssetIds).not.toHaveBeenCalled();
    });

    it('should queue stale assets', async () => {
      semanticSearch.getStaleAssetIds.mockResolvedValue(['asset-1', 'asset-2']);
      await sut.queueStale();
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.SmartSearchText, data: { id: 'asset-1' } },
        { name: JobName.SmartSearchText, data: { id: 'asset-2' } },
      ]);
    });

    it('should not queue anything when nothing is stale', async () => {
      await sut.queueStale();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
    });
  });

  describe('handleEncodeText', () => {
    it('should skip when disabled', async () => {
      setup(null);
      await expect(sut.handleEncodeText({ id: 'asset-1' })).resolves.toBe(JobStatus.Skipped);
      expect(semanticSearch.getSource).not.toHaveBeenCalled();
    });

    it('should remove the embedding of a missing asset', async () => {
      semanticSearch.getSource.mockResolvedValue(undefined);
      await expect(sut.handleEncodeText({ id: 'asset-1' })).resolves.toBe(JobStatus.Skipped);
      expect(semanticSearch.delete).toHaveBeenCalledWith('asset-1');
    });

    it('should skip an unchanged asset', async () => {
      semanticSearch.getSourceHash.mockResolvedValue('hash-new');
      await expect(sut.handleEncodeText({ id: 'asset-1' })).resolves.toBe(JobStatus.Skipped);
      expect(semanticSearch.encode).not.toHaveBeenCalled();
    });

    it('should embed the search document', async () => {
      await expect(sut.handleEncodeText({ id: 'asset-1' })).resolves.toBe(JobStatus.Success);
      expect(semanticSearch.encode).toHaveBeenCalledWith(
        [
          'Cora steht am Strand.',
          'Personen: Cora',
          'Ort: Hamburg, Deutschland',
          'Aufgenommen: Juli 2024 (Sommer)',
        ].join('\n'),
      );
      expect(semanticSearch.upsert).toHaveBeenCalledWith('asset-1', '[0.1,0.2]', 'hash-new');
    });

    it('should store an empty embedding for an asset without text', async () => {
      semanticSearch.getSource.mockResolvedValue({
        ...source,
        description: null,
        people: [],
        city: null,
        country: null,
      });
      await expect(sut.handleEncodeText({ id: 'asset-1' })).resolves.toBe(JobStatus.Success);
      expect(semanticSearch.encode).not.toHaveBeenCalled();
      expect(semanticSearch.upsert).toHaveBeenCalledWith('asset-1', null, 'hash-new');
    });

    it('should fail when the embedding fails', async () => {
      semanticSearch.encode.mockRejectedValue(new Error('connection refused'));
      await expect(sut.handleEncodeText({ id: 'asset-1' })).rejects.toThrow('connection refused');
      expect(semanticSearch.upsert).not.toHaveBeenCalled();
    });
  });
});
