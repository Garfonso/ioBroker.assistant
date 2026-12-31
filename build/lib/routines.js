"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizePhrase = normalizePhrase;
exports.splitPhrases = splitPhrases;
exports.parseRoutineRows = parseRoutineRows;
exports.matchRoutine = matchRoutine;
exports.fillStates = fillStates;
/**
 * Fold a phrase to what matching compares: lower case, umlauts spelled out, punctuation gone, single
 * spaces. "Gute Nacht!" and "gute nacht" are the same thing, and so are "Büro" and "Buero" — people type
 * one and say the other.
 */
function normalizePhrase(text) {
    if (typeof text !== 'string') {
        return '';
    }
    return text
        .toLowerCase()
        .replace(/ä/g, 'ae')
        .replace(/ö/g, 'oe')
        .replace(/ü/g, 'ue')
        .replace(/ß/g, 'ss')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
        .replace(/\s+/g, ' ');
}
/** Split the phrase column: one per line, or comma/semicolon separated. */
function splitPhrases(phrases) {
    if (Array.isArray(phrases)) {
        return phrases.map(p => normalizePhrase(p)).filter(Boolean);
    }
    if (typeof phrases !== 'string') {
        return [];
    }
    return phrases
        .split(/[\r\n,;]+/)
        .map(p => normalizePhrase(p))
        .filter(Boolean);
}
/**
 * What of a configured action can run, null when nothing is left. The editor of the settings stores a row while it is
 * still being filled in, so a state without an id or without a value must not write `undefined` anywhere.
 */
function usableAction(action, warn) {
    if (!action || typeof action !== 'object') {
        return null;
    }
    const { setState, ...rest } = action;
    if (setState?.id && setState.value !== undefined) {
        return action;
    }
    if (setState) {
        warn(setState.id ? `no value for the state ${setState.id}` : 'an action without a state');
    }
    return rest.say || rest.command ? rest : null;
}
/**
 * Turn settings-table rows into routines. The action column is JSON, parsed here so a typo surfaces as
 * one warning instead of a routine that quietly does nothing; a row without phrases or without anything
 * to do is skipped.
 */
function parseRoutineRows(rows, opts = {}) {
    const out = [];
    for (const row of rows || []) {
        const name = String(row?.name ?? '').trim();
        const phrases = splitPhrases(row?.phrases);
        if (!phrases.length) {
            continue;
        }
        let actions = [];
        const raw = row?.actions;
        if (Array.isArray(raw)) {
            actions = raw;
        }
        else if (typeof raw === 'string' && raw.trim()) {
            try {
                const parsed = JSON.parse(raw);
                actions = Array.isArray(parsed) ? parsed : [];
            }
            catch (e) {
                opts.warn?.(`routine '${name || phrases[0]}': actions is not valid JSON (${e.message}) — skipped`);
                continue;
            }
        }
        actions = actions
            .map(a => usableAction(a, problem => opts.warn?.(`routine '${name || phrases[0]}': ${problem} — action skipped`)))
            .filter(a => a !== null);
        const reply = String(row?.reply ?? '').trim();
        if (!actions.length && !reply) {
            opts.warn?.(`routine '${name || phrases[0]}': nothing to do (no actions, no reply) — skipped`);
            continue;
        }
        out.push({ name: name || phrases[0], phrases, actions, reply });
    }
    return out;
}
/**
 * Find the routine an utterance triggers, or null. The **longest** matching phrase wins, so a specific
 * "gute nacht alle" beats a general "gute nacht" instead of depending on the table's order.
 */
function matchRoutine(text, routines) {
    const haystack = normalizePhrase(text);
    if (!haystack) {
        return null;
    }
    let best = null;
    let bestLength = 0;
    for (const routine of routines) {
        for (const phrase of routine.phrases) {
            if (phrase.length > bestLength && contains(haystack, phrase)) {
                best = routine;
                bestLength = phrase.length;
            }
        }
    }
    return best;
}
/** A state in a text: `{0_userdata.0.text}`. At least three parts, so other text in braces stays as it is. */
const STATE_PLACEHOLDER = /\{\s*([^\s{}.]+(?:\.[^\s{}.]+){2,})\s*\}/g;
/**
 * Put the values of states into a text: "The battery is at {0_userdata.0.battery}." The text of a routine is fixed
 * otherwise, and a question like "where should I air?" needs what a script or an adapter knows right now.
 *
 * @param text the reply or the announcement as written in the settings
 * @param read the value of a state as it should be said; asked once per state
 */
async function fillStates(text, read) {
    const ids = [...new Set([...text.matchAll(STATE_PLACEHOLDER)].map(m => m[1]))];
    if (!ids.length) {
        return text;
    }
    const values = new Map(await Promise.all(ids.map(async (id) => [id, await read(id)])));
    return text.replace(STATE_PLACEHOLDER, (_all, id) => values.get(id) ?? '');
}
/** Whole-word containment: "licht" must not match "lichtschalter" and turn a question into a macro. */
function contains(haystack, phrase) {
    let from = 0;
    for (;;) {
        const at = haystack.indexOf(phrase, from);
        if (at < 0) {
            return false;
        }
        const before = at === 0 || haystack[at - 1] === ' ';
        const afterIndex = at + phrase.length;
        const after = afterIndex === haystack.length || haystack[afterIndex] === ' ';
        if (before && after) {
            return true;
        }
        from = at + 1;
    }
}
//# sourceMappingURL=routines.js.map