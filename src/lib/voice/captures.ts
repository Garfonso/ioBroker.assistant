/**
 * Diagnosis recordings: microphone audio that a satellite captured but that never became a request — dropped as
 * silence, or returned empty by the speech recognition. Without the audio there is no telling whether a false
 * wake heard the TV, a quiet microphone missed a voice, or the recognition failed on real speech.
 *
 * Each recording is a WAV plus a JSON with what the voice activity detection made of it and a level profile (RMS
 * per 100 ms), so the levels can be read without an audio editor. Only the newest {@link MAX_CAPTURES} are kept.
 * The store does not care where files go; the adapter hands it its file storage (Admin → Files).
 */

import { pcmToWav } from './stt';
import { rms, type Bytes, type VadReport } from './vad';

/** Why a recording was dropped. */
export type DiscardReason =
    /** nobody started speaking before the start timeout */
    | 'no-speech'
    /** sound, but never loud enough for the speech threshold */
    | 'silence'
    /** speech by level, but the recognition returned no text */
    | 'empty-stt'
    /** the device ended it, and no stop word was recognised in it: a tap, or its own stop word misheard */
    | 'device-stop'
    /** the device asked to check its wake word, and the recognition did not hear it (the TV, a conversation) */
    | 'wake-rejected';

/** What came of a wake word: a request, a {@link DiscardReason}, or the device ended the recording itself. */
export type WakeOutcome = 'request' | 'stopped' | DiscardReason;

/** The moment a satellite detected its wake word, as audio: to find false wakes and to train a better model. */
export interface WakeRecording {
    device: string;
    room: string;
    wakeWord: string;
    /** Score of the model on the device; 0 = not reported. */
    probability: number;
    outcome: WakeOutcome;
    /** What was asked then. */
    request?: string;
    pcm: Bytes;
    sampleRate: number;
    /** Where in the recording the device detected the wake word, in ms. */
    detectedMs: number;
}

export interface DiscardedCapture {
    device: string;
    room: string;
    /** Wake word that opened the mic; '' = re-opened for a follow-up. */
    wakeWord: string;
    reason: DiscardReason;
    pcm: Bytes;
    sampleRate: number;
    vad: VadReport;
}

/** File operations, relative to the store's root (the adapter's file storage). */
export interface CaptureFiles {
    write(path: string, data: Buffer | string): Promise<void>;
    /** File names in `dir`; empty (not an error) when it does not exist yet. */
    list(dir: string): Promise<string[]>;
    remove(path: string): Promise<void>;
}

export const CAPTURE_DIR = 'captures';
/**
 * Recordings of wake words (`wakewords` holds the models). Only files directly in here are pruned: what is moved to a
 * folder below stays.
 */
export const WAKE_DIR = 'wake-recordings';
/** ~400 KB per 12 s recording at 16 kHz, so at most ~20 MB. */
export const MAX_CAPTURES = 50;
/** Resolution of the level profile in the JSON. */
export const LEVEL_STEP_MS = 100;

/** RMS per `stepMs` of mono 16-bit PCM, rounded. */
export function levelProfile(pcm: Bytes, sampleRate: number, stepMs = LEVEL_STEP_MS): number[] {
    const step = Math.max(2, Math.round((sampleRate * stepMs) / 1000) * 2);
    const levels: number[] = [];
    for (let offset = 0; offset < pcm.length; offset += step) {
        levels.push(Math.round(rms(pcm.subarray(offset, Math.min(pcm.length, offset + step)))));
    }
    return levels;
}

/**
 * `2026-11-03_08-33-36-123_<device>_<reason>` in local time: sorts chronologically by name, which is what
 * pruning relies on, and reads well in the Admin file list.
 */
export function captureBaseName(date: Date, device: string, reason: string): string {
    const pad = (n: number, len = 2): string => String(n).padStart(len, '0');
    const time =
        `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_` +
        `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}`;
    const name = (device || 'satellite').replace(/[^\w.-]/g, '_').slice(0, 60);
    return `${time}_${name}_${reason}`;
}

export class CaptureStore {
    /** Saves run one after another, so two at once cannot prune each other's files. */
    private queue: Promise<unknown> = Promise.resolve();

    /**
     * @param files the file storage
     * @param max how many recordings to keep
     * @param maxWakes how many recordings of wake words to keep
     */
    constructor(
        private readonly files: CaptureFiles,
        private readonly max = MAX_CAPTURES,
        private readonly maxWakes = 0,
    ) {}

    /** Store one recording and drop the oldest beyond the limit. Resolves with the path of the WAV. */
    save(capture: DiscardedCapture, now = new Date()): Promise<string> {
        return this.enqueue(() => this.write(capture, now));
    }

    /** The same for a wake word. */
    saveWake(wake: WakeRecording, now = new Date()): Promise<string> {
        return this.enqueue(async () => {
            const word = wake.wakeWord.replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, 40);
            const base = `${WAKE_DIR}/${captureBaseName(now, wake.device, `${word}_${wake.outcome}`)}`;
            const info = {
                time: now.toISOString(),
                device: wake.device,
                room: wake.room,
                wakeWord: wake.wakeWord,
                probability: Math.round(wake.probability * 1000) / 1000 || undefined,
                outcome: wake.outcome,
                request: wake.request,
                seconds: Math.round((wake.pcm.length / 2 / wake.sampleRate) * 100) / 100,
                sampleRate: wake.sampleRate,
                detectedMs: wake.detectedMs,
            };
            await this.files.write(`${base}.wav`, pcmToWav(Buffer.from(wake.pcm), wake.sampleRate));
            await this.files.write(`${base}.json`, `${JSON.stringify(info, null, 2)}\n`);
            await this.prune(WAKE_DIR, this.maxWakes);
            return `${base}.wav`;
        });
    }

    private enqueue(job: () => Promise<string>): Promise<string> {
        const run = this.queue.then(job);
        this.queue = run.catch(() => undefined);
        return run;
    }

    private async write(capture: DiscardedCapture, now: Date): Promise<string> {
        const base = `${CAPTURE_DIR}/${captureBaseName(now, capture.device, capture.reason)}`;
        const info = {
            time: now.toISOString(),
            device: capture.device,
            room: capture.room,
            wakeWord: capture.wakeWord || '(follow-up)',
            reason: capture.reason,
            seconds: Math.round((capture.pcm.length / 2 / capture.sampleRate) * 100) / 100,
            sampleRate: capture.sampleRate,
            vad: capture.vad,
            levelStepMs: LEVEL_STEP_MS,
            levels: levelProfile(capture.pcm, capture.sampleRate),
        };
        await this.files.write(`${base}.wav`, pcmToWav(Buffer.from(capture.pcm), capture.sampleRate));
        await this.files.write(`${base}.json`, `${JSON.stringify(info, null, 2)}\n`);
        await this.prune(CAPTURE_DIR, this.max);
        return `${base}.wav`;
    }

    private async prune(dir: string, max: number): Promise<void> {
        const names = (await this.files.list(dir)).filter(n => /\.(wav|json)$/.test(n));
        const bases = [...new Set(names.map(n => n.replace(/\.(wav|json)$/, '')))].sort();
        for (const base of bases.slice(0, Math.max(0, bases.length - max))) {
            for (const name of names.filter(n => n.replace(/\.(wav|json)$/, '') === base)) {
                await this.files.remove(`${dir}/${name}`).catch(() => undefined);
            }
        }
    }
}
