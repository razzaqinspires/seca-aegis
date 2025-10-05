// /src/lib/command_executor.js - Unit Pemikir Murni v1.8 (Final)
import { readFileSync } from 'fs';
import path from 'path';

const commandsPath = path.resolve('database/commands.json');
let commandRegistry = [];

function loadCommands() {
  try {
    commandRegistry = JSON.parse(readFileSync(commandsPath, 'utf-8'));
  } catch (error) {
    console.error(
      '[Command Executor] KRITIS: Gagal memuat database perintah!',
      error
    );
  }
}
loadCommands();

export class CommandExecutor {
  constructor(config, logger) {
    this.config = config;
    this.logger = logger;
    this.isOwner = (senderJid) => {
      if (!senderJid) return false;
      const senderNum = senderJid.split('@')[0];
      return this.config.owner.some((ownerPair) => ownerPair[0] === senderNum);
    };
  }

  async execute(jobData, dronePid) {
    const commandText = jobData.text.toLowerCase().trim().split(/\s+/)[0];
    const commandDef = commandRegistry.find(
      (c) => c.command === commandText && c.enabled
    );

    if (!commandDef) return null;

    if (
      commandDef.permission === 'owner' &&
      !this.isOwner(jobData.sender.jid)
    ) {
      this.logger.warn(
        { user: jobData.sender.jid, command: commandText },
        'Akses ditolak.'
      );
      return null;
    }

    const startTime = Date.now();
    this.logger.info(
      { command: commandText, user: jobData.sender.jid },
      'Mengeksekusi perintah...'
    );

    try {
      switch (commandDef.action_type) {
        case 'reply_text':
          const latency = Date.now() - startTime;
          const replyText = this.formatPayload(commandDef.payload, {
            ...jobData,
            pid: dronePid,
            latency,
          });
          return { to: jobData.chat, message: { text: replyText } };

        case 'system_info':
          const systemStatus =
            `AEGIS v1.8 Online\n` +
            `Drone PID: ${dronePid}\n` +
            `Push Name: ${jobData.sender.pushName}`;
          return { to: jobData.chat, message: { text: systemStatus } };

        default:
          return null;
      }
    } catch (error) {
      this.logger.error(
        { err: error, command: commandDef },
        'Gagal saat mengeksekusi aksi perintah.'
      );
      throw error;
    }
  }

  formatPayload(payload, data) {
    return payload.replace(/\{(\w+(?:\.\w+)*)\}/g, (match, key) => {
      const keys = key.split('.');
      let value = data;
      for (const k of keys) {
        if (value && typeof value === 'object' && k in value) {
          value = value[k];
        } else {
          return match;
        }
      }
      return value;
    });
  }
}
