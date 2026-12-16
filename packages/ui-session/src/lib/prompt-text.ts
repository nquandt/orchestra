// The text of a prompt that a person may see: an app can hide instructions that it sent as a prompt (the role prompt
// of an Orchestra lead) in every place that shows a prompt. Pure, thus tested without a page (test/prompt-text.test.ts).
import type { Item, PromptFailure, QueuedPrompt } from "@orchestra/client-core/types.ts";

/**
 * The text of a prompt that a person may see, from the prompt's ID (when known) and its text: one rule for the
 * transcript, the queue and a failed prompt. Null: show nothing.
 */
export type PromptText = (prompt: { promptId?: string; text: string }) => string | null;

/** The text of a user message (null: leave it out). */
export function userMessageText(item: Extract<Item, { kind: "user_message" }>, promptText?: PromptText): string | null {
  if (!promptText) return item.text;
  return promptText({ ...(item.promptId ? { promptId: item.promptId } : {}), text: item.text });
}

/** The queue as it shows: each prompt with its text; a prompt with no text to show is left out. */
export function visibleQueue(queue: QueuedPrompt[], promptText?: PromptText): QueuedPrompt[] {
  if (!promptText) return queue;
  return queue.flatMap((prompt) => {
    const text = promptText({ promptId: prompt.id, text: prompt.text });
    if (text === null) return [];
    return [text === prompt.text ? prompt : { ...prompt, text }];
  });
}

/** A failed prompt as it shows: its content with the prompt's text (empty: none to show). */
export function visibleFailure(failure: PromptFailure, promptText?: PromptText): PromptFailure {
  if (!promptText) return failure;
  const content = promptText({ promptId: failure.promptId, text: failure.content }) ?? "";
  return content === failure.content ? failure : { ...failure, content };
}
