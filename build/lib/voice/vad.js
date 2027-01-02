"use strict";
/**
 * End-of-speech detection for satellites that stream microphone audio until they are told to stop.
 *
 * The Hannah/UDP protocol has the satellite decide when an utterance ended (`audio_end`), and Wyoming
 * clients send `audio-stop` themselves. ESPHome voice satellites do neither: they keep streaming until
 * the server sends `STT_VAD_END`/`STT_END`, so the decision has to happen here.
 *
 * This is a plain energy gate, not a neural VAD — good enough to close an utterance, and it costs
 * nothing per frame. Speech must first rise above `startLevel`; after that, `silenceMs` worth of frames
 * below `endLevel` ends it. `maxMs` is the hard stop for rooms that are simply loud.
 *
 * Fixed thresholds only work when the microphone level is known, and on a real satellite it is not.
 * Measured on a ThirdReality Voice & Music Assistant: the device plays a wake-acknowledgement chirp
 * into its own microphone that peaks at full scale (RMS ~16000, clipped), while the speech that follows
 * arrives at RMS 358–469 — below the 700 default for `startLevel` and right on the 400 for `endLevel`.
 * That breaks the gate twice over: `sawSpeech` is satisfied by the chirp rather than by any voice, so
 * the "nothing but speech-free audio" guard never fires, and half the real speech frames count as
 * silence, so the utterance can be cut off mid-sentence.
 *
 * Hence two opt-in knobs, both enabled by the ESPHome transport:
 *
 * - `skipMs` drops the leading chirp from the *analysis* only. What reaches STT is cut later, from where
 *   speech was detected minus a margin (`speechAudio.ts`) — a fast speaker may already be talking.
 * - `adaptive` derives the thresholds from a tracked noise floor instead of fixed levels. The floor
 *   follows the quietest frame seen (instant down, very slow up), so it settles on room noise even when
 *   someone starts talking immediately — which a mean or median over a calibration window would not.
 *
 * And one for longer requests: `longSilenceMs` after `longAfterMs` of speech. In a quiet room the silence
 * threshold sits at its minimum, and a voice a few metres away dips below it between syllables — on a
 * ThirdReality speaker a whole "Мессенджер" (0.7 s) stayed under 150. A pause for thought on top of that
 * ended a long request mid-sentence, while short commands should keep closing quickly.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.SpeechDetector = void 0;
exports.rms = rms;
/** Root-mean-square amplitude (0…32767) of a mono 16-bit signed LE PCM buffer. */
function rms(pcm) {
    const samples = Math.floor(pcm.length / 2);
    if (!samples) {
        return 0;
    }
    let sum = 0;
    for (let i = 0; i < samples; i++) {
        const value = pcm.readInt16LE(i * 2);
        sum += value * value;
    }
    return Math.sqrt(sum / samples);
}
/**
 * How fast the tracked noise floor may follow a *rising* ambient level, per analysed frame (30 ms).
 * Fast enough that a genuinely noisy room is matched within about a second, slow enough that a voice
 * cannot pull the floor up to its own level before it has been recognised as speech.
 */
const NOISE_RISE = 0.02;
/** Louder than any voice: the device's own chirp, heard by its microphone. */
const CHIRP_LEVEL = 8000;
/** A sound this many times the speech threshold is clearly a voice nearby, see `minLoudSpeechMs`. */
const LOUD_FACTOR = 2;
class SpeechDetector {
    frameBytes;
    frameMs;
    fixedStart;
    fixedEnd;
    silenceMs;
    longSilenceMs;
    longAfterMs;
    minSpeechMs;
    minLoudSpeechMs;
    speechGapMs;
    maxMs;
    startTimeoutMs;
    /** The device's wake chirp at the start of the recording, left out of the analysis. */
    skipMs;
    adaptive;
    minStartLevel;
    minEndLevel;
    startFactor;
    endFactor;
    warmupMs;
    pending = Buffer.alloc(0);
    speechSeen = false;
    silentMs = 0;
    /** Tracked room level in adaptive mode; null until the first analysed frame. */
    floor = null;
    /** Audio seen so far *including* the skipped lead-in, in milliseconds. */
    elapsedMs = 0;
    /** Start of the frame that crossed {@link startLevel}, in ms from the start of the recording; -1 = not yet. */
    speechStartMs = -1;
    /** Start of the first frame that could count as speech (after the chirp and the warm-up); -1 = not yet. */
    judgedFromMs = -1;
    /** A crossing of {@link startLevel} that has not yet lasted {@link minSpeechMs}: its start, -1 = none. */
    candidateMs = -1;
    /** The loudest frame of the candidate. */
    candidatePeak = 0;
    /** Quiet since the last loud frame of the candidate. */
    candidateQuietMs = 0;
    /** It was quiet in the skipped lead-in: the end of the wake word, with which devices begin, is over. */
    leadInQuiet = false;
    /** Sound above {@link startLevel} in the skipped lead-in after that, in ms. */
    leadInMs = 0;
    /** Sound above {@link endLevel} since the candidate (and then the speech) started, in ms. */
    voicedMs = 0;
    /** The longest sound that crossed {@link startLevel}, in ms — also one too short to count as speech. */
    longestSoundMs = 0;
    /** Audio analysed so far, in milliseconds (exposed for logging). */
    totalMs = 0;
    /** Loudest frame seen so far (exposed for logging — the usual clue when a mic is mis-configured). */
    peak = 0;
    /**
     * Loudest frame that could count as speech, i.e. without the wake chirp and the warm-up after it (where the end
     * of the chirp still rings). Compared with {@link startLevel} it tells whether a dropped utterance was silence
     * or a voice that was simply too quiet for the gate.
     */
    analysedPeak = 0;
    constructor({ sampleRate = 16000, frameMs = 30, startLevel = 700, endLevel = 400, silenceMs = 900, longSilenceMs = 0, longAfterMs = 0, minSpeechMs = 0, minLoudSpeechMs = 0, speechGapMs = 300, maxMs = 12000, startTimeoutMs = 0, skipMs = 0, adaptive = false, minStartLevel = 250, minEndLevel = 150, startFactor = 3.5, endFactor = 2, warmupMs = 150, } = {}) {
        this.frameBytes = Math.round((sampleRate * frameMs) / 1000) * 2;
        this.frameMs = frameMs;
        this.fixedStart = startLevel;
        this.fixedEnd = endLevel;
        this.silenceMs = silenceMs;
        this.longSilenceMs = longSilenceMs;
        this.longAfterMs = longAfterMs;
        this.minSpeechMs = minSpeechMs;
        this.minLoudSpeechMs = minLoudSpeechMs || minSpeechMs;
        this.speechGapMs = speechGapMs;
        this.maxMs = maxMs;
        this.startTimeoutMs = startTimeoutMs;
        this.skipMs = skipMs;
        this.adaptive = adaptive;
        this.minStartLevel = minStartLevel;
        this.minEndLevel = minEndLevel;
        this.startFactor = startFactor;
        this.endFactor = endFactor;
        this.warmupMs = warmupMs;
    }
    /** True once any frame crossed {@link startLevel} — an utterance that never did is room noise. */
    get sawSpeech() {
        return this.speechSeen;
    }
    /**
     * Speech was already there in the first frame the detector judged. With a skipped chirp before it, the speaker
     * started talking during the chirp: where the speech really began is unknown, and the margin before the detected
     * start may not reach back far enough. On a ThirdReality speaker (2026-12-14) "Алиса, выключи свет" said in one
     * breath became "Включи свет" — the "вы" lay in the chirp — and the light went on instead of off.
     */
    get speechAtOnce() {
        return this.speechSeen && this.skipMs > 0 && this.speechStartMs <= this.judgedFromMs;
    }
    /** Something is being heard right now: speech, or a sound that may become speech. */
    get hearing() {
        return this.speechSeen || this.candidateMs >= 0;
    }
    /**
     * Something was said in the skipped lead-in and was over before the analysis began: a short word right after the
     * wake word, on a device that keeps its chirp out of the recording. With an audible chirp nobody can tell.
     */
    get leadInSpeech() {
        return (this.skipMs > 0 &&
            !this.hearing &&
            this.peak < CHIRP_LEVEL &&
            this.leadInMs >= (this.minLoudSpeechMs || this.frameMs));
    }
    /** Milliseconds of audio analysed so far (the skipped start included). */
    get analysedMs() {
        return this.elapsedMs;
    }
    /** Tracked room level (adaptive mode), for logging. 0 before the first analysed frame. */
    get noiseFloor() {
        return this.floor ?? 0;
    }
    /** Current speech threshold — fixed, or derived from the noise floor in adaptive mode. */
    get startLevel() {
        return this.adaptive ? Math.max(this.minStartLevel, (this.floor ?? 0) * this.startFactor) : this.fixedStart;
    }
    /** Current silence threshold. Never above {@link startLevel}, so the gate keeps its hysteresis. */
    get endLevel() {
        if (!this.adaptive) {
            return this.fixedEnd;
        }
        return Math.min(this.startLevel, Math.max(this.minEndLevel, (this.floor ?? 0) * this.endFactor));
    }
    /**
     * Silence that ends the utterance right now: {@link silenceMs}, or {@link longSilenceMs} once the speaker
     * has talked for {@link longAfterMs} before the current pause.
     */
    get requiredSilenceMs() {
        if (!this.speechSeen || !this.longAfterMs || this.longSilenceMs <= this.silenceMs) {
            return this.silenceMs;
        }
        const spokenMs = this.elapsedMs - this.silentMs - this.speechStartMs;
        return spokenMs >= this.longAfterMs ? this.longSilenceMs : this.silenceMs;
    }
    /** The detector's view of the recording so far. */
    report() {
        return {
            peak: Math.round(this.peak),
            analysedPeak: Math.round(this.analysedPeak),
            noiseFloor: Math.round(this.noiseFloor),
            startLevel: Math.round(this.startLevel),
            endLevel: Math.round(this.endLevel),
            speechStartMs: this.speechSeen ? this.speechStartMs : undefined,
            ...(this.speechAtOnce ? { speechAtOnce: true } : {}),
            voicedMs: this.speechSeen ? this.voicedMs : undefined,
            silenceMs: this.requiredSilenceMs,
        };
    }
    /** Feed one audio chunk (any size). Returns why the utterance ended, or null to keep listening. */
    push(chunk) {
        this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
        let verdict = null;
        while (this.pending.length >= this.frameBytes) {
            const frame = this.pending.subarray(0, this.frameBytes);
            this.pending = this.pending.subarray(this.frameBytes);
            this.elapsedMs += this.frameMs;
            const level = rms(frame);
            if (level > this.peak) {
                this.peak = level;
            }
            // The device's own wake chirp: loud, clipped, and not speech. Leaving it out of the
            // analysis is what makes `sawSpeech` mean anything, and keeps the noise floor honest.
            if (this.skipMs > 0 && this.totalMs < this.warmupMs) {
                if (level < this.endLevel) {
                    this.leadInQuiet = true;
                }
                else if (this.leadInQuiet && level >= this.startLevel) {
                    this.leadInMs += this.frameMs;
                }
            }
            if (this.elapsedMs <= this.skipMs) {
                continue;
            }
            this.totalMs += this.frameMs;
            if (this.adaptive) {
                // Three rules, each there to defeat a specific way of getting this wrong:
                //  - start at zero, i.e. maximally sensitive. Seeding from the first frame instead
                //    lets someone who talks straight after the wake word install their own voice as
                //    the room's noise floor, which shuts the gate for good — the same trap an average
                //    or median over a calibration window falls into.
                //  - fall instantly, so a room that went quiet is believed at once.
                //  - rise slowly, and not at all once speech has been recognised: otherwise a long
                //    utterance drags the floor, and with it `endLevel`, up to its own level and cuts
                //    itself off mid-sentence. Falling stays on, so the pauses between words still count.
                this.floor =
                    this.floor === null
                        ? 0
                        : level < this.floor
                            ? level
                            : this.speechSeen || this.candidateMs >= 0
                                ? this.floor
                                : this.floor + (level - this.floor) * NOISE_RISE;
                if (this.totalMs < this.warmupMs) {
                    continue; // let the floor settle before anything may count as speech
                }
            }
            if (this.judgedFromMs < 0) {
                this.judgedFromMs = this.elapsedMs - this.frameMs;
            }
            if (level > this.analysedPeak) {
                this.analysedPeak = level;
            }
            if (!this.speechSeen) {
                // A loud frame opens a candidate; it becomes speech once it has lasted `minSpeechMs`, and is
                // forgotten when it falls quiet for `speechGapMs` before that — a click is not a request.
                if (this.candidateMs < 0) {
                    if (level >= this.startLevel) {
                        this.candidateMs = this.elapsedMs - this.frameMs;
                        this.candidatePeak = level;
                        this.candidateQuietMs = 0;
                        this.voicedMs = this.frameMs;
                        this.longestSoundMs = Math.max(this.longestSoundMs, this.voicedMs);
                    }
                }
                else if (level >= this.endLevel) {
                    this.voicedMs += this.frameMs;
                    this.candidatePeak = Math.max(this.candidatePeak, level);
                    this.candidateQuietMs = 0;
                    this.longestSoundMs = Math.max(this.longestSoundMs, this.voicedMs);
                }
                else {
                    this.candidateQuietMs += this.frameMs;
                    if (this.candidateQuietMs >= this.speechGapMs) {
                        this.candidateMs = -1;
                        this.voicedMs = 0;
                    }
                }
                const loud = this.candidatePeak >= this.startLevel * LOUD_FACTOR;
                if (this.candidateMs >= 0 && this.voicedMs >= (loud ? this.minLoudSpeechMs : this.minSpeechMs)) {
                    this.speechSeen = true;
                    this.speechStartMs = this.candidateMs;
                    // A gap inside the candidate already counts towards the end of the utterance.
                    this.silentMs = this.candidateQuietMs;
                }
            }
            else if (level < this.endLevel) {
                this.silentMs += this.frameMs;
                if (this.silentMs >= this.requiredSilenceMs) {
                    verdict ||= 'speech-end';
                }
            }
            else {
                this.silentMs = 0;
                this.voicedMs += this.frameMs;
            }
            if (!this.speechSeen && this.startTimeoutMs > 0 && this.elapsedMs >= this.startTimeoutMs) {
                verdict ||= 'no-speech';
            }
            if (this.totalMs >= this.maxMs) {
                verdict ||= 'timeout';
            }
        }
        return verdict;
    }
}
exports.SpeechDetector = SpeechDetector;
//# sourceMappingURL=vad.js.map