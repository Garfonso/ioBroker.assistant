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
exports.registrySize = exports.pb = void 0;
exports.messageIdOf = messageIdOf;
exports.encode = encode;
exports.wakeWordAudioOf = wakeWordAudioOf;
exports.decodeMessage = decodeMessage;
exports.decode = decode;
/**
 * ESPHome native-API wire codec (plain-text framing) — the transport half of `esphome.ts`.
 *
 * Frame layout: `0x00 | varint(payload length) | varint(message id) | payload (protobuf)`.
 *
 * Only the generated protobuf classes of `@2colors/esphome-native-api` are reused, not its
 * `Connection`/`FrameHelper`: that package's id↔type table stops at the Bluetooth range and omits the
 * whole VoiceAssistant block (89–92, 106, 115, 119–123). Worse, an unknown id makes its frame helper
 * throw *without advancing the read buffer*, so the connection stalls instead of skipping the message.
 * The registry here is derived from the `api.proto` the package ships, which covers every message the
 * device can send, and unknown ids are skipped by their declared length.
 *
 * Most satellites speak plain text — e.g. the firmware's `linux-voice-assistant-cpp` README ("ESPHome
 * native API server (TCP 6053, plain-text framing, protobuf)"). Devices with an `api: encryption: key:`
 * use the Noise transport in `esphomeNoise.ts`, which shares the message registry below
 * ({@link messageIdOf}/{@link decodeMessage}); `decode` points to the missing key if such a device is
 * configured without one.
 */
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const API_PB_MODULE = '@2colors/esphome-native-api/lib/protoc/api_pb';
exports.pb = require(API_PB_MODULE);
/**
 * The generated `api_pb.js` reads a packed repeated field with `reader.readPackedEnum()` and its siblings, which
 * google-protobuf 4 (the version `@2colors/esphome-native-api` asks for) replaced by `readPackable…Into(list)`. Every
 * message with such a field failed to decode ("reader.readPackedEnum is not a function") and was skipped — the
 * colour modes of a light, the modes of a climate entity. The old names are put back on the reader the generated code
 * uses, built on the new ones (which read a packed and an unpacked field alike).
 */
function restorePackedReaders() {
    const jspbPath = require.resolve('google-protobuf', { paths: [path.dirname(require.resolve(API_PB_MODULE))] });
    const reader = require(jspbPath).BinaryReader
        ?.prototype;
    if (!reader) {
        return;
    }
    for (const name of Object.getOwnPropertyNames(reader)) {
        const into = /^readPackable(\w+)Into$/.exec(name);
        const read = reader[name];
        if (!into || typeof read !== 'function' || typeof reader[`readPacked${into[1]}`] === 'function') {
            continue;
        }
        reader[`readPacked${into[1]}`] = function () {
            const list = [];
            read.call(this, list);
            return list;
        };
    }
}
restorePackedReaders();
const idToName = new Map();
const classById = new Map();
/** Message class → its wire id, so `encode` can find the id from an instance. */
const idByCtor = new Map();
function buildRegistry() {
    const protoFile = path.join(path.dirname(require.resolve(API_PB_MODULE)), 'api.proto');
    const source = fs.readFileSync(protoFile, 'utf8');
    let current = null;
    for (const raw of source.split(/\r?\n/)) {
        const line = raw.trim();
        const message = /^message\s+(\w+)\s*\{/.exec(line);
        if (message) {
            current = message[1];
            continue;
        }
        if (line === '}') {
            current = null;
            continue;
        }
        const option = /^option\s*\(\s*id\s*\)\s*=\s*(\d+)\s*;/.exec(line);
        if (!option || !current) {
            continue;
        }
        const ctor = exports.pb[current];
        if (!ctor) {
            continue; // in the .proto but not in the generated JS — nothing we can do with it
        }
        const id = Number(option[1]);
        idToName.set(id, current);
        classById.set(id, ctor);
        idByCtor.set(ctor, id);
    }
}
buildRegistry();
/** Number of messages the registry knows (130 with the shipped api.proto) — used by the unit test. */
exports.registrySize = idToName.size;
// ── varint helpers ──────────────────────────────────────────────────────────────────────────────────
function encodeVarint(value) {
    const out = [];
    let rest = value >>> 0;
    do {
        let byte = rest & 0x7f;
        rest >>>= 7;
        if (rest) {
            byte |= 0x80;
        }
        out.push(byte);
    } while (rest);
    return out;
}
/** Read a varint at `offset`; null when the buffer holds only part of it (wait for more data). */
function readVarint(buf, offset) {
    let result = 0;
    let shift = 0;
    let pos = offset;
    while (pos < buf.length) {
        const byte = buf[pos++];
        result |= (byte & 0x7f) << shift;
        if (!(byte & 0x80)) {
            return { value: result >>> 0, offset: pos };
        }
        shift += 7;
        if (shift > 28) {
            throw new Error('malformed varint');
        }
    }
    return null;
}
// ── framing ─────────────────────────────────────────────────────────────────────────────────────────
/** Wire id of a message instance; throws for a class the registry doesn't know. */
function messageIdOf(message) {
    const id = idByCtor.get(message.constructor);
    if (id === undefined) {
        throw new Error('message class is not registered in the ESPHome id table');
    }
    return id;
}
/** Serialise one protobuf message into a complete frame. */
function encode(message) {
    const id = messageIdOf(message);
    const payload = Buffer.from(message.serializeBinary());
    return Buffer.concat([Buffer.from([0, ...encodeVarint(payload.length), ...encodeVarint(id)]), payload]);
}
/**
 * The wake word fields of a `VoiceAssistantRequest`, which the generated class skips as unknown.
 *
 * @param payload the payload of the message
 */
function wakeWordAudioOf(payload) {
    const buf = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
    const found = { bytes: 0, probability: 0 };
    let offset = 0;
    while (offset < buf.length) {
        const tag = readVarint(buf, offset);
        if (!tag) {
            break;
        }
        const field = tag.value >>> 3;
        offset = tag.offset;
        switch (tag.value & 7) {
            case 0: {
                const value = readVarint(buf, offset);
                if (!value) {
                    return found;
                }
                if (field === 7) {
                    found.bytes = value.value;
                }
                offset = value.offset;
                break;
            }
            case 1:
                offset += 8;
                break;
            case 2: {
                const length = readVarint(buf, offset);
                if (!length) {
                    return found;
                }
                offset = length.offset + length.value;
                break;
            }
            case 5:
                if (field === 8 && offset + 4 <= buf.length) {
                    found.probability = buf.readFloatLE(offset);
                }
                offset += 4;
                break;
            default:
                return found; // groups: not used by this API
        }
    }
    return found;
}
/** Deserialise the payload of one message by its wire id (unknown id → `name`/`message` null). */
function decodeMessage(id, payload) {
    const name = idToName.get(id) ?? null;
    const ctor = classById.get(id);
    let message = null;
    let error = null;
    if (ctor) {
        try {
            message = ctor.deserializeBinary(payload);
        }
        catch (e) {
            error = e;
        }
    }
    return { id, name, message, error, payload };
}
/**
 * Pull every complete frame out of `buffer`. Returns the frames plus the unconsumed tail; the input is
 * never mutated, so the caller just keeps assigning `rest` back to its receive buffer.
 */
function decode(buffer) {
    const frames = [];
    let offset = 0;
    while (offset < buffer.length) {
        if (buffer[offset] !== 0) {
            throw new Error(buffer[offset] === 1
                ? 'device uses the encrypted (noise) ESPHome API; enter its encryption key in the ESPHome device table'
                : `bad frame preamble 0x${buffer[offset].toString(16)}`);
        }
        const length = readVarint(buffer, offset + 1);
        if (!length) {
            break;
        }
        const id = readVarint(buffer, length.offset);
        if (!id) {
            break;
        }
        const end = id.offset + length.value;
        if (end > buffer.length) {
            break; // frame not fully received yet
        }
        frames.push(decodeMessage(id.value, buffer.subarray(id.offset, end)));
        offset = end;
    }
    return { frames, rest: buffer.subarray(offset) };
}
//# sourceMappingURL=esphomeProto.js.map