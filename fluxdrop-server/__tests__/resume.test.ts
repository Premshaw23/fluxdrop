import { expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { SessionManager } from "../src/session.js";

vi.mock("ioredis", () => ({ default: class {
  on() {}
  hset() { return this; }
  expire() { return this; }
  multi() { return this; }
  async exec() {}
  async del() {}
} }));

it("keeps paired sessions live and reserves disconnected roles for 30 minutes", async () => {
  vi.useFakeTimers();
  vi.stubEnv("REDIS_URL", "redis://localhost");
  const socket = () => ({ readyState: WebSocket.OPEN, close: vi.fn() }) as unknown as WebSocket;
  try {
    const sessions = new SessionManager();
    const sender = socket(), receiver = socket(), replacement = socket();
    const session = await sessions.createSession("123456", sender);
    await sessions.addReceiver(session.code, receiver);
    await vi.advanceTimersByTimeAsync(40 * 60_000);
    expect(sessions.getSession(session.code)).toBe(session);
    sessions.detach(session.code, "sender", sender);
    expect(sessions.reattach(session.code, "sender", session.tokens.receiver, replacement)).toBe(false);
    expect(await sessions.addReceiver(session.code, socket())).toBe(false);
    expect(sessions.reattach(session.code, "sender", session.tokens.sender, replacement)).toBe(true);
    sessions.detach(session.code, "sender", sender);
    expect(session.offlineSince).toBeUndefined();
    sessions.detach(session.code, "receiver", receiver);
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    expect(sessions.getSession(session.code)).toBeUndefined();
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  }
});
