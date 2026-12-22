// fluxdrop-web/lib/signaling/SignalingClient.ts

export interface SignalingMessage {
  type: string;
  publicKey?: string;
  sdp?: string;
  candidate?: RTCIceCandidateInit;
  code?: string;
  senderName?: string;
  error?: string;
  [key: string]: unknown;
}

type MessageHandler = (message: SignalingMessage) => void;

export class SignalingClient {
  private ws: WebSocket | null = null;
  private messageHandlers = new Map<string, MessageHandler[]>();
  private reconnectAttempts = 0;
  private pairing?: { code: string; role: string; token: string };
  private retryTimer?: ReturnType<typeof setTimeout>;
  private attached = false;
  private heartbeat?: ReturnType<typeof setTimeout>;

  private watchSocket() {
    clearTimeout(this.heartbeat);
    const socket = this.ws;
    this.heartbeat = setTimeout(() => {
      if (socket && socket === this.ws) {
        this.ws = null;
        this.attached = false;
        socket.close();
        this.attemptReconnect();
      }
    }, 65000);
  }

  canRecover() { return !!this.pairing && this.attached && this.isConnected(); }
  hasPairing() { return !!this.pairing; }

  private reconnectDelay = 1000;

  public onOpen?: () => void;
  public onClose?: () => void;
  public onError?: (error: Event) => void;

  constructor(private url: string) {}

  connect(): Promise<void> {
    clearTimeout(this.retryTimer);
    if (this.isConnected()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      try {
        const socket = new WebSocket(this.url);
        this.ws = socket;
        const timeout = setTimeout(() => {
          if (socket.readyState === WebSocket.CONNECTING) socket.close();
        }, 10000);

        this.ws.onopen = () => {
          clearTimeout(timeout);
          if (socket !== this.ws) return socket.close();
          if (this.pairing) {
            this.watchSocket();
            this.send({ type: "reattach", ...this.pairing });
          }
          console.log('🔗 Connected to signaling server');
          this.reconnectAttempts = 0;
          this.onOpen?.();
          resolve();
        };

        this.ws.onmessage = (event) => {
          if (this.ws !== socket) return;
          try {
            const message = JSON.parse(event.data) as SignalingMessage;
            this.handleMessage(message);
          } catch (error) {
            console.error('Failed to parse message:', error);
          }
        };

        this.ws.onerror = (error) => {
          console.error('❌ WebSocket error:', error);
          this.onError?.(error);
          reject(error);
        };

        this.ws.onclose = () => {
          clearTimeout(timeout);
          if (this.ws !== socket) return;
          clearTimeout(this.heartbeat);
          this.attached = false;
          reject(new Error("Signaling connection closed"));
          console.log('🔌 Disconnected from signaling server');
          this.onClose?.();
          this.attemptReconnect();
        };
      } catch (error) {
        reject(error);
      }
    });
  }

  private attemptReconnect() {
    if (!this.pairing && this.reconnectAttempts >= 5) return;
    const delay = Math.min(30000, this.reconnectDelay * 2 ** this.reconnectAttempts++);
    this.retryTimer = setTimeout(() => {
      this.connect().catch(console.error);
    }, delay);
  }

  private handleMessage(message: SignalingMessage) {
    if ((message.type === "session-created" || message.type === "session-joined") &&
        typeof message.token === "string" && message.code) {
      this.pairing = { code: message.code, token: message.token,
        role: message.type === "session-created" ? "sender" : "receiver" };
      this.attached = true;
    }
    if (this.pairing) this.watchSocket();
    if (message.type === "heartbeat") return;
    if (message.type === "reattached") this.attached = true;
    if (message.type === "resume-expired") {
      clearTimeout(this.heartbeat);
      this.pairing = undefined;
    }

    const handlers = this.messageHandlers.get(message.type);
    if (handlers && handlers.length > 0) {
      handlers.forEach(handler => handler(message));
    } else {
      console.warn('No handler for message type:', message.type);
    }
  }

  on(type: string, handler: MessageHandler) {
    const handlers = this.messageHandlers.get(type) || [];
    this.messageHandlers.set(type, [...handlers, handler]);
  }

  off(type: string, handler?: MessageHandler) {
    if (!handler) {
      this.messageHandlers.delete(type);
    } else {
      const handlers = this.messageHandlers.get(type) || [];
      this.messageHandlers.set(type, handlers.filter(h => h !== handler));
    }
  }

  send(message: SignalingMessage) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.error('❌ Cannot send: WebSocket not connected');
      return false;
    }

    try {
      this.ws.send(JSON.stringify(message));
      console.log('📤 Sent:', message.type);
      return true;
    } catch (error) {
      console.error('Failed to send message:', error);
      return false;
    }
  }

  createSession(senderName?: string) {
    this.send({ type: 'create-session', senderName });
  }

  joinSession(code: string) {
    this.send({ type: 'join-session', code });
  }


  sendOffer(sdp: string) {
    this.send({ type: 'offer', sdp });
  }

  sendAnswer(sdp: string) {
    this.send({ type: 'answer', sdp });
  }

  sendIceCandidate(candidate: RTCIceCandidate) {
    this.send({
      type: 'ice-candidate',
      candidate: {
        candidate: candidate.candidate,
        sdpMLineIndex: candidate.sdpMLineIndex,
        sdpMid: candidate.sdpMid
      }
    });
  }

  /**
   * Send ECDH public key (Uint8Array or base64 string)
   */
  sendPublicKey(publicKey: string) {
    this.send({ type: 'public-key', publicKey });
  }

  // 🔍 Discovery Methods

  announceDevice(device: Record<string, unknown>) {
    this.send({
      type: 'discovery:announce',
      device
    });
  }

  discoverDevices() {
    this.send({ type: 'discovery:list' });
  }

  inviteDevice(targetId: string, code: string, senderName: string) {
    this.send({
      type: 'discovery:invite',
      targetId,
      code,
      senderName
    });
  }

  disconnect() {
    clearTimeout(this.heartbeat);
    clearTimeout(this.retryTimer);
    this.pairing = undefined;
    if (this.ws) {
      // Clear handlers to prevent reconnect/logging
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      this.ws.onopen = null;

      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close();
      }
      this.ws = null;
    }
    this.messageHandlers.clear();
  }

  isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }
}