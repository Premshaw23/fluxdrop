import type { SignalingClient, SignalingMessage } from "../signaling/SignalingClient";
import type { RTCConnection } from "../webrtc/RTCConnection";
import type { Checkpoint } from "./FileTransfer";

type Peer = {
  role: "sender";
  pause: () => void;
  resume: (point: Checkpoint) => void;
} | {
  role: "receiver";
  checkpoint: () => Promise<Checkpoint>;
};

type Packet = { kind: "request" | "offer" | "answer"; generation: number;
  sdp?: string; point?: Checkpoint };

const encoder = new TextEncoder();
const context = encoder.encode("fluxdrop/recovery/v1");

// Only the original tabs have the per-transfer key. Bind the replacement
// connection's SDP and receiver checkpoint together in one protected message.
export class Recovery {
  private generation = 0;
  private waiting = false;
  private disposed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private retries = 0;
  private receiptTimer?: ReturnType<typeof setTimeout>;
  private point?: Checkpoint;
  private inbox = Promise.resolve();

  constructor(private signaling: SignalingClient, private rtc: RTCConnection,
    private key: CryptoKey, private peer: Peer,
    private status: (message: string) => void) {
    signaling.on("recover", this.receive);
    signaling.on("reattached", this.wake);
    signaling.on("resume-expired", this.expired);
    rtc.interrupted = this.retry;
    window.addEventListener("online", this.wake);
  }

  private async send(packet: Packet) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: context },
      this.key, encoder.encode(JSON.stringify(packet)));
    if (this.disposed || packet.generation !== this.generation) return;
    const payload = btoa(String.fromCharCode(...iv, ...new Uint8Array(data)));
    this.signaling.send({ type: "recover", payload });
  }

  private receive = ({ payload }: SignalingMessage) => {
    if (typeof payload !== "string") return;
    this.inbox = this.inbox.then(async () => {
      const bytes = Uint8Array.from(atob(payload), value => value.charCodeAt(0));
      const plain = await crypto.subtle.decrypt({
        name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: context,
      }, this.key, bytes.slice(12));
      const packet: Packet = JSON.parse(new TextDecoder().decode(plain));
      if (this.disposed) return;
      if (this.peer.role === "sender") {
        if (packet.kind === "request" && packet.generation === this.generation) this.retry();
        if (packet.kind === "answer" && this.waiting && packet.generation === this.generation &&
            packet.point && packet.sdp && !this.point) {
          this.point = packet.point;
          await this.rtc.setRemoteDescription({ type: "answer", sdp: packet.sdp });
        }
      } else if (packet.kind === "offer" && packet.generation > this.generation && packet.sdp) {
        this.generation = packet.generation;
        this.begin();
        this.arm(18000);
        const point = await this.peer.checkpoint();
        if (this.disposed || !this.waiting) return;
        await this.rtc.initialize("receiver");
        await this.rtc.setRemoteDescription({ type: "offer", sdp: packet.sdp });
        await this.rtc.createAnswer();
        const sdp = await this.rtc.gather();
        await this.send({ kind: "answer", generation: packet.generation, sdp, point });
      }
    }).catch(() => { if (this.waiting) this.status("Could not restore the connection. Retrying…"); });
  };

  private begin() {
    this.waiting = true;
    this.point = undefined;
    if (this.peer.role === "sender") this.peer.pause();
    this.rtc.close();
    this.rtc.onIceCandidate = undefined;
    this.status("Reconnecting · Keep both tabs open");
    this.rtc.restored = () => {
      if (this.disposed || !this.waiting) return;
      if (this.peer.role === "sender" && !this.point) return;
      clearTimeout(this.timer);
      this.waiting = false;
      this.retries = 0;
      this.status("");
      if (this.peer.role === "sender") this.peer.resume(this.point!);
    };
  }

  private arm(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(this.attempt, ms);
  }

  private attempt = () => {
    if (this.disposed || !this.waiting) return;
    if (!this.signaling.hasPairing()) return this.expired();
    if (!navigator.onLine || !this.signaling.canRecover()) {
      this.status("Waiting for the network · Progress saved in this tab");
      this.arm(3000);
      return;
    }
    if (this.peer.role === "receiver") {
      this.status("Waiting for sender · Keep this tab open");
      this.arm(5000);
      void this.send({ kind: "request", generation: this.generation }).catch(() => {});
      return;
    }
    this.begin();
    const generation = ++this.generation;
    this.arm(Math.min(30000, 18000 + this.retries++ * 3000));
    void this.offer(generation).catch(() => {
      if (!this.disposed && this.waiting && generation === this.generation) this.arm(3000);
    });
  };

  private async offer(generation: number) {
    await this.rtc.initialize("sender");
    await this.rtc.createDataChannel();
    await this.rtc.createOffer();
    const sdp = await this.rtc.gather();
    await this.send({ kind: "offer", generation, sdp });
  }

  retry = () => {
    if (this.disposed || this.waiting) return;
    this.begin();
    this.arm(500);
  };

  private wake = () => { if (this.waiting) this.arm(250); };

  retryNow = () => {
    if (this.waiting) this.wake();
    else this.retry();
  };

  // Keep answering a sender that lost the last receipt, without initiating
  // reconnects when a successful sender closes its tab.
  keepFinalReceipt() {
    this.rtc.interrupted = undefined;
    clearTimeout(this.receiptTimer);
    this.receiptTimer = setTimeout(() => this.dispose(), 30 * 60_000);
  }

  private expired = () => {
    if (!this.waiting) return;
    this.status("Pairing expired. Start a new transfer.");
    this.dispose();
  };

  dispose() {
    this.disposed = true;
    clearTimeout(this.receiptTimer);
    clearTimeout(this.timer);
    window.removeEventListener("online", this.wake);
    this.signaling.off("recover", this.receive);
    this.signaling.off("reattached", this.wake);
    this.signaling.off("resume-expired", this.expired);
    this.rtc.interrupted = undefined;
    this.rtc.restored = undefined;
  }
}
