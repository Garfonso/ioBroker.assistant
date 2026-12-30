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
exports.OpenRouterTts = exports.OpenRouterStt = exports.TTS_STALL_ALONE_MS = exports.TTS_STALL_MS = exports.DEFAULT_OPENROUTER_TTS_MODEL = exports.DEFAULT_OPENROUTER_STT_MODEL = void 0;
exports.listOpenRouterSpeechModels = listOpenRouterSpeechModels;
exports.voicesForLanguage = voicesForLanguage;
exports.pcmFromResponse = pcmFromResponse;
/**
 * Speech over OpenRouter: one key for the speech-to-text and text-to-speech models of many vendors (OpenAI,
 * ElevenLabs, Google, Deepgram, Mistral …) behind the OpenAI audio API at https://openrouter.ai/api/v1.
 * Model ids carry the vendor (`openai/whisper-large-v3-turbo`), and the voices depend on the model — the public
 * model list names them (`supported_voices`), so the settings offer exactly the voices of the chosen model.
 *
 * Differences to OpenAI itself: transcription ignores `prompt` (no vocabulary hints), and speech comes back as
 * `pcm` (most models, the default) or `mp3` (MiniMax only). The PCM rate is not part of the API — OpenRouter
 * documents 24 kHz, the rate of OpenAI, Gemini and Azure — so a rate in the content type wins over that default.
 */
const openai_1 = __importStar(require("openai"));
const llm_1 = require("../llm");
const stt_1 = require("./stt");
const speechLanguage_1 = require("./speechLanguage");
const voiceGender_1 = require("./voiceGender");
/** Speech-to-text model when none is configured: Whisper large v3 turbo, multilingual and the cheapest Whisper */
exports.DEFAULT_OPENROUTER_STT_MODEL = 'openai/whisper-large-v3-turbo';
/**
 * Text-to-speech model when none is configured: multilingual, PCM (no decoder needed) and fast — in a test about
 * 0.8 s for a sentence where Gemini TTS took 2.5 s, which a spoken answer waits for.
 */
exports.DEFAULT_OPENROUTER_TTS_MODEL = 'elevenlabs/eleven-flash-v2.5';
/** Rate of the PCM OpenRouter returns when the content type does not say otherwise */
const PCM_RATE = 24000;
/**
 * Text-to-speech without any new data for this long is given up, so that the fallback speaks: the OpenAI client itself
 * waits 10 minutes, and a line that is down often hangs instead of failing. Without a fallback the other choice is
 * silence, so a slow answer gets more time.
 */
exports.TTS_STALL_MS = 10_000;
exports.TTS_STALL_ALONE_MS = 60_000;
/** Some models send nothing until all is computed: more time for each character above this length */
const TTS_LONG_TEXT = 200;
const TTS_STALL_PER_CHAR_MS = 15;
/** Vendors whose speech models only return mp3 (they answer `pcm` with a 400) */
const MP3_ONLY = ['minimax/'];
/** How long the public model list is kept */
const MODEL_LIST_TTL_MS = 60 * 60 * 1000;
/**
 * Run a request that is given up when nothing arrives for `ms`.
 *
 * @param ms the limit; each call of `alive` starts it again
 * @param request the request, with the signal that ends it
 */
async function withStallLimit(ms, request) {
    const controller = new AbortController();
    let timer;
    try {
        return await new Promise((resolve, reject) => {
            const alive = () => {
                clearTimeout(timer);
                timer = setTimeout(() => {
                    reject(new Error(`OpenRouter sent no audio for ${Math.round(ms / 1000)} s`));
                    controller.abort();
                }, ms);
            };
            alive();
            request(controller.signal, alive).then(resolve, reject);
        });
    }
    finally {
        clearTimeout(timer);
    }
}
function client(apiKey) {
    return new openai_1.default({ apiKey, baseURL: llm_1.PROVIDER_PRESETS.openrouter.baseUrl, defaultHeaders: llm_1.OPENROUTER_HEADERS });
}
const modelLists = new Map();
/**
 * The speech models of OpenRouter. The list is public (no key), cached for an hour; a failed request is not kept.
 *
 * @param kind `speech` = text-to-speech, `transcription` = speech-to-text
 * @param fetchImpl fetch (tests)
 */
function listOpenRouterSpeechModels(kind, fetchImpl = fetch) {
    const cached = modelLists.get(kind);
    if (cached && Date.now() - cached.at < MODEL_LIST_TTL_MS) {
        return cached.models;
    }
    const models = (async () => {
        const res = await fetchImpl(`${llm_1.PROVIDER_PRESETS.openrouter.baseUrl}/models?output_modalities=${kind}`, {
            headers: llm_1.OPENROUTER_HEADERS,
            signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) {
            throw new Error(`OpenRouter model list: HTTP ${res.status}`);
        }
        const body = (await res.json());
        return (body.data || [])
            .filter(m => typeof m.id === 'string' && m.id)
            .map(m => ({
            id: m.id,
            name: typeof m.name === 'string' ? m.name : m.id,
            voices: Array.isArray(m.supported_voices)
                ? m.supported_voices.filter((v) => typeof v === 'string')
                : [],
        }));
    })();
    modelLists.set(kind, { at: Date.now(), models });
    models.catch(() => modelLists.delete(kind));
    return models;
}
/**
 * The voices of a text-to-speech model. Voices named after a locale (`de-DE-Klaus:MAI-Voice-2`) are narrowed to
 * the language, if that leaves any; other names (`Kore`, `george`) say nothing about the language.
 *
 * @param voices the voices of the model
 * @param language ISO-639-1 language ('' = all)
 */
function voicesForLanguage(voices, language) {
    const lang = (language || '').split('-')[0].toLowerCase();
    if (!lang) {
        return voices;
    }
    const matching = voices.filter(v => new RegExp(`^${lang}[-_][A-Z]{2}\\b`).test(v));
    return matching.length ? matching : voices;
}
/**
 * Raw PCM out of a speech response: WAV is unwrapped, the rate comes from the content type (`audio/pcm;rate=…`)
 * or is the documented 24 kHz.
 *
 * @param audio the response body
 * @param contentType the content type of the response
 */
function pcmFromResponse(audio, contentType) {
    if (audio.length > 44 && audio.toString('latin1', 0, 4) === 'RIFF' && audio.toString('latin1', 8, 12) === 'WAVE') {
        const sampleRate = audio.readUInt32LE(24);
        // the data chunk is not always right after the 16-byte fmt chunk
        let offset = 12;
        while (offset + 8 <= audio.length) {
            const id = audio.toString('latin1', offset, offset + 4);
            const size = audio.readUInt32LE(offset + 4);
            if (id === 'data') {
                return { pcm: audio.subarray(offset + 8, Math.min(audio.length, offset + 8 + size)), sampleRate };
            }
            offset += 8 + size + (size % 2);
        }
        return { pcm: audio.subarray(44), sampleRate };
    }
    const rate = /(?:^|[;\s])(?:rate|sample_?rate)=(\d+)/i.exec(contentType || '');
    return { pcm: audio, sampleRate: rate ? Number(rate[1]) : PCM_RATE };
}
/** Speech-to-text over OpenRouter (OpenAI-compatible multipart upload) */
class OpenRouterStt {
    client;
    model;
    constructor(apiKey, model = '') {
        this.client = client(apiKey);
        this.model = model || exports.DEFAULT_OPENROUTER_STT_MODEL;
    }
    async transcribe(pcm, sampleRate, lang) {
        const file = await (0, openai_1.toFile)((0, stt_1.pcmToWav)(pcm, sampleRate), 'audio.wav', { type: 'audio/wav' });
        // no vocabulary hints: OpenRouter accepts `prompt`, but ignores it
        const res = await this.client.audio.transcriptions.create({
            file,
            model: this.model,
            language: (lang || '').split('-')[0] || undefined,
        });
        return (res.text || '').trim();
    }
}
exports.OpenRouterStt = OpenRouterStt;
/** Text-to-speech over OpenRouter */
class OpenRouterTts {
    client;
    model;
    voice;
    decode;
    fetchImpl;
    stallMs;
    /**
     * @param apiKey OpenRouter key
     * @param model model id ('' = {@link DEFAULT_OPENROUTER_TTS_MODEL})
     * @param voice voice of the model ('' = the first voice of the model for the language)
     * @param decode decoder for the models that only return mp3
     * @param fetchImpl fetch for the model list (tests)
     * @param stallMs give up after this time without data (for a short text)
     */
    constructor(apiKey, model = '', voice = '', decode, fetchImpl, stallMs = exports.TTS_STALL_ALONE_MS) {
        this.client = client(apiKey);
        this.model = model || exports.DEFAULT_OPENROUTER_TTS_MODEL;
        this.voice = voice;
        this.decode = decode;
        this.fetchImpl = fetchImpl;
        this.stallMs = stallMs;
    }
    /** The configured voice, or the first one the model offers for the language — most models need a voice */
    async voiceFor(lang) {
        // a locale voice (de-DE-Klaus:MAI-Voice-2) only for its language; Kore, george … speak every language
        if (this.voice && (0, speechLanguage_1.voiceFitsLanguage)(this.voice, lang)) {
            return this.voice;
        }
        try {
            const models = await listOpenRouterSpeechModels('speech', this.fetchImpl);
            const voices = models.find(m => m.id === this.model)?.voices || [];
            return voicesForLanguage(voices, lang)[0] || this.voice;
        }
        catch {
            return this.voice;
        }
    }
    async voiceGender(lang) {
        return (0, voiceGender_1.knownVoiceGender)('openrouter', await this.voiceFor(lang), this.model);
    }
    async synthesize(text, lang) {
        const mp3 = MP3_ONLY.some(prefix => this.model.startsWith(prefix));
        if (mp3 && !this.decode) {
            throw new Error(`${this.model} only returns mp3, which needs ffmpeg`);
        }
        const limit = this.stallMs + Math.max(0, text.length - TTS_LONG_TEXT) * TTS_STALL_PER_CHAR_MS;
        const { audio, contentType, voice } = await withStallLimit(limit, async (signal, alive) => {
            const voice = await this.voiceFor(lang);
            const res = await this.client.audio.speech.create({
                model: this.model,
                input: text,
                // `voice` is required by the OpenAI types; an empty one is left out (a model with a default voice)
                ...(voice ? { voice } : {}),
                response_format: mp3 ? 'mp3' : 'pcm',
            }, { signal });
            const chunks = [];
            const reader = res.body?.getReader();
            for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
                alive();
                chunks.push(part.value);
            }
            return { audio: Buffer.concat(chunks), contentType: res.headers.get('content-type') || '', voice };
        });
        const result = mp3 ? await this.decode(audio) : pcmFromResponse(audio, contentType);
        // the voice really asked for: without one set, the first of the model for the language
        return { ...result, spokenBy: { provider: 'openrouter', model: this.model, voice, language: lang } };
    }
}
exports.OpenRouterTts = OpenRouterTts;
//# sourceMappingURL=openrouter.js.map