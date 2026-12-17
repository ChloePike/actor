/**
 * Realtime connection: one WebSocket per tab, binary protobuf frames.
 * - Authenticates with a short-lived ticket from the API.
 * - Text "ping" heartbeats are answered by the server runtime without waking the Durable Object.
 * - Reconnects with jittered backoff (at once when the page is shown again, the network is back or something is to be
 *   sent) and resumes chats from the last seen seq. Requests made meanwhile wait for the connection.
 * - Compression (permessage-deflate) is negotiated by the browser automatically.
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import type { ClientFrameSchema, ServerFrame } from "@app/contracts/realtime";
import { api } from "./api.ts";

type Body = NonNullable<MessageInitShape<typeof ClientFrameSchema>["body"]>;
type Listener = (frame: ServerFrame) => void;
// The protobuf codec loads with the first connection, so signed-out visitors never download it
type Codec = typeof import("@app/contracts/realtime");

export class RealtimeClient {
  private ws: WebSocket | null = null;
  private seq = 0;
  private attempts = 0;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<Listener>();
  private pending = new Map<number, { resolve: (f: ServerFrame) => void; reject: (e: Error) => void }>();
  /** Requests not sent yet: they go out, in order, once the connection is open */
  private outbox = new Map<number, Body>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private cursors = new Map<string, bigint>();
  private stopped = true;
  private codec: Codec | null = null;

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    window.addEventListener("online", this.reconnectNow);
    document.addEventListener("visibilitychange", this.reconnectNow);
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    window.removeEventListener("online", this.reconnectNow);
    document.removeEventListener("visibilitychange", this.reconnectNow);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.ws?.close(1000);
    this.ws = null;
  }

  on(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Send a frame; resolves with the server's reply (matched by seq). */
  request(body: Body, timeoutMs = 10_000): Promise<ServerFrame> {
    const seq = ++this.seq;
    return new Promise((resolve, reject) => {
      if (this.stopped) return reject(new Error("offline"));
      const timer = setTimeout(() => {
        this.pending.delete(seq);
        this.outbox.delete(seq);
        reject(new Error("timeout"));
      }, timeoutMs);
      this.pending.set(seq, {
        resolve: (f) => {
          clearTimeout(timer);
          resolve(f);
        },
        reject,
      });
      if (this.ws?.readyState === WebSocket.OPEN) return this.ws.send(this.codec!.encodeClient({ seq, body }));
      this.outbox.set(seq, body);
      this.reconnectNow();
    });
  }

  /** Fire-and-forget frame (typing, read receipts). */
  send(body: Body): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(this.codec!.encodeClient({ seq: ++this.seq, body }));
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    let ticket: string;
    let codec: Codec;
    try {
      [ticket, codec] = await Promise.all([
        api<{ ticket: string }>("/auth/realtime-ticket", { method: "POST" }).then((r) => r.ticket),
        this.codec ?? import("@app/contracts/realtime"),
      ]);
    } catch {
      return this.retry();
    }
    this.codec = codec;
    const proto = location.protocol === "https:" ? "wss" : "ws";
    // Set only by the dev server (see vite.config.ts): its Workers plugin owns WebSocket upgrades, so /rt cannot be proxied
    const origin = import.meta.env.VITE_REALTIME_ORIGIN ?? `${proto}://${location.host}`;
    const ws = new WebSocket(`${origin}/rt/connect?t=${encodeURIComponent(ticket)}`, [codec.REALTIME_SUBPROTOCOL]);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => {
      this.attempts = 0;
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send("ping"), 30_000);
      if (this.cursors.size) this.send({ case: "resume", value: { cursors: [...this.cursors].map(([conversationId, lastSeq]) => ({ conversationId, lastSeq })) } });
      for (const [seq, body] of this.outbox) ws.send(codec.encodeClient({ seq, body }));
      this.outbox.clear();
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data === "string") return; // heartbeat reply
      const frame = codec.decodeServer(new Uint8Array(ev.data as ArrayBuffer));
      if (frame.body.case === "chatMessage") {
        const m = frame.body.value;
        const prev = this.cursors.get(m.conversationId) ?? 0n;
        if (m.seq > prev) this.cursors.set(m.conversationId, m.seq);
      }
      if (frame.ack) {
        const p = this.pending.get(frame.ack);
        if (p) {
          this.pending.delete(frame.ack);
          p.resolve(frame);
        }
      }
      for (const l of this.listeners) l(frame);
    };
    ws.onclose = (ev) => {
      if (this.heartbeat) clearInterval(this.heartbeat);
      for (const [seq, p] of this.pending) {
        if (this.outbox.has(seq)) continue;
        this.pending.delete(seq);
        p.reject(new Error("closed"));
      }
      if (ev.code === 4001 || ev.code === 4002) this.stopped = true; // session revoked / account deleted
      this.retry();
    };
  }

  private retry(): void {
    if (this.stopped) return;
    const delay = Math.min(30_000, 500 * 2 ** this.attempts++) * (0.5 + Math.random() / 2);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, delay);
  }

  /** Skips the rest of a backoff; nothing to do while connected, connecting or in the background */
  private reconnectNow = (): void => {
    if (!this.retryTimer || document.hidden) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    void this.connect();
  };
}

export const realtime = new RealtimeClient();
