import type { ServerResponse } from "node:http";

export type ChatSseEventName =
  | "meta"
  | "tool_status"
  | "delta"
  | "citation"
  | "uncertainty"
  | "done"
  | "error";

export function formatSseEvent(event: ChatSseEventName, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

export function writeSseEvent(
  stream: ServerResponse,
  event: ChatSseEventName,
  payload: unknown,
  signal: AbortSignal,
): boolean {
  if (signal.aborted || stream.writableEnded || stream.destroyed) {
    return false;
  }
  stream.write(formatSseEvent(event, payload));
  return true;
}

/**
 * Splits already-verified text into deterministic chunks for SSE delta events.
 * Preserves whitespace and character boundaries faithfully.
 */
export function splitVerifiedTextIntoChunks(text: string, chunkSize: number): readonly string[] {
  const normalizedSize = Math.max(1, Math.trunc(chunkSize));
  const codePoints = Array.from(text);
  if (codePoints.length <= normalizedSize) {
    return [text];
  }

  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < codePoints.length) {
    let end = Math.min(cursor + normalizedSize, codePoints.length);
    if (end < codePoints.length) {
      // Prefer breaking on whitespace near the end of the chunk without losing spaces.
      const windowSlice = codePoints.slice(cursor, end);
      const lastSpace = windowSlice.lastIndexOf(" ");
      if (lastSpace > Math.floor(normalizedSize / 2)) {
        end = cursor + lastSpace + 1;
      }
    }
    chunks.push(codePoints.slice(cursor, end).join(""));
    cursor = end;
  }
  return chunks;
}

export async function waitAbortable(delayMs: number, signal: AbortSignal): Promise<boolean> {
  if (delayMs <= 0) return !signal.aborted;
  if (signal.aborted) return false;

  return await new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
