"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.VoiceAdapterTts = exports.DEFAULT_VOICE_ADAPTER_VOICE = void 0;
exports.splitSpeech = splitSpeech;
exports.listVoiceAdapterVoices = listVoiceAdapterVoices;
const voiceGender_1 = require("./voiceGender");
/**
 * Used when no voice is chosen. A fixed one, not the default of ioBroker.voice: the cache and the gender of the
 * assistant depend on the voice, and this one speaks every language.
 */
exports.DEFAULT_VOICE_ADAPTER_VOICE = 'supertonic:F1';
/** ioBroker.voice takes up to 1000 characters; shorter parts are answered in time also on a slow host. */
const MAX_PART = 500;
/** Split a long text at the ends of its sentences, a sentence that is too long at a space. */
function splitSpeech(text, max = MAX_PART) {
    const parts = [];
    let rest = text.trim();
    while (rest.length > max) {
        const head = rest.slice(0, max + 1);
        const sentence = Math.max(...['. ', '! ', '? ', '… '].map(end => head.lastIndexOf(end))) + 1;
        const space = head.lastIndexOf(' ');
        const at = sentence > max / 4 ? sentence : space > 0 ? space : max;
        parts.push(rest.slice(0, at).trim());
        rest = rest.slice(at).trim();
    }
    if (rest) {
        parts.push(rest);
    }
    return parts;
}
/** The samples of a 16-bit mono WAV file. */
function pcmOf(wav) {
    if (wav.length < 44 ||
        wav.toString('latin1', 0, 4) !== 'RIFF' ||
        wav.readUInt16LE(22) !== 1 ||
        wav.readUInt16LE(34) !== 16 ||
        wav.toString('latin1', 36, 40) !== 'data') {
        throw new Error('no 16-bit mono WAV audio');
    }
    return { pcm: wav.subarray(44, 44 + wav.readUInt32LE(40)), sampleRate: wav.readUInt32LE(24) };
}
/** One message to ioBroker.voice; an `{error}` in the answer rejects. */
async function ask(send, instance, command, message) {
    const answer = (await send(instance, command, message));
    if (!answer || typeof answer !== 'object') {
        throw new Error(`${instance} gave no answer`);
    }
    if (answer.error) {
        const error = typeof answer.error === 'string' ? answer.error : JSON.stringify(answer.error);
        const old = error.startsWith('Unknown Piper voice') && String(message.voice).startsWith('supertonic:');
        throw new Error(`${instance}: ${old ? 'this version has no Supertonic 3, update ioBroker.voice' : error}`);
    }
    return answer;
}
/** The voices of an instance of ioBroker.voice, for the settings. */
async function listVoiceAdapterVoices(instance, send) {
    const answer = await ask(send, instance, 'piperVoices', {});
    return Array.isArray(answer)
        ? answer.map(v => (typeof v?.value === 'string' ? v.value : '')).filter(v => v)
        : [];
}
class VoiceAdapterTts {
    instance;
    send;
    voice;
    constructor(instance, voice, send) {
        this.instance = instance;
        this.send = send;
        if (!instance) {
            throw new Error('This speech output needs an instance of ioBroker.voice');
        }
        this.voice = voice || exports.DEFAULT_VOICE_ADAPTER_VOICE;
    }
    voiceGender() {
        return Promise.resolve((0, voiceGender_1.knownVoiceGender)('voice', this.voice));
    }
    /** Let ioBroker.voice download the voice, if it does not have it yet; an uploaded one is always there. */
    async prepare() {
        if (!this.voice.startsWith('custom:')) {
            await ask(this.send, this.instance, 'downloadPiperVoice', { voice: this.voice });
        }
    }
    async synthesize(text, lang) {
        const language = (lang || '').split('-')[0].toLowerCase();
        const pcm = [];
        let sampleRate = 0;
        for (const part of splitSpeech(text)) {
            const answer = await ask(this.send, this.instance, 'synthesize', {
                text: part,
                voice: this.voice,
                ...(language ? { language } : {}),
            });
            let result;
            try {
                result = pcmOf(Buffer.from(typeof answer.audio === 'string' ? answer.audio : '', 'base64'));
            }
            catch (e) {
                throw new Error(`${this.instance}: ${e.message}`);
            }
            pcm.push(result.pcm);
            sampleRate = result.sampleRate;
        }
        return { pcm: Buffer.concat(pcm), sampleRate: sampleRate || 44100 };
    }
}
exports.VoiceAdapterTts = VoiceAdapterTts;
//# sourceMappingURL=voiceAdapter.js.map