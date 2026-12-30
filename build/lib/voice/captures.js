"use strict";
/**
 * Diagnosis recordings: microphone audio that a satellite captured but that never became a request — dropped as
 * silence, or returned empty by the speech recognition. Without the audio there is no telling whether a false
 * wake heard the TV, a quiet microphone missed a voice, or the recognition failed on real speech.
 *
 * Each recording is a WAV plus a JSON with what the voice activity detection made of it and a level profile (RMS
 * per 100 ms), so the levels can be read without an audio editor. Only the newest {@link MAX_CAPTURES} are kept.
 * The store does not care where files go; the adapter hands it its file storage (Admin → Files).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.CaptureStore = exports.LEVEL_STEP_MS = exports.MAX_CAPTURES = exports.CAPTURE_DIR = void 0;
exports.levelProfile = levelProfile;
exports.captureBaseName = captureBaseName;
const stt_1 = require("./stt");
const vad_1 = require("./vad");
exports.CAPTURE_DIR = 'captures';
/** ~400 KB per 12 s recording at 16 kHz, so at most ~20 MB. */
exports.MAX_CAPTURES = 50;
/** Resolution of the level profile in the JSON. */
exports.LEVEL_STEP_MS = 100;
/** RMS per `stepMs` of mono 16-bit PCM, rounded. */
function levelProfile(pcm, sampleRate, stepMs = exports.LEVEL_STEP_MS) {
    const step = Math.max(2, Math.round((sampleRate * stepMs) / 1000) * 2);
    const levels = [];
    for (let offset = 0; offset < pcm.length; offset += step) {
        levels.push(Math.round((0, vad_1.rms)(pcm.subarray(offset, Math.min(pcm.length, offset + step)))));
    }
    return levels;
}
/**
 * `2026-11-03_08-33-36-123_<device>_<reason>` in local time: sorts chronologically by name, which is what
 * pruning relies on, and reads well in the Admin file list.
 */
function captureBaseName(date, device, reason) {
    const pad = (n, len = 2) => String(n).padStart(len, '0');
    const time = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_` +
        `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}`;
    const name = (device || 'satellite').replace(/[^\w.-]/g, '_').slice(0, 60);
    return `${time}_${name}_${reason}`;
}
class CaptureStore {
    files;
    max;
    /** Saves run one after another, so two at once cannot prune each other's files. */
    queue = Promise.resolve();
    constructor(files, max = exports.MAX_CAPTURES) {
        this.files = files;
        this.max = max;
    }
    /** Store one recording and drop the oldest beyond the limit. Resolves with the path of the WAV. */
    save(capture, now = new Date()) {
        const run = this.queue.then(() => this.write(capture, now));
        this.queue = run.catch(() => undefined);
        return run;
    }
    async write(capture, now) {
        const base = `${exports.CAPTURE_DIR}/${captureBaseName(now, capture.device, capture.reason)}`;
        const info = {
            time: now.toISOString(),
            device: capture.device,
            room: capture.room,
            wakeWord: capture.wakeWord || '(follow-up)',
            reason: capture.reason,
            seconds: Math.round((capture.pcm.length / 2 / capture.sampleRate) * 100) / 100,
            sampleRate: capture.sampleRate,
            vad: capture.vad,
            levelStepMs: exports.LEVEL_STEP_MS,
            levels: levelProfile(capture.pcm, capture.sampleRate),
        };
        await this.files.write(`${base}.wav`, (0, stt_1.pcmToWav)(Buffer.from(capture.pcm), capture.sampleRate));
        await this.files.write(`${base}.json`, `${JSON.stringify(info, null, 2)}\n`);
        await this.prune();
        return `${base}.wav`;
    }
    async prune() {
        const names = (await this.files.list(exports.CAPTURE_DIR)).filter(n => /\.(wav|json)$/.test(n));
        const bases = [...new Set(names.map(n => n.replace(/\.(wav|json)$/, '')))].sort();
        for (const base of bases.slice(0, Math.max(0, bases.length - this.max))) {
            for (const name of names.filter(n => n.replace(/\.(wav|json)$/, '') === base)) {
                await this.files.remove(`${exports.CAPTURE_DIR}/${name}`).catch(() => undefined);
            }
        }
    }
}
exports.CaptureStore = CaptureStore;
//# sourceMappingURL=captures.js.map