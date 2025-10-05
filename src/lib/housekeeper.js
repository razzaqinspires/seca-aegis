// /src/lib/housekeeper.js - Sistem Imunitas & Metabolisme Basal v1.1
import { readdir, unlink, rm } from 'fs/promises';
import path from 'path';

/**
 * Memindai dan membersihkan file backup (.bak) dari direktori utama.
 */
export async function cleanupBackupFiles(rootDir, logger) {
  logger.info(
    '[Housekeeper] Memulai siklus pembersihan metabolisme basal (.bak)...'
  );
  try {
    const allFiles = await readdir(rootDir);
    const backupFiles = allFiles.filter((file) => file.endsWith('.bak'));

    if (backupFiles.length === 0) {
      logger.info('[Housekeeper] Tidak ada sisa .bak yang ditemukan.');
      return;
    }

    logger.warn(
      `[Housekeeper] Ditemukan ${backupFiles.length} file .bak. Memulai pemusnahan...`
    );
    for (const file of backupFiles) {
      await unlink(path.join(rootDir, file));
    }
    logger.info('[Housekeeper] Pembersihan .bak selesai.');
  } catch (error) {
    logger.error(
      { err: error },
      '[Housekeeper] Gagal saat membersihkan file .bak.'
    );
  }
}

/**
 * Membersihkan direktori sesi Baileys untuk memastikan kelahiran yang murni.
 * @param {string} sessionDir - Nama direktori sesi (misal: 'auth_info').
 * @param {string} rootDir - Direktori root proyek.
 * @param {import('pino').Logger} logger - Instance logger terpusat.
 */
export async function cleanupSession(sessionDir, rootDir, logger) {
  logger.warn(
    `[Housekeeper] Memulai protokol sterilisasi untuk direktori sesi: ${sessionDir}`
  );
  try {
    const dirPath = path.join(rootDir, sessionDir);
    await rm(dirPath, { recursive: true, force: true });
    logger.info(
      `[Housekeeper] Sterilisasi direktori ${sessionDir} berhasil. Siap untuk sesi baru.`
    );
  } catch (error) {
    logger.error(
      { err: error },
      `[Housekeeper] Gagal mensterilkan direktori sesi ${sessionDir}.`
    );
  }
}
