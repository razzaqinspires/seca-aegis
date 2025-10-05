// ingestor-launcher.js - Peluncur Terisolasi untuk Ingestor
// File ini dijalankan sebagai child_process, bukan cluster fork, untuk stabilitas koneksi Baileys.

import { readFileSync } from 'fs';
import { initializeLogger } from './src/lib/logger.js';
import { initializeRedis } from './src/lib/redis_client.js';
import { AegisIngestor } from './src/core/aegis_ingestor.js';

// Inisialisasi lingkungan minimal yang dibutuhkan Ingestor
const config = JSON.parse(readFileSync('./config.json', 'utf-8'));
const logger = initializeLogger(config);
initializeRedis(config);

const startIngestor = async () => {
  try {
    logger.info(
      '[Launcher] Memulai sekuens kebangkitan Ingestor terisolasi...'
    );
    const agent = new AegisIngestor(config, logger);
    await agent.listen();
  } catch (error) {
    logger.fatal(
      { err: error },
      `[Launcher] Kegagalan katastrofik pada Ingestor.`
    );
    process.exit(1); // Keluar untuk memberi tahu Overmind agar mencoba lagi
  }
};

startIngestor();
