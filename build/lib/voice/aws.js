"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AwsTts = exports.AwsStt = void 0;
exports.listPollyVoices = listPollyVoices;
/**
 * AWS speech engines: STT via Amazon Transcribe (streaming) and TTS via Amazon Polly.
 * Credentials: accessKeyId + secretAccessKey + region.
 */
const client_polly_1 = require("@aws-sdk/client-polly");
const client_transcribe_streaming_1 = require("@aws-sdk/client-transcribe-streaming");
const lang_1 = require("./lang");
/** Reasonable default Polly voice per language when none is configured. */
const DEFAULT_POLLY_VOICE = {
    de: 'Vicki',
    en: 'Joanna',
    ru: 'Tatyana',
    fr: 'Lea',
    it: 'Bianca',
    es: 'Lucia',
    nl: 'Laura',
    pl: 'Ewa',
    pt: 'Ines',
};
/** The default voices are all female (Polly's voice list); used when the list cannot be read. */
const DEFAULT_POLLY_GENDER = Object.fromEntries(Object.values(DEFAULT_POLLY_VOICE).map(voice => [voice, 'female']));
/** Voice id (lower case) → gender of every Polly voice, all pages of DescribeVoices. */
async function pollyGenders(client) {
    const genders = new Map();
    let token;
    do {
        const res = await client.send(new client_polly_1.DescribeVoicesCommand(token ? { NextToken: token } : {}));
        for (const v of res.Voices || []) {
            if (v.Id && (v.Gender === 'Female' || v.Gender === 'Male')) {
                genders.set(v.Id.toLowerCase(), v.Gender === 'Female' ? 'female' : 'male');
            }
        }
        token = res.NextToken;
    } while (token);
    return genders;
}
/** ~100 ms of 16 kHz mono 16-bit PCM per Transcribe audio chunk. */
const STT_CHUNK_BYTES = 3200;
/** List available Polly voice ids, optionally filtered by language (locale, e.g. 'de-DE'). */
async function listPollyVoices(creds, languageCode) {
    const client = new client_polly_1.PollyClient({
        region: creds.region,
        credentials: { accessKeyId: creds.accessKeyId, secretAccessKey: creds.secretAccessKey },
    });
    const res = await client.send(new client_polly_1.DescribeVoicesCommand(languageCode ? { LanguageCode: languageCode } : {}));
    return (res.Voices || []).map(v => v.Id).filter((id) => !!id);
}
class AwsStt {
    client;
    constructor(creds) {
        this.client = new client_transcribe_streaming_1.TranscribeStreamingClient({
            region: creds.region,
            credentials: { accessKeyId: creds.accessKeyId, secretAccessKey: creds.secretAccessKey },
        });
    }
    // Note: the SttEngine `hints` vocabulary is intentionally not applied here. Amazon Transcribe biases
    // only via a *custom vocabulary* that must be created/registered ahead of time (CreateVocabulary) and
    // referenced by name — there is no inline per-request word list for streaming. So we skip biasing for AWS.
    async transcribe(pcm, sampleRate, lang) {
        // Must be an async generator: Transcribe's AudioStream is an AsyncIterable.
        // eslint-disable-next-line @typescript-eslint/require-await
        async function* audio() {
            for (let off = 0; off < pcm.length; off += STT_CHUNK_BYTES) {
                yield { AudioEvent: { AudioChunk: pcm.subarray(off, off + STT_CHUNK_BYTES) } };
            }
        }
        const resp = await this.client.send(new client_transcribe_streaming_1.StartStreamTranscriptionCommand({
            LanguageCode: (0, lang_1.isoToLocale)(lang),
            MediaSampleRateHertz: sampleRate,
            MediaEncoding: 'pcm',
            AudioStream: audio(),
        }));
        let text = '';
        for await (const event of resp.TranscriptResultStream || []) {
            for (const result of event.TranscriptEvent?.Transcript?.Results || []) {
                const transcript = result.Alternatives?.[0]?.Transcript;
                if (!result.IsPartial && transcript) {
                    text += (text ? ' ' : '') + transcript;
                }
            }
        }
        return text.trim();
    }
}
exports.AwsStt = AwsStt;
class AwsTts {
    voice;
    language;
    client;
    constructor(creds, 
    /** Polly VoiceId (e.g. 'Vicki', 'Tatyana'); empty → default per language. */
    voice, 
    /** Language the voice is set for ('' = every language); Polly voice ids do not tell it. */
    language = '') {
        this.voice = voice;
        this.language = language;
        this.client = new client_polly_1.PollyClient({
            region: creds.region,
            credentials: { accessKeyId: creds.accessKeyId, secretAccessKey: creds.secretAccessKey },
        });
    }
    synthesize(text, lang) {
        return this.speak(text, lang, 'text');
    }
    /** Polly speaks SSML natively (`TextType: 'ssml'`), so pauses and emphasis survive. */
    synthesizeSsml(ssml, lang) {
        return this.speak(ssml, lang, 'ssml');
    }
    /** The voice that speaks `lang`: the set voice only for its language — Vicki reads no Russian, Tatyana does. */
    voiceFor(lang) {
        const iso = (lang || 'en').split('-')[0].toLowerCase();
        const home = (this.language || '').split('-')[0].toLowerCase();
        const own = this.voice && (!home || iso === home || !DEFAULT_POLLY_VOICE[iso]) ? this.voice : '';
        return own || DEFAULT_POLLY_VOICE[iso] || this.voice || 'Joanna';
    }
    /** Gender of every Polly voice (one DescribeVoices), once. */
    genders = null;
    async voiceGender(lang) {
        const voice = this.voiceFor(lang);
        this.genders ??= pollyGenders(this.client).catch(() => {
            this.genders = null; // try again next time
            return new Map();
        });
        return (await this.genders).get(voice.toLowerCase()) || DEFAULT_POLLY_GENDER[voice] || '';
    }
    async speak(text, lang, textType) {
        const voice = this.voiceFor(lang);
        const resp = await this.client.send(new client_polly_1.SynthesizeSpeechCommand({
            Text: text,
            TextType: textType,
            OutputFormat: 'pcm', // 16-bit signed 1-channel little-endian
            SampleRate: '16000',
            VoiceId: voice,
        }));
        if (!resp.AudioStream) {
            throw new Error('Polly returned no audio stream');
        }
        const bytes = await resp.AudioStream.transformToByteArray();
        return { pcm: Buffer.from(bytes), sampleRate: 16000 };
    }
}
exports.AwsTts = AwsTts;
//# sourceMappingURL=aws.js.map