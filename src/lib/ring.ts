/**
 * The ring of an expired timer or alarm on an ESPHome satellite.
 *
 * An announcement ends whatever the satellite is doing, also the recording of a request. A sound that was simply played
 * again every second therefore left no chance to say "stop": each one cut off the microphone the wake word had opened
 * (field report 2027-01-01, a ThirdReality speaker rang for almost three minutes). So each clip waits until the one
 * before is over and the satellite is free: after the wake word it is quiet until the request is answered.
 */
import type { RingEnd } from './voice/esphome';

/** 16-bit mono audio. */
export interface RingClip {
    pcm: Buffer;
    sampleRate: number;
}

/** Quiet between two sounds of a ring. */
export const RING_PAUSE_MS = 700;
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
export function repeatSound({ pcm, sampleRate }: RingClip, seconds = RING_CLIP_S): RingClip {
    const once = Buffer.concat([pcm, Buffer.alloc(Math.round((sampleRate * RING_PAUSE_MS) / 1000) * 2)]);
    const times = Math.max(1, Math.ceil((seconds * sampleRate * 2) / once.length));
    return { pcm: Buffer.concat(Array<Buffer>(times).fill(once)), sampleRate };
}

export interface RingOptions {
    /** Played once at the start: the sound, then what there is to say. */
    first: RingClip[];
    /** Repeated after that. */
    loop: RingClip;
    /** Plays one clip and tells how it ended. */
    play: (clip: RingClip) => Promise<RingEnd>;
    /** False once the ring was stopped elsewhere or its time is over. */
    active: () => boolean;
    delay: (ms: number) => Promise<void>;
}

/** Ring until it is stopped. True when somebody stopped it on the satellite itself (stop word, tap). */
export async function ringUntilStopped({ first, loop, play, active, delay }: RingOptions): Promise<boolean> {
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
        await delay(end === 'played' ? RING_PAUSE_MS : end === 'busy' ? RING_POLL_MS : RING_RETRY_MS);
    }
    return false;
}
