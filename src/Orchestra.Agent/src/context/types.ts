import type { Message, ToolDefinition } from "../types.js";

export interface SessionMemory {
  /** Structured rolling summary of prior context. */
  summary: string;
  /** Turn index when summary was last updated (for observability). */
  updatedAtTurn?: number;
  /** Index in `history` of the first message after the turn anchor (start of foldable work). */
  lastFoldedMessageCount?: number;
  /** First user prompt of the session — stable across turns and compressions. */
  sessionUserPrompt?: string;
  /** Index in `history` of the session-opening user message. */
  sessionAnchorIndex?: number;
  /** History length when the last compress pass completed (cooldown). */
  historyLengthAtLastCompress?: number;
  /** User prompt that started the current turn. */
  turnUserPrompt?: string;
  /** Index in `history` of the current turn's user message. */
  turnAnchorIndex?: number;
}

export interface ComposeOptions {
  /** Max tool-call rounds to keep when suffix exceeds token budget. */
  recentToolResultsMax?: number;
  tools?: ToolDefinition[];
}

export type ComposedContext = {
  composedMessages: Message[];
  recentIncludedCount: number;
};
