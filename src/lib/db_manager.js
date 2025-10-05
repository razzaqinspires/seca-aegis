import {
  readFileSync,
  writeFileSync,
  existsSync,
  statSync,
  mkdirSync,
  renameSync,
} from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import { fork } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = path.resolve(__dirname, '..', '..', 'database');
const archivePath = path.resolve(__dirname, '..', '..', 'archives');

if (!existsSync(dbPath)) mkdirSync(dbPath, { recursive: true });
if (!existsSync(archivePath)) mkdirSync(archivePath, { recursive: true });

const MAX_FILE_SIZE_GB = 1;
const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_GB * 1024 * 1024 * 1024;

export class ManagedDatabase {
  constructor(dbName) {
    this.dbName = dbName;
    this.filePath = path.join(dbPath, `${dbName}.json`);
    this.data = this.load();
    this.isWriting = false;
    this.writeQueue = [];
  }

  load() {
    if (existsSync(this.filePath)) {
      try {
        const rawData = readFileSync(this.filePath, 'utf-8');
        return JSON.parse(rawData);
      } catch (e) {
        console.error(
          `[DB Manager] Gagal memuat ${this.filePath}. Membuat database baru.`
        );
        return [];
      }
    }
    return [];
  }

  async addEntry(entry, uniqueKey = null) {
    if (uniqueKey) {
      const exists = this.data.some(
        (item) => item[uniqueKey] === entry[uniqueKey]
      );
      if (!exists) {
        this.data.push(entry);
      }
    } else {
      if (!this.data.includes(entry)) {
        this.data.push(entry);
      }
    }
    return this.scheduleWrite();
  }

  async scheduleWrite() {
    if (this.isWriting) {
      if (!this.writeQueue.length) {
        this.writeQueue.push(true);
      }
      return;
    }
    this.isWriting = true;

    try {
      writeFileSync(this.filePath, JSON.stringify(this.data, null, 2));
      await this.checkAndRotate();
    } catch (error) {
      console.error(`[DB Manager] Gagal menulis ke ${this.filePath}:`, error);
    } finally {
      this.isWriting = false;
      if (this.writeQueue.length) {
        this.writeQueue.pop();
        this.scheduleWrite();
      }
    }
  }

  async checkAndRotate() {
    if (!existsSync(this.filePath)) return;

    const stats = statSync(this.filePath);
    if (stats.size > MAX_FILE_SIZE_BYTES) {
      console.log(
        `[DB Manager] Rotasi arsip dimulai untuk ${this.dbName}.json`
      );

      const tempFileName = `${this.dbName}-${Date.now()}.json`;
      const tempFilePath = path.join(dbPath, tempFileName);

      renameSync(this.filePath, tempFilePath);
      this.data = []; // Reset memori

      const worker = fork(
        path.resolve(__dirname, '..', 'workers', 'archive.worker.js')
      );

      const archiveDbPath = path.join(archivePath, this.dbName);
      if (!existsSync(archiveDbPath))
        mkdirSync(archiveDbPath, { recursive: true });

      worker.send({
        filePath: tempFilePath,
        dbName: this.dbName,
        archivePath: archiveDbPath,
      });
    }
  }

  find(query) {
    return this.data.filter((item) =>
      Object.keys(query).every((key) => item[key] === query[key])
    );
  }

  findOne(query) {
    return this.data.find((item) =>
      Object.keys(query).every((key) => item[key] === query[key])
    );
  }

  update(query, newData) {
    let updated = false;
    this.data = this.data.map((item) => {
      if (Object.keys(query).every((key) => item[key] === query[key])) {
        updated = true;
        return { ...item, ...newData };
      }
      return item;
    });
    if (updated) this.scheduleWrite();
  }
}
