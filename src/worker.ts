import { createHash } from 'node:crypto';
import { dailyNumber, dailyWord } from './daily.ts';
import { bindDuelReceipt, isDuelControl, roundWord } from './duel.ts';
import { LinqClient, LinqHttpError, sendKey } from './linq.ts';
import { posternWord } from './postern.ts';
import { publicExcerpt, redact } from './privacy.ts';
import type { ChatState, Job, Store, Turn } from './store.ts';
import type { Attachment, Brain, Event, OutboundAction } from './types.ts';
import { handleKey } from './webhook.ts';

function countsAsSend(action: OutboundAction) {
  return ['text', 'link', 'attachment', 'poll', 'createGroup'].includes(action.kind);
}

function revisionKey(event: Event, sender: string) {
  switch (event.kind) {
    case 'edit': return JSON.stringify([event.kind, event.messageId, event.partIndex]);
    case 'pollVote': return JSON.stringify([event.kind, event.messageId, sender, event.optionId]);
    case 'reaction':
      return JSON.stringify([event.kind, event.messageId, sender, event.partIndex ?? 0, event.reaction, event.emoji]);
  }
}

export class Worker {
  private running = new Map<string, Promise<void>>();
  private timer: ReturnType<typeof setInterval>;
  private stopped = false;
  private inboundPhotos = new Map<string, Attachment>();
  private awaitingAck = new Set<string>();

  private store: Store;
  private brain?: Brain;
  private client?: LinqClient;
  private enabled: boolean;
  private now: () => number;
  private duelTyping: boolean;
  private dailyKey?: string;
  private concurrency = 8;
  private posternEnabled: boolean;
  private nextSweep = 0;

  constructor(store: Store, brain: Brain | undefined, client: LinqClient | undefined, enabled: boolean, now = Date.now, duelTyping = false, dailyKey?: string, posternEnabled = false) {
    this.store = store;
    this.brain = brain;
    this.client = client;
    this.enabled = enabled;
    this.now = now;
    this.duelTyping = duelTyping;
    this.dailyKey = dailyKey;
    this.posternEnabled = posternEnabled;
    this.timer = setInterval(() => this.kick(), 25);
    this.timer.unref();
  }

  holdForAck(job: Job) {
    this.awaitingAck.add(job.id);
    const event = job.event;
    if (this.store.drops && event.kind === 'message' && event.chat.group === false && event.attachments.length === 1) {
      this.inboundPhotos.set(job.id, event.attachments[0]);
    }
  }

  releaseAfterAck(job: Job) {
    this.awaitingAck.delete(job.id);
    this.kick();
  }

  private duelStateId(event: Event) {
    if (!this.dailyKey || (event.chat.group ?? this.store.state(event.chat.id).group) !== false) return;
    return 'daily:' + createHash('sha256').update(handleKey(event.speaker.handle)).digest('hex');
  }

  kick() {
    if (this.stopped || (!this.brain && !this.store.drops) || this.running.size >= this.concurrency) return;
    let jobs: Job[];
    try {
      const now = this.now();
      const drops = this.store.drops;
      if (drops && now >= this.nextSweep) {
        this.store.dropTransaction(() => drops.sweep(now));
        this.nextSweep = now + 1000;
      }
      jobs = this.store.pending(this.concurrency, now);
    } catch {
      console.error('Unable to read the inbound queue');
      return;
    }
    for (const job of jobs) {
      const chat = this.duelStateId(job.event) ?? job.event.chat.id;
      if (this.running.has(chat) || this.awaitingAck.has(job.id)) continue;
      if (this.running.size >= this.concurrency) break;
      const run = Promise.resolve().then(() => this.process(job)).catch(() => {
        console.error('Unable to save inbound work');
      }).finally(() => this.running.delete(chat));
      this.running.set(chat, run);
    }
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    await Promise.all(this.running.values());
  }

  private finish(job: Job, outcome: Turn['outcome']) {
    const event = job.event;
    if (this.store.drops) {
      const replies = job.dropTurn?.replies.slice(0, job.cursor) ?? [];
      const input = job.dropTurn?.input;
      this.store.complete(job, {
        receivedAt: job.receivedAt, ackAt: job.ackAt, acceptedAt: job.acceptedAt,
        kind: event.kind, group: event.chat.group, input, replies, outcome,
        publicMessages: replies.length ? { input, replies } : undefined,
        dropTurn: true, posternTry: replies.length ? true : undefined
      }, this.now());
      return;
    }
    const input = 'text' in event ? redact(event.text) : undefined;
    const delivered = (job.plan ?? []).slice(0, job.cursor);
    const rawReplies = delivered.flatMap(action =>
      action.kind === 'text' || action.kind === 'createGroup' ? [action.text] : []);
    if (job.records) {
      job.records = job.records.filter(record => {
        if (record.kind === 'postern-try' || record.kind === 'postern-dispute') {
          return outcome === 'complete' && rawReplies.length > 0;
        }
        return record.kind !== 'breach' || rawReplies.length || record.excerptUpdate || !record.requiresReply;
      });
      for (const record of job.records) {
        if (record.kind === 'approval') {
          record.receiptWritten = job.purchaseReceiptWritten === true;
        }
      }
    }
    let publicMessages: Turn['publicMessages'];
    if (outcome === 'complete' && event.source === 'linq' && event.chat.group === false &&
        (this.posternEnabled ? job.records?.some(record => record.kind === 'postern-try')
          : event.kind === 'message' || rawReplies.length)) {
      const words = [
        roundWord(this.store.state(job.duelStateId ?? event.chat.id).value), roundWord(job.nextState?.value)
      ];
      if (this.dailyKey) {
        const word = this.posternEnabled ? posternWord(this.dailyKey, event)
          : dailyWord(this.dailyKey, dailyNumber(event.occurredAt));
        words.push(word);
      }
      publicMessages = {
        input: event.kind === 'message' ? publicExcerpt(event.text, ...words) : undefined,
        replies: rawReplies.map(reply => publicExcerpt(reply, ...words))
      };
    }
    if (this.posternEnabled && job.plan?.length && !rawReplies.length) {
      job.nextState = undefined;
    }
    this.store.complete(job, {
      receivedAt: job.receivedAt, ackAt: job.ackAt, acceptedAt: job.acceptedAt,
      kind: event.kind, group: event.chat.group, input, replies: rawReplies.map(redact), outcome, publicMessages,
      posternTry: this.posternEnabled && publicMessages ? true : undefined
    });
  }

  private async plan(job: Job) {
    const drops = this.store.drops;
    if (drops) {
      const attachment = this.inboundPhotos.get(job.id);
      this.inboundPhotos.delete(job.id);
      const active = this.enabled && !this.store.stopQueued(job.event.chat.id, job.id) &&
        !drops.isStopped('linq:' + handleKey(job.event.speaker.handle));
      const photo = active && attachment ? await this.client?.downloadPhoto(attachment) : undefined;
      const hasMedia = job.event.kind === 'message' && (job.event.attachments.length || job.event.nonTextParts);
      const prepared = active && (!hasMedia || photo) ? await drops.prepare(job.event, this.now()) : undefined;
      this.store.dropTransaction(() => {
        const at = this.now();
        drops.sweep(at);
        const queuedStop = this.store.stopQueued(job.event.chat.id, job.id);
        const isStop = job.event.kind === 'message' && job.event.text.trim().toUpperCase() === 'STOP';
        const result = this.enabled && (!queuedStop || isStop) ? drops.run(job.event, at, prepared, photo) : { replies: [], input: undefined };
        job.plan = result.replies.flatMap(reply => reply.split ?? [reply.action ?? { kind: 'text', text: reply.text }]);
        job.direct = 'direct' in result ? result.direct : undefined;
        job.dropTurn = { releaseId: 'releaseId' in result ? result.releaseId : undefined, input: result.input, replies: result.replies.map(reply => reply.publicText) };
        this.store.save(job);
      });
      return 'planned';
    }
    const state = this.store.state(job.event.chat.id);
    const event = job.event;
    event.chat.group ??= state.group;
    event.late = event.occurredAt < state.watermark;
    const next: ChatState = structuredClone(state);
    next.group = event.chat.group;
    next.watermark = Math.max(state.watermark, event.occurredAt);
    const sender = handleKey(event.speaker.handle);
    const revision = revisionKey(event, sender);
    if (revision) {
      if ((state.revisions[revision] ?? -Infinity) > event.occurredAt) return 'stale';
      next.revisions[revision] = event.occurredAt;
    }
    const isStart = event.kind === 'message' && isDuelControl(event.text, 'start');
    const isStop = event.kind === 'message' && isDuelControl(event.text, 'stop');
    job.duelStateId = this.duelStateId(event);
    const senderState = job.duelStateId ? this.store.state(job.duelStateId) : undefined;
    const previous = senderState?.value ?? state.value;
    const firstDuelText = this.duelTyping && (previous == null ||
      (Boolean(job.duelStateId) && !state.started.length && senderState?.value != null &&
        (previous as { stage?: string }).stage !== 'stop')) && event.chat.group === false &&
      event.kind === 'message' && !event.attachments.length && !isStop;
    if ((isStart || firstDuelText) && !next.started.includes(sender)) next.started.push(sender);
    const maySend = this.enabled && this.client && next.started.includes(sender) &&
      (event.kind !== 'message' || event.chat.group === false || (event.chat.group === true && event.mentioned));
    if (this.duelTyping && maySend && this.client && event.kind === 'message' && event.chat.group === false &&
        !isStop && (isStart ||
          (previous as { stage?: string } | null)?.stage === 'active')) {
      void this.client.execute(event.chat.id, { kind: 'typing' }, sendKey(job.id, -1)).catch(() => {});
    }
    const actions = this.brain && (!this.posternEnabled || maySend || isStop) ? await this.brain(structuredClone(event), structuredClone(previous)) : [];
    job.plan = [];
    job.records = [];
    for (const action of actions) {
      if (action.kind === 'state') next.value = action.value;
      else if (action.kind === 'record') {
        if (maySend) job.records.push(action.record);
      } else if (maySend) job.plan.push(action);
    }
    job.nextState = next;
    this.store.save(job);
    return 'planned';
  }

  // Until both direct sends are accepted the saved plan contains the forwarding fallback.
  // An interrupted direct request must never repeat the illustration or suppress the sender's card.
  private async invite(job: Job, client: LinqClient) {
    const direct = job.direct!;
    const drops = this.store.drops!;
    const pair = drops.handleHash(direct.to);
    while (!direct.dispatching && drops.canDeliver(direct, this.now())) {
      const now = this.now();
      const ready = this.store.reserve([pair], now);
      if (ready > now) {
        job.availableAt = ready;
        this.store.save(job);
        return false;
      }
      direct.dispatching = true;
      this.store.save(job);
      try {
        if (!direct.chat) {
          direct.chat = await client.directImage(direct.to, direct.image, sendKey(job.id, -2));
          direct.dispatching = false;
          this.store.save(job);
          continue;
        }
        const recipients = await client.recipients(direct.chat);
        if (recipients.length !== 1 || recipients[0] !== direct.to ||
            this.store.stopQueued(direct.chat, job.id) || !drops.canDeliver(direct, this.now())) break;
        await client.execute(direct.chat, { kind: 'text', text: direct.text }, sendKey(job.id, -3));
      } catch {
        break;
      }
      this.store.dropTransaction(() => {
        drops.delivered(direct);
        job.plan![0] = { kind: 'text', text: direct.success.text };
        job.dropTurn!.replies[0] = direct.success.publicText;
        delete job.direct;
        this.store.save(job);
      });
      return true;
    }
    delete job.direct;
    this.store.save(job);
    return true;
  }

  private async process(job: Job) {
    if (this.store.drops && job.plan && !job.dropTurn && !job.dropNoticeOwner) {
      this.finish(job, 'stale');
      return;
    }
    // An interrupted request can already have reached Linq. Keep its outcome visible.
    if (job.dispatching) {
      this.finish(job, 'uncertain');
      return;
    }
    if (!job.plan) {
      let result;
      try {
        result = await this.plan(job);
      } catch {
        job.nextState = undefined;
        job.plan = undefined;
        this.finish(job, 'failed');
        return;
      }
      if (result === 'stale') {
        this.finish(job, 'stale');
        return;
      }
    }
    // Apply the send switch again when recovering a saved plan.
    const client = this.enabled ? this.client : undefined;
    if (!client || !job.plan) {
      this.finish(job, 'complete');
      return;
    }
    const shouldSilence = () =>
      ((this.duelTyping || this.store.drops) && this.store.stopQueued(job.event.chat.id, job.id)) ||
      (job.dropNoticeOwner && this.store.drops?.isStopped(job.dropNoticeOwner));
    let chatRecipients: string[] | undefined;
    while (job.cursor < job.plan.length) {
      if (shouldSilence()) {
        this.finish(job, 'complete');
        return;
      }
      let pairs: string[] = [];
      try {
        chatRecipients ??= await client.recipients(job.event.chat.id);
        if (this.store.drops && (chatRecipients.length !== 1 || chatRecipients[0] !== handleKey(job.event.speaker.handle))) {
          console.error('Outbound step failed', JSON.stringify({ step: 'recipient check', count: chatRecipients.length }));
          this.finish(job, 'failed');
          return;
        }
        if (shouldSilence()) {
          this.finish(job, 'complete');
          return;
        }
        if (job.direct) {
          if (!await this.invite(job, client)) return;
          if (shouldSilence()) {
            this.finish(job, 'complete');
            return;
          }
        }
        // Prepare the private attachment before dispatching any release bubble.
        // A failed upload cannot deliver content to the recipient.
        const photoIndex = job.plan.findIndex(step => step.kind === 'dropPhoto');
        if (photoIndex !== -1) {
          const step = job.plan[photoIndex] as { kind: 'dropPhoto'; fail?: string };
          const id = job.dropTurn?.releaseId;
          const photo = step.fail ? this.store.drops?.failPhoto(step.fail) : id && this.store.drops?.releasePhoto(id);
          if (!photo) throw new Error('Photo unavailable');
          const extension = photo.type.slice('image/'.length);
          const attachmentId = await client.upload('photo.' + extension, photo.type, Buffer.from(photo.data, 'base64'));
          job.plan[photoIndex] = { kind: 'attachment', media: { attachmentId } };
          this.store.save(job);
          if (shouldSilence()) {
            this.finish(job, 'complete');
            return;
          }
        }
        const action = job.plan[job.cursor];
        if (action.kind === 'dropPhoto') throw new Error('Photo unavailable');
        if (countsAsSend(action)) {
          const recipients = action.kind === 'createGroup' ? action.recipients : chatRecipients;
          pairs = [...new Set(recipients.map(recipient => this.store.drops?.handleHash(recipient) ??
            JSON.stringify([handleKey(client.line), handleKey(recipient)])))];
          const now = this.now();
          const readyAt = this.store.reserve(pairs, now);
          if (readyAt > now) {
            job.availableAt = readyAt;
            this.store.save(job);
            return;
          }
        }
        job.dispatching = true;
        this.store.save(job);
        const receipt = await client.execute(job.event.chat.id, action, sendKey(job.id, job.cursor));
        if (action.kind !== 'typing' && action.kind !== 'read') job.acceptedAt ??= this.now();
        if (receipt && action.kind === 'text' && action.purchaseReceipt) job.purchaseReceiptWritten = true;
        if (receipt && 'binding' in action && action.binding && job.nextState) {
          job.nextState.value = bindDuelReceipt(job.nextState.value, action.binding,
            receipt.messageId, this.now(), receipt.optionIds);
        }
      } catch (error) {
        const definite = error instanceof LinqHttpError && error.status < 500;
        // cursor is persisted after each acceptance. Resume here, including after restart.
        if (job.dropTurn?.releaseId && job.cursor > 0 && (!job.dispatching || definite)) {
          if (job.attempts >= 3) {
            this.finish(job, 'failed');
            return;
          }
          job.availableAt = this.now() + 1000 * 2 ** job.attempts++;
          job.dispatching = false;
          this.store.save(job);
          return;
        }
        if (error instanceof LinqHttpError && error.status === 429 && job.attempts < 4) {
          job.availableAt = error.readyAt ?? this.now() + 1000 * 2 ** job.attempts;
          job.attempts++;
          job.dispatching = false;
          this.store.block(pairs, job.availableAt);
          this.store.save(job);
          return;
        }
        console.error('Outbound step failed', JSON.stringify({
          step: job.dispatching ? 'send' : 'prepare', cursor: job.cursor, attempts: job.attempts,
          status: error instanceof LinqHttpError ? error.status : undefined,
          name: this.store.drops ? undefined : error instanceof Error ? error.name : 'unknown'
        }));
        // Nothing reached Linq yet, so a lookup that timed out or hit a server error is safe to try again.
        if (!job.dispatching && !definite && job.attempts < 2) {
          job.availableAt = this.now() + 500 * 2 ** job.attempts;
          job.attempts++;
          this.store.save(job);
          return;
        }
        this.finish(job, job.dispatching && !definite ? 'uncertain' : 'failed');
        return;
      }
      job.dispatching = false;
      job.cursor++;
      job.attempts = 0;
      this.store.save(job);
    }
    this.finish(job, 'complete');
  }
}
