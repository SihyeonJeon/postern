import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type { Attachment, Event, Reaction } from './types.ts';

function base64(value: string) {
  const bytes = Buffer.from(value, 'base64');
  return bytes.length && bytes.toString('base64') === value ? bytes : null;
}

export function signingKey(secret: string) {
  const key = secret.startsWith('whsec_') && base64(secret.slice(6));
  if (!key) throw new Error('Invalid webhook signing configuration');
  return key;
}

export function verify(key: Buffer, headers: IncomingHttpHeaders, raw: Buffer, now = Date.now()) {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  const signature = headers['webhook-signature'];
  if (typeof id !== 'string' || !id || id.includes(',') || typeof timestamp !== 'string'
      || !/^\d{1,12}$/.test(timestamp) || typeof signature !== 'string'
      || Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300) return null;
  const digest = createHmac('sha256', key).update(`${id}.${timestamp}.`).update(raw).digest();
  for (const candidate of signature.split(/\s+/)) {
    if (!candidate.startsWith('v1,')) continue;
    const bytes = base64(candidate.slice(3));
    if (bytes?.length === digest.length && timingSafeEqual(bytes, digest)) return id;
  }
  return null;
}

const record = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {};
const string = (x: unknown) => typeof x === 'string' && x.length ? x : undefined;
const index = (x: unknown) => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? x : undefined;
const list = (x: unknown): unknown[] => Array.isArray(x) ? x : [];
const bool = (x: unknown) => typeof x === 'boolean' ? x : null;
const reactions = new Set<Reaction>(['love', 'like', 'dislike', 'laugh', 'emphasize', 'question', 'custom', 'sticker']);

export function handleKey(handle: string) {
  return handle.trim().toLowerCase();
}

export function normalize(payload: unknown, ownHandle: string): { event: Event; keys: string[] } | null {
  const envelope = record(payload);
  const type = string(envelope.event_type);
  if (!type || !['message.received', 'message.edited', 'reaction.added', 'reaction.removed',
    'poll.vote.added', 'poll.vote.removed'].includes(type)) return null;
  const data = record(envelope.data);
  const legacy = type === 'message.received' && envelope.webhook_version === '2025-01-01';
  const reactionEvent = type.startsWith('reaction.');
  const chat = record(data.chat);
  const owner = legacy ? string(data.recipient_phone) : string(record(chat.owner_handle).handle);
  if (owner && handleKey(owner) !== handleKey(ownHandle)) return null;
  const speaker = record(reactionEvent || legacy ? data.from_handle : data.sender_handle);
  const handle = string(speaker.handle) ?? (reactionEvent || legacy ? string(data.from) : undefined);
  if (data.direction === 'outbound' || data.is_from_me === true || speaker.is_me === true
      || (handle && handleKey(handle) === handleKey(ownHandle))) return null;
  const chatId = string(reactionEvent || legacy ? data.chat_id : chat.id);
  const message = legacy ? record(data.message) : data;
  const messageId = string(reactionEvent || type.startsWith('poll.') ? data.message_id : message.id);
  const eventId = string(envelope.event_id);
  const occurredAt = Date.parse(string(envelope.created_at) ?? '');
  if (!chatId || !handle || !messageId || !eventId || !Number.isFinite(occurredAt)
      || (!legacy && !reactionEvent && data.direction !== 'inbound')) return null;
  const base = {
    source: 'linq' as const, eventId, chat: { id: chatId, group: bool(legacy ? data.is_group : chat.is_group) },
    speaker: { handle, id: string(speaker.id) }, occurredAt, late: false, messageId
  };
  const keys = [JSON.stringify(['event', eventId])];
  let event: Event;
  if (type === 'message.received') {
    const parts = list(message.parts).map(record);
    const textParts = parts.filter(part => part.type === 'text');
    const attachments: Attachment[] = [];
    for (const part of parts) {
      const url = string(part.url);
      if (part.type === 'media' && url?.startsWith('https://')) {
        attachments.push({ url, id: string(part.id), mimeType: string(part.mime_type),
          ...(index(part.size_bytes) !== undefined ? { sizeBytes: index(part.size_bytes) } : {}) });
      }
    }
    const mentioned = textParts.some(part => list(part.mentions).map(record).some(mention =>
      mention.is_me === true || (typeof mention.handle === 'string' && handleKey(mention.handle) === handleKey(ownHandle)))
      || (typeof part.mention === 'string' && handleKey(part.mention) === handleKey(ownHandle)));
    const reply = record(message.reply_to);
    const root = string(reply.message_id);
    event = { ...base, kind: 'message', text: textParts.map(part => string(part.value) ?? '').join('\n'),
      attachments, mentioned, ...(parts.some(part => part.type !== 'text') ? { nonTextParts: true as const } : {}),
      replyTo: root ? { messageId: root, partIndex: index(reply.part_index) } : undefined };
    keys.push(JSON.stringify(['message', chatId, messageId]));
  } else if (type === 'message.edited') {
    const part = record(data.part);
    const partIndex = index(part.index);
    if (partIndex === undefined || typeof part.text !== 'string') return null;
    event = { ...base, kind: 'edit', partIndex, text: part.text };
  } else if (reactionEvent) {
    const reaction = data.reaction_type as Reaction;
    if (!reactions.has(reaction)) return null;
    const sticker = record(data.sticker);
    const url = string(sticker.url);
    event = { ...base, kind: 'reaction', reaction, operation: type.endsWith('.added') ? 'add' : 'remove',
      reactionId: string(data.reaction_id), partIndex: index(data.part_index), emoji: string(data.custom_emoji),
      sticker: url?.startsWith('https://') ? { url, mimeType: string(sticker.mime_type) } : undefined };
  } else {
    const optionId = string(data.option_id);
    if (!optionId) return null;
    event = { ...base, kind: 'pollVote', optionId, operation: type.endsWith('.added') ? 'add' : 'remove' };
  }
  return { event, keys };
}
