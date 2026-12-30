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
exports.AzureTts = exports.AzureStt = void 0;
exports.listAzureVoices = listAzureVoices;
/**
 * Azure Cognitive Services Speech engines (STT + TTS).
 * Credentials: a subscription key + region (e.g. 'westeurope').
 */
const sdk = __importStar(require("microsoft-cognitiveservices-speech-sdk"));
const lang_1 = require("./lang");
const speechLanguage_1 = require("./speechLanguage");
/** List available Azure voices (short names like 'de-DE-KatjaNeural'), optionally filtered by locale. */
async function listAzureVoices(key, region, locale) {
    const speechConfig = sdk.SpeechConfig.fromSubscription(key, region);
    const synth = new sdk.SpeechSynthesizer(speechConfig, null);
    try {
        const res = await synth.getVoicesAsync(locale || '');
        if (res.reason === sdk.ResultReason.VoicesListRetrieved) {
            return res.voices.map(v => v.shortName);
        }
        throw new Error(res.errorDetails || 'Azure voice list failed');
    }
    finally {
        synth.close();
    }
}
/** The gender of an Azure voice ('de-DE-KatjaNeural') from the voice list of its locale. */
async function azureVoiceGender(key, region, voice) {
    const speechConfig = sdk.SpeechConfig.fromSubscription(key, region);
    const synth = new sdk.SpeechSynthesizer(speechConfig, null);
    try {
        const locale = /^[a-z]{2,3}-[A-Z]{2}/.exec(voice)?.[0] || '';
        const res = await synth.getVoicesAsync(locale);
        if (res.reason !== sdk.ResultReason.VoicesListRetrieved) {
            throw new Error(res.errorDetails || 'Azure voice list failed');
        }
        const info = res.voices.find(v => v.shortName.toLowerCase() === voice.toLowerCase());
        return info?.gender === sdk.SynthesisVoiceGender.Female
            ? 'female'
            : info?.gender === sdk.SynthesisVoiceGender.Male
                ? 'male'
                : '';
    }
    finally {
        synth.close();
    }
}
/** Azure STT via `recognizeOnceAsync` fed from a PCM push stream (one short utterance). */
class AzureStt {
    key;
    region;
    constructor(key, region) {
        this.key = key;
        this.region = region;
    }
    async transcribe(pcm, sampleRate, lang, hints) {
        const speechConfig = sdk.SpeechConfig.fromSubscription(this.key, this.region);
        speechConfig.speechRecognitionLanguage = (0, lang_1.isoToLocale)(lang);
        const format = sdk.AudioStreamFormat.getWaveFormatPCM(sampleRate, 16, 1);
        const pushStream = sdk.AudioInputStream.createPushStream(format);
        // The push stream needs a standalone ArrayBuffer (not the pooled Node Buffer view).
        const chunk = new ArrayBuffer(pcm.byteLength);
        new Uint8Array(chunk).set(pcm);
        pushStream.write(chunk);
        pushStream.close();
        const recognizer = new sdk.SpeechRecognizer(speechConfig, sdk.AudioConfig.fromStreamInput(pushStream));
        // A phrase list softly boosts recognition of the given domain vocabulary (device/room names) without
        // restricting the recognizer to only those words.
        if (hints?.length) {
            const phraseList = sdk.PhraseListGrammar.fromRecognizer(recognizer);
            for (const h of hints) {
                const term = (h || '').trim();
                if (term) {
                    phraseList.addPhrase(term);
                }
            }
        }
        try {
            const result = await new Promise((resolve, reject) => {
                recognizer.recognizeOnceAsync(resolve, reject);
            });
            if (result.reason === sdk.ResultReason.RecognizedSpeech) {
                return result.text.trim();
            }
            if (result.reason === sdk.ResultReason.Canceled) {
                const details = sdk.CancellationDetails.fromResult(result);
                throw new Error(`Azure STT canceled: ${details.errorDetails || details.reason}`);
            }
            return '';
        }
        finally {
            recognizer.close();
        }
    }
}
exports.AzureStt = AzureStt;
/** Azure TTS to raw 24 kHz mono 16-bit PCM (no server-side playback). */
class AzureTts {
    key;
    region;
    voice;
    constructor(key, region, 
    /** Full Azure voice name (e.g. 'de-DE-KatjaNeural'); empty → pick by language. */
    voice) {
        this.key = key;
        this.region = region;
        this.voice = voice;
    }
    /** The gender of the set voice from Azure's voice list, once; '' for Azure's own voice of the language. */
    gender = null;
    voiceGender(lang) {
        // without a voice that speaks the language Azure picks its own — which one, its API does not tell
        if (!this.voice || !(0, speechLanguage_1.voiceFitsLanguage)(this.voice, lang)) {
            return Promise.resolve('');
        }
        this.gender ??= azureVoiceGender(this.key, this.region, this.voice).catch(() => {
            this.gender = null; // try again next time
            return '';
        });
        return this.gender;
    }
    synthesize(text, lang) {
        return this.speak(lang, (synth, resolve, reject) => synth.speakTextAsync(text, resolve, reject));
    }
    /** Azure speaks SSML natively, so pauses and emphasis survive. */
    synthesizeSsml(ssml, lang) {
        return this.speak(lang, (synth, resolve, reject) => synth.speakSsmlAsync(ssml, resolve, reject));
    }
    async speak(lang, run) {
        const speechConfig = sdk.SpeechConfig.fromSubscription(this.key, this.region);
        speechConfig.speechSynthesisOutputFormat = sdk.SpeechSynthesisOutputFormat.Raw24Khz16BitMonoPcm;
        // the set voice only for its language (de-DE-KatjaNeural reads no Russian); otherwise Azure's voice for it
        if (this.voice && (0, speechLanguage_1.voiceFitsLanguage)(this.voice, lang)) {
            speechConfig.speechSynthesisVoiceName = this.voice;
        }
        else {
            speechConfig.speechSynthesisLanguage = (0, lang_1.isoToLocale)(lang);
        }
        // audioConfig=null → synthesise to memory only, no default-speaker output.
        const synth = new sdk.SpeechSynthesizer(speechConfig, null);
        try {
            const result = await new Promise((resolve, reject) => {
                run(synth, resolve, reject);
            });
            if (result.reason === sdk.ResultReason.SynthesizingAudioCompleted) {
                return { pcm: Buffer.from(result.audioData), sampleRate: 24000 };
            }
            throw new Error(`Azure TTS failed: ${result.errorDetails || result.reason}`);
        }
        finally {
            synth.close();
        }
    }
}
exports.AzureTts = AzureTts;
//# sourceMappingURL=azure.js.map