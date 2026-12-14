// Knuckle Yard multiplayer server.
// Rooms relay real-time game messages between players. The room's "host" (first player in, re-assigned
// if they leave) simulates the NPC fighters and any object nobody is holding; whoever holds or last threw
// an object simulates it. Everyone else shows what the owner sends, so all players see the same world.
import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
import express from "express";
import { Server, Room, matchMaker } from "colyseus";
import { WebSocketTransport } from "@colyseus/ws-transport";

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const makeCode = () => Array.from({ length: 5 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join("");

class KnuckleRoom extends Room {
  maxClients = 6;
  players = new Map(); // sessionId -> {name, joined}
  hostId = null;

  async onCreate(opts = {}) {
    // short, easy invite code doubles as the room id
    let code = makeCode();
    while ((await matchMaker.query({ roomId: code })).length) code = makeCode();
    this.roomId = code;
    this.isPrivateRoom = !!opts.private;
    await this.setMetadata({ name: String(opts.roomName || "Knuckle Yard").slice(0, 24), map: opts.map || "cage", players: 0, private: this.isPrivateRoom });
    if (this.isPrivateRoom) await this.setPrivate(true);
    this.setPatchRate(null); // no schema state: everything is sent as messages

    // relay everything to everyone else, stamped with the sender; "to" sends to one player only
    // the client says hello once its handlers are ready; then it gets its welcome
    this.onMessage("hello", (client) => this.sendWelcome(client));
    this.onMessage("*", (client, type, msg) => {
      if (type === "map") { this.setMetadata({ ...this.metadata, map: msg && msg.map }); }
      const out = { ...(msg || {}), from: client.sessionId };
      if (msg && msg.to) {
        const target = this.clients.find(c => c.sessionId === msg.to);
        if (target) target.send(type, out);
      } else {
        this.broadcast(type, out, { except: client });
      }
    });
  }

  onJoin(client, opts = {}) {
    const name = String(opts.name || "Fighter").replace(/[^\w \-]/g, "").slice(0, 16) || "Fighter";
    this.players.set(client.sessionId, { name });
    if (!this.hostId) this.hostId = client.sessionId;
    this.broadcast("joined", { id: client.sessionId, name }, { except: client });
    this.setMetadata({ ...this.metadata, players: this.clients.length });
  }

  sendWelcome(client) {
    client.send("welcome", { you: client.sessionId, host: this.hostId, code: this.roomId, private: this.isPrivateRoom,
      players: [...this.players].map(([id, p]) => ({ id, name: p.name })) });
  }

  onLeave(client) {
    this.players.delete(client.sessionId);
    if (this.hostId === client.sessionId) {
      this.hostId = this.clients[0] ? this.clients[0].sessionId : null;
    }
    this.broadcast("left", { id: client.sessionId, host: this.hostId });
    this.setMetadata({ ...this.metadata, players: this.clients.length });
  }
}

const app = express();
app.use((req, res, next) => { res.setHeader("Access-Control-Allow-Origin", "*"); res.setHeader("Access-Control-Allow-Headers", "*"); next(); });
// Digital Asset Links: proves the Quest app (com.knuckleyard.game) belongs to this site,
// so the app opens full-screen in VR with no browser bar.
app.get("/.well-known/assetlinks.json", (req, res) => res.sendFile(path.join(__dirname, "assetlinks.json")));
app.get("/status", (req, res) => res.send("Knuckle Yard server is running."));
// the game itself (the public folder). Falls back to the old status text if the folder isn't uploaded.
const pub = path.join(__dirname, "public");
if (fs.existsSync(path.join(pub, "index.html"))) {
  app.use(express.static(pub, { maxAge: "1h", setHeaders(res, f) { if (/index\.html$|config\.js$|manifest\.webmanifest$|sw\.js$/.test(f)) res.setHeader("Cache-Control", "no-cache"); } }));
} else {
  app.get("/", (req, res) => res.send("Knuckle Yard server is running."));
}
// public room list for the in-game lobby
app.get("/rooms", async (req, res) => {
  const rooms = await matchMaker.query({ name: "ky" });
  res.json(rooms.filter(r => !r.private && !(r.metadata && r.metadata.private) && r.clients < r.maxClients)
    .map(r => ({ code: r.roomId, players: r.clients, max: r.maxClients, name: r.metadata?.name, map: r.metadata?.map })));
});

const server = http.createServer(app);
const gameServer = new Server({ transport: new WebSocketTransport({ server, pingInterval: 5000 }) });
gameServer.define("ky", KnuckleRoom);
const PORT = Number(process.env.PORT || 2567);
gameServer.listen(PORT).then(() => console.log(`Knuckle Yard server on :${PORT}`));
