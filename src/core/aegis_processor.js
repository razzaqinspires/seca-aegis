// /src/core/aegis_processor.js - Eksekutor dengan Sirkuit Sempurna v1.8.1 (Final)
import { redisClient } from '../lib/redis_client.js';
import { CommandExecutor } from '../lib/command_executor.js';

export class AegisProcessor {
  constructor(config, logger) {
    this.config = config;
    this.logger = logger;
    this.redis = redisClient;
    this.commandExecutor = new CommandExecutor(this.config, this.logger);
    this.processingQueue = `${config.redis.queues.processing_prefix}:${process.pid}`;
  }

  async process() {
    process.send({
      type: 'status',
      payload: { status: 'online', pid: process.pid, role: 'PROCESSOR' },
    });
    this.logger.info(`[Processor] Loop pemrosesan tugas abadi dimulai.`);

    while (true) {
      let jobDataRaw = null;
      try {
        jobDataRaw = await this.redis.brpoplpush(
          this.config.redis.queues.main,
          this.processingQueue,
          0
        );

        // LOG DIAGNOSTIK FINAL: Jika log ini muncul, tugas TELAH sampai di Processor.
        this.logger.fatal(
          { rawJob: jobDataRaw },
          '[[DIAGNOSTIK FINAL]]: TUGAS BERHASIL DIAMBIL DARI REDIS'
        );

        process.send({
          type: 'status',
          payload: { status: 'processing', pid: process.pid },
        });

        const jobData = JSON.parse(jobDataRaw);

        const replyJob = await this.commandExecutor.execute(
          jobData,
          process.pid
        );

        if (replyJob) {
          const sendJobPayload = {
            type: 'send_message',
            payload: { jid: replyJob.to, message: replyJob.message },
          };
          await this.redis.lpush(
            this.config.redis.queues.send,
            JSON.stringify(sendJobPayload)
          );
        }

        await this.redis.lrem(this.processingQueue, -1, jobDataRaw);

        process.send({
          type: 'status',
          payload: { status: 'online', pid: process.pid },
        });
      } catch (error) {
        this.logger.error(
          { err: error, job: jobDataRaw },
          '[Processor] Gagal memproses tugas. Janitor akan memulihkannya.'
        );
        process.send({
          type: 'status',
          payload: { status: 'error', pid: process.pid },
        });
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }
  }
}
