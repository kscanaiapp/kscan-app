/**
 * Pure helpers for selecting the recent-message window that is sent to the model.
 *
 * Greeting messages are persisted as assistant rows but must not consume slots in
 * the model context window because the system prompt already conveys stylist identity.
 */

export interface ContextMessageRow {
  sender: string;
  content: string;
  ui_blocks?: unknown[] | null;
}

export function hasGreetingUiBlock(message: ContextMessageRow): boolean {
  return (
    Array.isArray(message.ui_blocks) &&
    message.ui_blocks.some(
      (block) =>
        block != null &&
        typeof block === 'object' &&
        (block as { type?: string }).type === 'greeting',
    )
  );
}

/**
 * Select the newest non-greeting messages for the model context.
 *
 * Input rows must be ordered newest-first. The returned array is in chronological
 * order (oldest first), matching the previous provider contract.
 *
 * `fullCount` newest messages are kept whole. Beyond them, the customer's own
 * words stay whole (that is where a budget, an occasion or a dislike was said)
 * and the stylist's older replies are shortened to `olderReplyChars`.
 */
export function selectRecentModelContextMessages(
  rows: ContextMessageRow[],
  limit: number,
  opts: { fullCount?: number; olderReplyChars?: number } = {},
): { sender: string; content: string }[] {
  const nonGreeting = rows.filter((row) => !hasGreetingUiBlock(row));
  const newest = nonGreeting.slice(0, limit);
  const fullCount = opts.fullCount ?? limit;
  const olderReplyChars = opts.olderReplyChars ?? Infinity;
  return newest
    .map(({ sender, content }, index) => ({
      sender,
      content: index >= fullCount && sender === 'assistant' ? shorten(content, olderReplyChars) : content,
    }))
    .reverse();
}

/** Cut at a word boundary, so an older reply is never left with half a word. */
function shorten(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const cut = text.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 0 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}
