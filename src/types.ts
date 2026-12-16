import type { DuelRecord } from './duel.ts';
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Speaker = { handle: string; id?: string };
export type Chat = { id: string; group: boolean | null };
export type Attachment = { id?: string; url: string; mimeType?: string; sizeBytes?: number };
export type Reaction = 'love' | 'like' | 'dislike' | 'laugh' | 'emphasize' | 'question' | 'custom' | 'sticker';

type Base = {
  source: 'linq' | 'web';
  eventId: string;
  chat: Chat;
  speaker: Speaker;
  occurredAt: number;
  late: boolean;
};

export type Event = Base & (
  | { kind: 'message'; messageId: string; text: string; attachments: Attachment[];
      mentioned: boolean; nonTextParts?: true; replyTo?: { messageId: string; partIndex?: number } }
  | { kind: 'edit'; messageId: string; partIndex: number; text: string }
  | { kind: 'reaction'; messageId: string; operation: 'add' | 'remove'; reaction: Reaction;
      reactionId?: string; partIndex?: number; emoji?: string; sticker?: Attachment }
  | { kind: 'pollVote'; messageId: string; optionId: string; operation: 'add' | 'remove' }
);

export type Media = { url: string; attachmentId?: never } | { attachmentId: string; url?: never };

export type OutboundAction =
  | { kind: 'link'; url: string }
  | { kind: 'text'; text: string; invisible?: boolean; screen?: 'confetti'; purchaseReceipt?: true; binding?: 'quote' | 'counter'; replyTo?: { messageId: string; partIndex?: number } }
  | { kind: 'attachment'; media: Media }
  | { kind: 'typing' | 'read' }
  | { kind: 'tapback'; messageId: string; operation: 'add' | 'remove';
      reaction: Exclude<Reaction, 'sticker'>; emoji?: string; partIndex?: number }
  | { kind: 'edit'; messageId: string; text: string; partIndex?: number }
  | { kind: 'poll'; options: string[]; binding?: 'poll' }
  | { kind: 'createGroup'; recipients: string[]; text: string };

export type Action = OutboundAction | { kind: 'record'; record: DuelRecord } | { kind: 'state'; value: Json };
export type Brain = (event: Event, state: Json) => Action[] | Promise<Action[]>;
