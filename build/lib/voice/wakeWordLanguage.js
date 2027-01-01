"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.wakeWordKey = wakeWordKey;
exports.wakeWordLookupKey = wakeWordLookupKey;
exports.withoutWakeWord = withoutWakeWord;
exports.parseWakeWordProfiles = parseWakeWordProfiles;
exports.parseWakeWordLanguages = parseWakeWordLanguages;
exports.wakeWordLanguage = wakeWordLanguage;
exports.wakeWordPurpose = wakeWordPurpose;
exports.describeWakeWordLanguages = describeWakeWordLanguages;
/**
 * Speech recognition in the language of the wake word: a household that speaks two languages gives each one its own
 * wake word ("Alisa" → Russian, "Hey Bro" → German), and the recording after it is recognised in that language.
 * Speech recognition that guesses the language itself (Parakeet, Whisper without a language) often guesses wrong on a
 * short command: German heard as Russian letters ("Листа светерморган" for "Wie ist das Wetter morgen") or as English.
 *
 * A wake word can also have a purpose: "Alisa" runs the house, "Hey Bro" only talks — any topic, from the general
 * knowledge of the model, without the commands of the house (`purpose: 'chat'`).
 */
const wakeWords_1 = require("./wakeWords");
const LANGUAGE_RE = /^[a-z]{2,3}(-[a-z]{2,4})?$/;
/**
 * Key a wake word is compared by: lower case, letters and digits only. "Hey Bro", "hey_bro" and "Hey-Bro!" are the
 * same key, so an id and its phrase usually match each other too.
 *
 * @param name - Phrase or id of a wake word
 */
function wakeWordKey(name) {
    return String(name ?? '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '');
}
/**
 * Key a wake word is looked up by: the {@link wakeWordKey} of its base name, without the date, time, hash and model
 * type of a trained model. "ioBroker", the phrase "261103_iobroker" of a shipped model and its id
 * "261103_iobroker_2ae6f3f7" are all `iobroker`, so one row covers every version. A name in other than Latin
 * letters is taken whole (the base name only knows those).
 *
 * @param name - Phrase or id of a wake word, or a row of the table
 */
function wakeWordLookupKey(name) {
    const text = String(name ?? '');
    const base = /^[ -~]*$/.test(text) ? (0, wakeWords_1.wakeWordBaseName)(text) : '';
    return wakeWordKey(base) || wakeWordKey(text);
}
/**
 * The request without the wake word at its start: "Alexa, schalt das Licht an", said into a microphone that was open
 * already. The rules would take the word for a device of its own ("Alexa TV"). Speech recognition does not always
 * write the comma, so without one only the name of a device with at most one more word keeps it: "Alexa TV an".
 *
 * @param text - What was said
 * @param wakeWords - Phrases or ids of the wake words of the satellite
 * @param deviceNames - Names of the devices
 */
function withoutWakeWord(text, wakeWords, deviceNames = []) {
    const words = text.trim().split(/\s+/);
    for (let n = 1; n < words.length && n <= 4; n++) {
        const said = wakeWordKey(words.slice(0, n).join(' '));
        if (!said || !wakeWords.some(word => wakeWordLookupKey(word) === said)) {
            continue;
        }
        const isDevice = !/[,.!?;:]$/.test(words[n - 1]) &&
            deviceNames.some(name => {
                const length = name.trim().split(/\s+/).length;
                return (length > n &&
                    words.length - length <= 1 &&
                    wakeWordKey(words.slice(0, length).join(' ')) === wakeWordKey(name));
            });
        return isDevice ? text : words.slice(n).join(' ');
    }
    return text;
}
/**
 * The table of the settings as a map key ({@link wakeWordLookupKey}) → language and purpose. Rows without a wake word,
 * and rows that say nothing (no valid language, no purpose), are left out; the first row of a wake word wins.
 *
 * @param rows - `native.wakeWordLanguages`
 */
function parseWakeWordProfiles(rows) {
    const map = new Map();
    const list = Array.isArray(rows) ? rows : rows && typeof rows === 'object' ? Object.values(rows) : [];
    for (const row of list) {
        const key = wakeWordLookupKey(row?.wakeWord ?? '');
        const language = String(row?.language ?? '')
            .trim()
            .toLowerCase();
        const valid = LANGUAGE_RE.test(language);
        const purpose = String(row?.purpose ?? '').trim() === 'chat' ? 'chat' : 'home';
        if (key && (valid || purpose === 'chat') && !map.has(key)) {
            map.set(key, { language: valid ? language : '', purpose });
        }
    }
    return map;
}
/**
 * The languages of the table: map key ({@link wakeWordLookupKey}) → language, without the rows that only give a purpose.
 *
 * @param rows - `native.wakeWordLanguages`, or what {@link parseWakeWordProfiles} made of it
 */
function parseWakeWordLanguages(rows) {
    const profiles = rows instanceof Map ? rows : parseWakeWordProfiles(rows);
    const map = new Map();
    for (const [key, profile] of profiles) {
        if (profile.language) {
            map.set(key, profile.language);
        }
    }
    return map;
}
/**
 * The entry of a wake word, undefined when the table does not name it. The device reports the phrase of the wake word
 * that woke it; the table may name the phrase or the id, so the wake words the device offers translate one into the
 * other.
 *
 * @param map - From {@link parseWakeWordLanguages} or {@link parseWakeWordProfiles}
 * @param phrase - Wake word phrase the device reported
 * @param available - Wake words the device offers (id and phrase)
 */
function lookup(map, phrase, available) {
    if (!map.size) {
        return undefined;
    }
    const key = wakeWordLookupKey(phrase);
    if (!key) {
        return undefined;
    }
    const direct = map.get(key);
    if (direct !== undefined) {
        return direct;
    }
    for (const word of available) {
        const id = wakeWordLookupKey(word.id);
        const name = wakeWordLookupKey(word.phrase);
        if (id === key || name === key) {
            return map.get(id) ?? map.get(name);
        }
    }
    return undefined;
}
/**
 * Language of a wake word, '' when the table does not name it (see {@link lookup}).
 *
 * @param map - From {@link parseWakeWordLanguages}
 * @param phrase - Wake word phrase the device reported
 * @param available - Wake words the device offers (id and phrase)
 */
function wakeWordLanguage(map, phrase, available = []) {
    return lookup(map, phrase, available) || '';
}
/**
 * Purpose of a wake word: `home` when the table does not name it (see {@link lookup}).
 *
 * @param map - From {@link parseWakeWordProfiles}
 * @param phrase - Wake word phrase the device reported
 * @param available - Wake words the device offers (id and phrase)
 */
function wakeWordPurpose(map, phrase, available = []) {
    return lookup(map, phrase, available)?.purpose || 'home';
}
/**
 * The table for the log: "alisa → ru, heybro → de, free questions only".
 *
 * @param map - From {@link parseWakeWordProfiles} (or {@link parseWakeWordLanguages})
 */
function describeWakeWordLanguages(map) {
    return [...map]
        .map(([key, entry]) => {
        const { language, purpose } = typeof entry === 'string' ? { language: entry, purpose: 'home' } : entry;
        const parts = [language, purpose === 'chat' ? 'free questions only' : ''].filter(Boolean);
        return `${key} → ${parts.join(', ')}`;
    })
        .join(', ');
}
//# sourceMappingURL=wakeWordLanguage.js.map