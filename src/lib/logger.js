// src/lib/logger.js
import cluster from 'cluster';
import pino from 'pino';
import fs from 'fs';
import path from 'path';

let logger;

export function initializeLogger(config) {
  if (cluster.isPrimary) {
    // --- Mode Overmind: Menerima log dan menuliskannya ---
    const logDir = config.logging.logDirectory || './logs';
    if (config.logging.logToFile && !fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }

    const transport = config.logging.logToFile
      ? pino.transport({
          targets: [
            {
              target: 'pino/file',
              options: { destination: path.join(logDir, 'aegis.log') },
            },
            {
              target: 'pino-pretty',
              options: { colorize: true, translateTime: 'SYS:standard' },
            },
          ],
        })
      : pino.transport({
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'SYS:standard' },
        });

    logger = pino(
      {
        level: config.logging.level || 'info',
      },
      transport
    );
  } else {
    // --- Mode Drone: Mengirim log ke Overmind via IPC ---
    const createLogSender = (level) => (data, msg) => {
      process.send({
        type: 'log',
        payload: {
          level,
          pid: process.pid,
          data: typeof data === 'object' ? data : { msg: data }, // Pastikan data adalah objek
          msg: msg || (typeof data === 'string' ? data : 'Log Entry'),
        },
      });
    };

    logger = {
      info: createLogSender('info'),
      warn: createLogSender('warn'),
      error: createLogSender('error'),
      debug: createLogSender('debug'),
      fatal: createLogSender('fatal'),
    };
  }
  return logger;
}

// Ekspor instance logger yang sudah diinisialisasi untuk digunakan di seluruh aplikasi
export { logger };
