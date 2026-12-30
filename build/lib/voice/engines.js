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
exports.createSttEngine = createSttEngine;
exports.createTtsEngine = createTtsEngine;
exports.listVoices = listVoices;
exports.listSttModels = listSttModels;
exports.listTtsModels = listTtsModels;
/**
 * Factory that builds the configured STT/TTS engine. Cloud engines (OpenAI/Azure/AWS) use resolved
 * credentials; local engines (Vosk/Piper) download their models on demand into the data dir.
 * Adding a provider = one new engine class + one `case` here.
 */
const stt_1 = require("./stt");
const tts_1 = require("./tts");
const azure_1 = require("./azure");
const aws_1 = require("./aws");
const vosk_1 = require("./vosk");
const parakeet_1 = require("./parakeet");
const piper_1 = require("./piper");
const voiceAdapter_1 = require("./voiceAdapter");
const openrouter_1 = require("./openrouter");
const path = __importStar(require("node:path"));
const ttsCache_1 = require("./ttsCache");
const fallback_1 = require("./fallback");
const lang_1 = require("./lang");
const speechLanguage_1 = require("./speechLanguage");
function requireAzure(creds) {
    if (!creds.azureKey || !creds.azureRegion) {
        throw new Error('Azure speech needs a subscription key and region');
    }
}
function requireAws(creds) {
    if (!creds.aws.accessKeyId || !creds.aws.secretAccessKey || !creds.aws.region) {
        throw new Error('AWS speech needs an access key id, secret access key and region');
    }
}
function requireOpenAi(creds) {
    if (!creds.openaiKey) {
        throw new Error('OpenAI speech needs an API key');
    }
}
function requireOpenRouter(creds) {
    if (!creds.openrouterKey) {
        throw new Error('OpenRouter speech needs an API key');
    }
}
function createSttEngine(provider, ctx) {
    const main = sttWithFallback(provider, ctx);
    const rows = Object.entries(ctx.sttByLanguage || {}).filter(([, choice]) => choice !== provider);
    if (!rows.length) {
        return main;
    }
    // one engine per provider, shared by its languages
    const built = new Map();
    const byLanguage = {};
    for (const [lang, choice] of rows) {
        let engine = built.get(choice);
        if (!engine) {
            try {
                engine = sttWithFallback(choice, ctx);
                built.set(choice, engine);
            }
            catch (e) {
                ctx.log.warn(`Speech-to-text '${choice}' for '${lang}' unavailable (${e.message}) — using '${provider}'`);
                continue;
            }
        }
        byLanguage[lang] = { name: choice, engine };
    }
    return Object.keys(byLanguage).length ? new speechLanguage_1.SttPerLanguage(main, byLanguage, ctx.log) : main;
}
/** One speech recognition with the fallback of the settings (none when it is the same provider). */
function sttWithFallback(provider, ctx) {
    const primary = { name: provider, engine: buildSttEngine(provider, ctx) };
    const fallback = ctx.sttFallback && ctx.sttFallback !== provider ? ctx.sttFallback : '';
    if (!fallback) {
        return primary.engine;
    }
    try {
        return new fallback_1.FallbackStt([primary, { name: fallback, engine: buildSttEngine(fallback, ctx) }], ctx.log);
    }
    catch (e) {
        ctx.log.warn(`Speech-to-text fallback '${fallback}' unavailable: ${e.message}`);
        return primary.engine;
    }
}
function buildSttEngine(provider, ctx) {
    switch (provider) {
        case 'azure':
            requireAzure(ctx.creds);
            return new azure_1.AzureStt(ctx.creds.azureKey, ctx.creds.azureRegion);
        case 'aws':
            requireAws(ctx.creds);
            return new aws_1.AwsStt(ctx.creds.aws);
        case 'vosk':
            return new vosk_1.VoskStt(ctx.dataDir, ctx.voskModel, ctx.log);
        case 'parakeet':
            if (!ctx.sendMessage) {
                throw new Error('Parakeet speech recognition is not available here');
            }
            return new parakeet_1.ParakeetStt((ctx.parakeetInstance || '').trim(), ctx.sendMessage);
        case 'openrouter':
            requireOpenRouter(ctx.creds);
            return new openrouter_1.OpenRouterStt(ctx.creds.openrouterKey, ctx.openrouterSttModel);
        case 'piper':
            throw new Error('Piper is a text-to-speech engine, not speech-to-text');
        case 'voice':
            throw new Error("The speech recognition of ioBroker.voice is the provider 'parakeet'");
        default:
            if (ctx.sttBaseUrl?.trim()) {
                return new stt_1.OpenAiStt(ctx.sttServerKey || '', ctx.sttModel || undefined, ctx.sttBaseUrl);
            }
            requireOpenAi(ctx.creds);
            return new stt_1.OpenAiStt(ctx.creds.openaiKey, ctx.sttModel || undefined);
    }
}
function createTtsEngine(provider, ctx) {
    // Outermost: every text is spoken in its own language — a German voice spells a Russian answer letter by letter
    return new speechLanguage_1.LanguageTts(fallbackTts(provider, ctx), ctx.reportedLanguage, ctx.log);
}
function fallbackTts(provider, ctx) {
    // Each engine gets the shared behaviour (disk cache, length limit, SSML) and its own cache directory,
    // so a fallback engine's voice can never be served later while the primary one is healthy again.
    const primary = { name: provider, engine: withLanguageVoices(provider, ctx) };
    const fallback = ctx.ttsFallback && ctx.ttsFallback !== provider ? ctx.ttsFallback : '';
    if (!fallback) {
        return primary.engine;
    }
    try {
        return new fallback_1.FallbackTts([primary, { name: fallback, engine: cachedTts(fallback, ctx) }], ctx.log);
    }
    catch (e) {
        // A fallback that cannot even be built (missing key, wrong provider) must not take the main one down.
        ctx.log.warn(`Text-to-speech fallback '${fallback}' unavailable: ${e.message}`);
        return primary.engine;
    }
}
/** Key of a provider in {@link VoiceNames}; the speech-to-text-only providers have no voice. */
function voiceKey(provider) {
    return provider === 'vosk' || provider === 'parakeet' ? '' : provider;
}
/** Providers whose TTS model can be chosen. */
function hasTtsModel(provider) {
    return provider === 'openai' || provider === 'openrouter';
}
/**
 * The engine context of one row of the table "voice per language": its voice and model instead of the ones set above.
 * Another OpenRouter model without a voice of its own gets none — the voices belong to the model, the engine then
 * takes the first one of the model for the language.
 */
function rowContext(provider, key, lang, row, ctx) {
    const model = hasTtsModel(provider) ? row.model : '';
    const otherModel = provider === 'openrouter' && !!model && model !== (ctx.openrouterTtsModel || openrouter_1.DEFAULT_OPENROUTER_TTS_MODEL);
    const voice = row.voice || (otherModel ? '' : ctx.voices[key]);
    return {
        ...ctx,
        // the voice of a row is for its language (Polly names say nothing about it)
        language: lang,
        voices: { ...ctx.voices, [key]: voice },
        ttsModel: provider === 'openai' && model ? model : ctx.ttsModel,
        openrouterTtsModel: provider === 'openrouter' && model ? model : ctx.openrouterTtsModel,
    };
}
/**
 * The main provider with the table "voice per language": one engine per row with that voice and model. The table
 * names voices and models of the main provider, so the fallback provider does not get it.
 */
function withLanguageVoices(provider, ctx) {
    const main = cachedTts(provider, ctx);
    const key = voiceKey(provider);
    const rows = Object.entries(ctx.voicesByLanguage || {});
    if (!key || !rows.length) {
        return main;
    }
    const byLanguage = {};
    for (const [lang, row] of rows) {
        if (row.model && !hasTtsModel(provider)) {
            ctx.log.warn(`TTS model '${row.model}' for '${lang}' ignored: ${provider} has no model choice`);
            if (!row.voice) {
                continue;
            }
        }
        try {
            byLanguage[lang] = cachedTts(provider, rowContext(provider, key, lang, row, ctx));
        }
        catch (e) {
            ctx.log.warn(`Voice '${row.voice || row.model}' for '${lang}' unavailable: ${e.message}`);
        }
    }
    return new speechLanguage_1.VoicePerLanguage(main, byLanguage);
}
/**
 * One provider binding plus the shared cache/length/SSML layer. One cache directory per provider+voice —
 * a voice change must not serve audio in the old voice.
 */
function cachedTts(provider, ctx) {
    const voice = provider === 'azure'
        ? ctx.voices.azure
        : provider === 'aws'
            ? ctx.voices.aws
            : provider === 'piper'
                ? ctx.voices.piper
                : provider === 'voice'
                    ? ctx.voices.voice || voiceAdapter_1.DEFAULT_VOICE_ADAPTER_VOICE
                    : provider === 'openrouter'
                        ? `${ctx.openrouterTtsModel || openrouter_1.DEFAULT_OPENROUTER_TTS_MODEL}-${ctx.voices.openrouter}`
                        : // the model too: another model must not serve the audio of the old one
                            `${ctx.ttsModel ? `${ctx.ttsModel}-` : ''}${ctx.voices.openai}`;
    const dir = path.join(ctx.dataDir, 'ttscache', `${provider}-${(voice || 'default').replace(/[^\w.-]/g, '_')}`);
    const model = provider === 'openrouter'
        ? ctx.openrouterTtsModel || openrouter_1.DEFAULT_OPENROUTER_TTS_MODEL
        : provider === 'openai'
            ? ctx.ttsModel
            : '';
    const key = voiceKey(provider);
    return new ttsCache_1.CachedTts(buildTtsEngine(provider, ctx), {
        dir,
        log: ctx.log,
        maxChars: ctx.ttsMaxChars,
        by: { provider, voice: provider === 'voice' ? voice : key ? ctx.voices[key] : '', model },
    });
}
function buildTtsEngine(provider, ctx) {
    switch (provider) {
        case 'azure':
            requireAzure(ctx.creds);
            return new azure_1.AzureTts(ctx.creds.azureKey, ctx.creds.azureRegion, ctx.voices.azure);
        case 'aws':
            requireAws(ctx.creds);
            return new aws_1.AwsTts(ctx.creds.aws, ctx.voices.aws, ctx.language);
        case 'piper':
            return new piper_1.PiperTts(ctx.dataDir, ctx.voices.piper, ctx.log);
        case 'voice':
            if (!ctx.sendMessage) {
                throw new Error('The speech output of ioBroker.voice is not available here');
            }
            return new voiceAdapter_1.VoiceAdapterTts((ctx.parakeetInstance || '').trim(), ctx.voices.voice || '', ctx.sendMessage);
        case 'vosk':
            throw new Error('Vosk is a speech-to-text engine, not text-to-speech');
        case 'parakeet':
            throw new Error("Parakeet is a speech-to-text engine, not text-to-speech (that is 'voice')");
        case 'openrouter':
            requireOpenRouter(ctx.creds);
            return new openrouter_1.OpenRouterTts(ctx.creds.openrouterKey, ctx.openrouterTtsModel, ctx.voices.openrouter, ctx.decodeAudio, undefined, 
            // quickly on to the fallback, if there is one behind it
            ctx.ttsFallback && ctx.ttsFallback !== 'openrouter' ? openrouter_1.TTS_STALL_MS : openrouter_1.TTS_STALL_ALONE_MS);
        default:
            requireOpenAi(ctx.creds);
            return new tts_1.OpenAiTts(ctx.creds.openaiKey, (ctx.voices.openai || 'alloy'), ctx.ttsModel || undefined);
    }
}
/** OpenAI TTS voices are a fixed set (no list API). */
const OPENAI_VOICES = ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'];
/** List the available TTS voices for a provider (for the settings voice dropdown). */
async function listVoices(provider, ctx, language) {
    switch (provider) {
        case 'azure':
            requireAzure(ctx.creds);
            return (0, azure_1.listAzureVoices)(ctx.creds.azureKey, ctx.creds.azureRegion, (0, lang_1.isoToLocale)(language));
        case 'aws':
            requireAws(ctx.creds);
            return (0, aws_1.listPollyVoices)(ctx.creds.aws, (0, lang_1.isoToLocale)(language));
        case 'piper':
            return (0, piper_1.listPiperVoices)();
        case 'voice':
            return ctx.parakeetInstance && ctx.sendMessage
                ? (0, voiceAdapter_1.listVoiceAdapterVoices)(ctx.parakeetInstance, ctx.sendMessage)
                : [];
        case 'openrouter': {
            // public list, no key needed: the voices of the chosen model
            const model = ctx.openrouterTtsModel || openrouter_1.DEFAULT_OPENROUTER_TTS_MODEL;
            const models = await (0, openrouter_1.listOpenRouterSpeechModels)('speech');
            return (0, openrouter_1.voicesForLanguage)(models.find(m => m.id === model)?.voices || [], language);
        }
        default:
            return OPENAI_VOICES;
    }
}
/** Suggested STT model names for the settings dropdown: the local Vosk catalogue, or the models of OpenRouter. */
async function listSttModels(provider, language) {
    if (provider === 'openrouter') {
        return (await (0, openrouter_1.listOpenRouterSpeechModels)('transcription')).map(m => m.id);
    }
    return provider === 'vosk' ? (0, vosk_1.listVoskModels)(language) : [];
}
/** OpenAI TTS models (no list API that tells speech models apart). */
const OPENAI_TTS_MODELS = ['tts-1', 'tts-1-hd', 'gpt-4o-mini-tts'];
/** TTS model names for the settings dropdown; the other providers have no model choice. */
async function listTtsModels(provider) {
    if (provider === 'openrouter') {
        return (await (0, openrouter_1.listOpenRouterSpeechModels)('speech')).map(m => m.id);
    }
    return provider === 'openai' ? OPENAI_TTS_MODELS : [];
}
//# sourceMappingURL=engines.js.map