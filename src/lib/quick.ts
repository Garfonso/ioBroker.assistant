/**
 * Quick commands for the families of the shared catalog (`HELP.md`), understood without a model: "Ruf Anna an"
 * (`phone.call`), "Zeige die Haustür auf dem Küchendisplay" (`screen.show`), "Schick mir ein Bild der Haustür"
 * (`camera.snapshot` → `message.send`), "Setze Milch auf die Einkaufsliste" (`list.addItem`). The parsers only split the sentence; which names exist (screens, cameras,
 * recipients) is asked from the instances by the caller, and a sentence whose names fit nothing goes on to the
 * other tiers.
 */

import type { VoiceGender } from './voice/speechLanguage';

export type QuickLanguage = 'de' | 'en' | 'ru';

/** A word of the sentence: as written (for names and texts) and lower case (for matching). */
interface Word {
    raw: string;
    low: string;
}

function words(text: string): Word[] {
    return [...text.matchAll(/[\p{L}\p{N}+#*]+(?:['’-][\p{L}\p{N}]+)*/gu)].map(m => ({
        raw: m[0],
        low: m[0].toLowerCase().replace(/ё/g, 'е'),
    }));
}

const join = (list: Word[]): string => list.map(w => w.raw).join(' ');

/** Polite words, taken away at the start and the end. */
const POLITE = new Set([
    'bitte',
    'mal',
    'doch',
    'kannst',
    'du',
    'könntest',
    'please',
    'can',
    'could',
    'you',
    'пожалуйста',
    'можешь',
    'ну',
]);
const ARTICLES = new Set(['der', 'die', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'einen', 'einem', 'the', 'a', 'an']);

function trimPolite(list: Word[]): Word[] {
    let a = 0;
    let b = list.length;
    while (a < b && POLITE.has(list[a].low)) {
        a++;
    }
    while (b > a && POLITE.has(list[b - 1].low)) {
        b--;
    }
    return list.slice(a, b);
}

function trimArticles(list: Word[]): Word[] {
    let a = 0;
    while (a < list.length && ARTICLES.has(list[a].low)) {
        a++;
    }
    return list.slice(a);
}

/**
 * A said name fits a known one: the same without case, or every said word is a word of the name up to an ending
 * ("Anne"/"Anna", "Küche"/"Küchendisplay" does not, "кухню"/"Кухня" does).
 *
 * @param said as said
 * @param name as known
 */
export function nameFits(said: string, name: string): boolean {
    const a = said
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
    const b = name
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
    if (!a || !b) {
        return false;
    }
    if (a === b || a.replace(/ /g, '') === b.replace(/ /g, '')) {
        return true;
    }
    const saidWords = a.split(' ');
    const nameWords = b.split(' ');
    return saidWords.every(s => nameWords.some(n => sameStem(s, n)));
}

/** One word for another up to an inflected ending of at most two letters ("кухню"/"кухня", "Annas"/"Anna"). */
function sameStem(a: string, b: string): boolean {
    if (a === b) {
        return true;
    }
    const short = a.length < b.length ? a : b;
    const long = a.length < b.length ? b : a;
    if (short.length < 3 || long.length - short.length > 2) {
        return false;
    }
    let common = 0;
    while (common < short.length && short[common] === long[common]) {
        common++;
    }
    return common >= Math.max(3, short.length - 1);
}

/**
 * The best of several named things for a said name: an exact name, then an exact room, then a fitting name, then a
 * fitting room. Several fit equally → all of them (the caller asks back).
 */
export function pickNamed<T extends { id: string; name: string; room?: string }>(items: T[], said: string): T[] {
    const s = said.trim();
    if (!s) {
        return [];
    }
    const low = s.toLowerCase();
    const rules: ((i: T) => boolean)[] = [
        i => i.name.toLowerCase() === low || i.id.toLowerCase() === low,
        i => !!i.room && i.room.toLowerCase() === low,
        i => nameFits(s, i.name),
        i => !!i.room && nameFits(s, i.room),
    ];
    for (const rule of rules) {
        const hits = items.filter(rule);
        if (hits.length) {
            return hits;
        }
    }
    return [];
}

// ── phone.call ──────────────────────────────────────────────────────────────

export interface CallCommand {
    /** A name or a number, as said */
    to: string;
    language: QuickLanguage;
}

/**
 * "Ruf Anna an", "Rufe bitte die Küche an", "Anna anrufen", "Verbinde mich mit der Tür", "Call Anna", "Connect me
 * with the door", "Позвони Анне", "Набери 0171 2345". Null for anything else ("Wer hat angerufen?").
 */
export function parseCallCommand(text: string): CallCommand | null {
    const w = trimPolite(words(text));
    if (w.length < 2) {
        return null;
    }
    const first = w[0].low;
    const last = w[w.length - 1].low;
    let target: Word[] | null = null;
    let language: QuickLanguage = 'de';
    if ((first === 'ruf' || first === 'rufe') && last === 'an' && w.length >= 3) {
        target = w.slice(1, -1);
    } else if (last === 'anrufen' && w.length >= 2 && !['wer', 'wen', 'kann', 'soll'].includes(first)) {
        target = w.slice(0, -1);
    } else if (first === 'verbinde' && w[1]?.low === 'mich' && w[2]?.low === 'mit') {
        target = w.slice(3);
    } else if (first === 'telefoniere' && w[1]?.low === 'mit') {
        target = w.slice(2);
    } else if (first === 'waehle' || first === 'wähle') {
        target = w.slice(1);
    } else if (['call', 'phone', 'ring', 'dial'].includes(first)) {
        language = 'en';
        target = w.slice(1);
    } else if (first === 'connect' && w[1]?.low === 'me' && ['with', 'to'].includes(w[2]?.low)) {
        language = 'en';
        target = w.slice(3);
    } else if (['позвони', 'позвонить', 'набери', 'звони', 'вызови'].includes(first)) {
        language = 'ru';
        target = w.slice(1);
    } else if (first === 'соедини' && w[1]?.low === 'меня' && ['с', 'со'].includes(w[2]?.low)) {
        language = 'ru';
        target = w.slice(3);
    }
    if (!target) {
        return null;
    }
    target = trimArticles(trimPolite(target));
    if (!target.length || target.length > 5) {
        return null;
    }
    // "call me back", "ruf mich an": no target
    if (['me', 'mich', 'uns', 'us', 'мне', 'меня', 'back'].includes(target[0].low)) {
        return null;
    }
    const said = join(target);
    // a number with spaces: "0171 234 56"
    const to = /^[+\d][\d ]+$/.test(said) ? said.replace(/ /g, '') : said;
    return { to, language };
}

// ── screen.show ─────────────────────────────────────────────────────────────

export interface ShowOnCommand {
    /** What to show, as said ("die Haustür", "die Kamera Einfahrt", "die Ansicht Wetter") */
    what: string;
    /** Where, as said ("Küchendisplay", "Wohnzimmer"); '' = not said */
    screen: string;
    language: QuickLanguage;
}

const SHOW_VERBS: Record<string, QuickLanguage> = {
    zeig: 'de',
    zeige: 'de',
    zeigen: 'de',
    show: 'en',
    display: 'en',
    покажи: 'ru',
    показать: 'ru',
    выведи: 'ru',
    отобрази: 'ru',
};
const SHOW_FILLERS = new Set(['mir', 'uns', 'me', 'us', 'мне', 'нам']);
/** The preposition before the screen: "auf dem Fernseher", "im Wohnzimmer", "on the TV", "на телевизоре". */
const SCREEN_PREPOSITIONS = new Set(['auf', 'im', 'am', 'on', 'на', 'в', 'во']);

/**
 * "Zeige die Haustür auf dem Küchendisplay", "Zeig mir die Kamera Einfahrt im Wohnzimmer", "Show the front door on
 * the TV", "Покажи камеру у входа на телевизоре". The last preposition before a screen splits the sentence (the
 * camera "an der Haustür" stays in `what`). Null without a show verb or without anything to show.
 */
export function parseShowOnCommand(text: string): ShowOnCommand | null {
    const w = trimPolite(words(text));
    const language = w.length ? SHOW_VERBS[w[0].low] : undefined;
    if (!language) {
        return null;
    }
    let rest = w.slice(1);
    while (rest.length && (SHOW_FILLERS.has(rest[0].low) || POLITE.has(rest[0].low))) {
        rest = rest.slice(1);
    }
    rest = trimPolite(rest);
    let split = -1;
    for (let i = rest.length - 1; i > 0; i--) {
        if (SCREEN_PREPOSITIONS.has(rest[i].low) || (rest[i].low === 'in' && i > 0)) {
            split = i;
            break;
        }
    }
    const whatWords = trimArticles(split > 0 ? rest.slice(0, split) : rest);
    const screenWords = split > 0 ? trimArticles(rest.slice(split + 1)) : [];
    if (!whatWords.length) {
        return null;
    }
    return { what: join(whatWords), screen: join(screenWords), language };
}

/** What a show request names: a camera, a view or a text; the name is without the kind word. */
export interface ShowTarget {
    kind: 'camera' | 'view' | 'text' | 'unknown';
    name: string;
}

const CAMERA_WORDS = /^(kamera|kameras|camera|cam|livebild|videobild|камер\p{L}*|видеокамер\p{L}*)$/u;
const VIEW_WORDS = /^(ansicht|seite|view|page|screen|вид|страниц\p{L}*|экран)$/u;
const TEXT_WORDS = /^(text|nachricht|message|текст|сообщение|надпись)$/u;
const LINK_WORDS = new Set(['von', 'vom', 'der', 'des', 'of', 'from', 'the', 'с', 'со', 'у', 'из']);

/**
 * What kind of thing a show request names: "Kamera Einfahrt" / "die Einfahrt-Kamera" / "камеру у входа" = camera,
 * "die Ansicht Wetter" = view, "den Text Essen ist fertig" = text (as written); else unknown with the whole name
 * (the caller looks it up among cameras and views).
 */
export function showTarget(what: string): ShowTarget {
    const w = trimArticles(words(what));
    if (!w.length) {
        return { kind: 'unknown', name: '' };
    }
    if (TEXT_WORDS.test(w[0].low)) {
        // the text as said, punctuation included
        const m = what.match(/^\s*(?:(?:der|die|das|den|the)\s+)?\S+\s+(.*)$/iu);
        return { kind: 'text', name: (m?.[1] || '').trim() };
    }
    /** The words without the one that says the kind (and "von", "of", "у" …); null when no word says it. */
    const without = (re: RegExp): string | null => {
        const i = w.findIndex(x => re.test(x.low));
        return i < 0 ? null : join(w.filter((x, j) => j !== i && !LINK_WORDS.has(x.low) && !ARTICLES.has(x.low)));
    };
    const camera = without(CAMERA_WORDS);
    if (camera !== null) {
        return { kind: 'camera', name: camera };
    }
    // "die Einfahrt-Kamera", "die Einfahrtkamera": the word without the kind
    const compound = w.findIndex(x => /^\p{L}{3,}-?(kamera|camera|cam)$/u.test(x.low));
    if (compound >= 0) {
        const own = w[compound].raw.replace(/-?(kamera|camera|cam)$/iu, '');
        const others = w.filter((x, j) => j !== compound && !LINK_WORDS.has(x.low) && !ARTICLES.has(x.low));
        return {
            kind: 'camera',
            name: join([...others.slice(0, compound), { raw: own, low: own }, ...others.slice(compound)]),
        };
    }
    const view = without(VIEW_WORDS);
    if (view !== null) {
        return { kind: 'view', name: view };
    }
    return { kind: 'unknown', name: join(w) };
}

// ── camera.snapshot → message.send ──────────────────────────────────────────

export interface PictureCommand {
    /** `me` = the one who asks, else a name as said */
    recipient: string;
    /** The camera, as said ("Haustür", "Einfahrt") */
    camera: string;
    /** A word like "Kamera" was said: an unknown name gets an honest answer instead of going on */
    cameraWord: boolean;
    language: QuickLanguage;
}

const SEND_VERBS: Record<string, QuickLanguage> = {
    schick: 'de',
    schicke: 'de',
    sende: 'de',
    send: 'en',
    text: 'en',
    пришли: 'ru',
    отправь: 'ru',
    скинь: 'ru',
    пошли: 'ru',
    вышли: 'ru',
};
const PICTURE_WORDS =
    /^(bild|bilder|foto|fotos|schnappschuss|snapshot|aufnahme|picture|photo|image|pic|фото|фотку|фотографию|снимок|картинку|изображение|кадр)$/u;
const ME = new Set(['mir', 'uns', 'me', 'us', 'мне', 'нам']);

/**
 * "Schick mir ein Bild der Haustür", "Sende Anna ein Foto von der Einfahrt", "Send me a picture of the front door
 * camera", "Пришли мне фото с камеры у входа". Null without a send verb and a picture word.
 */
export function parsePictureCommand(text: string): PictureCommand | null {
    const w = trimPolite(words(text));
    const language = w.length ? SEND_VERBS[w[0].low] : undefined;
    if (!language) {
        return null;
    }
    const pic = w.findIndex((x, i) => i > 0 && PICTURE_WORDS.test(x.low));
    if (pic < 1) {
        return null;
    }
    const who = trimArticles(w.slice(1, pic)).filter(
        x => !['ein', 'eine', 'einen', 'a', 'an', 'the', 'das'].includes(x.low),
    );
    let recipient = 'me';
    if (who.length && !(who.length === 1 && ME.has(who[0].low))) {
        recipient = join(who.filter(x => !ME.has(x.low)));
    }
    // "… ein Bild der Haustür per Telegram": the messenger is not part of the camera
    let tail = w.slice(pic + 1);
    const via = tail.findIndex(x => ['per', 'über', 'ueber', 'via', 'по', 'через'].includes(x.low));
    if (via > 0) {
        tail = tail.slice(0, via);
    }
    while (tail.length && (LINK_WORDS.has(tail[0].low) || ARTICLES.has(tail[0].low))) {
        tail = tail.slice(1);
    }
    if (!tail.length) {
        return null;
    }
    const target = showTarget(join(tail));
    const camera = target.kind === 'camera' || target.kind === 'unknown' ? target.name : join(tail);
    return camera ? { recipient, camera, cameraWord: target.kind === 'camera', language } : null;
}

// ── list.addItem, getItems, completeItem, removeItem ────────────────────────

export interface ListCommand {
    action: 'add' | 'read' | 'complete' | 'remove';
    /** The items as said, empty for `read` */
    items: string[];
    /** The list as said ("Einkaufsliste", "Baumarkt"); '' = just "the list" */
    list: string;
    language: QuickLanguage;
}

const LIST_VERBS: Record<string, [ListCommand['action'], QuickLanguage]> = {
    setz: ['add', 'de'],
    setze: ['add', 'de'],
    schreib: ['add', 'de'],
    schreibe: ['add', 'de'],
    pack: ['add', 'de'],
    packe: ['add', 'de'],
    füg: ['add', 'de'],
    füge: ['add', 'de'],
    tu: ['add', 'de'],
    tue: ['add', 'de'],
    notier: ['add', 'de'],
    notiere: ['add', 'de'],
    hak: ['complete', 'de'],
    hake: ['complete', 'de'],
    streich: ['complete', 'de'],
    streiche: ['complete', 'de'],
    lösch: ['remove', 'de'],
    lösche: ['remove', 'de'],
    entfern: ['remove', 'de'],
    entferne: ['remove', 'de'],
    nimm: ['remove', 'de'],
    was: ['read', 'de'],
    lies: ['read', 'de'],
    lese: ['read', 'de'],
    zeig: ['read', 'de'],
    zeige: ['read', 'de'],
    put: ['add', 'en'],
    add: ['add', 'en'],
    write: ['add', 'en'],
    check: ['complete', 'en'],
    tick: ['complete', 'en'],
    cross: ['complete', 'en'],
    remove: ['remove', 'en'],
    delete: ['remove', 'en'],
    take: ['remove', 'en'],
    what: ['read', 'en'],
    "what's": ['read', 'en'],
    whats: ['read', 'en'],
    read: ['read', 'en'],
    show: ['read', 'en'],
    добавь: ['add', 'ru'],
    запиши: ['add', 'ru'],
    внеси: ['add', 'ru'],
    вычеркни: ['complete', 'ru'],
    отметь: ['complete', 'ru'],
    удали: ['remove', 'ru'],
    убери: ['remove', 'ru'],
    что: ['read', 'ru'],
    прочитай: ['read', 'ru'],
    покажи: ['read', 'ru'],
};
/** The verb at the end: "Milch auf die Einkaufsliste setzen". */
const LIST_INFINITIVES: Record<string, ListCommand['action']> = {
    setzen: 'add',
    schreiben: 'add',
    packen: 'add',
    hinzufügen: 'add',
    streichen: 'complete',
    abhaken: 'complete',
    löschen: 'remove',
    entfernen: 'remove',
};
/** Belongs to the verb ("füge … hinzu", "hake … ab", "cross … off"), at the end or before the list. */
const LIST_PARTICLES = new Set(['hinzu', 'dazu', 'drauf', 'ab', 'runter', 'weg', 'raus', 'off']);
/** What may stand in a question for the whole list besides the list: "Was steht denn alles auf der Einkaufsliste?" */
const LIST_READ_WORDS = new Set(
    (
        'steht stehen ist sind haben wir alles denn noch gerade aktuell heute jetzt so mir uns bitte mal vor ' +
        'auf der die dem den meiner unserer meine unsere is are do we have all still me us out aloud please on the my our ' +
        'у нас есть сейчас мне нам в из на мой моём наш нашем весь'
    ).split(' '),
);
const LIST_PREPOSITIONS = new Set(['auf', 'zu', 'zur', 'zum', 'von', 'vom', 'aus', 'on', 'onto', 'to', 'from', 'off']);
const LIST_PREPOSITIONS_RU = new Set(['в', 'из', 'на', 'со', 'с']);
const LIST_DETERMINERS = new Set(
    'der die das den dem meine meiner meinen meinem unsere unserer unseren unserem the my our мой моего наш нашего'.split(
        ' ',
    ),
);
/** Not part of an item: "setze bitte noch die Milch auf …". */
const ITEM_FILLERS = new Set(
    'bitte mal doch noch auch mir uns der die das den please also some the ещё еще'.split(' '),
);
const LIST_WORD = /^(?:[\p{L}\p{N}-]*(?:liste|zettel)|lists?|спис(?:ок|ка|ке|ку))$/u;
const OTHER_LISTS = /^(?:play|wiedergabe|musik|titel|warte|kontakt|sender)-?liste$/u;
const SHOPPING_LIST = /einkauf|shopping|grocer|покуп/iu;

/** The texts of a `list.getItems` answer that are not done. */
export function openItems(answer: unknown): string[] {
    const items = (answer as { items?: unknown } | null)?.items;
    return (Array.isArray(items) ? items : [])
        .filter((i: { text?: unknown; done?: unknown } | null) => i && typeof i.text === 'string' && i.done !== true)
        .map((i: { text: string }) => i.text.trim())
        .filter(Boolean);
}

/** "Milch, Brot und 1,5 l Saft" → three items. */
function splitItems(tokens: Word[]): string[] {
    const items: string[] = [];
    let current: Word[] = [];
    const flush = (): void => {
        let a = 0;
        while (a < current.length && ITEM_FILLERS.has(current[a].low)) {
            a++;
        }
        const item = join(current.slice(a))
            .replace(/^["'„“”«:]+|["'“”».!?;:,]+$/gu, '')
            .trim();
        if (item) {
            items.push(item);
        }
        current = [];
    };
    for (const token of tokens) {
        if (['und', 'and', 'и'].includes(token.low)) {
            flush();
            continue;
        }
        current.push(token);
        if (token.raw.endsWith(',')) {
            flush();
        }
    }
    flush();
    return items;
}

/**
 * "Setze Milch und Brot auf die Einkaufsliste", "Was steht auf der Einkaufsliste?", "Streich Milch von der Liste", "Put
 * milk on the shopping list", "Добавь молоко в список покупок". Null without a list and a matching verb, and when the
 * sentence goes on after the list ("… und mach das Licht aus").
 */
export function parseListCommand(text: string): ListCommand | null {
    // split at the spaces only: "1,5 l" and "3,5%" stay as said
    const w = trimPolite(
        text
            .trim()
            .split(/\s+/)
            .map(raw => ({
                raw,
                low: raw
                    .toLowerCase()
                    .replace(/’/g, "'")
                    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''),
            }))
            .filter(x => x.low),
    );
    const at = w.findIndex(x => LIST_WORD.test(x.low) && !OTHER_LISTS.test(x.low));
    if (at < 1) {
        return null;
    }
    const verb = LIST_VERBS[w[0].low];
    const infinitive = verb ? undefined : LIST_INFINITIVES[w[w.length - 1].low];
    if (!verb && !infinitive) {
        return null;
    }
    const [said, language] = verb || [infinitive!, 'de' as const];
    let action = said;
    const listWord = w[at].low;

    // the words of the list: back to its preposition or article ("on the shopping list"), one word in German
    let start = at;
    if (language === 'en') {
        while (start > 1 && !LIST_PREPOSITIONS.has(w[start - 1].low) && !LIST_DETERMINERS.has(w[start - 1].low)) {
            start--;
        }
    }
    let name = language === 'ru' || listWord === 'liste' ? '' : join(w.slice(start, at + 1));
    let end = at + 1;
    if (language === 'ru' && /^покуп/u.test(w[end]?.low || '')) {
        name = 'список покупок';
        end++;
    }
    const determiner = w[start - 1].low;
    while (start > 1 && LIST_DETERMINERS.has(w[start - 1].low)) {
        start--;
    }
    const prepositions = language === 'ru' ? LIST_PREPOSITIONS_RU : LIST_PREPOSITIONS;
    const hasPreposition = start > 0 && prepositions.has(w[start - 1].low);
    const preposition = hasPreposition ? w[start - 1].low : '';
    if (hasPreposition) {
        start--;
    }
    name = name.replace(/[^\p{L}\p{N}]+$/u, '');
    if (/^(?:the )?list$/i.test(name)) {
        name = '';
    }

    const from = verb ? 1 : 0;
    let before = w.slice(from, start);
    let after = w.slice(end, infinitive ? -1 : undefined);
    if (action === 'read') {
        const rest = [...before, ...after];
        // "Zeige …" and "Lies …" name the list itself, "Was …" needs "auf"
        const question = ['was', 'what', "what's", 'whats', 'что'].includes(w[0].low);
        return rest.every(x => LIST_READ_WORDS.has(x.low)) && (!question || hasPreposition)
            ? { action, items: [], list: name, language }
            : null;
    }
    // "füge der Einkaufsliste Milch hinzu" has no preposition
    const dative = /^(?:füge?|hinzufügen)$/.test(verb ? w[0].low : w[w.length - 1].low);
    if (!hasPreposition && !(dative && /^(?:der|dem|meine[rm]|unsere[rm])$/.test(determiner))) {
        return null;
    }
    if (/^nimm$/.test(w[0].low) && preposition === 'auf') {
        action = 'add';
    }
    // "check what is on the list" ticks nothing off, and nothing is added "from" a list
    if (
        (/^(?:check|tick|cross)$/.test(w[0].low) && !w.some(x => x.low === 'off')) ||
        (action === 'add' && ['von', 'vom', 'aus', 'from', 'off', 'из', 'с', 'со'].includes(preposition))
    ) {
        return null;
    }
    while (after.length && LIST_PARTICLES.has(after[after.length - 1].low)) {
        after = after.slice(0, -1);
    }
    while (before.length && LIST_PARTICLES.has(before[before.length - 1].low)) {
        before = before.slice(0, -1);
    }
    // "take milk off the list", "check off milk"
    if (before.length && LIST_PARTICLES.has(before[0].low)) {
        before = before.slice(1);
    }
    let items = splitItems(before);
    if (!items.length) {
        items = splitItems(after);
    } else if (after.length) {
        // "auf die Liste Baumarkt": the name behind; anything else is a second request
        if (listWord !== 'liste' || after.length > 3 || after.some(x => ['und', 'and', 'dann'].includes(x.low))) {
            return null;
        }
        name = join(after).replace(/[^\p{L}\p{N}]+$/u, '');
    }
    return items.length ? { action, items, list: name, language } : null;
}

/**
 * The list a request means. The same name on two instances is the first one. "The list" and the shopping list are also
 * found under another name: the list its adapter marks as `default`, else one named like a shopping list, else the only
 * one.
 *
 * @param lists the lists of `list.getLists`, in the order of the instances
 * @param said as said, '' = "the list"
 * @returns the list, several to ask back, or none when nothing fits
 */
export function pickList<T extends { id: string; name: string; raw?: Record<string, unknown> }>(
    lists: T[],
    said: string,
): T[] {
    const stem = said.replace(/[\s-]*(?:liste|zettel|list)$/iu, '');
    const hits = pickNamed(lists, said);
    const named = hits.length || !stem ? hits : pickNamed(lists, stem);
    if (named.length) {
        return named.every(l => l.name.toLowerCase() === named[0].name.toLowerCase()) ? [named[0]] : named;
    }
    if (said && !SHOPPING_LIST.test(said)) {
        return [];
    }
    const usual = lists.find(l => l.raw?.default === true) || lists.find(l => SHOPPING_LIST.test(l.name));
    return usual ? [usual] : lists;
}

// ── Replies ─────────────────────────────────────────────────────────────────

export type QuickReplyKey =
    | 'calling'
    | 'callFailed'
    | 'unknownCallee'
    | 'whichCallee'
    | 'showing'
    | 'showFailed'
    | 'unknownScreen'
    | 'whichScreen'
    | 'cannotShow'
    | 'pictureSent'
    | 'pictureFailed'
    | 'unknownCamera'
    | 'whichCamera'
    | 'unknownRecipient'
    | 'noControl'
    | 'listAdded'
    | 'listHasAlready'
    | 'listItems'
    | 'listEmpty'
    | 'listDone'
    | 'listNotOn'
    | 'listFailed'
    | 'whichItem'
    | 'unknownList'
    | 'whichList';

export interface QuickReplyValues {
    name?: string;
    what?: string;
    names?: string[];
    error?: string;
    /** Gender of the voice: «отправила» or «отправил» ('' = female) */
    gender?: VoiceGender | '';
}

const OR: Record<QuickLanguage, string> = { de: 'oder', en: 'or', ru: 'или' };
const AND: Record<QuickLanguage, string> = { de: 'und', en: 'and', ru: 'и' };

const list = (lang: QuickLanguage, names: string[] = [], and = OR[lang]): string => {
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} ${and} ${names[names.length - 1]}` : names[0] || '';
};

/** The answer of a quick command, in the language of the question. */
export function quickReply(language: string, key: QuickReplyKey, v: QuickReplyValues = {}): string {
    const lang: QuickLanguage = language === 'de' || language === 'ru' ? language : 'en';
    const n = v.name || '';
    const what = v.what || '';
    const names = list(lang, v.names);
    const known = names
        ? lang === 'de'
            ? ` Ich kenne: ${names}.`
            : lang === 'ru'
              ? ` Есть: ${names}.`
              : ` I know: ${names}.`
        : '';
    const all = list(lang, v.names, AND[lang]);
    const several = (v.names?.length || 0) > 1;
    const err = v.error ? `: ${v.error}` : '.';
    const texts: Record<QuickLanguage, Record<QuickReplyKey, string>> = {
        de: {
            calling: `Ich rufe ${n} an.`,
            callFailed: `Der Anruf bei ${n} ging nicht${err}`,
            unknownCallee: `Ich kenne ${n} nicht.${known}`,
            whichCallee: `Wen meinst du: ${names}?`,
            showing: `Ich zeige ${what} auf ${n}.`,
            showFailed: `${n} hat ${what} nicht gezeigt${err}`,
            unknownScreen: `Den Bildschirm ${n} kenne ich nicht.${known}`,
            whichScreen: `Auf welchem Bildschirm: ${names}?`,
            cannotShow: `${n} kann das nicht zeigen.`,
            pictureSent: `Ich habe ${n || 'dir'} das Bild von ${what} geschickt.`,
            pictureFailed: `Das Bild von ${what} kam nicht${err}`,
            unknownCamera: `Die Kamera ${n} kenne ich nicht.${known}`,
            whichCamera: `Welche Kamera meinst du: ${names}?`,
            unknownRecipient: `An ${n} kann ich nichts schicken.${known}`,
            noControl: 'Das Steuern von Geräten ist in den Einstellungen nicht erlaubt.',
            listAdded: `Ich habe ${all} auf die Liste gesetzt.`,
            listHasAlready: `${all} ${several ? 'stehen' : 'steht'} schon auf der Liste.`,
            listItems: `Auf der Liste ${several ? 'stehen' : 'steht'}: ${all}.`,
            listEmpty: 'Die Liste ist leer.',
            listDone: `Ich habe ${all} von der Liste gestrichen.`,
            listNotOn: `${all} ${several ? 'stehen' : 'steht'} nicht auf der Liste.`,
            listFailed: `Das ging mit der Liste nicht${err}`,
            whichItem: `Was meinst du: ${names}?`,
            unknownList: `Die Liste ${n} kenne ich nicht.${known}`,
            whichList: `Welche Liste meinst du: ${names}?`,
        },
        en: {
            calling: `Calling ${n}.`,
            callFailed: `The call to ${n} did not work${err}`,
            unknownCallee: `I don't know ${n}.${known}`,
            whichCallee: `Whom do you mean: ${names}?`,
            showing: `Showing ${what} on ${n}.`,
            showFailed: `${n} did not show ${what}${err}`,
            unknownScreen: `I don't know the screen ${n}.${known}`,
            whichScreen: `On which screen: ${names}?`,
            cannotShow: `${n} cannot show that.`,
            pictureSent: `I sent ${n || 'you'} the picture of ${what}.`,
            pictureFailed: `The picture of ${what} did not come${err}`,
            unknownCamera: `I don't know the camera ${n}.${known}`,
            whichCamera: `Which camera do you mean: ${names}?`,
            unknownRecipient: `I cannot send anything to ${n}.${known}`,
            noControl: 'Controlling devices is not allowed in the settings.',
            listAdded: `I put ${all} on the list.`,
            listHasAlready: `${all} ${several ? 'are' : 'is'} already on the list.`,
            listItems: `On the list: ${all}.`,
            listEmpty: 'The list is empty.',
            listDone: `I took ${all} off the list.`,
            listNotOn: `${all} ${several ? 'are' : 'is'} not on the list.`,
            listFailed: `That did not work with the list${err}`,
            whichItem: `Which one do you mean: ${names}?`,
            unknownList: `I don't know the list ${n}.${known}`,
            whichList: `Which list do you mean: ${names}?`,
        },
        ru: {
            calling: `Звоню: ${n}.`,
            callFailed: `Позвонить (${n}) не получилось${err}`,
            unknownCallee: `Не знаю, кто такой ${n}.${known}`,
            whichCallee: `Кого ты имеешь в виду: ${names}?`,
            showing: `Показываю ${what} на экране ${n}.`,
            showFailed: `Экран ${n} не показал ${what}${err}`,
            unknownScreen: `Экран ${n} мне неизвестен.${known}`,
            whichScreen: `На каком экране: ${names}?`,
            cannotShow: `${n} не умеет это показывать.`,
            pictureSent: `${v.gender === 'male' ? 'Отправил' : 'Отправила'} ${n ? `(${n})` : 'тебе'} снимок: ${what}.`,
            pictureFailed: `Снимок (${what}) не пришёл${err}`,
            unknownCamera: `Камера ${n} мне неизвестна.${known}`,
            whichCamera: `Какую камеру ты имеешь в виду: ${names}?`,
            unknownRecipient: `Не могу ничего отправить: ${n}.${known}`,
            noControl: 'Управление устройствами запрещено в настройках.',
            listAdded: `Записано в список: ${all}.`,
            listHasAlready: `Уже есть в списке: ${all}.`,
            listItems: `В списке: ${all}.`,
            listEmpty: 'Список пуст.',
            listDone: `Вычеркнуто из списка: ${all}.`,
            listNotOn: `В списке нет: ${all}.`,
            listFailed: `Со списком не получилось${err}`,
            whichItem: `Что ты имеешь в виду: ${names}?`,
            unknownList: `Список ${n} мне неизвестен.${known}`,
            whichList: `Какой список ты имеешь в виду: ${names}?`,
        },
    };
    return texts[lang][key];
}
