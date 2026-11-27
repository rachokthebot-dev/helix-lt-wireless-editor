// Node-side pipe to the bridge's TCP port: [u32 LE length][bytes] per USB transfer.
import net from "node:net";
import { Timeout, HelixError } from "../src/proto.js";

export class TCPPipe {
  static connect(host = process.env.HX_BRIDGE || "192.168.1.52", port = 7349) {
    return new Promise((resolve, reject) => {
      const sock = net.connect({ host, port }, () => resolve(new TCPPipe(sock)));
      sock.once("error", reject);
    });
  }
  constructor(sock) {
    this.burst = !process.env.HX_NO_BURST;
    this.sock = sock; this.buf = Buffer.alloc(0); this.inbox = []; this.waiter = null; this.error = null;
    sock.setNoDelay(true);
    sock.on("data", (d) => {
      this.buf = Buffer.concat([this.buf, d]);
      while (this.buf.length >= 4) {
        const n = this.buf.readUInt32LE(0);
        if (this.buf.length < 4 + n) break;
        this.inbox.push(new Uint8Array(this.buf.subarray(4, 4 + n)));
        this.buf = this.buf.subarray(4 + n);
      }
      this._wake();
    });
    sock.on("close", () => { this.error ??= new HelixError("bridge connection closed"); this._wake(); });
    sock.on("error", (e) => { this.error = new HelixError(e.message); this._wake(); });
  }
  _wake() { const w = this.waiter; this.waiter = null; w?.(); }
  write(bytes) {
    if (this.error) return Promise.reject(this.error);
    const h = Buffer.alloc(4); h.writeUInt32LE(bytes.length);
    this.sock.write(Buffer.concat([h, Buffer.from(bytes)]));
    return Promise.resolve();
  }
  read(ms) {
    if (this.inbox.length) return Promise.resolve(this.inbox.shift());
    if (this.error) return Promise.reject(this.error);
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.waiter = null; rej(new Timeout()); }, ms);
      this.waiter = () => { clearTimeout(t); this.inbox.length ? res(this.inbox.shift()) : rej(this.error ?? new Timeout()); };
    });
  }
  close() { this.sock.end(); }
}
