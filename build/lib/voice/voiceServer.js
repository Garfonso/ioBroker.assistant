"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.VoiceServer = void 0;
/**
 * UDP voice server — the "brain" side of the satellite protocol.
 *
 * Receives streamed microphone audio from satellites, runs STT → answer callback → TTS,
 * and streams the spoken reply back. Registration + heartbeat keep the satellite registry
 * live. Protocol is Hannah-compatible (see `protocol.ts`).
 */
const dgram = __importStar(require("node:dgram"));
const protocol_1 = require("./protocol");
/** Payload bytes per TTS datagram — well under the typical MTU-fragmentation-free UDP size. */
const TTS_CHUNK_BYTES = 8192;
/** Drop a satellite after this long without any packet (3× the satellite's 10 s heartbeat). */
const STALE_MS = 30_000;
/**
 * How long a satellite stays `listening` after a mic-on once its playback is over. A little longer than the
 * satellite's own follow-up window (6 s by default), which we cannot see from here.
 */
const LISTEN_WINDOW_MS = 10_000;
class VoiceServer {
    opts;
    sock = null;
    /** Keyed by `${address}:${port}` — audio packets carry no device name, only their source. */
    sats = new Map();
    sweepTimer = null;
    constructor(opts) {
        this.opts = opts;
    }
    start() {
        return new Promise((resolve, reject) => {
            const sock = dgram.createSocket('udp4');
            this.sock = sock;
            sock.on('message', (data, rinfo) => this.onMessage(data, rinfo));
            sock.on('error', e => this.opts.log.error(`voice UDP error: ${e.message}`));
            sock.once('error', reject);
            // '0.0.0.0'/'' → bind all interfaces (omit the address); otherwise bind the given IP.
            const addr = this.opts.bindAddress && this.opts.bindAddress !== '0.0.0.0' ? this.opts.bindAddress : undefined;
            const onBound = () => {
                this.opts.log.info(`Voice server listening on UDP ${addr || '0.0.0.0'}:${this.opts.port}`);
                this.sweepTimer = setInterval(() => this.sweepStale(), 15_000);
                resolve();
            };
            if (addr) {
                sock.bind(this.opts.port, addr, onBound);
            }
            else {
                sock.bind(this.opts.port, onBound);
            }
        });
    }
    async stop() {
        if (this.sweepTimer) {
            clearInterval(this.sweepTimer);
            this.sweepTimer = null;
        }
        const sock = this.sock;
        this.sock = null;
        this.sats.forEach(sat => this.clearListenTimer(sat));
        this.sats.clear();
        if (sock) {
            await new Promise(res => sock.close(() => res()));
        }
    }
    static addrKey(address, port) {
        return `${address}:${port}`;
    }
    onMessage(data, rinfo) {
        if (!data.length) {
            return;
        }
        const { type, payload } = (0, protocol_1.decodePacket)(data);
        if (type === protocol_1.TYPE_AUDIO) {
            const sat = this.sats.get(VoiceServer.addrKey(rinfo.address, rinfo.port));
            if (sat) {
                sat.lastSeen = Date.now();
                // The user answered within the mic-on window — don't let the timer flip the LED to idle.
                this.clearListenTimer(sat);
                sat.chunks.push(Buffer.from(payload)); // copy: payload is a view onto a reused recv buffer
            }
            return;
        }
        if (type === protocol_1.TYPE_CONTROL) {
            let msg;
            try {
                msg = JSON.parse(payload.toString('utf8'));
            }
            catch {
                return;
            }
            this.onControl(msg, rinfo).catch(e => this.opts.log.warn(`voice control error: ${e.message}`));
        }
    }
    async onControl(msg, rinfo) {
        const key = VoiceServer.addrKey(rinfo.address, rinfo.port);
        if (msg.type === 'register') {
            const sat = {
                device: msg.device || key,
                room: msg.room || '',
                address: rinfo.address,
                port: rinfo.port,
                lastSeen: Date.now(),
                chunks: [],
            };
            const previous = this.sats.get(key);
            if (previous) {
                this.clearListenTimer(previous);
            }
            this.sats.set(key, sat);
            void this.send((0, protocol_1.encodeControl)({ type: 'registered', ok: true }), sat);
            this.opts.log.info(`Satellite registered: ${sat.device} (room: ${sat.room || '-'}) @ ${key}`);
            this.setStatus(sat, 'idle');
            return;
        }
        const sat = this.sats.get(key);
        if (!sat) {
            // Unknown source (server restarted?) — tell the satellite to register again.
            this.sock?.send((0, protocol_1.encodeControl)({ type: 'reregister' }), rinfo.port, rinfo.address);
            return;
        }
        sat.lastSeen = Date.now();
        if (msg.type === 'heartbeat') {
            void this.send((0, protocol_1.encodeControl)({ type: 'heartbeat_ack' }), sat);
            return;
        }
        if (msg.type === 'audio_end') {
            await this.handleUtterance(sat);
            return;
        }
        if (msg.type === 'volume') {
            const level = Math.round(Number(msg.level));
            if (Number.isFinite(level)) {
                this.opts.onVolume?.(sat.device, sat.room, Math.min(100, Math.max(0, level)));
            }
        }
    }
    /** STT → answer → TTS for one completed utterance, with status transitions along the way. */
    async handleUtterance(sat) {
        const pcm = Buffer.concat(sat.chunks);
        sat.chunks = [];
        if (!pcm.length) {
            this.setStatus(sat, 'idle');
            return;
        }
        this.setStatus(sat, 'processing');
        let listen = false;
        let playMs = 0;
        try {
            const hints = this.opts.getHints ? await this.opts.getHints() : undefined;
            const sttStart = Date.now();
            const text = await this.opts.stt.transcribe(pcm, protocol_1.AUDIO_SAMPLE_RATE, this.opts.language, hints);
            const sttMs = Date.now() - sttStart;
            this.opts.log.info(`Voice Q (${sat.device}): ${text || '(empty)'}`);
            if (!text) {
                this.setStatus(sat, 'idle');
                return;
            }
            const audioMs = Math.round((pcm.length / 2 / protocol_1.AUDIO_SAMPLE_RATE) * 1000);
            const answer = (await this.opts.answer(text, { device: sat.device, room: sat.room, sttMs, audioMs })).trim();
            this.opts.log.info(`Voice A (${sat.device}): ${answer}`);
            if (!answer) {
                this.setStatus(sat, 'idle');
                return;
            }
            this.setStatus(sat, 'speaking');
            const ttsStart = Date.now();
            const { pcm: ttsPcm, sampleRate, spokenBy } = await this.opts.tts.synthesize(answer, this.opts.language);
            playMs = (ttsPcm.length / 2 / sampleRate) * 1000;
            this.opts.onSpoken?.(sat.device, { ms: Date.now() - ttsStart, audioMs: playMs, by: spokenBy });
            listen = this.opts.expectsFollowUp?.(answer, sat.device) === true;
            await this.streamTts(sat, ttsPcm, sampleRate, listen);
        }
        catch (e) {
            this.opts.log.error(`Voice pipeline failed (${sat.device}): ${e.message}`);
            listen = false;
        }
        finally {
            if (listen) {
                this.markListening(sat, playMs);
            }
            else {
                this.setStatus(sat, 'idle');
            }
        }
    }
    /**
     * Stream one reply. `listen` travels inside `tts_end` rather than as a message of its own: the satellite
     * then knows before playback starts that it has to open the mic afterwards, and nothing can overtake it.
     */
    async streamTts(sat, pcm, sampleRate, listen = false) {
        for (let off = 0, i = 0; off < pcm.length; off += TTS_CHUNK_BYTES, i++) {
            await this.send((0, protocol_1.encodeTts)(pcm.subarray(off, off + TTS_CHUNK_BYTES)), sat);
            // Yield every 16 packets so a long reply doesn't burst the OS send buffer / the satellite's recv.
            if ((i & 15) === 15) {
                await new Promise(res => setImmediate(res));
            }
        }
        await this.send((0, protocol_1.encodeControl)(listen
            ? { type: 'tts_end', sample_rate: sampleRate, listen }
            : { type: 'tts_end', sample_rate: sampleRate }), sat);
    }
    /**
     * Play arbitrary PCM on one satellite (by device name) or all registered satellites (device=null).
     * Used for announcements (`tts.text` / per-satellite `tts`), independent of the wake-word flow.
     */
    async announce(device, pcm, sampleRate) {
        if (!pcm.length) {
            return;
        }
        const targets = [...this.sats.values()].filter(s => !device || s.device === device);
        if (!targets.length) {
            this.opts.log.warn(`announce: no ${device ? `satellite '${device}'` : 'satellites'} registered`);
            return;
        }
        await Promise.all(targets.map(async (sat) => {
            this.setStatus(sat, 'speaking');
            try {
                await this.streamTts(sat, pcm, sampleRate);
            }
            finally {
                this.setStatus(sat, 'idle');
            }
        }));
    }
    /**
     * Re-open the microphone on one satellite (by device name) or all of them, so the user can answer a
     * question the assistant just asked without saying the wake word again. Returns how many satellites
     * were told to listen — whether they can is up to their firmware (the message is additive).
     */
    listen(device, playMs = 0) {
        const targets = [...this.sats.values()].filter(s => !device || s.device === device);
        for (const sat of targets) {
            void this.send((0, protocol_1.encodeControl)({ type: 'listen' }), sat);
            this.markListening(sat, playMs);
        }
        return targets.length;
    }
    /**
     * Change the playback volume of one satellite: absolute (`level`, 0–100) or relative (`delta`). The
     * satellite answers with the level it ended up at (→ `onVolume`); one built before this message
     * existed ignores it. Returns false when the device is not registered.
     */
    volume(device, change) {
        const sat = [...this.sats.values()].find(s => s.device === device);
        if (!sat) {
            return false;
        }
        const msg = change.level !== undefined
            ? { type: 'volume', level: Math.min(100, Math.max(0, Math.round(change.level))) }
            : { type: 'volume', delta: Math.round(change.delta || 0) };
        void this.send((0, protocol_1.encodeControl)(msg), sat);
        return true;
    }
    /** Whether a satellite with this device name is registered. */
    has(device) {
        return [...this.sats.values()].some(s => s.device === device);
    }
    /** Show `listening` while the satellite waits for an answer, and fall back to `idle` if none comes. */
    markListening(sat, playMs) {
        this.setStatus(sat, 'listening');
        sat.listenTimer = setTimeout(() => {
            sat.listenTimer = undefined;
            this.setStatus(sat, 'idle');
        }, playMs + LISTEN_WINDOW_MS);
    }
    clearListenTimer(sat) {
        if (sat.listenTimer) {
            clearTimeout(sat.listenTimer);
            sat.listenTimer = undefined;
        }
    }
    /** Device names of the currently registered satellites. */
    devices() {
        return [...this.sats.values()].map(s => s.device);
    }
    setStatus(sat, state) {
        this.clearListenTimer(sat);
        void this.send((0, protocol_1.encodeControl)({ type: 'status', state }), sat);
        this.opts.onStatus?.(sat.device, sat.room, state);
    }
    send(data, sat) {
        return new Promise((resolve, reject) => {
            const sock = this.sock;
            if (!sock) {
                resolve();
                return;
            }
            sock.send(data, sat.port, sat.address, err => (err ? reject(err) : resolve()));
        });
    }
    sweepStale() {
        const now = Date.now();
        for (const [key, sat] of this.sats) {
            if (now - sat.lastSeen > STALE_MS) {
                this.clearListenTimer(sat);
                this.sats.delete(key);
                this.opts.log.info(`Satellite offline (timeout): ${sat.device}`);
                this.opts.onStatus?.(sat.device, sat.room, 'offline');
            }
        }
    }
}
exports.VoiceServer = VoiceServer;
//# sourceMappingURL=voiceServer.js.map