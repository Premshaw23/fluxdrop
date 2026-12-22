import { WebSocket } from 'ws';
interface Session {
    code: string;
    sender: WebSocket;
    receiver?: WebSocket;
    tokens: {
        sender: string;
        receiver: string;
    };
    offlineSince?: number;
    senderName?: string;
    createdAt: number;
    expiresAt: number;
}
export declare class SessionManager {
    private sessions;
    private readonly SESSION_TIMEOUT;
    private readonly reservedPrefix;
    private readonly sessionPrefix;
    private redis;
    constructor();
    generateCode(): Promise<string>;
    createSession(code: string, sender: WebSocket, senderName?: string): Promise<Session>;
    getSession(code: string): Session | undefined;
    addReceiver(code: string, receiver: WebSocket): Promise<boolean>;
    private renew;
    detach(code: string, role: "sender" | "receiver", socket: WebSocket): void;
    reattach(code: string, role: "sender" | "receiver", token: string, socket: WebSocket): boolean;
    cleanupExpired(): Promise<number>;
    getActiveSessionCount(): Promise<number>;
    forceDelete(code: string): Promise<void>;
    shutdown(): Promise<void>;
}
export {};
//# sourceMappingURL=session.d.ts.map