// /src/core/aegis_ingestor.js - Drone dengan Peran Sensor (Ingestor)
// FUNGSI UTAMA:
// 1. Menjaga koneksi persisten ke jaringan WhatsApp.
// 2. Menerima semua pesan masuk dan melakukan serialisasi.
// 3. Mengintersepsi dan meneruskan perintah remote control dari owner ke Overmind.
// 4. Mendorong semua pesan lainnya ke antrian tugas utama di Redis dengan efisiensi maksimal.
// 5. Menerima balasan dari Overmind dan menyampaikannya kembali ke owner.

import {
  makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  DisconnectReason,
  isJidGroup,
  jidNormalizedUser,
  Browsers,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import qrcode from 'qrcode-terminal';
import readline from 'readline';
import pino from 'pino';
import { serializeMessage } from './serializer.js';
import { redisClient } from '../lib/redis_client.js';
import { ManagedDatabase } from '../lib/db_manager.js';

const groupMetadataDB = new ManagedDatabase('group_metadata');
const contactsDB = new ManagedDatabase('contacts');
const leftParticipantsDB = new ManagedDatabase('group_participants_left');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});
const question = (text) => new Promise((resolve) => rl.question(text, resolve));

export class AegisIngestor {
  constructor(config, logger) {
    this.config = config;
    this.sock = null;
    this.logger = logger;
    this.redis = redisClient;
    this.isOwner = (senderJid) => {
      if (!senderJid) return false;
      const senderNum = senderJid.split('@')[0];
      return this.config.owner.some((ownerPair) => ownerPair[0] === senderNum);
    };
  }

  /**
   * Memulai siklus hidup Ingestor: menghubungkan ke WhatsApp dan mulai mendengarkan.
   */
  async listen() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info');
    const { version } = await fetchLatestBaileysVersion();

    this.logger.info(`[Ingestor] Menggunakan Baileys v${version.join('.')}`);

    this.sock = makeWASocket({
      version,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, this.logger),
      },
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      browser: Browsers.ubuntu('Safari'),
      generateHighQualityLinkPreview: true,
      getMessage: async (key) => {
        // Implementasikan logika penyimpanan pesan jika diperlukan untuk fitur "reply"
        return { conversation: 'implement getMessage for replies' };
      },
    });

    // --- Logika Otentikasi Penuh (QR & Pairing Code) ---
    if (!this.sock.authState.creds.registered) {
      const usePairingCode =
        (
          await question('[Ingestor] Gunakan Pairing Code? (y/n) ')
        ).toLowerCase() === 'y';
      if (usePairingCode) {
        const phoneNumber = await question(
          '[Ingestor] Masukkan nomor WhatsApp Anda (format: 628...): '
        );
        try {
          const code = await this.sock.requestPairingCode(phoneNumber);
          console.log(`[Ingestor] Pairing Code Anda: ${code}`);
        } catch (error) {
          this.logger.fatal(
            { err: error },
            '[Ingestor] Gagal meminta Pairing Code.'
          );
          process.exit(1);
        }
      } else {
        this.sock.ev.on('connection.update', async (update) => {
          if (update.qr) {
            this.logger.info('[Ingestor] Pindai QR Code ini untuk login:');
            qrcode.generate(update.qr, { small: true });
          }
        });
      }
    }

    this.sock.ev.on('creds.update', saveCreds);

    this.sock.ev.on('connection.update', (update) => {
      if (update.qr) {
        qrcode.generate(update.qr, { small: true });
      }
      if (update.connection === 'open') {
        this.logger.info(
          '[Gateway] Koneksi WhatsApp berhasil. Sistem sensor & motorik aktif.'
        );
        process.send({
          type: 'status',
          payload: { status: 'online', pid: process.pid, role: 'GATEWAY' },
        });
        // Setelah konek, mulai mendengarkan antrian keluar
        this.startSendingLoop();
      } else if (update.connection === 'close') {
        const reason = new Boom(update.lastDisconnect?.error)?.output
          .statusCode;
        if (reason === DisconnectReason.loggedOut) {
          this.logger.error(
            '[Ingestor] Logged out. Hapus auth_info dan mulai ulang.'
          );
          this.listen();
        } else {
          this.listen();
        }
      }
    });

    this.sock.ev.on('groups.upsert', async (newGroups) => {
      this.logger.info(
        { count: newGroups.length },
        '[Kartografer] Mendeteksi grup baru/update.'
      );
      for (const group of newGroups) {
        // Gunakan upsert (update-or-insert) pada db_manager.js (perlu diimplementasikan jika belum ada)
        const existingGroup = groupMetadataDB.findOne({ id: group.id });
        if (existingGroup) {
          groupMetadataDB.update({ id: group.id }, group);
        } else {
          groupMetadataDB.addEntry(group, 'id');
        }

        if (group.participants) {
          for (const participant of group.participants) {
            contactsDB.addEntry(participant.id.split('@')[0]);
          }
        }
      }
    });

    this.sock.ev.on('groups.update', async (updates) => {
      for (const update of updates) {
        this.logger.info(
          { group: update.id },
          `[Kartografer] Metadata grup diperbarui.`
        );
        groupMetadataDB.update({ id: update.id }, update);
      }
    });

    this.sock.ev.on('group-participants.update', async (event) => {
      const { id, participants, action } = event;
      const groupJid = jidNormalizedUser(id);
      this.logger.info(
        { group: groupJid, action, count: participants.length },
        `[Memori Sosial] Perubahan partisipan terdeteksi.`
      );

      try {
        // Ambil data grup saat ini dari database kita
        const groupData = groupMetadataDB.findOne({ id: groupJid });
        if (!groupData || !groupData.participants) {
          this.logger.warn(
            { group: groupJid },
            '[Memori Sosial] Menerima update untuk grup yang tidak terlacak. Mengabaikan.'
          );
          return;
        }

        let participantsUpdated = false;

        for (const pJid of participants) {
          const normalizedPJid = jidNormalizedUser(pJid);

          switch (action) {
            case 'add':
              // Tambahkan ke kontak global
              contactsDB.addEntry(normalizedPJid.split('@')[0]);
              // Hapus dari daftar "pergi" jika dia bergabung kembali
              leftParticipantsDB.data = leftParticipantsDB.data.filter(
                (p) => !(p.jid === normalizedPJid && p.groupJid === groupJid)
              );
              // Tambahkan ke daftar partisipan grup jika belum ada
              if (
                !groupData.participants.some((p) => p.id === normalizedPJid)
              ) {
                groupData.participants.push({
                  id: normalizedPJid,
                  admin: null,
                });
                participantsUpdated = true;
              }
              break;

            case 'remove':
              // Hapus dari daftar partisipan grup
              const initialLength = groupData.participants.length;
              groupData.participants = groupData.participants.filter(
                (p) => p.id !== normalizedPJid
              );
              if (groupData.participants.length < initialLength) {
                participantsUpdated = true;
              }
              // Tambahkan ke daftar "pergi" dengan timestamp
              leftParticipantsDB.addEntry(
                {
                  jid: normalizedPJid,
                  groupJid: groupJid,
                  leftAt: new Date().toISOString(),
                },
                'jid'
              );
              break;

            case 'promote':
              groupData.participants.forEach((p) => {
                if (p.id === normalizedPJid) {
                  p.admin = 'admin'; // Bisa juga 'superadmin' tergantung event
                  participantsUpdated = true;
                }
              });
              break;

            case 'demote':
              groupData.participants.forEach((p) => {
                if (p.id === normalizedPJid) {
                  p.admin = null;
                  participantsUpdated = true;
                }
              });
              break;
          }
        }

        if (participantsUpdated) {
          this.logger.info(
            { group: groupJid },
            '[Memori Sosial] Memperbarui daftar partisipan di database.'
          );
          groupMetadataDB.update(
            { id: groupJid },
            { participants: groupData.participants }
          );
          leftParticipantsDB.scheduleWrite(); // Pastikan data yang pergi juga tersimpan
        }
      } catch (error) {
        this.logger.error(
          { err: error, event },
          '[Memori Sosial] Gagal memproses update partisipan.'
        );
      }
    });

    // --- Sistem Saraf Sensorik Inti ---
    this.sock.ev.on('messages.upsert', async (m) => {
      if (m.type !== 'notify') return;
      const msg = m.messages[0];
      if (
        !msg.message ||
        msg.key.remoteJid === 'status@broadcast' ||
        msg.key.fromMe
      )
        return;

      this.logger.info(
        { from: msg.key.remoteJid, pushName: msg.pushName },
        '[PERSEPSI] Sinyal pesan baru terdeteksi.'
      );

      try {
        const s = await serializeMessage(msg, this.sock);
        if (!s) {
          this.logger.error(
            { content: msg.message },
            '[KESALAHAN LENSA] Gagal menafsirkan sinyal.'
          );
          return;
        }

        if (
          s.text.startsWith(this.config.clusterCommandPrefix) &&
          this.isOwner(s.sender.jid)
        ) {
          this.logger.warn({ command: s.text }, 'Intersepsi Remote Command...');
          const parts = s.text
            .slice(this.config.clusterCommandPrefix.length)
            .trim()
            .split(/\s+/);
          process.send({
            type: 'remote_command',
            payload: {
              command: parts.shift().toLowerCase(),
              args: parts,
              chat: s.chat,
            },
          });
          return;
        }

        s.ingestedAt = new Date().toISOString();
        await this.redis.lpush(
          this.config.redis.queues.main,
          JSON.stringify(s)
        );
        this.logger.info(
          { text: s.text },
          '[Ingestor] Sinyal berhasil dialirkan ke kesadaran kolektif.'
        );
      } catch (error) {
        this.logger.error(
          { err: error },
          '[Ingestor] Gagal saat serialisasi atau mendorong ke Redis.'
        );
      }
    });

    // --- Sistem Saraf Motorik (untuk balasan command) ---
    process.on('message', (msg) => {
      if (msg.type === 'command_response') {
        this.logger.info(
          `[Ingestor] Mengirim balasan command dari Overmind ke ${msg.payload.originalChat}`
        );
        this.sock.sendMessage(msg.payload.originalChat, {
          text: msg.payload.response,
        });
      }
    });
  }

  async startSendingLoop() {
    this.logger.info(
      `[Gateway] Loop pengiriman pesan dimulai, mengawasi antrian: ${this.config.redis.queues.send}`
    );
    while (true) {
      try {
        // Mengambil tugas mengirim pesan dari antrian
        const result = await this.redis.brpop(this.config.redis.queues.send, 0);
        const jobData = JSON.parse(result[1]);

        if (jobData.type === 'send_message') {
          const { jid, message } = jobData.payload;
          this.logger.debug(
            { to: jid },
            `[Gateway] Mengirim pesan via antrian...`
          );
          await this.sock.sendMessage(jid, message);
        }
      } catch (error) {
        this.logger.error(
          { err: error },
          '[Gateway] Gagal memproses antrian pengiriman pesan.'
        );
        // Beri jeda agar tidak crash loop
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }
  }
}
