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
exports.OpenAiStt = void 0;
exports.hintsToPrompt = hintsToPrompt;
exports.hintsForLanguage = hintsForLanguage;
exports.pcmToWav = pcmToWav;
exports.normalizeSttBaseUrl = normalizeSttBaseUrl;
/**
 * Speech-to-text engines. V1 ships the cloud engine (OpenAI Whisper); local engines
 * (Vosk / whisper.cpp / Wyoming) plug in behind the same `SttEngine` interface later.
 */
const openai_1 = __importStar(require("openai"));
/**
 * Join vocabulary hints into a Whisper `prompt` string (a soft bias toward these terms), de-duplicated and
 * length-bounded to stay within the model's ~224-token prompt budget. Returns '' when there are no hints.
 */
function hintsToPrompt(hints, maxChars = 800) {
    if (!hints?.length) {
        return '';
    }
    const seen = new Set();
    const parts = [];
    let len = 0;
    for (const h of hints) {
        const term = (h || '').trim();
        const key = term.toLowerCase();
        if (!term || seen.has(key)) {
            continue;
        }
        if (len + term.length + 2 > maxChars) {
            break;
        }
        seen.add(key);
        parts.push(term);
        len += term.length + 2;
    }
    return parts.join(', ');
}
/** Languages written in Latin letters (ISO-639-1), as far as the voice language offers them. */
const LATIN_LANGUAGES = new Set(['de', 'en', 'fr', 'it', 'es', 'nl', 'pl', 'pt']);
/**
 * The hints fit for speech in `lang`. Whisper takes its prompt as text that came before the speech, so Russian
 * device names in the prompt pull German speech towards Cyrillic letters, even with `language: de` (field report
 * 2026-11-17: "Wie viel urысker ada?"). A language written in Latin letters gets only the hints in Latin letters;
 * every other language keeps them all, as names like "Starlink" are spoken there too.
 *
 * @param hints - Device and room names
 * @param lang - Language of the speech ('' = unknown: all hints)
 */
function hintsForLanguage(hints, lang) {
    const base = (lang || '').split('-')[0].toLowerCase();
    if (!hints?.length || !LATIN_LANGUAGES.has(base)) {
        return hints;
    }
    // a letter that is not a Latin one (umlauts and accents are Latin)
    return hints.filter(h => !/[^\p{Script=Latin}\P{L}]/u.test(h || ''));
}
/** Wrap raw 16-bit-signed-LE PCM (mono, or interleaved stereo) into a minimal 44-byte WAV container. */
function pcmToWav(pcm, sampleRate, numChannels = 1) {
    const bitsPerSample = 16;
    const blockAlign = (numChannels * bitsPerSample) / 8;
    const byteRate = sampleRate * blockAlign;
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + pcm.length, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16); // PCM fmt chunk size
    header.writeUInt16LE(1, 20); // audio format = PCM
    header.writeUInt16LE(numChannels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);
    header.write('data', 36);
    header.writeUInt32LE(pcm.length, 40);
    return Buffer.concat([header, pcm]);
}
/**
 * Base URL of an OpenAI-compatible transcription server as the SDK wants it. Practically every such server
 * (speaches/faster-whisper-server, LocalAI, vLLM, Groq) serves `/v1/audio/transcriptions`, so an address typed
 * without a path gets `/v1`; one with a path is taken as it is.
 */
function normalizeSttBaseUrl(raw) {
    const url = raw.trim().replace(/\/+$/, '');
    if (!url) {
        return '';
    }
    try {
        const parsed = new URL(url);
        return parsed.pathname === '/' || parsed.pathname === '' ? `${url}/v1` : url;
    }
    catch {
        throw new Error(`speech recognition base URL "${raw}" is not a URL (e.g. http://192.168.1.10:8000/v1)`);
    }
}
/**
 * STT via the OpenAI transcription API (Whisper) — or any server that speaks it, e.g. a local
 * whisper-large-v3-turbo next to ioBroker (`baseUrl`).
 */
class OpenAiStt {
    client;
    model;
    /**
     * @param apiKey OpenAI key, or the key of the server at `baseUrl` ('' for a server without one)
     * @param model model id; on an own server as that server names it
     * @param baseUrl OpenAI-compatible server instead of api.openai.com ('' = OpenAI)
     */
    constructor(apiKey, model = 'whisper-1', baseUrl = '') {
        const baseURL = normalizeSttBaseUrl(baseUrl);
        this.client = baseURL
            ? // The SDK refuses an empty key; a local server ignores it. A server that hangs must not hold the
                // satellite for the SDK's default ten minutes.
                new openai_1.default({ apiKey: apiKey || 'none', baseURL, timeout: 60_000, maxRetries: 1 })
            : new openai_1.default({ apiKey });
        this.model = model;
    }
    async transcribe(pcm, sampleRate, lang, hints) {
        const file = await (0, openai_1.toFile)(pcmToWav(pcm, sampleRate), 'audio.wav', { type: 'audio/wav' });
        // A prompt biases Whisper toward the given domain vocabulary (device/room names) without excluding
        // other words — improves recognition of proper nouns the NLU then needs to match.
        const prompt = hintsToPrompt(hintsForLanguage(hints, lang));
        const res = await this.client.audio.transcriptions.create({
            file,
            model: this.model,
            // Whisper wants the bare ISO-639-1 code; strip any region (de-DE → de). '' → auto-detect.
            language: (lang || '').split('-')[0] || undefined,
            ...(prompt ? { prompt } : {}),
        });
        return (res.text || '').trim();
    }
}
exports.OpenAiStt = OpenAiStt;
//# sourceMappingURL=stt.js.map