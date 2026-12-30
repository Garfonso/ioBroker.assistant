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
exports.WyomingServer = void 0;
/**
 * Wyoming protocol endpoint (https://github.com/rhasspy/wyoming) — a TCP server that bridges Wyoming
 * events to the existing STT → answer → TTS pipeline, so a `wyoming-satellite`, Home Assistant Voice PE
 * or ESPHome voice device can stream to this adapter directly.
 *
 * Wire format: one JSON header line terminated by '\n', optionally followed by `payload_length` raw
 * bytes (audio). We handle: describe → info; audio-start/chunk/stop → STT → answer → TTS (streamed back
 * as audio-*); synthesize → TTS.
 *
 * ⚠️ Framing is unit-tested (loopback); interop with real HA Voice PE / wyoming-satellite still needs
 * on-device validation.
 */
const net = __importStar(require("node:net"));
const node_buffer_1 = require("node:buffer");
/** Bytes of PCM per outgoing audio-chunk. */
const AUDIO_CHUNK = 8192;
class WyomingServer {
    opts;
    server = null;
    conns = new Set();
    constructor(opts) {
        this.opts = opts;
    }
    start() {
        return new Promise((resolve, reject) => {
            const server = net.createServer(sock => this.onConnection(sock));
            this.server = server;
            server.once('error', reject);
            server.on('error', e => this.opts.log.error(`Wyoming server error: ${e.message}`));
            const addr = this.opts.bindAddress && this.opts.bindAddress !== '0.0.0.0' ? this.opts.bindAddress : undefined;
            server.listen(this.opts.port, addr, () => {
                this.opts.log.info(`Wyoming server listening on TCP ${addr || '0.0.0.0'}:${this.opts.port}`);
                resolve();
            });
        });
    }
    async stop() {
        for (const s of this.conns) {
            s.destroy();
        }
        this.conns.clear();
        const server = this.server;
        this.server = null;
        if (server) {
            await new Promise(res => server.close(() => res()));
        }
    }
    onConnection(sock) {
        this.conns.add(sock);
        sock.on('close', () => this.conns.delete(sock));
        sock.on('error', () => this.conns.delete(sock));
        new WyomingConnection(sock, this.opts);
    }
}
exports.WyomingServer = WyomingServer;
/** One client connection: frame parser + event handling. */
class WyomingConnection {
    sock;
    opts;
    buf = node_buffer_1.Buffer.alloc(0);
    draining = false;
    audioChunks = [];
    audioRate = 16000;
    /** Per-utterance language (overridable via `transcribe`/`synthesize` `data.language`). */
    lang;
    constructor(sock, opts) {
        this.sock = sock;
        this.opts = opts;
        this.lang = opts.language;
        sock.on('data', d => {
            this.buf = node_buffer_1.Buffer.concat([this.buf, d]);
            void this.drain();
        });
    }
    /** Pull complete events (header line + optional payload) out of the receive buffer. */
    async drain() {
        if (this.draining) {
            return;
        }
        this.draining = true;
        try {
            for (;;) {
                const nl = this.buf.indexOf(0x0a); // '\n'
                if (nl < 0) {
                    break;
                }
                let header;
                try {
                    header = JSON.parse(this.buf.subarray(0, nl).toString('utf8'));
                }
                catch {
                    this.buf = this.buf.subarray(nl + 1); // skip a bad line
                    continue;
                }
                const payloadLen = Number(header.payload_length || 0);
                const total = nl + 1 + payloadLen;
                if (this.buf.length < total) {
                    break; // wait for the rest of the payload
                }
                const payload = payloadLen ? node_buffer_1.Buffer.from(this.buf.subarray(nl + 1, total)) : undefined;
                this.buf = this.buf.subarray(total);
                await this.handle({ type: String(header.type || ''), data: header.data, payload });
            }
        }
        catch (e) {
            this.opts.log.warn(`Wyoming connection error: ${e.message}`);
        }
        finally {
            this.draining = false;
        }
    }
    write(type, data, payload) {
        const header = { type };
        if (data !== undefined) {
            header.data = data;
        }
        if (payload) {
            header.payload_length = payload.length;
        }
        this.sock.write(`${JSON.stringify(header)}\n`);
        if (payload) {
            this.sock.write(payload);
        }
    }
    async handle(ev) {
        switch (ev.type) {
            case 'describe':
                this.write('info', this.info());
                break;
            // ASR request / start-of-speech (VAD) — reset the buffer, optional language hint.
            case 'transcribe':
            case 'voice-started':
            case 'audio-start':
                if (ev.data?.language) {
                    this.lang =
                        typeof ev.data.language === 'object'
                            ? JSON.stringify(ev.data.language)
                            : ev.data.language.toString();
                }
                if (ev.data?.rate) {
                    this.audioRate = Number(ev.data.rate) || this.audioRate;
                }
                this.audioChunks = [];
                break;
            case 'audio-chunk':
                if (ev.payload) {
                    if (!this.audioChunks.length && ev.data?.rate) {
                        this.audioRate = Number(ev.data.rate) || this.audioRate;
                    }
                    this.audioChunks.push(ev.payload);
                }
                break;
            // End-of-speech — either the explicit audio-stop or a VAD voice-stopped.
            case 'audio-stop':
            case 'voice-stopped':
                await this.onUtterance();
                break;
            case 'synthesize':
                if (ev.data?.language) {
                    this.lang =
                        typeof ev.data.language === 'object'
                            ? JSON.stringify(ev.data.language)
                            : ev.data.language.toString();
                }
                await this.speak(ev.data?.text
                    ? typeof ev.data?.text === 'object'
                        ? JSON.stringify(ev.data.text)
                        : ev.data.text.toString()
                    : '');
                break;
            case 'ping':
                this.write('pong', ev.data);
                break;
        }
    }
    async onUtterance() {
        const pcm = node_buffer_1.Buffer.concat(this.audioChunks);
        this.audioChunks = [];
        if (!pcm.length) {
            return;
        }
        try {
            const hints = this.opts.getHints ? await this.opts.getHints() : undefined;
            const sttStart = Date.now();
            const text = await this.opts.stt.transcribe(pcm, this.audioRate, this.lang, hints);
            const sttMs = Date.now() - sttStart;
            this.opts.log.info(`Wyoming Q: ${text || '(empty)'}`);
            this.write('transcript', { text });
            if (!text) {
                return;
            }
            const audioMs = Math.round((pcm.length / 2 / this.audioRate) * 1000);
            const answer = (await this.opts.answer(text, sttMs, audioMs)).trim();
            this.opts.log.info(`Wyoming A: ${answer}`);
            const spoken = answer ? await this.speak(answer) : null;
            if (spoken) {
                // Only a reply counts — a bare `synthesize` from the client is no request of ours.
                this.opts.onSpoken?.(spoken);
            }
        }
        catch (e) {
            this.opts.log.error(`Wyoming pipeline failed: ${e.message}`);
            this.write('error', { text: e.message });
        }
    }
    /** Synthesise and stream `text`; returns how long synthesis took and how long the audio plays. */
    async speak(text) {
        if (!text) {
            return null;
        }
        try {
            const ttsStart = Date.now();
            const { pcm, sampleRate, spokenBy } = await this.opts.tts.synthesize(text, this.lang);
            const spoken = { ms: Date.now() - ttsStart, audioMs: (pcm.length / 2 / sampleRate) * 1000, by: spokenBy };
            const meta = { rate: sampleRate, width: 2, channels: 1 };
            this.write('audio-start', meta);
            for (let off = 0; off < pcm.length; off += AUDIO_CHUNK) {
                this.write('audio-chunk', meta, pcm.subarray(off, off + AUDIO_CHUNK));
            }
            this.write('audio-stop', {});
            return spoken;
        }
        catch (e) {
            this.opts.log.error(`Wyoming TTS failed: ${e.message}`);
            this.write('error', { text: e.message });
            return null;
        }
    }
    /** Capabilities advertised in response to `describe`. */
    info() {
        const lang = (this.opts.language || 'en').split('-')[0];
        const attribution = { name: 'ioBroker', url: 'https://github.com/ioBroker/ioBroker.assistant' };
        return {
            asr: [
                {
                    name: 'iobroker-assistant',
                    attribution,
                    installed: true,
                    description: 'ioBroker.assistant speech-to-text',
                    version: '1.0',
                    models: [
                        {
                            name: 'default',
                            attribution,
                            installed: true,
                            description: '',
                            version: '1.0',
                            languages: [lang],
                        },
                    ],
                },
            ],
            tts: [
                {
                    name: 'iobroker-assistant',
                    attribution,
                    installed: true,
                    description: 'ioBroker.assistant text-to-speech',
                    version: '1.0',
                    voices: [
                        {
                            name: 'default',
                            attribution,
                            installed: true,
                            description: '',
                            version: '1.0',
                            languages: [lang],
                        },
                    ],
                },
            ],
            handle: [
                {
                    name: 'iobroker-assistant',
                    attribution,
                    installed: true,
                    description: 'ioBroker.assistant intent handling',
                    version: '1.0',
                    models: [
                        {
                            name: 'default',
                            attribution,
                            installed: true,
                            description: '',
                            version: '1.0',
                            languages: [lang],
                        },
                    ],
                },
            ],
        };
    }
}
//# sourceMappingURL=wyoming.js.map