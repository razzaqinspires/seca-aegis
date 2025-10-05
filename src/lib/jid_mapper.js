// src/lib/jid_mapper.js
import { jidNormalizedUser } from '@whiskeysockets/baileys';

// In-memory cache for ultra-fast lookups
const jidCache = new Map();

/**
 * Ensures we always have the s.whatsapp.net and lid pair.
 * @param {string} jid
 * @param {import('@whiskeysockets/baileys').WASocket} sock
 * @returns {Promise<[string, string] | [string, null]>} - [s.whatsapp.net, lid]
 */
export async function resolveJidPair(jid, sock) {
  const sJid = jidNormalizedUser(jid);
  if (jidCache.has(sJid)) {
    return jidCache.get(sJid);
  }

  try {
    // on-demand fetching for LIDs
    const [result] = await sock.onWhatsApp(sJid);
    if (result?.exists) {
      const pair = [result.jid, result.lid || null];
      jidCache.set(sJid, pair);
      return pair;
    }
  } catch (error) {
    console.warn(`[JidMapper] Gagal me-resolve LID untuk ${sJid}:`, error);
  }

  // Fallback for non-existent or error cases
  const pair = [sJid, null];
  jidCache.set(sJid, pair);
  return pair;
}
