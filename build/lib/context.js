"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ConversationStore = void 0;
class ConversationStore {
    maxTurns;
    ttlMs;
    map = new Map();
    constructor(
    /** Keep at most this many turns (user+assistant messages) per source. */
    maxTurns = 6, 
    /** Drop a thread after this idle time (ms). */
    ttlMs = 5 * 60 * 1000) {
        this.maxTurns = maxTurns;
        this.ttlMs = ttlMs;
    }
    /** Recent turns for a source (empty if none or expired). */
    get(source) {
        const e = this.map.get(source);
        if (!e) {
            return [];
        }
        if (Date.now() - e.ts > this.ttlMs) {
            this.map.delete(source);
            return [];
        }
        return e.turns;
    }
    /** Append a completed exchange (question + answer) and cap/refresh the buffer. */
    add(source, user, assistant) {
        if (!user || !assistant) {
            return;
        }
        const e = this.map.get(source) ?? { turns: [], ts: 0 };
        e.turns.push({ role: 'user', content: user }, { role: 'assistant', content: assistant });
        while (e.turns.length > this.maxTurns) {
            e.turns.shift();
        }
        e.ts = Date.now();
        this.map.set(source, e);
    }
    /** Reset one source (or all if omitted). */
    clear(source) {
        if (source === undefined) {
            this.map.clear();
        }
        else {
            this.map.delete(source);
        }
    }
}
exports.ConversationStore = ConversationStore;
//# sourceMappingURL=context.js.map