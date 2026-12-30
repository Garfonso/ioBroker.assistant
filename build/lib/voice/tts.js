"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.OpenAiTts = void 0;
/**
 * Text-to-speech engines. V1 ships the cloud engine (OpenAI TTS); local engines
 * (Piper / Wyoming) plug in behind the same `TtsEngine` interface later.
 */
const openai_1 = __importDefault(require("openai"));
const voiceGender_1 = require("./voiceGender");
/**
 * Cloud TTS via the OpenAI speech API. Requests `pcm` output — 24 kHz mono 16-bit signed LE —
 * so no client-side decoding is needed; the satellite resamples to its speaker rate.
 */
class OpenAiTts {
    client;
    voice;
    model;
    constructor(apiKey, voice = 'alloy', model = 'tts-1') {
        this.client = new openai_1.default({ apiKey });
        this.voice = voice;
        this.model = model;
    }
    voiceGender() {
        return Promise.resolve((0, voiceGender_1.knownVoiceGender)('openai', this.voice));
    }
    async synthesize(text, _lang) {
        const resp = await this.client.audio.speech.create({
            model: this.model,
            voice: this.voice,
            input: text,
            response_format: 'pcm',
        });
        return { pcm: Buffer.from(await resp.arrayBuffer()), sampleRate: 24000 };
    }
}
exports.OpenAiTts = OpenAiTts;
//# sourceMappingURL=tts.js.map