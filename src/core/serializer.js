// /src/core/serializer.js - Lensa Kognitif
// FUNGSI UTAMA:
// 1. Mengambil objek pesan mentah dari Baileys dan mengubahnya menjadi format standar yang kaya informasi.
// 2. Secara otomatis mendeteksi dan mem-parsing berbagai jenis media (gambar, video, stiker, dll.).
// 3. Menyediakan fungsi helper `.download()` langsung pada objek media untuk kemudahan penggunaan di Processor.
// 4. Mem-parsing data terstruktur seperti pesan yang dikutip, VCard, lokasi, dan respons tombol.
// 5. Menjamin bahwa setiap Processor menerima objek yang konsisten dan mudah diolah, apa pun jenis pesannya.

import {
  jidNormalizedUser,
  isJidGroup,
  downloadContentFromMessage,
} from '@whiskeysockets/baileys';

const getMessageContent = (message) => {
  if (!message) return null;
  return (
    message.ephemeralMessage?.message ||
    message.documentWithCaptionMessage?.message ||
    message.viewOnceMessage?.message ||
    message.viewOnceMessageV2?.message ||
    message
  );
};

export async function serializeMessage(m, sock) {
  if (!m || !m.message) return null;

  const s = {};
  const msgContent = getMessageContent(m.message);
  if (!msgContent) return null;

  s.key = m.key;
  s.fromMe = s.key.fromMe;
  s.chat = jidNormalizedUser(s.key.remoteJid);
  s.isGroup = isJidGroup(s.chat);
  s.sender = {
    jid: jidNormalizedUser(
      s.fromMe ? sock.user.id : s.isGroup ? m.key.participant : s.chat
    ),
    pushName: m.pushName || 'No Name',
  };

  s.messageTimestamp = m.messageTimestamp;
  s.message = msgContent;
  s.messageType = Object.keys(msgContent)[0];

  s.text =
    msgContent.conversation ||
    msgContent.extendedTextMessage?.text ||
    msgContent.imageMessage?.caption ||
    msgContent.videoMessage?.caption ||
    msgContent.buttonsResponseMessage?.selectedDisplayText ||
    msgContent.listResponseMessage?.title ||
    '';

  s.selectedButtonId =
    msgContent.buttonsResponseMessage?.selectedButtonId || null;
  s.selectedListRowId =
    msgContent.listResponseMessage?.singleSelectReply?.selectedRowId || null;

  // --- Ekstraksi Media & Pemberian Fungsi Download ---
  const mediaMessage =
    msgContent.imageMessage ||
    msgContent.videoMessage ||
    msgContent.stickerMessage ||
    msgContent.audioMessage ||
    msgContent.documentMessage;
  if (mediaMessage) {
    s.isMedia = true;
    s.mediaType = s.messageType.replace('Message', '');
    s.caption = mediaMessage.caption || '';
    s.mimetype = mediaMessage.mimetype;
    s.fileLength = mediaMessage.fileLength;
    s.download = async () => {
      const stream = await downloadContentFromMessage(
        mediaMessage,
        s.mediaType
      );
      let buffer = Buffer.from([]);
      for await (const chunk of stream) {
        buffer = Buffer.concat([buffer, chunk]);
      }
      return buffer;
    };
  } else {
    s.isMedia = false;
  }

  // --- Ekstraksi Lokasi ---
  if (s.messageType === 'locationMessage') {
    s.location = {
      latitude: msgContent.locationMessage.degreesLatitude,
      longitude: msgContent.locationMessage.degreesLongitude,
    };
  }

  // --- Ekstraksi VCard (Kontak) ---
  if (s.messageType === 'contactMessage') {
    const vcard = msgContent.contactMessage.vcard;
    const nameMatch = vcard.match(/FN:(.+)/);
    const phoneMatch = vcard.match(/waid=(\d+):/);
    s.vcard = {
      name: nameMatch ? nameMatch[1] : 'Unknown',
      jid: phoneMatch ? `${phoneMatch[1]}@s.whatsapp.net` : null,
    };
  }

  // --- Ekstraksi Pesan yang Dikutip (Quoted Message) ---
  const contextInfo = msgContent.extendedTextMessage?.contextInfo;
  if (contextInfo?.quotedMessage) {
    s.isQuoted = true;
    s.quoted = {
      key: contextInfo.stanzaId,
      sender: jidNormalizedUser(contextInfo.participant),
      message: contextInfo.quotedMessage,
      text:
        contextInfo.quotedMessage.conversation ||
        contextInfo.quotedMessage.extendedTextMessage?.text ||
        '',
      // Bisa direkursifkan untuk mendapatkan detail media yang di-quote jika perlu
    };
  } else {
    s.isQuoted = false;
  }

  s.mentionedJid = contextInfo?.mentionedJid || [];

  return s;
}
