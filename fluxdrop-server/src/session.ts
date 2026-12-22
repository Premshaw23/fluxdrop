// fluxdrop-server/src/session.ts
import { WebSocket } from 'ws';
import Redis, { Redis as RedisType } from 'ioredis';

interface Session {
  code: string;
  sender: WebSocket;
  receiver?: WebSocket;
  tokens: { sender: string; receiver: string };
  offlineSince?: number;
  senderName?: string;
  createdAt: number;
  expiresAt: number;
}

export class SessionManager {
  private sessions = new Map<string, Session>();
  private readonly SESSION_TIMEOUT = 5 * 60 * 1000; // 5 min
  private readonly reservedPrefix = 'reserved:';  // For code reservation (STRING)
  private readonly sessionPrefix = 'session:';    // For session data (HASH)
  private redis: RedisType;

  constructor() {
    if (!process.env.REDIS_URL) {
      throw new Error('REDIS_URL is not defined');
    }
    this.redis = new (Redis as any)(process.env.REDIS_URL);
    // Handle Redis connection errors
    this.redis.on('error', (err) => {
      console.error('Redis connection error:', err);
    });
    
    // ✅ NEW: Periodic cleanup of expired sessions every 30 seconds
    setInterval(() => {
      this.cleanupExpired().catch((err) => {
        console.error('Error during periodic session cleanup:', err);
      });
    }, 30 * 1000);
  }

  async generateCode(): Promise<string> {
    const ttl = Math.floor(this.SESSION_TIMEOUT / 1000);
    for (let i = 0; i < 100; i++) {
      const code = Math.floor(100000 + Math.random() * 900000).toString();
      if (this.sessions.has(code)) continue;
      try {
        // Use reservedPrefix for code reservation (STRING)
        const wasSet = await this.redis.setnx(this.reservedPrefix + code, 'reserved');
        if (wasSet === 1) {
          await this.redis.expire(this.reservedPrefix + code, ttl);
          return code;
        }
      } catch (error) {
        console.error('Redis error during code generation:', error);
        throw new Error('Failed to generate session code due to Redis error');
      }
    }
    throw new Error('Unable to generate unique session code');
  }

  async createSession(code: string, sender: WebSocket, senderName?: string): Promise<Session> {
    const now = Date.now();
    const ttl = Math.floor(this.SESSION_TIMEOUT / 1000);
    const session: Session = {
      code,
      sender,
      tokens: { sender: crypto.randomUUID(), receiver: crypto.randomUUID() },
      ...(senderName ? { senderName } : {}),
      createdAt: now,
      expiresAt: now + this.SESSION_TIMEOUT
    };
    this.sessions.set(code, session);
    try {
      // Use sessionPrefix for session data (HASH)
      await this.redis.hset(this.sessionPrefix + code, {
        createdAt: now.toString(),
        expiresAt: session.expiresAt.toString(),
        hasReceiver: 'false'
      });
      await this.redis.expire(this.sessionPrefix + code, ttl);
    } catch (error) {
      console.error('Redis error during session creation:', error);
      this.sessions.delete(code);
      throw new Error('Failed to create session');
    }
    return session;
  }

  getSession(code: string): Session | undefined {
    const session = this.sessions.get(code);
    if (!session) return undefined;

    if (Date.now() > session.expiresAt) {
      this.forceDelete(code).catch(err => {
        console.error('Error force deleting expired session:', err);
      });
      return undefined;
    }

    return session;
  }

  async addReceiver(code: string, receiver: WebSocket): Promise<boolean> {
    const session = this.getSession(code);
    if (!session || session.receiver) return false;
    session.receiver = receiver;
    this.renew(session);
    try {
      await this.redis.hset(this.sessionPrefix + code, 'hasReceiver', 'true');
    } catch (error) {
      console.error('Redis error during receiver addition:', error);
    }
    return true;
  }

  // Keep a paired slot reserved while either peer reconnects. A lone
  // survivor cannot extend the other peer's grace period indefinitely.
  private renew(session: Session) {
    session.expiresAt = (session.offlineSince ?? Date.now()) + 30 * 60_000;
    const ttl = Math.max(1, Math.ceil((session.expiresAt - Date.now()) / 1000));
    void this.redis.multi()
      .expire(this.reservedPrefix + session.code, ttl)
      .hset(this.sessionPrefix + session.code, "expiresAt", session.expiresAt)
      .expire(this.sessionPrefix + session.code, ttl)
      .exec().catch(error => console.error("Session renewal failed", error));
  }

  detach(code: string, role: "sender" | "receiver", socket: WebSocket) {
    const session = this.getSession(code);
    if (!session || session[role] !== socket || !session.receiver) return;
    session.offlineSince ??= Date.now();
    this.renew(session);
  }

  reattach(code: string, role: "sender" | "receiver", token: string, socket: WebSocket) {
    const session = this.getSession(code);
    if (!session || !session[role] || session.tokens[role] !== token) return false;
    const previous = session[role];
    session[role] = socket;
    if (previous !== socket && previous?.readyState === WebSocket.OPEN) previous.close();
    if (session.receiver && session.sender.readyState === WebSocket.OPEN &&
        session.receiver.readyState === WebSocket.OPEN) {
      delete session.offlineSince;
      this.renew(session);
    }
    return true;
  }

  async cleanupExpired(): Promise<number> {
    const now = Date.now();
    const expired: string[] = [];
    for (const [code, session] of this.sessions.entries()) {
      if (session.receiver && !session.offlineSince && now < session.expiresAt &&
          session.expiresAt - now < 25 * 60_000) this.renew(session);
      if (now > session.expiresAt) {
        expired.push(code);
        if (session.sender.readyState === WebSocket.OPEN) {
          session.sender.close(1000, 'Session expired');
        }
        if (session.receiver && session.receiver.readyState === WebSocket.OPEN) {
          session.receiver.close(1000, 'Session expired');
        }
        this.sessions.delete(code);
      }
    }
    if (expired.length > 0) {
      try {
        // Delete both reserved and session keys
        const keys = expired.flatMap(c => [
          this.reservedPrefix + c,
          this.sessionPrefix + c
        ]);
        await this.redis.del(...keys);
      } catch (error) {
        console.error('Redis error during cleanup:', error);
      }
    }
    return expired.length;
  }

  async getActiveSessionCount(): Promise<number> {
    await this.cleanupExpired();
    return this.sessions.size;
  }

  async forceDelete(code: string): Promise<void> {
    this.sessions.delete(code);
    try {
      // Delete both reserved and session keys
      await this.redis.del(
        this.reservedPrefix + code,
        this.sessionPrefix + code
      );
    } catch (error) {
      console.error('Redis error during force delete:', error);
    }
  }

  async shutdown(): Promise<void> {
    // Close all active WebSocket connections
    for (const [code, session] of this.sessions.entries()) {
      if (session.sender.readyState === WebSocket.OPEN) {
        session.sender.close(1000, 'Server shutting down');
      }
      if (session.receiver && session.receiver.readyState === WebSocket.OPEN) {
        session.receiver.close(1000, 'Server shutting down');
      }
    }
    
    this.sessions.clear();
    
    try {
      await this.redis.quit();
    } catch (error) {
      console.error('Error during Redis shutdown:', error);
    }
  }
}