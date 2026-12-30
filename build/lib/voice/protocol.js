"use strict";
/**
 * Voice-satellite UDP wire protocol — compatible with the Hannah satellite
 * (`C:\iot\Hannah\satellite-pi\satellite.py`) so existing ESP/Python satellites keep working.
 *
 * One UDP socket, first byte is the packet type:
 *   0x01 CONTROL — UTF-8 JSON message (both directions)
 *   0x02 AUDIO   — raw 16 kHz mono 16-bit signed LE PCM (satellite → server)
 *   0x03 TTS     — raw mono 16-bit signed LE PCM (server → satellite)
 *
 * ⚠️ KEEP IN SYNC with the copy in the standalone `@iobroker/assistant-satellite` repo.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.AUDIO_SAMPLE_RATE = exports.TYPE_TTS = exports.TYPE_AUDIO = exports.TYPE_CONTROL = void 0;
exports.encodeControl = encodeControl;
exports.encodeTts = encodeTts;
exports.decodePacket = decodePacket;
exports.TYPE_CONTROL = 0x01;
exports.TYPE_AUDIO = 0x02;
exports.TYPE_TTS = 0x03;
/** Audio on the wire from the satellite is always 16 kHz, mono, 16-bit signed little-endian PCM. */
exports.AUDIO_SAMPLE_RATE = 16000;
/** Prefix a control JSON message with the CONTROL type byte. */
function encodeControl(msg) {
    return Buffer.concat([Buffer.from([exports.TYPE_CONTROL]), Buffer.from(JSON.stringify(msg), 'utf8')]);
}
/** Prefix a raw PCM chunk with the TTS type byte. */
function encodeTts(pcm) {
    return Buffer.concat([Buffer.from([exports.TYPE_TTS]), pcm]);
}
/** Split an incoming datagram into its type byte and payload (a view onto the original buffer). */
function decodePacket(data) {
    return { type: data[0], payload: data.subarray(1) };
}
//# sourceMappingURL=protocol.js.map