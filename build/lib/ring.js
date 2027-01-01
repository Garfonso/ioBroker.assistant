"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RING_PAUSE_MS = void 0;
exports.repeatSound = repeatSound;
exports.ringUntilStopped = ringUntilStopped;
/** Quiet between two sounds of a ring. */
exports.RING_PAUSE_MS = 700;
/**
 * Length of one clip, the sound repeated: a device hears its own stop word only while a clip plays, so short ones with
 * gaps between them would miss it. Not longer, because a second timer on the same satellite waits for its end.
 */
const RING_CLIP_S = 5;
/** How often a ring looks whether the satellite is free again. */
const RING_POLL_MS = 250;
/** Wait before a ring tries a satellite again that is not connected or did not play the clip. */
const RING_RETRY_MS = 2000;
/** The sound repeated, with a pause after each one, for at least `seconds`. */
function repeatSound({ pcm, sampleRate }, seconds = RING_CLIP_S) {
    const once = Buffer.concat([pcm, Buffer.alloc(Math.round((sampleRate * exports.RING_PAUSE_MS) / 1000) * 2)]);
    const times = Math.max(1, Math.ceil((seconds * sampleRate * 2) / once.length));
    return { pcm: Buffer.concat(Array(times).fill(once)), sampleRate };
}
/** Ring until it is stopped. True when somebody stopped it on the satellite itself (stop word, tap). */
async function ringUntilStopped({ first, loop, play, active, delay }) {
    const queue = [...first];
    while (active()) {
        const end = await play(queue[0] || loop);
        if (!active()) {
            return false;
        }
        if (end === 'stopped') {
            return true;
        }
        if (end === 'played') {
            queue.shift();
        }
        // A second timer ringing on the same satellite gets its turn in the pause
        await delay(end === 'played' ? exports.RING_PAUSE_MS : end === 'busy' ? RING_POLL_MS : RING_RETRY_MS);
    }
    return false;
}
//# sourceMappingURL=ring.js.map