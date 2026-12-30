"use strict";
/**
 * Translating the names of all devices into another language at once (tab Devices): which name a device has, where
 * the translation goes, the request to the model and reading its answer.
 *
 * The name of a device is its smartName (set by hand, in the tab Devices or in iot) or else the `common.name` of the
 * object it stands for (the channel or device). The translation goes where the name is: into the smartName when the
 * device has one, else into `common.name`, which becomes a translated name `{de: "Stehlampe", ru: "Торшер"}` — that
 * one is also read by the admin, the visualisation and smart-text2command.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.scriptFits = scriptFits;
exports.translationTarget = translationTarget;
exports.withTranslation = withTranslation;
exports.translationPrompt = translationPrompt;
exports.parseTranslations = parseTranslations;
const META_KEYS = new Set(['smartType', 'byON']);
/** The language entries of a translated name or smartName (without `smartType`/`byON`). */
function languageEntries(value) {
    return Object.fromEntries(Object.entries(value).filter((entry) => !META_KEYS.has(entry[0]) && typeof entry[1] === 'string' && !!entry[1].trim()));
}
/** A smartName that names the device (`false`/`'ignore'` = hidden from iot, empty = none). */
function usableSmartName(value) {
    if (typeof value === 'string') {
        return value.trim() && value !== 'ignore' ? value.trim() : null;
    }
    if (value && typeof value === 'object') {
        const entries = languageEntries(value);
        return Object.keys(entries).length ? entries : null;
    }
    return null;
}
const CYRILLIC = /\p{Script=Cyrillic}/u;
const HAN = /\p{Script=Han}/u;
/**
 * Whether a name can be in a language by its letters: a Cyrillic name is no German one, a Latin name no Russian one.
 * Languages of the same script cannot be told apart and fit.
 *
 * @param text the name
 * @param language ioBroker language code
 */
function scriptFits(text, language) {
    const cyrillic = CYRILLIC.test(text);
    const han = HAN.test(text);
    if (language === 'ru' || language === 'uk') {
        return cyrillic;
    }
    if (language === 'zh-cn') {
        return han;
    }
    return !cyrillic && !han;
}
/** The name in `from` of a translated name: its entry, else the English one, else the first. */
function sourceOf(entries, from) {
    return entries[from] || entries.en || Object.values(entries)[0] || '';
}
/**
 * Where the translation of a device's name into `to` goes, or why there is none.
 *
 * @param objects the name objects of the device
 * @param from language of the names that are there
 * @param to language to translate into
 */
function translationTarget(objects, from, to) {
    const smart = usableSmartName(objects.smartName);
    let where;
    let source;
    if (smart) {
        if (typeof smart === 'object' && smart[to]) {
            return 'translated';
        }
        where = 'smartName';
        source = typeof smart === 'string' ? smart : sourceOf(smart, from);
    }
    else {
        const name = objects.name;
        if (!objects.nameId || !name) {
            return 'no-name';
        }
        if (typeof name === 'object') {
            const entries = languageEntries(name);
            if (entries[to]) {
                return 'translated';
            }
            source = sourceOf(entries, from);
        }
        else if (typeof name === 'string') {
            source = name.trim();
        }
        else {
            return 'no-name';
        }
        where = 'name';
    }
    if (!source) {
        return 'no-name';
    }
    // "Торшер" is no German name to translate into Russian; translating it would only spoil it
    if (!scriptFits(source, from)) {
        return 'other-script';
    }
    return { where, objectId: where === 'smartName' ? objects.stateId : objects.nameId, source };
}
/**
 * The new value of the smartName or `common.name` with the translation in it: a plain name becomes the entry of
 * `from`, entries of other languages and `smartType`/`byON` stay.
 *
 * @param current the value now
 * @param from language of the plain name
 * @param to language of the translation
 * @param translation the translation
 */
function withTranslation(current, from, to, translation) {
    const next = {};
    if (current && typeof current === 'object') {
        for (const [key, value] of Object.entries(current)) {
            if (typeof value === 'string' || typeof value === 'boolean') {
                next[key] = value;
            }
        }
    }
    else if (typeof current === 'string' && current.trim() && current !== 'ignore') {
        next[from] = current.trim();
    }
    next[to] = translation.trim();
    return next;
}
/**
 * The request to the model: the names as a JSON list, the answer a JSON list in the same order.
 *
 * @param names the names
 * @param from name of the language they are in ("German"), '' when unknown
 * @param to name of the language to translate into ("Russian")
 */
function translationPrompt(names, from, to) {
    return (`Translate these names of smart-home devices ${from ? `from ${from} ` : ''}into ${to}, as people in a home would call them. ` +
        'Keep brand names, model numbers and names of people as they are. Reply with ONLY a JSON array of strings, ' +
        `one translation per name, in the same order — no explanation.\n\n${JSON.stringify(names)}`);
}
/**
 * The translations in the model's answer, or null when it is not a list of `count` names. Text around the list
 * (a model that explains anyway, a code fence) is ignored.
 *
 * @param answer the answer of the model
 * @param count how many names were asked for
 */
function parseTranslations(answer, count) {
    const start = answer.indexOf('[');
    const end = answer.lastIndexOf(']');
    if (start < 0 || end <= start) {
        return null;
    }
    try {
        const list = JSON.parse(answer.slice(start, end + 1));
        if (!Array.isArray(list) || list.length !== count || list.some(item => typeof item !== 'string')) {
            return null;
        }
        return list.map(item => item.trim());
    }
    catch {
        return null;
    }
}
//# sourceMappingURL=nameTranslation.js.map