import { it, expect, vi } from "vitest";
import { SignalingClient } from "../lib/signaling/SignalingClient";

it("reattaches a dropped socket and waits for role confirmation before sending recovery data", async () => {
  vi.useFakeTimers();
  const sockets: Socket[] = [];
  class Socket {
    static OPEN = 1;
    readyState = 1;
    constructor() { sockets.push(this); }
    onopen?: () => void;
    onclose?: () => void;
    onmessage?: (event: { data: string }) => void;
    send = vi.fn();
    close() { this.readyState = 3; this.onclose?.(); }
    receive(data: object) { this.onmessage?.({ data: JSON.stringify(data) }); }
  }
  vi.stubGlobal("WebSocket", Socket);
  const client = new SignalingClient("ws://localhost");
  try {
    const opening = client.connect();
    sockets[0].onopen?.();
    await opening;
    const token = crypto.randomUUID();
    sockets[0].receive({ type: "session-joined", code: "123456", token });
    expect(client.canRecover()).toBe(true);
    sockets[0].close();
    await vi.advanceTimersByTimeAsync(1000);
    sockets[1].onopen?.();
    expect(JSON.parse(sockets[1].send.mock.calls[0][0])).toEqual({
      type: "reattach", role: "receiver", code: "123456", token,
    });
    expect(client.canRecover()).toBe(false);
    sockets[1].receive({ type: "reattached" });
    expect(client.canRecover()).toBe(true);
    sockets[0].onclose?.();
    expect(client.canRecover()).toBe(true);
    client.disconnect();
    await vi.advanceTimersByTimeAsync(70000);
    expect(sockets.length).toBe(2);
  } finally {
    client.disconnect();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
