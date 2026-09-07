import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../shared/config', () => ({
  AGENT_BASE: 'https://agent.test',
  BACKEND_BASE: 'https://backend.test',
  USE_BACKEND_ORCHESTRATOR: true
}));

import { connectCheckHistoryEvents } from './backend-api';

/**
 * The backend bounds every history stream (CHECK_HISTORY_STREAM_SECONDS), so the
 * stream ending on its own is the normal case rather than a failure. Before the
 * onClosed callback existed, pump() simply broke out of its loop on `done` and
 * nothing told the caller, so live updates went silent at the first deadline.
 */

function streamingResponse(chunks: string[], control: { closeStream?: () => void }): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(new TextEncoder().encode(chunk));
      }
      control.closeStream = () => controller.close();
    }
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

function sseBlock(item: Record<string, unknown>): string {
  return `event: check_updated\ndata: ${JSON.stringify(item)}\n\n`;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('connectCheckHistoryEvents', () => {
  it('invokes onClosed when the server ends the stream cleanly at its deadline', async () => {
    const control: { closeStream?: () => void } = {};
    vi.stubGlobal('fetch', vi.fn(async () => streamingResponse([], control)));

    const onClosed = vi.fn();
    await connectCheckHistoryEvents('token', () => {}, onClosed);

    expect(onClosed).not.toHaveBeenCalled();
    control.closeStream?.();
    await vi.waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1));
    expect(onClosed).toHaveBeenCalledWith(undefined);
  });

  it('delivers events before the deadline and still reports the close', async () => {
    const control: { closeStream?: () => void } = {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => streamingResponse([sseBlock({ id: 7, video_uuid: 'abc' })], control))
    );

    const received: unknown[] = [];
    const onClosed = vi.fn();
    await connectCheckHistoryEvents('token', (item) => received.push(item), onClosed);

    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0]).toMatchObject({ id: 7, video_uuid: 'abc' });

    control.closeStream?.();
    await vi.waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1));
  });

  it('does not invoke onClosed when the caller closes the stream itself', async () => {
    const control: { closeStream?: () => void } = {};
    vi.stubGlobal('fetch', vi.fn(async () => streamingResponse([], control)));

    const onClosed = vi.fn();
    const close = await connectCheckHistoryEvents('token', () => {}, onClosed);

    close();
    control.closeStream?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onClosed).not.toHaveBeenCalled();
  });
});
