import { Inject, Injectable } from '@nestjs/common';
import { OnEvent, OnJob } from 'src/decorators.js';
import { BootstrapEventPriority, ImmichWorker, JobName, JobStatus, QueueName } from 'src/enum.js';
import type { ArgOf } from 'src/repositories/event.repository.js';
import { SemanticSearchRepository } from 'src/repositories/semantic-search.repository.js';
import { BaseService } from 'src/services/base.service.js';
import type { JobOf } from 'src/types.js';
import { handlePromiseError } from 'src/utils/misc.js';
import { buildSearchDocument } from 'src/utils/search-document.js';

const RECONCILE_CRON = '*/5 * * * *';
const RECONCILE_BATCH_SIZE = 1000;

@Injectable()
export class SemanticSearchService extends BaseService {
  @Inject(SemanticSearchRepository)
  protected semanticSearchRepository!: SemanticSearchRepository;

  @OnEvent({ name: 'AppBootstrap', priority: BootstrapEventPriority.SystemConfig - 1 })
  async onBootstrap() {
    if (!this.semanticSearchRepository.isEnabled()) {
      return;
    }

    const created = await this.semanticSearchRepository.ensureTable();
    if (created) {
      this.logger.log('Created the text embedding table, all assets will be indexed');
    }
  }

  @OnEvent({ name: 'ConfigInit', workers: [ImmichWorker.Microservices] })
  onConfigInit() {
    const config = this.semanticSearchRepository.config;
    if (!config) {
      return;
    }

    this.logger.log(`Semantic search uses model '${config.model}' at ${config.url}`);
    this.cronRepository.create({
      name: 'semanticSearchReconcile',
      expression: RECONCILE_CRON,
      onTick: () => handlePromiseError(this.queueStale(), this.logger),
    });
    handlePromiseError(this.queueStale(), this.logger);
  }

  @OnEvent({ name: 'AssetMetadataExtracted', workers: [ImmichWorker.Microservices] })
  async onAssetMetadataExtracted({ assetId }: ArgOf<'AssetMetadataExtracted'>) {
    if (!this.semanticSearchRepository.isEnabled()) {
      return;
    }

    await this.jobRepository.queue({ name: JobName.SmartSearchText, data: { id: assetId } });
  }

  async queueStale() {
    const counts = await this.jobRepository.getJobCounts(QueueName.SmartSearch);
    if (counts.waiting + counts.active + counts.delayed > 0) {
      return;
    }

    const ids = await this.semanticSearchRepository.getStaleAssetIds(RECONCILE_BATCH_SIZE);
    if (ids.length === 0) {
      return;
    }

    this.logger.log(`Queueing ${ids.length} assets for text embedding`);
    await this.jobRepository.queueAll(ids.map((id) => ({ name: JobName.SmartSearchText, data: { id } })));
  }

  @OnJob({ name: JobName.SmartSearchText, queue: QueueName.SmartSearch })
  async handleEncodeText({ id }: JobOf<JobName.SmartSearchText>): Promise<JobStatus> {
    const config = this.semanticSearchRepository.config;
    if (!config) {
      return JobStatus.Skipped;
    }

    const source = await this.semanticSearchRepository.getSource(id);
    if (!source) {
      await this.semanticSearchRepository.delete(id);
      return JobStatus.Skipped;
    }

    const currentHash = await this.semanticSearchRepository.getSourceHash(id);
    if (currentHash === source.sourceHash) {
      return JobStatus.Skipped;
    }

    const document = buildSearchDocument(source, config.locale);
    const embedding = document ? await this.semanticSearchRepository.encode(document) : null;
    await this.semanticSearchRepository.upsert(id, embedding, source.sourceHash);

    return JobStatus.Success;
  }
}
