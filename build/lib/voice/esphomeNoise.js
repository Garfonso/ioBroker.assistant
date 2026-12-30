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
exports.NoiseClient = void 0;
exports.parseNoiseKey = parseNoiseKey;
/**
 * ESPHome native-API wire codec with Noise encryption — the transport for devices that have an
 * `api: encryption: key:` (e.g. the TECHO5 firmware). The plain-text twin is `esphomeProto.ts`; both share
 * its message registry, and unknown ids are skipped by their length here too.
 *
 * Protocol (checked against aioesphomeapi `_frame_helper/noise.py` and ESPHome `api_frame_helper_noise.cpp`):
 * `Noise_NNpsk0_25519_ChaChaPoly_SHA256`, prologue `"NoiseAPIInit\0\0"`, PSK = the base64-decoded key.
 *
 *   outer frame          `0x01 | uint16 BE length | data`
 *   client               empty frame (ClientHello), then `0x00 | Noise message 1` (psk, e)
 *   device               ServerHello: `0x01` (chosen protocol), then name and MAC, both null-terminated
 *   device               `0x00 | Noise message 2` (e, ee) — or a non-zero byte and an error text
 *   afterwards, encrypted `uint16 BE message id | uint16 BE payload length | protobuf`
 *
 * Everything runs on `node:crypto` (X25519, ChaCha20-Poly1305, HMAC-SHA256). The `noise-c.wasm` that
 * `@2colors/esphome-native-api` brings along is not used: it is an asynchronously loaded WASM module for the
 * package's own `FrameHelper`, which this adapter avoids for the reasons given in `esphomeProto.ts`.
 */
const crypto = __importStar(require("node:crypto"));
const esphomeProto_1 = require("./esphomeProto");
const PROTOCOL_NAME = 'Noise_NNpsk0_25519_ChaChaPoly_SHA256';
const PROLOGUE = Buffer.from('NoiseAPIInit\x00\x00', 'latin1');
const KEY_LENGTH = 32;
const TAG_LENGTH = 16;
const EMPTY = Buffer.alloc(0);
/**
 * Decode the key as ESPHome shows it (base64 of 32 bytes, 44 characters). Throws a message meant for the log
 * on anything else.
 */
function parseNoiseKey(key) {
    const text = key.trim();
    const psk = /^[A-Za-z0-9+/]+={0,2}$/.test(text) ? Buffer.from(text, 'base64') : EMPTY;
    if (psk.length !== KEY_LENGTH) {
        throw new Error('the encryption key must be the base64 key of the device (44 characters, as in its YAML `api: encryption: key:`)');
    }
    return psk;
}
const createCipher = crypto.createCipheriv;
const createDecipher = crypto.createDecipheriv;
function sha256(...parts) {
    const hash = crypto.createHash('sha256');
    parts.forEach(p => hash.update(p));
    return hash.digest();
}
function hmac(key, ...parts) {
    const mac = crypto.createHmac('sha256', key);
    parts.forEach(p => mac.update(p));
    return mac.digest();
}
/** Noise `HKDF(chaining_key, input_key_material, num_outputs)`. */
function hkdf(ck, ikm, outputs) {
    const temp = hmac(ck, ikm);
    const out = [];
    let previous = EMPTY;
    for (let i = 1; i <= outputs; i++) {
        previous = hmac(temp, previous, Buffer.from([i]));
        out.push(previous);
    }
    return out;
}
/** ChaChaPoly nonce: 4 zero bytes, then the 64-bit counter little-endian. */
function nonce(n) {
    const iv = Buffer.alloc(12);
    iv.writeBigUInt64LE(BigInt(n), 4);
    return iv;
}
function seal(key, n, ad, plaintext) {
    const cipher = createCipher('chacha20-poly1305', key, nonce(n), { authTagLength: TAG_LENGTH });
    cipher.setAAD(ad, { plaintextLength: plaintext.length });
    return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}
/** Throws when the tag does not match: wrong key, or a corrupted frame. */
function open(key, n, ad, ciphertext) {
    if (ciphertext.length < TAG_LENGTH) {
        throw new Error('encrypted data shorter than its tag');
    }
    const body = ciphertext.subarray(0, ciphertext.length - TAG_LENGTH);
    const decipher = createDecipher('chacha20-poly1305', key, nonce(n), { authTagLength: TAG_LENGTH });
    decipher.setAAD(ad, { plaintextLength: body.length });
    decipher.setAuthTag(ciphertext.subarray(body.length));
    return Buffer.concat([decipher.update(body), decipher.final()]);
}
function x25519(privateKey, peer) {
    const publicKey = crypto.createPublicKey({
        key: { kty: 'OKP', crv: 'X25519', x: peer.toString('base64url') },
        format: 'jwk',
    });
    return crypto.diffieHellman({ privateKey, publicKey });
}
/** Noise `SymmetricState` with its `CipherState` folded in. */
class SymmetricState {
    // The protocol name is longer than the hash, so it starts as its hash.
    h = sha256(Buffer.from(PROTOCOL_NAME, 'latin1'));
    ck = this.h;
    k = null;
    n = 0;
    mixHash(data) {
        this.h = sha256(this.h, data);
    }
    mixKey(ikm) {
        [this.ck, this.k] = hkdf(this.ck, ikm, 2);
        this.n = 0;
    }
    mixKeyAndHash(ikm) {
        const [ck, h, k] = hkdf(this.ck, ikm, 3);
        this.ck = ck;
        this.mixHash(h);
        this.k = k;
        this.n = 0;
    }
    encryptAndHash(plaintext) {
        const ciphertext = this.k ? seal(this.k, this.n++, this.h, plaintext) : Buffer.from(plaintext);
        this.mixHash(ciphertext);
        return ciphertext;
    }
    decryptAndHash(ciphertext) {
        const plaintext = this.k ? open(this.k, this.n++, this.h, ciphertext) : Buffer.from(ciphertext);
        this.mixHash(ciphertext);
        return plaintext;
    }
    /** The two transport keys: initiator → responder, responder → initiator. */
    split() {
        return hkdf(this.ck, EMPTY, 2);
    }
}
function frame(data) {
    if (data.length > 0xffff) {
        throw new Error(`noise frame too large (${data.length} bytes)`);
    }
    return Buffer.concat([Buffer.from([1, data.length >> 8, data.length & 0xff]), data]);
}
// ── client ──────────────────────────────────────────────────────────────────────────────────────────
/** One encrypted connection, from the handshake on. Make a new one for every TCP connection. */
class NoiseClient {
    psk;
    /** Device name and MAC from the ServerHello ('' until it arrived, or if the device sends none). */
    serverName = '';
    serverMac = '';
    phase = 'start';
    state = new SymmetricState();
    ephemeral = crypto.generateKeyPairSync('x25519');
    sendKey = EMPTY;
    receiveKey = EMPTY;
    sendN = 0;
    receiveN = 0;
    constructor(psk) {
        this.psk = psk;
        if (psk.length !== KEY_LENGTH) {
            throw new Error(`noise key must have ${KEY_LENGTH} bytes, not ${psk.length}`);
        }
        this.state.mixHash(PROLOGUE);
    }
    get ready() {
        return this.phase === 'ready';
    }
    /** The first bytes to send after connecting: the empty ClientHello and Noise message 1 (`psk, e`). */
    start() {
        if (this.phase !== 'start') {
            throw new Error('noise handshake already started');
        }
        const publicKey = Buffer.from(this.ephemeral.publicKey.export({ format: 'jwk' }).x, 'base64url');
        this.state.mixKeyAndHash(this.psk);
        this.state.mixHash(publicKey);
        this.state.mixKey(publicKey); // psk patterns mix every `e` into the key as well
        const message = Buffer.concat([publicKey, this.state.encryptAndHash(EMPTY)]);
        this.phase = 'hello';
        return Buffer.concat([frame(EMPTY), frame(Buffer.concat([Buffer.from([0]), message]))]);
    }
    /** Serialise one protobuf message into an encrypted frame. Throws before the handshake is done. */
    encode(message) {
        if (this.phase !== 'ready') {
            throw new Error('noise handshake not finished');
        }
        const id = (0, esphomeProto_1.messageIdOf)(message);
        const payload = message.serializeBinary();
        const plain = Buffer.alloc(4 + payload.length);
        plain.writeUInt16BE(id, 0);
        plain.writeUInt16BE(payload.length, 2);
        plain.set(payload, 4);
        return frame(seal(this.sendKey, this.sendN++, EMPTY, plain));
    }
    /**
     * Pull every complete frame out of `buffer`, like `esphomeProto.decode`. `handshakeDone` is true for the call
     * that finished the handshake: from then on the API messages (Hello, …) may be sent. Throws on a handshake
     * the device rejected, with a message meant for the log.
     */
    decode(buffer) {
        const frames = [];
        let handshakeDone = false;
        let offset = 0;
        while (offset + 3 <= buffer.length) {
            if (buffer[offset] !== 1) {
                throw new Error(buffer[offset] === 0
                    ? 'device uses the plain-text ESPHome API; remove the encryption key from the ESPHome device table'
                    : `bad frame preamble 0x${buffer[offset].toString(16)}`);
            }
            const end = offset + 3 + buffer.readUInt16BE(offset + 1);
            if (end > buffer.length) {
                break; // frame not fully received yet
            }
            const data = buffer.subarray(offset + 3, end);
            offset = end;
            if (this.phase === 'hello') {
                this.onServerHello(data);
            }
            else if (this.phase === 'handshake') {
                this.onHandshake(data);
                handshakeDone = true;
            }
            else if (this.phase === 'ready') {
                frames.push(this.decrypt(data));
            }
            else {
                throw new Error('data from the device before the noise handshake started');
            }
        }
        return { frames, rest: buffer.subarray(offset), handshakeDone };
    }
    onServerHello(data) {
        if (data[0] !== 1) {
            throw new Error(`device chose an unknown noise protocol 0x${(data[0] ?? 0).toString(16)}`);
        }
        const [name = '', mac = ''] = data.subarray(1).toString('utf8').split('\0');
        this.serverName = name;
        this.serverMac = mac;
        this.phase = 'handshake';
    }
    onHandshake(data) {
        if (data[0] !== 0) {
            const reason = data.subarray(1).toString('utf8').replace(/\0+$/, '') || 'no reason given';
            throw new Error(/MAC failure/i.test(reason)
                ? `the device rejected the encryption key (${reason}) — check the key in the ESPHome device table`
                : `noise handshake failed: ${reason}`);
        }
        const message = data.subarray(1);
        if (message.length < KEY_LENGTH + TAG_LENGTH) {
            throw new Error('noise handshake reply is too short');
        }
        const remoteEphemeral = message.subarray(0, KEY_LENGTH);
        try {
            this.state.mixHash(remoteEphemeral);
            this.state.mixKey(remoteEphemeral);
            this.state.mixKey(x25519(this.ephemeral.privateKey, remoteEphemeral));
            this.state.decryptAndHash(message.subarray(KEY_LENGTH));
        }
        catch {
            throw new Error('the encryption key does not match the device — check the key in the ESPHome device table');
        }
        [this.sendKey, this.receiveKey] = this.state.split();
        this.phase = 'ready';
    }
    decrypt(data) {
        let plain;
        try {
            plain = open(this.receiveKey, this.receiveN++, EMPTY, data);
        }
        catch {
            throw new Error('cannot decrypt a frame from the device');
        }
        if (plain.length < 4) {
            throw new Error('encrypted frame too short');
        }
        const length = plain.readUInt16BE(2);
        return (0, esphomeProto_1.decodeMessage)(plain.readUInt16BE(0), plain.subarray(4, 4 + length));
    }
}
exports.NoiseClient = NoiseClient;
//# sourceMappingURL=esphomeNoise.js.map