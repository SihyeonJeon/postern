import { LinqClient, LinqHttpError, sendKey } from './linq.ts';
import { redact } from './privacy.ts';
import type { ChatState, Job, Store, Turn } from './store.ts';
import type { Brain, Event, OutboundAction } from './types.ts';
import { handleKey } from './webhook.ts';

function countsAsSend(action: OutboundAction) {
  return ['text', 'attachment', 'poll', 'createGroup'].includes(action.kind);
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
  private awaitingAck = new Set<string>();

  private store: Store;
  private brain?: Brain;
  private client?: LinqClient;
  private enabled: boolean;
  private now: () => number;
  private concurrency = 8;

  constructor(store: Store, brain: Brain | undefined, client: LinqClient | undefined, enabled: boolean, now = Date.now) {
    this.store = store;
    this.brain = brain;
    this.client = client;
    this.enabled = enabled;
    this.now = now;
    this.timer = setInterval(() => this.kick(), 25);
    this.timer.unref();
  }

  holdForAck(job: Job) {
    this.awaitingAck.add(job.id);
  }

  releaseAfterAck(job: Job) {
    this.awaitingAck.delete(job.id);
    this.kick();
  }

  kick() {
    if (this.stopped || !this.brain || this.running.size >= this.concurrency) return;
    let jobs: Job[];
    try {
      jobs = this.store.pending(this.concurrency, this.now());
    } catch {
      console.error('Unable to read the inbound queue');
      return;
    }
    for (const job of jobs) {
      const chat = job.event.chat.id;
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
    const input = 'text' in event ? redact(event.text) : undefined;
    const replies = (job.plan ?? []).slice(0, job.cursor).flatMap(action =>
      action.kind === 'text' || action.kind === 'createGroup' ? [redact(action.text)] : []);
    this.store.complete(job, {
      receivedAt: job.receivedAt, ackAt: job.ackAt, acceptedAt: job.acceptedAt,
      kind: event.kind, group: event.chat.group, input, replies, outcome
    });
  }

  private async plan(job: Job) {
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
    const isStart = event.kind === 'message' && event.text.trim().toUpperCase() === 'START';
    if (isStart && !next.started.includes(sender)) next.started.push(sender);
    const actions = this.brain ? await this.brain(structuredClone(event), structuredClone(state.value)) : [];
    const maySend = this.enabled && this.client && next.started.includes(sender) &&
      (event.kind !== 'message' || event.chat.group === false || (event.chat.group === true && event.mentioned));
    job.plan = [];
    for (const action of actions) {
      if (action.kind === 'state') next.value = action.value;
      else if (maySend) job.plan.push(action);
    }
    job.nextState = next;
    this.store.save(job);
    return 'planned';
  }

  private async process(job: Job) {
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
    let chatRecipients: string[] | undefined;
    while (job.cursor < job.plan.length) {
      const action = job.plan[job.cursor];
      let pairs: string[] = [];
      try {
        chatRecipients ??= await client.recipients(job.event.chat.id);
        if (countsAsSend(action)) {
          const recipients = action.kind === 'createGroup' ? action.recipients : chatRecipients;
          pairs = [...new Set(recipients.map(recipient => JSON.stringify([handleKey(client.line), handleKey(recipient)])))];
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
        await client.execute(job.event.chat.id, action, sendKey(job.id, job.cursor));
      } catch (error) {
        if (error instanceof LinqHttpError && error.status === 429 && job.attempts < 4) {
          job.availableAt = error.readyAt ?? this.now() + 1000 * 2 ** job.attempts;
          job.attempts++;
          job.dispatching = false;
          this.store.block(pairs, job.availableAt);
          this.store.save(job);
          return;
        }
        const definite = error instanceof LinqHttpError && error.status < 500;
        this.finish(job, job.dispatching && !definite ? 'uncertain' : 'failed');
        return;
      }
      if (action.kind !== 'typing' && action.kind !== 'read') job.acceptedAt ??= this.now();
      job.dispatching = false;
      job.cursor++;
      job.attempts = 0;
      this.store.save(job);
    }
    this.finish(job, 'complete');
  }
}
