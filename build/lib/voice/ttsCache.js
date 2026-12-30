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
exports.CachedTts = exports.DEFAULT_CACHE_BYTES = exports.MAX_CACHE_CHARS = exports.MAX_TTS_CHARS = void 0;
exports.parseTtsMaxChars = parseTtsMaxChars;
exports.spokenLengthHint = spokenLengthHint;
exports.isSsml = isSsml;
exports.stripSsml = stripSsml;
exports.truncateForTts = truncateForTts;
/**
 * The plumbing every TTS engine benefits from: a disk cache, a length limit, and SSML handling.
 *
 * Wrapped around any {@link TtsEngine}, so each engine stays a thin provider binding:
 *   - **cache** — the assistant says the same short things over and over ("Ok.", "Timer abgelaufen",
 *     a trigger's announcement). Synthesising those again on every repeat costs a cloud round-trip and
 *     a few hundred milliseconds of latency for audio that is byte-for-byte identical. Only short texts
 *     are cached: a long one-off answer will never be asked for twice, so it would only fill the disk.
 *   - **length limit** — an LLM can answer with three paragraphs. Spoken at a speaker that is a minute
 *     of monologue nobody can interrupt, so the text is cut at the last sentence end that fits.
 *   - **SSML** — Azure and Polly can speak `<speak>…</speak>` (pauses, emphasis); OpenAI and the local
 *     engines cannot, so there the tags are stripped rather than read out loud.
 *
 * All three come from the Python original (`C:\iot\Hannah`, `core/hannah/tts.py`: `_TTSCache`,
 * `_truncate_for_tts`, `_strip_ssml_tags`), including the detail that the sample rate belongs in the
 * cache entry — serving 24 kHz audio as 16 kHz plays it back at the wrong pitch.
 */
const crypto = __importStar(require("node:crypto"));
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
/** Hard limit for a spoken text. Hannah's 400 characters ≈ 25 seconds of speech. */
exports.MAX_TTS_CHARS = 400;
/**
 * The configured length limit for spoken text: a number ≥ 0 (0 = no limit), or undefined for the default
 * ({@link MAX_TTS_CHARS}) — also for installations from before the setting and for a field the user emptied.
 */
function parseTtsMaxChars(value) {
    if (value === '' || value === null || value === undefined) {
        return undefined;
    }
    const n = Math.round(Number(value));
    return Number.isFinite(n) && n >= 0 ? n : undefined;
}
/**
 * Instruction for a model whose answer will be spoken and cut at `limit` characters: answer within it instead
 * of being cut mid-thought. Models cannot count characters, so the limit also comes as a number of sentences.
 * Also asks not to read out state ids and serial numbers — over a speaker they are a minute of digits.
 * Empty when there is no limit.
 */
function spokenLengthHint(limit, lang) {
    if (!(limit > 0)) {
        return '';
    }
    const n = Math.max(1, Math.round(limit / 120));
    if (lang === 'ru') {
        const sentences = n === 1
            ? 'одно короткое предложение'
            : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14)
                ? `${n} коротких предложения`
                : `${n} коротких предложений`;
        return (`Твой ответ зачитывается вслух и обрезается после ${limit} символов. Поэтому отвечай не длиннее ${limit} ` +
            `символов (примерно ${sentences}), главное — в начале. Не зачитывай ID состояний, серийные номера и ` +
            'длинные числа, если пользователь сам об этом не просит. Если нужно сказать больше, кратко подведи итог ' +
            'и предложи рассказать подробнее.');
    }
    if (lang === 'de') {
        const sentences = n === 1 ? 'einen kurzen Satz' : `${n} kurze Sätze`;
        return (`Deine Antwort wird vorgelesen und nach ${limit} Zeichen abgeschnitten. Antworte deshalb in höchstens ` +
            `${limit} Zeichen (etwa ${sentences}), das Wichtigste zuerst. Lies keine State-IDs, Seriennummern oder ` +
            'langen Zahlen vor, außer der Nutzer fragt ausdrücklich danach. Ist mehr zu sagen, fasse zusammen und ' +
            'biete an, Details zu nennen.');
    }
    const sentences = n === 1 ? 'one short sentence' : `${n} short sentences`;
    return (`Your answer is read aloud and cut off after ${limit} characters. Keep it within ${limit} characters ` +
        `(about ${sentences}), most important point first. Do not read out state ids, serial numbers or long ` +
        'numbers unless the user asks for them. If there is more to say, summarise and offer the details.');
}
/** Texts up to this length are worth caching; a longer one is a one-off answer. */
exports.MAX_CACHE_CHARS = 200;
/** Default budget for the cache directory. ~1 MB per 20 s of 24 kHz 16-bit audio. */
exports.DEFAULT_CACHE_BYTES = 64 * 1024 * 1024;
/** Does this text ask for SSML? */
function isSsml(text) {
    return /^\s*<speak[\s>]/i.test(text || '');
}
/** Drop the XML tags, for an engine that cannot speak SSML (reading them aloud would be worse). */
function stripSsml(text) {
    return (text || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}
/**
 * Cut `text` to `maxChars`, preferring the last sentence end in the second half so the result does not
 * stop mid-thought; failing that, the last word boundary plus an ellipsis. SSML is left alone — cutting
 * it would break the markup, and it is written by us, not by a model.
 */
function truncateForTts(text, maxChars = exports.MAX_TTS_CHARS) {
    const t = (text || '').trim();
    if (t.length <= maxChars || isSsml(t)) {
        return t;
    }
    const chunk = t.slice(0, maxChars);
    for (const sep of ['.', '!', '?', '…']) {
        const idx = chunk.lastIndexOf(sep);
        if (idx > maxChars / 2) {
            return chunk.slice(0, idx + 1);
        }
    }
    const lastSpace = chunk.lastIndexOf(' ');
    return `${(lastSpace > 0 ? chunk.slice(0, lastSpace) : chunk).trim()} …`;
}
/** A cache entry on disk: the sample rate first, so an entry can never be replayed at the wrong pitch. */
function encodeEntry(result) {
    const head = Buffer.alloc(4);
    head.writeUInt32LE(result.sampleRate, 0);
    return Buffer.concat([head, result.pcm]);
}
function decodeEntry(data) {
    if (data.length < 8) {
        return null;
    }
    const sampleRate = data.readUInt32LE(0);
    // A plausible speech rate; anything else means the file is not one of ours (or is truncated).
    if (sampleRate < 8000 || sampleRate > 48000) {
        return null;
    }
    return { pcm: data.subarray(4), sampleRate };
}
/**
 * A {@link TtsEngine} wrapper that truncates, serves repeats from disk and resolves SSML against what the
 * wrapped engine actually supports. Every cache operation is best-effort: a broken or read-only cache
 * directory must never stop the assistant from speaking.
 */
class CachedTts {
    engine;
    opts;
    maxChars;
    maxCacheChars;
    maxBytes;
    ready = false;
    constructor(engine, opts) {
        this.engine = engine;
        this.opts = opts;
        this.maxChars = opts.maxChars ?? exports.MAX_TTS_CHARS;
        this.maxCacheChars = opts.maxCacheChars ?? exports.MAX_CACHE_CHARS;
        this.maxBytes = opts.maxBytes ?? exports.DEFAULT_CACHE_BYTES;
    }
    prepare(lang) {
        return this.engine.prepare ? this.engine.prepare(lang) : Promise.resolve();
    }
    voiceGender(lang) {
        return this.engine.voiceGender ? this.engine.voiceGender(lang) : Promise.resolve('');
    }
    async synthesize(text, lang) {
        const wanted = this.maxChars > 0 ? truncateForTts(text, this.maxChars) : (text || '').trim();
        if (wanted.length < (text || '').trim().length) {
            this.opts.log.warn(`TTS text shortened from ${text.trim().length} to ${wanted.length} characters ` +
                `(limit ${this.maxChars}: "Longest spoken answer" in the Voice tab, 0 = no limit).`);
        }
        const cacheable = this.maxCacheChars === 0 || wanted.length <= this.maxCacheChars;
        const file = cacheable ? this.entryPath(wanted, lang) : '';
        if (file) {
            const hit = this.read(file);
            if (hit) {
                this.opts.log.debug(`TTS cache hit: "${wanted.slice(0, 40)}"`);
                return this.tag(hit, lang);
            }
        }
        const result = await this.speak(wanted, lang);
        if (file && result.pcm.length) {
            this.write(file, result);
        }
        return this.tag(result, lang);
    }
    tag(result, lang) {
        const by = this.opts.by;
        if (!by) {
            return result;
        }
        return {
            ...result,
            spokenBy: {
                provider: by.provider,
                voice: result.spokenBy?.voice || by.voice || undefined,
                model: result.spokenBy?.model || by.model || undefined,
                language: lang,
            },
        };
    }
    /** Hand SSML to the engine only if it can speak it; otherwise speak the text without the markup. */
    speak(text, lang) {
        if (!isSsml(text)) {
            return this.engine.synthesize(text, lang);
        }
        if (this.engine.synthesizeSsml) {
            return this.engine.synthesizeSsml(text, lang);
        }
        this.opts.log.debug('TTS engine cannot speak SSML — using the plain text.');
        return this.engine.synthesize(stripSsml(text), lang);
    }
    /** Is this text already on disk? Used by the warm-up to skip what it has. */
    has(text, lang) {
        const wanted = this.maxChars > 0 ? truncateForTts(text, this.maxChars) : (text || '').trim();
        const file = this.entryPath(wanted, lang);
        try {
            return fs.existsSync(file);
        }
        catch {
            return false;
        }
    }
    /** Pre-synthesise frequently spoken phrases, so the first "Ok." of the day is not a cloud call. */
    async warm(phrases, lang) {
        let added = 0;
        for (const phrase of phrases) {
            const text = (phrase || '').trim();
            if (!text || this.has(text, lang)) {
                continue;
            }
            try {
                await this.synthesize(text, lang);
                added++;
            }
            catch (e) {
                this.opts.log.debug(`TTS warm-up failed for "${text.slice(0, 30)}": ${e.message}`);
                break; // the engine is unavailable — no point trying the rest
            }
        }
        if (added) {
            this.opts.log.info(`TTS cache warmed with ${added} phrase(s).`);
        }
        return added;
    }
    /** The language is part of the key: the same words are spoken differently in another language. */
    entryPath(text, lang) {
        const key = crypto.createHash('sha256').update(`${lang}\u0000${text}`).digest('hex').slice(0, 20);
        return path.join(this.opts.dir, `${key}.pcm`);
    }
    read(file) {
        try {
            if (!fs.existsSync(file)) {
                return null;
            }
            const entry = decodeEntry(fs.readFileSync(file));
            if (entry) {
                // Touch it, so pruning drops what nobody asks for rather than what is merely old.
                const now = new Date();
                try {
                    fs.utimesSync(file, now, now);
                }
                catch {
                    /* a read-only cache is still a usable cache */
                }
            }
            return entry;
        }
        catch (e) {
            this.opts.log.debug(`TTS cache read failed: ${e.message}`);
            return null;
        }
    }
    write(file, result) {
        try {
            if (!this.ready) {
                fs.mkdirSync(this.opts.dir, { recursive: true });
                this.ready = true;
            }
            fs.writeFileSync(file, encodeEntry(result));
            this.prune();
        }
        catch (e) {
            this.opts.log.debug(`TTS cache write failed: ${e.message}`);
        }
    }
    /** Keep the directory under its budget by dropping the least recently used entries. */
    prune() {
        if (this.maxBytes <= 0) {
            return;
        }
        try {
            const entries = fs
                .readdirSync(this.opts.dir)
                .filter(name => name.endsWith('.pcm'))
                .map(name => {
                const full = path.join(this.opts.dir, name);
                const stat = fs.statSync(full);
                return { full, size: stat.size, used: stat.mtimeMs };
            });
            let total = entries.reduce((sum, e) => sum + e.size, 0);
            if (total <= this.maxBytes) {
                return;
            }
            for (const entry of entries.sort((a, b) => a.used - b.used)) {
                if (total <= this.maxBytes) {
                    break;
                }
                fs.unlinkSync(entry.full);
                total -= entry.size;
            }
            this.opts.log.debug(`TTS cache pruned to ${Math.round(total / 1024)} KiB.`);
        }
        catch (e) {
            this.opts.log.debug(`TTS cache prune failed: ${e.message}`);
        }
    }
}
exports.CachedTts = CachedTts;
//# sourceMappingURL=ttsCache.js.map