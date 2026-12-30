"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FallbackTts = exports.FallbackStt = void 0;
/**
 * Run `attempt` over the engines in order; the last error survives if all of them fail. A result that
 * `useful` rejects also moves on to the next engine; if none does better, the first such result is returned.
 */
async function overEngines(engines, what, log, attempt, useful) {
    let last;
    let unused;
    for (const [index, entry] of engines.entries()) {
        try {
            const result = await attempt(entry.engine);
            const next = engines[index + 1];
            if (useful && !useful(result)) {
                unused ??= { result };
                if (next) {
                    log.info(`${what}: ${entry.name} returned nothing — trying ${next.name}.`);
                }
                continue;
            }
            if (index > 0) {
                log.info(`${what}: answered by the fallback engine (${entry.name}).`);
            }
            return result;
        }
        catch (e) {
            last = e;
            const next = engines[index + 1];
            log[next ? 'warn' : 'error'](`${what}: ${entry.name} failed (${last.message})${next ? ` — trying ${next.name}` : ''}.`);
        }
    }
    if (unused) {
        return unused.result;
    }
    throw last ?? new Error(`${what}: no engine configured`);
}
/** Speech-to-text with one fallback engine. */
class FallbackStt {
    engines;
    log;
    constructor(engines, log) {
        this.engines = engines;
        this.log = log;
    }
    transcribe(pcm, sampleRate, lang, hints) {
        return overEngines(this.engines, 'Speech-to-text', this.log, e => e.transcribe(pcm, sampleRate, lang, hints), text => !!text.trim());
    }
    /** Prepare every engine: the fallback is useless if its model is only downloaded once it is needed. */
    async prepare(lang) {
        for (const entry of this.engines) {
            try {
                await entry.engine.prepare?.(lang);
            }
            catch (e) {
                this.log.warn(`Speech-to-text: preparing ${entry.name} failed (${e.message}).`);
            }
        }
    }
}
exports.FallbackStt = FallbackStt;
/** Text-to-speech with one fallback engine. */
class FallbackTts {
    engines;
    log;
    constructor(engines, log) {
        this.engines = engines;
        this.log = log;
    }
    synthesize(text, lang) {
        return overEngines(this.engines, 'Text-to-speech', this.log, e => e.synthesize(text, lang));
    }
    /**
     * SSML only goes to engines that can speak it; if none can, the primary's plain-text path handles it
     * (its cache wrapper strips the markup).
     */
    synthesizeSsml(ssml, lang) {
        const capable = this.engines.filter(e => !!e.engine.synthesizeSsml);
        if (!capable.length) {
            return this.synthesize(ssml, lang);
        }
        return overEngines(capable, 'Text-to-speech (SSML)', this.log, e => e.synthesizeSsml(ssml, lang));
    }
    async prepare(lang) {
        for (const entry of this.engines) {
            try {
                await entry.engine.prepare?.(lang);
            }
            catch (e) {
                this.log.warn(`Text-to-speech: preparing ${entry.name} failed (${e.message}).`);
            }
        }
    }
    /** Warm only the primary's cache: the fallback is for an outage, not for everyday phrases. */
    warm(phrases, lang) {
        return this.engines[0]?.engine.warm?.(phrases, lang) ?? Promise.resolve(0);
    }
    /** The voice of the primary: the fallback only speaks during an outage. */
    voiceGender(lang) {
        return this.engines[0]?.engine.voiceGender?.(lang) ?? Promise.resolve('');
    }
}
exports.FallbackTts = FallbackTts;
//# sourceMappingURL=fallback.js.map