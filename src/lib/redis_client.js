// /src/lib/redis_client.js - Nexus Substrat Memori Kolektif
// FUNGSI UTAMA:
// 1. Singleton Pattern: Menciptakan dan mengelola SATU koneksi Redis untuk seluruh aplikasi.
//    Ini mencegah pembuatan koneksi yang berlebihan dan boros sumber daya.
// 2. Koneksi Tangguh: Dikonfigurasi untuk secara otomatis mencoba menyambung kembali jika koneksi terputus.
// 3. Pencatatan Status: Memberikan log yang jelas saat koneksi berhasil atau gagal,
//    terintegrasi dengan sistem pencatatan terpusat kita.

import Redis from 'ioredis';
import { logger } from './logger.js';

// Variabel instance tunggal, tersembunyi di dalam scope modul.
let redisClient;

/**
 * Menginisialisasi dan/atau mengembalikan instance klien Redis tunggal.
 * @param {object} config - Objek konfigurasi global AEGIS.
 * @returns {import('ioredis').Redis} Instance klien IORedis.
 */
export function initializeRedis(config) {
  // Hanya membuat instance baru jika belum ada. Inilah inti dari pola singleton.
  if (!redisClient) {
    redisClient = new Redis({
      host: config.redis.host,
      port: config.redis.port,
      password: config.redis.password,
      maxRetriesPerRequest: null, // Terus mencoba koneksi kembali tanpa batas.
      enableReadyCheck: true,
    });

    // Event listener untuk memantau kesehatan koneksi Nexus.
    redisClient.on('connect', () => {
      // Logger mungkin belum sepenuhnya siap saat ini dipanggil pertama kali,
      // jadi console.log bisa jadi fallback jika diperlukan.
      if (logger) {
        logger.info('[Redis] Koneksi ke substrat berhasil. Nexus aktif.');
      } else {
        console.log('[Redis] Koneksi ke substrat berhasil. Nexus aktif.');
      }
    });

    redisClient.on('error', (err) => {
      if (logger) {
        logger.error({ err }, '[Redis] Kegagalan koneksi substrat.');
      } else {
        console.error('[Redis] Kegagalan koneksi substrat:', err);
      }
    });
  }
  return redisClient;
}

// Ekspor instance yang sama untuk diimpor oleh modul lain.
// Modul yang mengimpor ini akan mendapatkan object yang sama setiap saat.
export { redisClient };
