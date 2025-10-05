// main.js - Overmind v1.7 - Absolute Lifecycle Authority
import cluster from 'cluster';
import os from 'os';
import path from 'path';
import http from 'http';
import express from 'express';
import { Server as SocketIOServer } from 'socket.io';
import { readFileSync, existsSync } from 'fs';
import { fileURLToPath } from 'url';
import chokidar from 'chokidar';
import { fork } from 'child_process'; // <-- IMPORT BARU
import { initializeLogger } from './src/lib/logger.js';
import { initializeRedis } from './src/lib/redis_client.js';
import { cleanupBackupFiles, cleanupSession } from './src/lib/housekeeper.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const configPath = path.join(__dirname, 'config.json');

if (!existsSync(configPath)) {
  console.error('[Overmind] KRITIS: File config.json tidak ditemukan.');
  process.exit(1);
}

const config = JSON.parse(readFileSync(configPath, 'utf-8'));
const logger = initializeLogger(config);
const redis = initializeRedis(config);

if (cluster.isPrimary) {
  (async () => {
    await cleanupBackupFiles(__dirname, logger);
    // await cleanupSession('auth_info', __dirname, logger);

    logger.info(`AEGIS v1.7 - Absolute Lifecycle Authority`);
    logger.info(`[Overmind] Proses Overmind aktif pada PID: ${process.pid}`);

    const workerStatus = {};
    const clusterMetrics = { queueLength: 0 };

    const app = express();
    const server = http.createServer(app);
    const io = new SocketIOServer(server);

    if (config.dashboard.enabled) {
      app.get('/', (req, res) =>
        res.sendFile(path.resolve('dashboard/index.html'))
      );
      io.on('connection', (socket) => {
        logger.info('[Dashboard] Arsitek terhubung.');
        socket.emit('full_sync', {
          workers: workerStatus,
          metrics: clusterMetrics,
        });
      });
      server.listen(config.dashboard.port, () => {
        logger.info(
          `[Overmind] Dashboard aktif pada http://localhost:${config.dashboard.port}`
        );
      });
    }

    const totalDrones = os.availableParallelism();
    const ingestorCount = config.scaling.ingestorDrones || 1;

    let ingestorProcess;

    function spawnIngestor() {
      logger.info('[Overmind] Melahirkan Ingestor dalam proses terisolasi...');
      const ingestorLauncherPath = path.join(__dirname, 'ingestor-launcher.js');
      // Gunakan 'pipe' untuk stdout/stderr agar log Ingestor tetap muncul di konsol Overmind
      ingestorProcess = fork(ingestorLauncherPath, [], {
        stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
      });

      // **PEMULIHAN SIRKUIT SARAF:** Overmind kini mendengarkan Ingestor
      ingestorProcess.on('message', (msg) => {
        // Kita perlakukan Ingestor seolah-olah ia adalah worker #0
        handleIPC({ id: 0, process: ingestorProcess }, msg);
      });

      // Salurkan output log mentah dari Ingestor ke logger Overmind
      ingestorProcess.stdout.on('data', (data) =>
        console.log(`[Ingestor STDOUT]: ${data.toString().trim()}`)
      );
      ingestorProcess.stderr.on('data', (data) =>
        console.error(`[Ingestor STDERR]: ${data.toString().trim()}`)
      );

      ingestorProcess.on('exit', (code) => {
        logger.error(
          `[Overmind] Ingestor terisolasi telah gugur dengan kode: ${code}.`
        );
        delete workerStatus[0]; // Hapus status Ingestor
        io.emit('worker_update', workerStatus);
        if (code !== 0) {
          logger.warn(
            '[Overmind] Mencoba melahirkan kembali Ingestor dalam 5 detik...'
          );
          setTimeout(spawnIngestor, 5000);
        }
      });
      workerStatus[0] = {
        role: 'INGESTOR',
        pid: ingestorProcess.pid,
        status: 'initializing',
      };
    }
    spawnIngestor();

    // Spawning Processor drones tidak berubah
    const processorCount =
      os.availableParallelism() - 1 > 0 ? os.availableParallelism() - 1 : 1;
    logger.info(
      `[Overmind] Melahirkan ${processorCount} Processor(s) dalam kluster...`
    );
    for (let i = 0; i < processorCount; i++) {
      const worker = cluster.fork({ WORKER_ROLE: 'PROCESSOR' });
      workerStatus[worker.id] = {
        role: 'PROCESSOR',
        pid: worker.process.pid,
        status: 'initializing',
      };
      worker.on('message', (msg) => handleIPC(worker, msg));
    }

    const runJanitor = async () => {
      try {
        const processingQueues = await redis.keys(
          `${config.redis.queues.processing_prefix}:*`
        );
        for (const queue of processingQueues) {
          const job = await redis.lindex(queue, -1);
          if (job) {
            const jobData = JSON.parse(job);
            const elapsedSeconds =
              (new Date().getTime() -
                new Date(jobData.ingestedAt || 0).getTime()) /
              1000;
            if (elapsedSeconds > config.scaling.jobTimeoutSeconds) {
              logger.warn(
                { job: jobData.text },
                `[Janitor] Tugas yatim piatu terdeteksi. Mengembalikan...`
              );
              await redis.lpush(
                config.redis.queues.main,
                await redis.rpop(queue)
              );
            }
          } else {
            await redis.del(queue);
          }
        }
      } catch (error) {
        logger.error(
          { err: error },
          '[Janitor] Gagal menjalankan siklus pembersihan.'
        );
      }
    };
    setInterval(runJanitor, 30000);
    logger.info('[Overmind] Proses Janitor aktif.');

    function handleIPC(worker, msg) {
      switch (msg.type) {
        case 'status':
          logger.info(
            msg.payload,
            `[Overmind] Laporan status dari Drone ${workerStatus[worker.id]?.role} #${worker.id}`
          );
          workerStatus[worker.id] = {
            ...workerStatus[worker.id],
            ...msg.payload,
            lastUpdate: new Date().toISOString(),
          };
          io.emit('worker_update', workerStatus);
          break;
        case 'log':
          const { level, data, msg: logMsg } = msg.payload;
          logger[level](
            {
              ...data,
              droneId: worker.id,
              droneRole: workerStatus[worker.id]?.role,
            },
            logMsg
          );
          io.emit('new_log', {
            level,
            ...data,
            droneId: worker.id,
            role: workerStatus[worker.id]?.role,
            msg: logMsg,
          });
          break;
        case 'remote_command':
          logger.warn(
            { command: msg.payload },
            `[Overmind] Menerima perintah remote`
          );
          handleRemoteCommand(msg.payload).then((response) => {
            worker.send({
              type: 'command_response',
              payload: { response, originalChat: msg.payload.chat },
            });
          });
          break;
      }
    }

    async function handleRemoteCommand(payload) {
      const { command, args } = payload;
      switch (command) {
        case 'status':
          const queueLength = await redis.llen(config.redis.queues.main);
          return (
            `--- AEGIS CLUSTER STATUS ---\n\n` +
            `Overmind PID: ${process.pid}\n` +
            `Total Drones: ${Object.keys(cluster.workers).length}\n` +
            `Jobs in Queue: ${queueLength}\n\n` +
            `--- Drone Details ---\n` +
            Object.values(workerStatus)
              .map(
                (w) =>
                  `  - ID:${w.id || 'N/A'}, PID: ${w.pid}, Role: ${w.role}, Status: ${w.status}`
              )
              .join('\n')
          );
        case 'restart':
          const targetId = args[0];
          const targetWorker = cluster.workers[targetId];
          if (targetWorker) {
            logger.warn(
              `[Overmind] Memulai ulang Drone #${targetId} via remote command.`
            );
            targetWorker.disconnect();
            return `Perintah untuk me-restart Drone #${targetId} (PID: ${targetWorker.process.pid}) telah dikirim.`;
          }
          return `Drone dengan ID #${targetId} tidak ditemukan.`;
        default:
          return `Perintah remote '${command}' tidak dikenali.`;
      }
    }

    cluster.on('exit', (worker, code) => {
      const workerInfo = workerStatus[worker.id] || {
        role: process.env.WORKER_ROLE || 'UNKNOWN',
      };
      logger.error(
        `[Overmind] Drone ${workerInfo.role} #${worker.id} (PID: ${worker.process.pid}) telah gugur.`
      );
      delete workerStatus[worker.id];
      io.emit('worker_update', workerStatus);
      if (code !== 0 && !worker.exitedAfterDisconnect) {
        logger.warn('[Overmind] Inisiasi protokol kelahiran kembali...');
        const newWorker = cluster.fork({ WORKER_ROLE: workerInfo.role });
        workerStatus[newWorker.id] = {
          role: workerInfo.role,
          pid: newWorker.process.pid,
          status: 'reinitializing',
        };
        newWorker.on('message', (msg) => handleIPC(newWorker, msg));
      }
    });

    const watcher = chokidar.watch(path.join(__dirname, 'src'), {
      persistent: true,
      ignoreInitial: true,
    });
    watcher.on('change', (filePath) => {
      logger.warn(
        `[Bootloader] Perubahan terdeteksi pada: ${path.basename(filePath)}. Regenerasi Drone...`
      );
      for (const id in cluster.workers) {
        cluster.workers[id].disconnect();
      }
    });
    logger.info('[Bootloader] Sistem hot-reload aktif.');

    watcher.on('change', (filePath) => {
      logger.warn(
        `[Bootloader] Terdeteksi perubahan neuroplastis pada: ${path.basename(filePath)}`
      );
      logger.warn(
        `[Bootloader] Memulai siklus regenerasi untuk semua Drone...`
      );
      for (const id in cluster.workers) {
        cluster.workers[id].disconnect();
      }
    });
    logger.info(
      '[Bootloader] Sistem pemantauan neuroplastisitas (hot-reload) aktif.'
    );

    const shutdown = () => {
      logger.warn(
        '[Overmind] Menerima sinyal shutdown. Memulai protokol kematian anggun...'
      );

      // Hentikan sistem eksternal
      watcher.close();
      if (server)
        server.close(() => logger.info('[Overmind] Server web dinonaktifkan.'));
      if (ingestorProcess) ingestorProcess.kill();

      // Cek apakah masih ada drone yang hidup
      if (Object.keys(cluster.workers).length === 0) {
        logger.info('[Overmind] Tidak ada Drone aktif. Hibernasi selesai.');
        process.exit(0);
        return;
      }

      // Atur failsafe timeout jika ada drone yang macet
      const shutdownTimeout = setTimeout(() => {
        logger.error(
          '[Overmind] Failsafe: Memaksa shutdown setelah 10 detik. Beberapa Drone mungkin tidak merespon.'
        );
        process.exit(1);
      }, 10000);

      // Dengarkan event 'disconnect' dari setiap drone
      cluster.on('disconnect', (worker) => {
        logger.info(
          `[Overmind] Drone #${worker.id} telah terkonfirmasi offline.`
        );
        // Jika semua drone sudah offline, matikan Overmind
        if (Object.keys(cluster.workers).length === 0) {
          clearTimeout(shutdownTimeout); // Batalkan failsafe
          logger.info(
            '[Overmind] Semua Drone telah hibernasi. Overmind sekarang offline.'
          );
          process.exit(0);
        }
      });

      // Kirim perintah disconnect ke semua drone yang masih hidup
      for (const id in cluster.workers) {
        cluster.workers[id].disconnect();
      }
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  })().catch((err) =>
    logger.fatal({ err }, 'Kegagalan tak terduga pada Overmind.')
  );
} else {
  const role = process.env.WORKER_ROLE;
  if (role === 'PROCESSOR') {
    const droneLogger = initializeLogger(config);
    initializeRedis(config);
    const startProcessor = async () => {
      try {
        const { AegisProcessor } = await import(
          './src/core/aegis_processor.js'
        );
        const agent = new AegisProcessor(config, droneLogger);
        await agent.process();
      } catch (error) {
        droneLogger.fatal(
          { err: error, role },
          `Kegagalan katastrofik pada Processor`
        );
        process.exit(1);
      }
    };
    startProcessor();
  }
}
