import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { Attachment, Media, OutboundAction } from './types.ts';
import { handleKey } from './webhook.ts';

export type Receipt = { messageId: string; optionIds?: string[] };

export class LinqHttpError extends Error {
  readonly status: number;
  readonly readyAt?: number;

  constructor(status: number, readyAt?: number) {
    super(`Linq HTTP ${status}`);
    this.status = status;
    this.readyAt = readyAt;
  }
}

export class LinqClient {
  private token: string;
  readonly line: string;
  private fetcher: typeof fetch;
  private now: () => number;

  constructor(token: string, line: string, fetcher: typeof fetch = fetch, now = Date.now) {
    this.token = token;
    this.line = line;
    this.fetcher = fetcher;
    this.now = now;
  }

  private async request(method: string, path: string, body?: object) {
    const response = await this.fetcher(`https://api.linqapp.com/api/partner/v3${path}`, {
      method,
      headers: { authorization: `Bearer ${this.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(5_000),
      redirect: 'error'
    });
    if (!response.ok) {
      const retry = response.headers.get('retry-after')?.trim();
      const now = this.now();
      let delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry ?? '') - now;
      if (response.status === 429 && !Number.isSafeInteger(delay)) {
        const body = await response.json().catch(() => null) as { error?: { retry_after?: number } } | null;
        delay = (body?.error?.retry_after ?? NaN) * 1000;
      } else {
        await response.body?.cancel();
      }
      const retryAt = response.status === 429 && Number.isSafeInteger(now + delay)
        ? now + Math.max(delay, 1000) : undefined;
      throw new LinqHttpError(response.status, retryAt);
    }
    return response;
  }

  async chat(chatId: string) {
    const response = await this.request('GET', `/chats/${encodeURIComponent(chatId)}`);
    const chat = await response.json() as {
      id: string; is_group: boolean; handles: { handle: string; is_me?: boolean; status?: string }[];
    };
    if (chat.id !== chatId || typeof chat.is_group !== 'boolean' || !Array.isArray(chat.handles)) {
      throw new Error('Unexpected chat response');
    }
    return chat;
  }

  async recipients(chatId: string) {
    const chat = await this.chat(chatId);
    const active = chat.handles.filter(handle => !handle.status || handle.status === 'active');
    const own = handleKey(this.line);
    if (!active.some(handle => handleKey(handle.handle) === own) ||
        active.some(handle => handle.is_me && handleKey(handle.handle) !== own)) {
      throw new Error('Chat line does not match configured line');
    }
    const recipients = active.map(handle => handleKey(handle.handle)).filter(handle => handle !== own);
    if (recipients.length < (chat.is_group ? 2 : 1)) throw new Error('Missing chat recipients');
    return recipients;
  }

  async downloadPhoto(attachment: Attachment) {
    const limit = 10 * 1024 * 1024;
    if (!attachment.url.startsWith('https://') || (attachment.sizeBytes ?? 0) > limit ||
        (attachment.mimeType && !/^image\//i.test(attachment.mimeType))) return;
    try {
      const response = await this.fetcher(attachment.url, {
        signal: AbortSignal.timeout(10_000), redirect: 'error'
      });
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (!response.ok || !type || !/^image\/[a-z0-9.+_-]+$/.test(type) ||
          Number(response.headers.get('content-length')) > limit) {
        await response.body?.cancel();
        return;
      }
      if (!response.body) return;
      let size = 0;
      const chunks: Uint8Array[] = [];
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > limit) return;
        chunks.push(chunk);
      }
      if (size) return { type, data: Buffer.concat(chunks).toString('base64') };
    } catch {
      // Network errors may contain the signed URL.
    }
  }

  async upload(filename: string, contentType: string, bytes: Uint8Array<ArrayBuffer>) {
    const response = await this.request('POST', '/attachments', {
      filename, content_type: contentType, size_bytes: bytes.byteLength
    });
    const upload = await response.json() as {
      attachment_id: string; upload_url: string; http_method: string; required_headers: Record<string, string>;
    };
    if (!upload.attachment_id || upload.http_method !== 'PUT' || !upload.upload_url?.startsWith('https://')) {
      throw new Error('Unexpected upload response');
    }
    const result = await this.fetcher(upload.upload_url, {
      method: 'PUT', headers: upload.required_headers, body: bytes, redirect: 'error',
      signal: AbortSignal.timeout(20_000)
    });
    await result.body?.cancel();
    if (!result.ok) throw new LinqHttpError(result.status);
    return upload.attachment_id;
  }

  async attachment(attachmentId: string) {
    const response = await this.request('GET', `/attachments/${encodeURIComponent(attachmentId)}`);
    return await response.json() as {
      id: string; filename: string; content_type: string; size_bytes: number;
      status: 'pending' | 'complete' | 'failed'; download_url?: string; created_at: string;
    };
  }

  // POST /chats reuses the chat for this exact line and recipient. Its first part is the illustration.
  async directImage(to: string, url: string, idempotencyKey: string) {
    if (!url.startsWith('https://') || to === this.line) throw new Error('Invalid direct gift');
    const response = await this.request('POST', '/chats', {
      from: this.line, to: [to], message: { parts: [{ type: 'media', url }], idempotency_key: idempotencyKey }
    });
    const { chat } = await response.json() as { chat: { id: string; is_group: boolean } };
    if (!chat?.id || chat.is_group !== false) throw new Error('Expected a direct chat');
    return chat.id;
  }

  async createGroup(recipients: string[], text: string, idempotencyKey: string) {
    const to = [...new Set(recipients.map(handleKey))];
    if (to.length < 2 || to.length > 31 || to.includes(handleKey(this.line))) throw new Error('Invalid group recipients');
    if (/https?:\/\/|www\./i.test(text)) throw new Error('Initial group message contains a link');
    const response = await this.request('POST', '/chats', {
      from: this.line, to, message: { parts: [{ type: 'text', value: text }], idempotency_key: idempotencyKey }
    });
    const result = await response.json() as { chat: { id: string; is_group: boolean; message: { id: string } } };
    return { chatId: result.chat.id, messageId: result.chat.message.id };
  }

  /** When set, the line's contact card (name and photo) is shared once a day in each chat after a message goes out. */
  shareCard = false;
  private shared = new Map<string, number>();

  private painted?: { url: string; file?: string; chats: Set<string> };
  /** Sets this photo as the transcript background of each chat once, after the first message that goes out there. */
  paint(url: string, file?: string) {
    let chats: string[] = [];
    try { if (file) chats = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first run */ }
    this.painted = { url, file, chats: new Set(chats) };
  }

  async execute(chatId: string, action: OutboundAction, idempotencyKey: string): Promise<Receipt | void> {
    const receipt = await this.run(chatId, action, idempotencyKey);
    const painted = this.painted;
    if (painted && ['text', 'link', 'attachment'].includes(action.kind) && !painted.chats.has(chatId)) {
      painted.chats.add(chatId);
      const keep = () => { try { if (painted.file) writeFileSync(painted.file, JSON.stringify([...painted.chats]), { mode: 0o600 }); } catch { /* best effort */ } };
      keep();
      this.request('POST', `/chats/${encodeURIComponent(chatId)}/background`, { type: 'photo', image_url: painted.url })
        .then(response => response.body?.cancel(), () => { painted.chats.delete(chatId); keep(); });
    }
    const day = Math.floor(this.now() / 86_400_000);
    if (this.shareCard && ['text', 'link', 'attachment'].includes(action.kind) && this.shared.get(chatId) !== day) {
      this.shared.set(chatId, day);
      if (this.shared.size > 5000) this.shared.delete(this.shared.keys().next().value!);
      // Best effort: Linq documents that sharing may not take effect in every chat.
      this.request('POST', `/chats/${encodeURIComponent(chatId)}/share_contact_card`)
        .then(response => response.body?.cancel(), () => { this.shared.delete(chatId); });
    }
    return receipt;
  }

  private async run(chatId: string, action: OutboundAction, idempotencyKey: string): Promise<Receipt | void> {
    const chat = `/chats/${encodeURIComponent(chatId)}`;
    const target = (id: string) => `/messages/${encodeURIComponent(id)}`;
    const content = (parts: object[]) => ({ parts, idempotency_key: idempotencyKey });
    const text = (value: string) => ({ type: 'text', value });
    const send = async (method: string, path: string, body?: object) => {
      const response = await this.request(method, path, body);
      await response.body?.cancel();
    };
    const mediaPart = (media: Media) => {
      if (media.attachmentId) return { type: 'media', attachment_id: media.attachmentId };
      if (!media.url?.startsWith('https://')) throw new Error('Media requires HTTPS');
      return { type: 'media', url: media.url };
    };
    switch (action.kind) {
      case 'text': {
        const reply = action.replyTo;
        const reply_to = reply ? { message_id: reply.messageId, part_index: reply.partIndex } : undefined;
        const effect = action.invisible ? { type: 'bubble', name: 'invisible' }
          : action.screen ? { type: 'screen', name: action.screen } : undefined;
        const body = { message: { ...content([text(action.text)]), reply_to, effect } };
        if (!action.binding && !action.purchaseReceipt) return send('POST', `${chat}/messages`, body);
        const response = await this.request('POST', `${chat}/messages`, body);
        const result = await response.json().catch(() => null);
        if (typeof result?.message?.id === 'string') return { messageId: result.message.id };
        return;
      }
      case 'link':
        return send('POST', `${chat}/messages`, { message: content([{ type: 'link', value: action.url }]) });
      case 'attachment':
        return send('POST', `${chat}/messages`, { message: content([mediaPart(action.media)]) });
      case 'typing':
      case 'read':
        return send('POST', `${chat}/${action.kind}`);
      case 'tapback':
        return send('POST', `${target(action.messageId)}/reactions`, {
          operation: action.operation, type: action.reaction, part_index: action.partIndex, custom_emoji: action.emoji
        });
      case 'edit':
        return send('PATCH', target(action.messageId), { text: action.text, part_index: action.partIndex });
      case 'poll': {
        const body = { poll: { options: action.options.map(value => ({ text: value })), idempotency_key: idempotencyKey } };
        if (!action.binding) return send('POST', `${chat}/polls`, body);
        const response = await this.request('POST', `${chat}/polls`, body);
        const result = await response.json().catch(() => null);
        const optionIds = action.options.map(text => result?.poll?.options?.find(
          (option: { text: string }) => option.text === text)?.option_id);
        if (typeof result?.message_id === 'string' && optionIds.every(id => typeof id === 'string')) {
          return { messageId: result.message_id, optionIds };
        }
        return;
      }
      case 'createGroup':
        return this.createGroup(action.recipients, action.text, idempotencyKey);
    }
  }
}

export function sendKey(eventId: string, cursor: number) {
  return createHash('sha256').update(JSON.stringify([eventId, cursor])).digest('hex');
}
