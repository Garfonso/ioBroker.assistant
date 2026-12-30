"use strict";
/**
 * Long-term memory (roadmap #6) — durable facts the assistant remembers across sessions/restarts
 * ("meine Tochter heißt Lena", "das WLAN-Passwort steht im Flur"). Storage is ioBroker-first: this store
 * holds the facts in memory and emits an `onChange` callback; `main.ts` mirrors them into `memory.*` states
 * (+ one editable object per entry) and, before each cloud-LLM call, injects them compactly into the system
 * prompt (retrieval = "inject all", capped — enough for the handful of household facts a home assistant
 * accumulates; semantic search can be added later without touching the storage format).
 *
 * The store itself is transport-agnostic and testable (CRUD + dedup + caps + persistence round-trip).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.MemoryStore = void 0;
exports.buildMemoryPrompt = buildMemoryPrompt;
/** In-memory long-term fact store with dedup, size caps and JSON persistence (no scheduling). */
class MemoryStore {
    opts;
    entries = new Map();
    seq = 0;
    now;
    maxEntries;
    maxTextLength;
    constructor(opts) {
        this.opts = opts;
        this.now = opts.now || Date.now;
        this.maxEntries = opts.maxEntries ?? 100;
        this.maxTextLength = opts.maxTextLength ?? 500;
    }
    /**
     * Remember a fact. If `key` is given and already exists (or, without a key, an identical text exists),
     * the existing entry is updated instead of duplicated. Enforces the size cap by dropping the oldest.
     * Returns the stored entry, or null for empty text.
     */
    add(o) {
        const text = (o.text || '').trim().slice(0, this.maxTextLength);
        if (!text) {
            return null;
        }
        const key = (o.key || '').trim().toLowerCase();
        const source = o.source || '';
        const now = this.now();
        // Dedup: same key, or (keyless) identical text → update in place.
        const existing = key
            ? [...this.entries.values()].find(e => e.key === key)
            : [...this.entries.values()].find(e => e.text.toLowerCase() === text.toLowerCase());
        if (existing) {
            existing.text = text;
            existing.source = source || existing.source;
            existing.updatedAt = now;
            this.emitChange();
            return existing;
        }
        const entry = { id: this.genId(now), text, key, source, createdAt: now, updatedAt: now };
        this.entries.set(entry.id, entry);
        this.enforceCap();
        this.opts.log?.debug(`memory added: ${entry.id}${key ? ` [${key}]` : ''} "${text}"`);
        this.emitChange();
        return entry;
    }
    /** Update an entry's text by id. Returns true if it existed. */
    update(id, text) {
        const e = this.entries.get(id);
        if (!e) {
            return false;
        }
        const t = (text || '').trim().slice(0, this.maxTextLength);
        if (!t) {
            return this.forgetById(id);
        }
        e.text = t;
        e.updatedAt = this.now();
        this.emitChange();
        return true;
    }
    /** Forget entries matching an id or a key. Returns the number removed. */
    forget(idOrKey) {
        const needle = (idOrKey || '').trim().toLowerCase();
        if (!needle) {
            return 0;
        }
        const victims = [...this.entries.values()].filter(e => e.id.toLowerCase() === needle || (e.key && e.key === needle));
        for (const v of victims) {
            this.entries.delete(v.id);
        }
        if (victims.length) {
            this.emitChange();
        }
        return victims.length;
    }
    /** Remove exactly one entry by id (no key match). Returns true if it existed. */
    forgetById(id) {
        if (!this.entries.delete(id)) {
            return false;
        }
        this.emitChange();
        return true;
    }
    /** Forget everything. Returns the number removed. */
    clear() {
        const n = this.entries.size;
        if (n) {
            this.entries.clear();
            this.emitChange();
        }
        return n;
    }
    /** All facts, newest-updated first. */
    list() {
        return [...this.entries.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    }
    get(id) {
        return this.entries.get(id);
    }
    size() {
        return this.entries.size;
    }
    /** Load persisted facts (replacing the current set). Returns how many were restored. */
    restore(list) {
        this.entries.clear();
        let n = 0;
        for (const e of Array.isArray(list) ? list : []) {
            if (!e || typeof e.id !== 'string' || typeof e.text !== 'string' || !e.text.trim()) {
                continue;
            }
            this.entries.set(e.id, {
                id: e.id,
                text: e.text,
                key: e.key || '',
                source: e.source || '',
                createdAt: e.createdAt || this.now(),
                updatedAt: e.updatedAt || e.createdAt || this.now(),
            });
            n++;
        }
        this.enforceCap();
        this.emitChange();
        return n;
    }
    enforceCap() {
        if (this.entries.size <= this.maxEntries) {
            return;
        }
        // Drop the oldest (least-recently-updated) until within the cap.
        const byAge = [...this.entries.values()].sort((a, b) => a.updatedAt - b.updatedAt);
        for (const e of byAge) {
            if (this.entries.size <= this.maxEntries) {
                break;
            }
            this.entries.delete(e.id);
        }
    }
    genId(now) {
        return `m${now.toString(36)}${(this.seq++).toString(36)}`;
    }
    emitChange() {
        try {
            this.opts.onChange(this.list());
        }
        catch (e) {
            this.opts.log?.warn(`memory onChange failed: ${e.message}`);
        }
    }
}
exports.MemoryStore = MemoryStore;
/**
 * Compact system-prompt block of all remembered facts (retrieval = "inject all"), localized header. Returns
 * '' when there is nothing to inject. `budget` caps the number of characters to keep the prompt bounded.
 */
function buildMemoryPrompt(entries, lang, budget = 4000) {
    if (!entries.length) {
        return '';
    }
    const header = lang === 'ru'
        ? 'Известные факты о пользователе/доме (используй их, если уместно; не выдумывай новые):'
        : lang === 'de'
            ? 'Bekannte Fakten über den Nutzer/Haushalt (nutze sie, wenn relevant; erfinde keine neuen):'
            : 'Known facts about the user/household (use them when relevant; do not invent new ones):';
    const lines = [];
    let used = header.length;
    for (const e of entries) {
        const line = `- ${e.text}`;
        if (used + line.length + 1 > budget) {
            break;
        }
        lines.push(line);
        used += line.length + 1;
    }
    return `${header}\n${lines.join('\n')}`;
}
//# sourceMappingURL=memory.js.map