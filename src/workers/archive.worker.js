// src/workers/archive.worker.js
import { parentPort } from 'worker_threads';
import zlib from 'zlib';
import tar from 'tar-fs';
import fs from 'fs';
import path from 'path';

parentPort.on('message', ({ filePath, dbName }) => {
  const archiveName = `${path.basename(filePath, '.json')}.tar.gz`;
  const archivePath = path.join('./archives', dbName, archiveName);

  const pack = tar.pack(path.dirname(filePath), {
    entries: [path.basename(filePath)],
  });

  const gzip = zlib.createGzip();
  const dest = fs.createWriteStream(archivePath);

  pack.pipe(gzip).pipe(dest);

  dest.on('finish', () => {
    parentPort.postMessage({ success: true, archivePath });
  });

  dest.on('error', (err) => {
    parentPort.postMessage({ success: false, error: err.message });
  });
});
