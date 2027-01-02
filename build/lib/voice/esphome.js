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
exports.EsphomeSatellites = exports.TIMER_EVENT = exports.ESPHOME_ESP32 = exports.ESPHOME_ACTIVE_WAKE_WORDS = exports.DIALOG_IDLE_MS = exports.DEFAULT_SPEECH_LEVEL = exports.DEFAULT_PORT = void 0;
exports.yesNoWord = yesNoWord;
exports.confirmAnswerOf = confirmAnswerOf;
exports.displayLanguageOption = displayLanguageOption;
exports.speechLevelOf = speechLevelOf;
exports.esphomeAddress = esphomeAddress;
exports.normalizeMac = normalizeMac;
exports.esphomeDeviceEnabled = esphomeDeviceEnabled;
exports.withEnabledColumn = withEnabledColumn;
exports.readEsphomeRows = readEsphomeRows;
exports.encryptEsphomeRows = encryptEsphomeRows;
exports.activeWakeWordLimit = activeWakeWordLimit;
/**
 * ESPHome voice satellites — the fourth transport, next to the UDP server (`voiceServer.ts`) and the
 * Wyoming endpoint (`wyoming.ts`).
 *
 * Unlike those two, this one is a **client**: an ESPHome voice satellite is a *server* that waits on
 * TCP 6053 for the home-automation controller to connect and drive it. We therefore dial out to each
 * configured device and play the role Home Assistant normally plays. That covers the ThirdReality
 * Voice & Music Assistant (Dev Edition), the Home Assistant Voice PE and any box running
 * OHF-Voice/linux-voice-assistant.
 *
 * Flow for one utterance (verified against the firmware's `src/satellite/Satellite.cpp`):
 *
 *   device  →  VoiceAssistantRequest{start, wake_word_phrase}   wake word fired on the device
 *   we      →  VoiceAssistantResponse{port:0}                   0 = audio over the API, no UDP
 *   we      →  RUN_START, WAKE_WORD_END, STT_START, STT_VAD_START
 *   device  →  VoiceAssistantAudio …                            16 kHz mono s16le, *until told to stop*
 *   we      →  STT_VAD_END                                      ← the device has no VAD of its own
 *   we      →  STT_END{text}, INTENT_START, INTENT_END, TTS_START{text}, TTS_END{url}, RUN_END
 *   device  →  fetches the URL over HTTP, plays it, VoiceAssistantAnnounceFinished
 *
 * Two consequences shape this file: end-of-speech detection is ours (`vad.ts`), and the spoken reply
 * has to be reachable over HTTP (`mediaServer.ts`) rather than streamed down the socket.
 *
 * A satellite may ask for a **second check of its wake word** (a satellite app, against false wakes by the TV):
 *
 *   device  →  VoiceAssistantRequest{start, flags: USE_WAKE_WORD, wake_word_phrase}
 *   we      →  VoiceAssistantResponse{port:0}, RUN_START, WAKE_WORD_START
 *   device  →  VoiceAssistantAudio …   from ~1.5 s *before* its detection, so the wake word is in it; no sound yet
 *   we      →  the start goes through the speech recognition (`wakeCheck.ts`), then either
 *              WAKE_WORD_END, STT_START, STT_VAD_START — now the device acknowledges the wake word — and on as above,
 *              or ERROR{wake-word-timeout}, RUN_END — dropped without a sound
 *
 * The first one also makes the **dialog mode** possible ({@link EsphomeConnection.setDialog}): the device streams as
 * long as we do not end the utterance, so while nobody speaks the detector just starts over, and every reply asks the
 * device to open its microphone again (`continue_conversation`). Talking goes on without a wake word until the mode
 * is switched off, the device is stopped, or nobody said anything for {@link DIALOG_IDLE_MS}.
 */
const net = __importStar(require("node:net"));
const esphomeProto_1 = require("./esphomeProto");
const esphomeNoise_1 = require("./esphomeNoise");
const esphomeEntities_1 = require("./esphomeEntities");
const vad_1 = require("./vad");
const speechAudio_1 = require("./speechAudio");
const replyFormat_1 = require("./replyFormat");
const captures_1 = require("./captures");
const tone_1 = require("./tone");
const wakeCheck_1 = require("./wakeCheck");
const nlu_1 = require("../nlu");
/** `VoiceAssistantEvent` (api.proto) — the subset we emit. */
const EVENT = {
    ERROR: 0,
    RUN_START: 1,
    RUN_END: 2,
    STT_START: 3,
    STT_END: 4,
    INTENT_START: 5,
    INTENT_END: 6,
    TTS_START: 7,
    TTS_END: 8,
    WAKE_WORD_START: 9,
    WAKE_WORD_END: 10,
    STT_VAD_START: 11,
    STT_VAD_END: 12,
};
/** `SubscribeVoiceAssistantRequest.flags`: audio over the API socket instead of a UDP side channel. */
const SUBSCRIBE_API_AUDIO = 1;
/**
 * The same: the device sends the audio from before its wake word, too, and waits for WAKE_WORD_END before it shows that
 * it listens (linux-voice-assistant-cpp, Home Assistant 2026.12). It plays no chirp then. Others ignore the flag.
 */
const SUBSCRIBE_WAKE_WORD_AUDIO = 8;
/** What a recording for the speech recognition keeps from before the wake word was detected, like without the flag. */
const WAKE_PRE_ROLL_MS = 400;
/** What a recording of the wake word keeps from after its detection: the model fires before the word is over. */
const WAKE_POST_ROLL_MS = 500;
/** `VoiceAssistantRequest.flags` (`VoiceAssistantRequestFlag`): the server is to detect — here: check — the wake word. */
const REQUEST_USE_WAKE_WORD = 2;
/**
 * How much of the recording the second check of a wake word hears. The device sends ~1.5 s from before its detection
 * first, all at once; the rest is live, for a wake word the detection fired on before it was over. A recording that
 * ends earlier (the speech ended) is checked at once.
 */
const WAKE_CHECK_MS = 2000;
/** Ends a run whose wake word the check did not confirm. ESPHome takes this code silently: no error sound. */
const WAKE_REJECTED_ERROR = { code: 'wake-word-timeout', message: 'The wake word was not confirmed' };
/** ESPHome voice satellites always capture at 16 kHz mono 16-bit. */
const MIC_SAMPLE_RATE = 16000;
/**
 * Leading audio to keep out of the end-of-speech analysis. These devices acknowledge the wake word
 * with a chirp through their own speaker and hear it back on their own microphone, far louder than
 * the speech that follows. Without this the chirp alone satisfies the detector's speech test — so
 * `sawSpeech` stops meaning "somebody said something" and a false wake is billed to STT — and it
 * drags the noise floor up with it.
 *
 * Measured over four captures from a ThirdReality Voice & Music Assistant (RMS per 50 ms, remarkably
 * repeatable across all four):
 *
 *     ms    0    50   100   150   200   250   300   350   400   450   500   550   600
 *     rms  ~20 ~900 ~11k  ~19k  ~14k  ~1.3k ~990  ~780  ~610  ~370  ~330  ~165  ~180
 *
 * so the chirp is still above the gate at 500 ms and only clears it around 550–600. 600 ms is the
 * smallest value that rejects a chirp-only wake while still detecting the speech in every one of the
 * four captures, with no change to when the utterance closes. Only the analysis skips it: STT gets the audio
 * from 400 ms before the detected speech (`speechAudio.ts`), so a speaker who starts inside this window loses
 * nothing but a late gate open.
 */
const WAKE_CHIRP_MS = 600;
/** When to look whether a stop word was said during the chirp: some quiet after it, so the word is over. */
const LEAD_IN_CHECK_MS = 1200;
/** Default API port of an ESPHome device. */
exports.DEFAULT_PORT = 6053;
/** Keepalive interval; two missed replies count as a dead link. */
const PING_INTERVAL_MS = 20_000;
/** Wait between reconnect attempts. Devices reboot, and a Wi-Fi speaker drops off now and then. */
const RECONNECT_MS = 10_000;
/**
 * Longest wait for the encrypted handshake. The keepalive starts only after it, so a device that took the TCP
 * connection and then went silent (switched off mid-handshake) would otherwise keep it open forever.
 */
const NOISE_HANDSHAKE_MS = 15_000;
/** Give up on a pipeline that produced no audio at all (device wedged mid-stream). */
const PIPELINE_TIMEOUT_MS = 30_000;
/** How long we wait for the device to report that it finished playing before forcing it back to idle. */
const PLAYBACK_TIMEOUT_MS = 60_000;
/**
 * Default lowest RMS that counts as speech (the noise floor can only raise the gate above it). Fits the
 * ThirdReality speaker; quieter microphones get their own value per device ({@link EsphomeDevice.speechLevel}).
 */
exports.DEFAULT_SPEECH_LEVEL = 250;
/**
 * Close the microphone when nobody has started speaking this long after the wake word. Without it a false wake
 * kept the stream open for the full 12 s cap: on a ThirdReality speaker with a custom wake word that was ten
 * times in one night, each 12.6 s of an open mic (and of music ducked, if any played).
 */
const NO_SPEECH_MS = 5000;
/** The same after a follow-up question re-opened the mic: the user may need a moment to think. */
const NO_SPEECH_FOLLOW_UP_MS = 8000;
/** Silence that ends an utterance when the configuration leaves it empty. */
const DEFAULT_SILENCE_MS = 900;
/**
 * After this much speech a pause may be {@link LONG_PAUSE_FACTOR} times as long before the utterance ends: whoever
 * talks that long is dictating a request and pauses to think, while "Licht an" should still close quickly. Field
 * report 2026-11-03: "Я хочу, чтоб ты создал задачу, чтобы утром говорить мне…" was cut off right there.
 */
const LONG_REQUEST_MS = 2500;
const LONG_PAUSE_FACTOR = 1.5;
/**
 * Sound needed before a loud moment counts as speech. On vitanova (2026-11-03) a single 100 ms sound at RMS 197
 * after a false wake opened the gate (threshold 150), and Whisper made "и все просят." of the amplified silence
 * around it. The shortest real answer, "да", lasts about 250 ms.
 */
const MIN_SPEECH_MS = 200;
/**
 * The same for a sound well above the gate. On a ThirdReality speaker (2027-01-01) "Halt!" had 180 ms above the silence
 * level at RMS 2065 (gate 250): the recognition reads it without trouble, but it was dropped as a click.
 */
const MIN_LOUD_SPEECH_MS = 120;
/**
 * Close the utterance when the device stops sending audio without ending the stream. Seen on a ThirdReality
 * speaker: the audio stopped after 2.7 s, and the satellite showed "listening" for the 30 s of
 * {@link PIPELINE_TIMEOUT_MS}. A device streams every few tens of ms while the mic is open.
 */
const STREAM_STALL_MS = 2000;
/** The same before the first audio arrives: a device needs a moment to open the microphone. */
const STREAM_START_MS = 5000;
/** How often a running capture checks for a stalled stream. */
const STALL_CHECK_MS = 250;
/** Silence threshold as a share of the speech threshold — keeps the default pair 250/150. */
const SILENCE_SHARE = 0.6;
/**
 * The firmware answers an ERROR event with a stop request of its own (`signal_stop_`). One arriving this soon after
 * our error belongs to it and needs no reply — the run is already over.
 */
const ERROR_ECHO_MS = 2000;
/**
 * What ends a run that produced no request. Home Assistant sends the same code when the speech recognition finds no
 * text, and the Voice PE firmware deliberately plays no error sound for it.
 */
const NO_TEXT_ERROR = { code: 'stt-no-text-recognized', message: 'No text recognized' };
/**
 * A dropped utterance whose loudest frame reached this share of the speech threshold was probably a voice
 * that was too quiet, not an empty room — worth telling the user where to lower the threshold.
 */
const QUIET_VOICE_SHARE = 0.4;
/**
 * Event entity of a satellite with a screen: the user answered the open question by touch, event type `yes` or `no`.
 * Pressing it is the same as saying "yes"/"no" into the open microphone — no speech recognition to get it wrong
 * (a German "Ja" came back as "Я" once).
 */
const CONFIRM_ENTITY = 'confirm_answer';
/** Select entity of a satellite with a screen: the language of the date and the hints it shows. */
const DISPLAY_LANGUAGE_ENTITY = 'display_language';
/**
 * After a reply that asks something: how long, beyond the reply's own length, the question stays open — the next
 * pipeline the device starts answers it, and so does a yes/no button press. Answering it (by voice or button) closes
 * it earlier. The wake word phrase cannot tell a follow-up from a new request: ESPHome sends the phrase of the last
 * wake word with every request, the follow-up microphone included (field report 2026-11-05).
 */
const QUESTION_OPEN_MS = 30_000;
/**
 * A button press still answers the question this long after the follow-up microphone closed: the firmware may stop
 * the microphone on the press before it reports which button it was.
 */
const CONFIRM_GRACE_MS = 3000;
/**
 * After a button answer: a follow-up microphone the device opens this soon was asked for by the question the button
 * already answered, and is closed at once (unless our reply asked something again).
 */
const IGNORE_FOLLOW_UP_MS = 15_000;
/**
 * Dialog mode: nobody spoke for this much audio — the detector starts over on the audio that keeps coming (no new pipeline,
 * the device does not notice), so its noise floor, its limits and the memory of the recording stay those of a request.
 */
const DIALOG_WINDOW_MS = 10_000;
/** Dialog mode: the longest request. */
const DIALOG_MAX_SPEECH_MS = 20_000;
/** Dialog mode ends by itself when nothing was said for this long. */
exports.DIALOG_IDLE_MS = 5 * 60_000;
/** How often the dialog mode checks whether it ran idle. */
const DIALOG_CHECK_MS = 5000;
/**
 * Dialog mode, nothing recognised (a cough, the TV): a reply of this much silence ends the run and makes the device
 * open its microphone again — an ESPHome device does that only after a reply has played.
 */
const DIALOG_PAUSE_MS = 250;
/**
 * Dialog mode: once its reply has played, the device opens the microphone again by itself (ThirdReality after its
 * "continue conversation delay", 0.5 s by default). Nothing within this time: it does not listen, and the mode goes off
 * — its stop word or a tap ended the reply, or it lost the flag.
 */
const DIALOG_REOPEN_MS = 6000;
/** A reply that ended this much earlier than its length was cut on the device. */
const REPLY_CUT_MS = 500;
/** A clip that ends this fast was not stopped by anybody: the device could not play it. */
const PLAYBACK_FAILED_MS = 300;
/** A device that does not report the end of a clip: it counts as played this long after it should be over. */
const PLAYBACK_GRACE_MS = 3000;
/** The end of a clip reported this soon after another one replaced it is the end of the replaced one. */
const REPLACED_CLIP_MS = 1000;
/** After a ring was cut off: how long to wait for the request a wake word opens (a stop word or a tap opens none). */
const RING_WAKE_MS = 700;
/** A ring counts as going on this long after it last asked for the satellite. */
const RING_ACTIVE_MS = 3000;
/** Silence added to a recording the device cut off in the middle of a word, for the recognition. */
const CUT_TAIL_MS = 500;
/** Quiet after a reply before a ring goes on, so the microphone of a follow-up question can open. */
const RING_RESUME_MS = 1500;
/** "Yes" and "no" as a button answer is passed on: the words of the satellite's language, which pi-agent also takes. */
const YES_NO = {
    en: ['Yes', 'No'],
    de: ['Ja', 'Nein'],
    ru: ['Да', 'Нет'],
    pt: ['Sim', 'Não'],
    nl: ['Ja', 'Nee'],
    fr: ['Oui', 'Non'],
    it: ['Sì', 'No'],
    es: ['Sí', 'No'],
    pl: ['Tak', 'Nie'],
    uk: ['Так', 'Ні'],
    zh: ['是', '不'],
};
/** The word a yes/no button stands for in `language` (ISO 639-1, `zh-cn` too); English for an unknown one. */
function yesNoWord(language, yes) {
    const base = (language || 'en').trim().toLowerCase().split(/[-_]/)[0];
    return (YES_NO[base] ?? YES_NO.en)[yes ? 0 : 1];
}
/** The event type of a {@link CONFIRM_ENTITY} as yes (true) or no (false); null for anything else. */
function confirmAnswerOf(eventType) {
    const type = typeof eventType === 'string' ? eventType.trim().toLowerCase() : '';
    if (type === 'yes' || type === 'confirm') {
        return true;
    }
    if (type === 'no' || type === 'cancel') {
        return false;
    }
    return null;
}
/**
 * Names of the adapter's languages in that language, for a display-language select. `Intl.DisplayNames` covers the
 * rest, but a Node.js built with only English ICU data knows no "Deutsch" or "Русский".
 */
const NATIVE_LANGUAGE_NAMES = {
    en: 'english',
    de: 'deutsch',
    ru: 'русский',
    pt: 'português',
    nl: 'nederlands',
    fr: 'français',
    it: 'italiano',
    es: 'español',
    pl: 'polski',
    uk: 'українська',
    zh: '中文',
};
/**
 * The option of a display-language select that means `language`: its name in that language ("Deutsch"), in English
 * ("German") or its code ("de", "de-DE"), case ignored. Null when the device offers none of them.
 */
function displayLanguageOption(options, language) {
    const code = (language || '').trim().toLowerCase();
    const base = code.split(/[-_]/)[0];
    if (!base) {
        return null;
    }
    const names = new Set([code, base]);
    if (NATIVE_LANGUAGE_NAMES[base]) {
        names.add(NATIVE_LANGUAGE_NAMES[base]);
    }
    for (const locale of [base, 'en']) {
        try {
            const name = new Intl.DisplayNames([locale], { type: 'language' }).of(base);
            if (name) {
                names.add(name.toLocaleLowerCase(locale));
            }
        }
        catch {
            /* not a language code Intl knows */
        }
    }
    const norm = (option) => option.trim().toLocaleLowerCase();
    return (options.find(o => names.has(norm(o))) ??
        options.find(o => norm(o).split(/[-_]/)[0] === base && /^[a-z]{2,3}([-_][a-z0-9]+)?$/.test(norm(o))) ??
        null);
}
/** The configured speech threshold of a device, or 0 for the default. Table cells may arrive as strings. */
function speechLevelOf(device) {
    const level = Math.round(Number(device.speechLevel));
    return Number.isFinite(level) && level > 0 ? level : 0;
}
/** How a configured device is identified: `ip`, or `ip:port` when it does not use the default port. */
function esphomeAddress(device) {
    const ip = (device.ip || '').trim().toLowerCase();
    const port = Number(device.port) || exports.DEFAULT_PORT;
    return port === exports.DEFAULT_PORT ? ip : `${ip}:${port}`;
}
/**
 * A MAC address as twelve lower-case hex digits, '' if it is none. ESPHome writes it with colons in the device info
 * (`A8:E2:91:51:F8:89`) and without in its mDNS announcement (`a8e29151f889`); the ThirdReality announces it with colons.
 */
function normalizeMac(mac) {
    const hex = (typeof mac === 'string' ? mac : '').toLowerCase().replace(/[^0-9a-f]/g, '');
    return hex.length === 12 ? hex : '';
}
/**
 * Whether a row of the table is switched on. Rows from before the column have no `enabled` and are on; a table cell
 * may arrive as a string.
 */
function esphomeDeviceEnabled(device) {
    const enabled = device.enabled;
    return enabled !== false && enabled !== 'false' && enabled !== 0;
}
/**
 * The rows with `enabled: true` added where it is missing, so the checkbox of the table shows them as on; null if
 * every row has it already.
 */
function withEnabledColumn(rows) {
    if (!Array.isArray(rows) || rows.every(row => !row || typeof row !== 'object' || 'enabled' in row)) {
        return null;
    }
    return rows.map(row => (row && typeof row === 'object' && !('enabled' in row) ? { ...row, enabled: true } : row));
}
/** The columns of the table that are stored encrypted (`encryptedNative` in io-package.json). */
const SECRET_COLUMNS = ['password', 'encryptionKey'];
/** Mark of a value encrypted with the system secret of today; the XOR of old installations leaves none. */
const ENCRYPTED_PREFIX = '$/aes-192-cbc:';
/** Whether a stored value is still plain text: from before the columns were encrypted, or saved by an old admin. */
function isPlainSecret(value, codec) {
    if (value.startsWith(ENCRYPTED_PREFIX)) {
        return false;
    }
    if (codec.encrypt('x').startsWith(ENCRYPTED_PREFIX)) {
        return true;
    }
    // An old installation without the mark: "decrypting" plain text gives unprintable characters
    // eslint-disable-next-line no-control-regex
    return /[\x00-\x1f\x7f]/.test(codec.decrypt(value));
}
function mapSecrets(rows, change) {
    return rows.map(row => {
        if (!row || typeof row !== 'object') {
            return row;
        }
        const next = { ...row };
        for (const column of SECRET_COLUMNS) {
            const value = next[column];
            if (typeof value === 'string' && value) {
                next[column] = change(value);
            }
        }
        return next;
    });
}
/**
 * The rows of the table as they are stored, with password and key readable, whether they are stored encrypted or
 * still as plain text. `plain`: at least one is still plain text and has to be written again.
 */
function readEsphomeRows(stored, codec) {
    let plain = false;
    const rows = mapSecrets(Array.isArray(stored) ? stored : [], value => {
        if (isPlainSecret(value, codec)) {
            plain = true;
            return value;
        }
        return codec.decrypt(value);
    });
    return { rows, plain };
}
/** The rows as they have to be stored: password and key encrypted. */
function encryptEsphomeRows(rows, codec) {
    return mapSecrets(rows, value => codec.encrypt(value));
}
/** How many wake words an ESPHome device with microWakeWord listens for at once, although it reports 1. */
exports.ESPHOME_ACTIVE_WAKE_WORDS = 2;
/** `manufacturer` of the device info of the ESPHome firmware on an ESP32, the only chip microWakeWord runs on. */
exports.ESPHOME_ESP32 = 'Espressif';
/**
 * The number of wake words that may be active at once. The ESPHome firmware on an ESP32 (`voice_assistant.cpp`,
 * 2026.10) reports `max_active_wake_words = 1` for microWakeWord, but its `on_set_configuration` enables every id it
 * is sent, and microWakeWord runs all enabled models side by side (like the Home Assistant Voice PE). Two wake words
 * are what a household needs that gives each of its two languages its own one (`wakeWordLanguages`). Every other
 * device keeps what it reports (linux-voice-assistant, ThirdReality and others may really mean 1).
 *
 * @param reported - `max_active_wake_words` of the device
 * @param manufacturer - `manufacturer` of its device info ('' = not known yet)
 */
function activeWakeWordLimit(reported, manufacturer) {
    return reported === 1 && manufacturer === exports.ESPHOME_ESP32 ? exports.ESPHOME_ACTIVE_WAKE_WORDS : reported;
}
/** `VoiceAssistantTimerEvent` in api.proto. */
exports.TIMER_EVENT = { started: 0, updated: 1, cancelled: 2, finished: 3 };
/**
 * All configured ESPHome satellites. Owns one connection per device and offers the same surface the
 * adapter already uses for the UDP server: `devices()` and `announce()`.
 */
class EsphomeSatellites {
    opts;
    connections = [];
    constructor(opts) {
        this.opts = opts;
    }
    async start() {
        for (const device of this.opts.devices) {
            if (!device.ip?.trim()) {
                continue;
            }
            const connection = new EsphomeConnection(device, this.opts);
            this.connections.push(connection);
            connection.start();
        }
        if (!this.connections.length) {
            this.opts.log.warn('ESPHome satellites enabled, but no device addresses are configured.');
        }
        return Promise.resolve();
    }
    async stop() {
        await Promise.all(this.connections.map(c => c.stop()));
        this.connections.length = 0;
    }
    /** Device names of the satellites currently connected. */
    devices() {
        return this.connections.filter(c => c.online).map(c => c.deviceName);
    }
    /** MAC address of the device of a table row (`esphomeAddress`), once it connected; '' before. */
    macOf(address) {
        return this.connections.find(c => c.address === address)?.mac || '';
    }
    /** Wake-word configuration of one connected satellite, or null if it is unknown/offline. */
    wakeWords(device) {
        return this.connections.find(c => c.online && c.deviceName === device)?.wakeWordConfig ?? null;
    }
    /**
     * Choose which wake words listen on one satellite. Ids come from {@link WakeWordConfig.available};
     * the device stores the selection itself, so it survives a restart of the adapter.
     *
     * @param device device name
     * @param ids wake-word ids to listen for
     * @param onAnswer gets the configuration the device answers with (null: the connection dropped before)
     * @returns false when the satellite is not connected
     */
    setWakeWords(device, ids, onAnswer) {
        const target = this.connections.find(c => c.online && c.deviceName === device);
        if (!target) {
            return false;
        }
        target.setWakeWords(ids, onAnswer);
        return true;
    }
    /**
     * Offer the current custom wake words to every connected satellite again — after one was uploaded
     * or deleted. Each device answers with its new configuration (→ `onWakeWords`).
     */
    refreshWakeWords() {
        const online = this.connections.filter(c => c.online);
        online.forEach(c => c.requestWakeWordConfig());
        return online.length;
    }
    /** Everything one satellite exposes besides the voice pipeline (gain, noise suppression, …). */
    entities(device) {
        return this.connections.find(c => c.online && c.deviceName === device)?.entities.list() ?? [];
    }
    /**
     * Write one of those entities. Returns false when the satellite is offline, the entity is unknown
     * or read-only, or the value is not one the device accepts.
     */
    setEntity(device, objectId, value) {
        const target = this.connections.find(c => c.online && c.deviceName === device);
        return target ? target.setEntity(objectId, value) : false;
    }
    /**
     * Absolute URL of a path on our media server (a live stream) with a host `device` can reach — the local end of
     * its connection unless a media host is configured. null when it is offline.
     */
    mediaUrl(device, path) {
        const target = this.connections.find(c => c.online && c.deviceName === device);
        return target ? target.mediaUrl(path) : null;
    }
    /**
     * Switch the dialog mode of one satellite: after every reply it listens again without a wake word. Switched on
     * while the satellite is idle, `open` is played and the microphone opens after it (a request in progress re-opens
     * it with its reply). False when the satellite is not connected.
     */
    setDialog(device, on, open) {
        const target = this.connections.find(c => c.online && c.deviceName === device);
        if (!target) {
            return false;
        }
        target.setDialog(on, 'command', open);
        return true;
    }
    /** Whether a satellite is in dialog mode. */
    dialog(device) {
        return !!this.connections.find(c => c.online && c.deviceName === device)?.dialog;
    }
    /**
     * Mirror an assistant timer onto the satellites so they can show it on their own LED ring and ring
     * it themselves. `device` null broadcasts. Returns how many devices were told.
     */
    timerEvent(device, event) {
        const targets = this.connections.filter(c => c.online && (!device || c.deviceName === device));
        targets.forEach(c => c.sendTimerEvent(event));
        return targets.length;
    }
    /**
     * Play a ready PCM buffer on one satellite (by device name) or all of them. Returns how many
     * devices it was handed to.
     *
     * With `startConversation` the device opens its microphone as soon as the clip has played, without
     * a wake word — that is how a question gets its answer (see `PendingQuestions`).
     */
    async announce(device, pcm, sampleRate, startConversation = false) {
        const targets = this.connections.filter(c => c.online && (!device || c.deviceName === device));
        if (!targets.length) {
            return 0;
        }
        await Promise.all(targets.map(c => c
            .announce(pcm, sampleRate, startConversation, '', true, true)
            .catch(e => this.opts.log.warn(`announce to ${c.deviceName} failed: ${e.message}`))));
        return targets.length;
    }
    /**
     * Play one clip of a ringing timer or alarm on one satellite and wait for its end. Unlike {@link announce} it never
     * interrupts: an announcement ends the request a device is recording, so a sound repeated every second would leave
     * no chance to say "stop".
     */
    async ring(device, pcm, sampleRate) {
        const connection = this.connections.find(c => c.online && c.deviceName === device);
        return connection ? connection.ring(pcm, sampleRate) : 'failed';
    }
    /** Cut off the ring clip playing on a satellite (stopped in the chat or by a script). */
    async silenceRing(device) {
        await this.connections.find(c => c.online && c.deviceName === device)?.silenceRing();
    }
}
exports.EsphomeSatellites = EsphomeSatellites;
/** One satellite: socket lifecycle, handshake, and the voice pipeline. */
class EsphomeConnection {
    opts;
    /** Device name as reported by the device; falls back to its address until the handshake answers. */
    deviceName;
    online = false;
    /** Last wake-word configuration the device reported; null until the handshake answers. */
    wakeWordConfig = null;
    /**
     * Language of the conversation going on ({@link EsphomeSatellitesOptions.wakeWordLanguage}); '' = `language`.
     * Set by the wake word that starts a conversation; its follow-ups (a question asked, dialog mode) keep it.
     * Back to '' for a microphone without a wake word outside a conversation, when dialog mode ends, and for a
     * question or dialog mode started from ioBroker: those are spoken in the voice language.
     */
    conversationLanguage = '';
    /**
     * Purpose of the conversation going on ({@link EsphomeSatellitesOptions.wakeWordPurpose}): set and kept like
     * {@link conversationLanguage}. `chat` = a wake word for free questions only.
     */
    conversationPurpose = 'home';
    /** `manufacturer` of the device info: "Espressif" = the ESPHome firmware on an ESP32 ({@link activeWakeWordLimit}) */
    manufacturer = '';
    /** The raised wake word limit was logged (once per device) */
    limitLogged = false;
    /**
     * Phrase of the last pipeline start. ESPHome never clears it: a follow-up carries the phrase of the wake word
     * before it. A different phrase is therefore a wake word just said.
     */
    lastWakePhrase = '';
    /**
     * One entry per configuration request in flight, in send order (the device answers each one, in
     * order). The read-back is the only failure signal the device gives.
     */
    configChecks = [];
    /** {@link WakeWordConfig.ownWords} of the last answer — kept for answers to requests without offers. */
    previousOwnWords;
    /** Everything else the device exposes — rebuilt from scratch on every reconnect. */
    entities = new esphomeEntities_1.EntityRegistry();
    host;
    port;
    room;
    socket = null;
    rx = Buffer.alloc(0);
    pingTimer = null;
    handshakeTimer = null;
    reconnectTimer = null;
    missedPings = 0;
    stopping = false;
    capture = null;
    playbackTimer = null;
    /** The clip playing now, a reply or an announcement; null once the device reported its end. */
    playback = null;
    /** When a clip replaced one that was still playing, 0 = the end of that one was reported. */
    replacedAt = 0;
    /** When the last clip that was no ring ended. */
    spokeAt = 0;
    /** When a ring last wanted to play here, and when the device ended a conversation during one. */
    ringAskedAt = 0;
    ringStoppedAt = 0;
    password;
    /** The configured encryption key ('' = plain text) and, once checked in {@link start}, its bytes. */
    encryptionKey;
    psk = null;
    /** Noise session of the current connection; null = plain text. */
    noise = null;
    /** Last error of the encrypted transport: a wrong key is logged as a warning once, not on every reconnect. */
    lastNoiseError = '';
    /** Configured speech threshold, 0 = {@link DEFAULT_SPEECH_LEVEL}. */
    speechLevel;
    /** `ip`, or `ip:port` for another port than the default — how the adapter recognises the table row. */
    address;
    /** MAC address from the device info ({@link normalizeMac}), '' until the device answered once. */
    mac = '';
    /** The device's friendly name, for entities without a name of their own. */
    friendlyName = '';
    /**
     * Number of the current pipeline run. A run whose number is no longer current was ended — the device asked to
     * stop, started over, or went away — and whatever STT, answer or TTS is still in flight for it stays silent.
     */
    run = 0;
    /** From RUN_START until we sent RUN_END: the device waits for that RUN_END. */
    runOpen = false;
    /** When we last sent an ERROR event (see {@link ERROR_ECHO_MS}). */
    errorSentAt = 0;
    /** The reply format last reported in the log, to log it again only when it changes. */
    loggedFormat = '';
    /**
     * The last reply asked something (`continue_conversation`, or an announcement with `start_conversation`): until
     * when the next request of the device, or a yes/no button press, answers it. 0 = no open question.
     */
    questionUntil = 0;
    /** After a button answer: until when a follow-up microphone is the stale one of the answered question. */
    ignoreFollowUpUntil = 0;
    /** When a yes/no button press last answered a question. */
    buttonAt = 0;
    /** When the device last asked to stop (`VoiceAssistantRequest{start:false}`). */
    stoppedAt = 0;
    /** The display language was compared with ours since the last connect. */
    displayLanguageChecked = false;
    /** Dialog mode: every reply opens the microphone again, see {@link setDialog}. */
    dialogOn = false;
    /** Dialog mode: when something was last recognised (or the mode was switched on). */
    dialogHeardAt = 0;
    dialogTimer = null;
    /** Dialog mode: when the last reply went out (0 = none pending) and how long it is. */
    dialogReplyAt = 0;
    dialogReplyMs = 0;
    /** Dialog mode: waits for the device to listen again after its reply, see {@link onReplyPlayed}. */
    dialogReopenTimer = null;
    constructor(device, opts) {
        this.opts = opts;
        this.host = device.ip.trim();
        this.port = Number(device.port) || exports.DEFAULT_PORT;
        this.room = (device.room || '').trim();
        this.password = device.password || '';
        this.encryptionKey = (device.encryptionKey || '').trim();
        this.speechLevel = speechLevelOf(device);
        this.address = esphomeAddress(device);
        this.deviceName = this.host;
    }
    // ── lifecycle ───────────────────────────────────────────────────────────────────────────────────
    start() {
        if (this.encryptionKey) {
            try {
                this.psk = (0, esphomeNoise_1.parseNoiseKey)(this.encryptionKey);
            }
            catch (e) {
                this.opts.log.error(`ESPHome ${this.host}: ${e.message}`);
                return;
            }
        }
        this.connect();
    }
    async stop() {
        this.stopping = true;
        this.clearTimers();
        this.abortCapture();
        const socket = this.socket;
        this.socket = null;
        if (socket) {
            try {
                socket.write(this.frame(new esphomeProto_1.pb.DisconnectRequest()));
            }
            catch {
                /* socket already gone (or the noise handshake unfinished) — nothing to say goodbye on */
            }
            socket.destroy();
        }
        this.setOffline();
        return Promise.resolve();
    }
    connect() {
        if (this.stopping) {
            return;
        }
        this.rx = Buffer.alloc(0);
        this.missedPings = 0;
        // The device re-announces everything after a reconnect, and the keys are not stable across
        // reboots, so starting from a clean slate is the only safe option.
        this.entities.clear();
        this.dropConfigChecks();
        this.displayLanguageChecked = false;
        const noise = this.psk ? new esphomeNoise_1.NoiseClient(this.psk) : null;
        this.noise = noise;
        const socket = net.createConnection({ host: this.host, port: this.port }, () => {
            this.opts.log.debug(`ESPHome ${this.host}:${this.port} connected${noise ? ' (encrypted)' : ''}`);
            if (noise) {
                socket.write(noise.start()); // the API handshake follows in onData, once the device answered
                const ms = this.opts.handshakeTimeoutMs || NOISE_HANDSHAKE_MS;
                this.handshakeTimer = setTimeout(() => {
                    this.handshakeTimer = null;
                    if (this.socket === socket && !noise.ready) {
                        this.noiseProblem(`no answer to the encrypted handshake within ${ms / 1000} s`);
                        socket.destroy();
                    }
                }, ms);
                this.handshakeTimer.unref();
            }
            else {
                this.handshake();
            }
        });
        this.socket = socket;
        socket.setNoDelay(true);
        socket.on('data', data => this.onData(data));
        socket.on('error', e => {
            // A satellite that is switched off is normal, so this is not an error-level event.
            this.opts.log.debug(`ESPHome ${this.host}: ${e.message}`);
        });
        socket.on('close', () => {
            if (this.socket === socket) {
                this.socket = null;
                this.onDisconnected();
            }
        });
    }
    onDisconnected() {
        this.clearTimers();
        this.abortCapture();
        this.endPlayback('replaced');
        // A reply still being worked out must not land on the next connection, in the middle of another run.
        this.run++;
        this.runOpen = false;
        this.questionUntil = 0;
        this.ignoreFollowUpUntil = 0;
        this.setDialog(false, 'offline');
        if (this.online) {
            this.opts.log.info(`ESPHome satellite offline: ${this.deviceName}`);
        }
        this.setOffline();
        this.scheduleReconnect();
    }
    scheduleReconnect() {
        if (this.stopping || this.reconnectTimer) {
            return;
        }
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.connect();
        }, RECONNECT_MS);
        this.reconnectTimer.unref();
    }
    clearTimers() {
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
        this.clearHandshakeTimer();
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        if (this.playbackTimer) {
            clearTimeout(this.playbackTimer);
            this.playbackTimer = null;
        }
        if (this.dialogTimer) {
            clearInterval(this.dialogTimer);
            this.dialogTimer = null;
        }
        this.cancelDialogReopen();
    }
    clearHandshakeTimer() {
        if (this.handshakeTimer) {
            clearTimeout(this.handshakeTimer);
            this.handshakeTimer = null;
        }
    }
    /** A problem of the encrypted transport: a warning the first time, then debug — the reconnect would repeat it forever. */
    noiseProblem(error) {
        if (error !== this.lastNoiseError) {
            this.lastNoiseError = error;
            this.opts.log.warn(`ESPHome ${this.host}: ${error}`);
        }
        else {
            this.opts.log.debug(`ESPHome ${this.host}: ${error}`);
        }
    }
    setOffline() {
        this.dropConfigChecks();
        if (this.online) {
            this.online = false;
            this.opts.onStatus?.(this.deviceName, this.room, 'offline', this.address);
        }
    }
    /** Forget the configuration requests in flight: their answers will not come over this connection. */
    dropConfigChecks() {
        const pending = this.configChecks;
        this.configChecks = [];
        pending.forEach(c => c.done?.(null));
    }
    status(state) {
        this.opts.onStatus?.(this.deviceName, this.room, state, this.address);
    }
    // ── protocol plumbing ───────────────────────────────────────────────────────────────────────────
    send(message) {
        const socket = this.socket;
        if (!socket || socket.destroyed) {
            return;
        }
        try {
            socket.write(this.frame(message));
        }
        catch (e) {
            this.opts.log.debug(`ESPHome ${this.deviceName}: send failed — ${e.message}`);
        }
    }
    /** One message as a frame of the transport in use. */
    frame(message) {
        return this.noise ? this.noise.encode(message) : (0, esphomeProto_1.encode)(message);
    }
    onData(data) {
        this.rx = this.rx.length ? Buffer.concat([this.rx, data]) : data;
        let frames;
        let handshakeDone = false;
        try {
            if (this.noise) {
                ({ frames, rest: this.rx, handshakeDone } = this.noise.decode(this.rx));
            }
            else {
                ({ frames, rest: this.rx } = (0, esphomeProto_1.decode)(this.rx));
            }
        }
        catch (e) {
            const error = e.message;
            if (this.noise) {
                this.noiseProblem(error);
            }
            else {
                this.opts.log.error(`ESPHome ${this.deviceName}: ${error}`);
            }
            this.socket?.destroy();
            return;
        }
        if (handshakeDone && this.noise) {
            this.clearHandshakeTimer();
            this.lastNoiseError = '';
            const name = this.noise.serverName;
            this.opts.log.debug(`ESPHome ${this.host}: encrypted session with ${name || 'the device'}`);
            if (name && this.deviceName !== this.host && name !== this.deviceName) {
                this.opts.log.debug(`ESPHome ${this.host}: the device calls itself ${name}, not ${this.deviceName}`);
            }
            this.handshake();
        }
        for (const frame of frames) {
            if (frame.error) {
                this.opts.log.debug(`ESPHome ${this.deviceName}: cannot parse ${frame.name}`);
                continue;
            }
            if (!frame.name || !frame.message) {
                continue; // unknown id — already skipped by its declared length
            }
            try {
                this.onMessage(frame.name, frame.message, frame.payload);
            }
            catch (e) {
                this.opts.log.warn(`ESPHome ${this.deviceName}: ${frame.name} handler failed — ${e.message}`);
            }
        }
    }
    handshake() {
        const hello = new esphomeProto_1.pb.HelloRequest();
        hello.setClientInfo('ioBroker.assistant');
        hello.setApiVersionMajor(1);
        hello.setApiVersionMinor(10);
        this.send(hello);
        // ESPHome 2026.1 removed the API password (it authenticates on Hello), but older firmware checks a configured
        // one over the encrypted API too. Plain text sends it always, as it did before; encrypted only when there is
        // one, so a device without a password gets nothing it does not expect.
        if (!this.noise || this.password) {
            const auth = new esphomeProto_1.pb.AuthenticationRequest();
            auth.setPassword(this.password);
            this.send(auth);
        }
        this.send(new esphomeProto_1.pb.DeviceInfoRequest());
        // Ask for the entity announcements *before* subscribing to their states: a state message whose
        // entity we have not seen yet has nothing to attach to and is dropped.
        this.send(new esphomeProto_1.pb.ListEntitiesRequest());
        this.send(new esphomeProto_1.pb.SubscribeStatesRequest());
        const subscribe = new esphomeProto_1.pb.SubscribeVoiceAssistantRequest();
        subscribe.setSubscribe(true);
        subscribe.setFlags(SUBSCRIBE_API_AUDIO | (this.opts.onWakeRecorded ? SUBSCRIBE_WAKE_WORD_AUDIO : 0));
        this.send(subscribe);
        this.requestWakeWordConfig();
        this.pingTimer = setInterval(() => {
            if (++this.missedPings > 2) {
                this.opts.log.info(`ESPHome ${this.deviceName}: no reply to keepalive — reconnecting`);
                this.socket?.destroy();
                return;
            }
            this.send(new esphomeProto_1.pb.PingRequest());
        }, PING_INTERVAL_MS);
        this.pingTimer.unref();
    }
    onMessage(name, message, payload) {
        switch (name) {
            case 'HelloResponse': {
                const hello = message;
                this.opts.log.debug(`ESPHome ${this.host}: ${hello.getServerInfo()} (API ${hello.getApiVersionMajor()}.${hello.getApiVersionMinor()})`);
                return;
            }
            case 'AuthenticationResponse':
                if (message.getInvalidPassword()) {
                    this.opts.log.error(`ESPHome ${this.host}: API password rejected — check the device's password in the settings.`);
                    this.socket?.destroy();
                }
                return;
            case 'DeviceInfoResponse': {
                const info = message;
                this.deviceName = info.getName() || this.host;
                this.friendlyName = info.getFriendlyName?.() || info.getName() || '';
                this.manufacturer = info.getManufacturer?.() || '';
                this.mac = normalizeMac(info.getMacAddress?.()) || this.mac;
                this.online = true;
                this.opts.log.info(`ESPHome satellite online: ${this.deviceName} (${info.getModel()}) @ ${this.host}${this.room ? `, room ${this.room}` : ''}`);
                this.status('idle');
                return;
            }
            case 'VoiceAssistantConfigurationResponse': {
                const config = message;
                // A custom wake word the device already downloaded is listed twice: once from its own
                // model folder and once from our offer.
                const seen = new Set();
                const requested = this.configChecks.shift();
                this.wakeWordConfig = {
                    active: config.getActiveWakeWordsList(),
                    available: config
                        .getAvailableWakeWordsList()
                        .map(w => ({
                        id: w.getId(),
                        phrase: w.getWakeWord(),
                        languages: w.getTrainedLanguagesList(),
                    }))
                        .filter(w => !seen.has(w.id) && !!seen.add(w.id)),
                    max: activeWakeWordLimit(config.getMaxActiveWakeWords(), this.manufacturer),
                };
                // The device replaces its offered list with every request and lists what it took; one that lists
                // none of the offered words cannot take them. A request without offers says nothing about that.
                const offered = requested?.offered ?? [];
                const ownWords = offered.length
                    ? offered.some(id => this.wakeWordConfig?.available.some(w => w.id === id))
                    : this.previousOwnWords;
                this.wakeWordConfig.ownWords = ownWords;
                if (ownWords === false && this.previousOwnWords !== false) {
                    this.opts.log.info(`ESPHome ${this.deviceName}: does not take wake words from ioBroker — it lists none of the ` +
                        `offered ones (${offered.join(', ')}), only its own`);
                }
                this.previousOwnWords = ownWords;
                if (this.wakeWordConfig.max !== config.getMaxActiveWakeWords() && !this.limitLogged) {
                    this.limitLogged = true;
                    this.opts.log.info(`ESPHome ${this.deviceName}: allowing ${this.wakeWordConfig.max} active wake words — the firmware ` +
                        `reports ${config.getMaxActiveWakeWords()}, but microWakeWord on an ESP32 runs every one it is sent`);
                }
                const active = this.wakeWordConfig.active.join(', ') || '(none active)';
                const available = this.wakeWordConfig.available.map(w => w.id);
                this.opts.log.info(`ESPHome ${this.deviceName}: wake words ${active}${available.length ? ` (available: ${available.join(', ')})` : ''}`);
                const missing = requested?.check?.filter(id => !this.wakeWordConfig?.active.includes(id)) ?? [];
                if (missing.length) {
                    // The device answers a model it cannot fetch or load with silence, not an error.
                    const why = ownWords === false
                        ? 'The device does not take wake words from ioBroker, only its own.'
                        : `For an uploaded wake word the device must reach ${this.mediaUrl('/')} and the model ` +
                            `must be a microWakeWord .tflite.`;
                    this.opts.log.warn(`ESPHome ${this.deviceName}: could not activate wake word(s) ${missing.join(', ')}. ${why}`);
                }
                this.opts.onWakeWords?.(this.deviceName, this.room, this.wakeWordConfig);
                requested?.done?.(this.wakeWordConfig);
                return;
            }
            case 'VoiceAssistantRequest':
                this.onPipelineRequest(message, (0, esphomeProto_1.wakeWordAudioOf)(payload));
                return;
            case 'VoiceAssistantAudio':
                this.onAudio(message);
                return;
            case 'VoiceAssistantAnnounceFinished':
                if (Date.now() - this.replacedAt < REPLACED_CLIP_MS) {
                    this.replacedAt = 0;
                    return; // the end of the clip that the one playing now replaced
                }
                this.endPlayback('finished');
                if (this.playbackTimer) {
                    clearTimeout(this.playbackTimer);
                    this.playbackTimer = null;
                }
                this.opts.log.debug(`ESPHome ${this.deviceName}: playback finished (success=${message.getSuccess()})`);
                this.status('idle');
                this.onReplyPlayed();
                return;
            case 'PingRequest':
                this.send(new esphomeProto_1.pb.PingResponse());
                return;
            case 'PingResponse':
                this.missedPings = 0;
                return;
            case 'GetTimeRequest': {
                // The device has no RTC and syncs its clock from us — its timer ring depends on it.
                const time = new esphomeProto_1.pb.GetTimeResponse();
                time.setEpochSeconds(Math.floor(Date.now() / 1000));
                this.send(time);
                return;
            }
            case 'DisconnectRequest':
                this.send(new esphomeProto_1.pb.DisconnectResponse());
                this.socket?.destroy();
                return;
            case 'ListEntitiesDoneResponse': {
                const list = this.entities.list();
                if (list.length) {
                    this.opts.log.debug(`ESPHome ${this.deviceName}: ${list.length} entities — ${list.map(e => e.objectId).join(', ')}`);
                }
                this.opts.onEntities?.(this.deviceName, this.room, list);
                return;
            }
            default:
                if ((0, esphomeEntities_1.isListEntityMessage)(name)) {
                    this.entities.addFromAnnouncement(name, message, this.friendlyName);
                }
                else if ((0, esphomeEntities_1.isEntityStateMessage)(name)) {
                    const entity = this.entities.applyState(name, message);
                    if (entity) {
                        this.opts.onEntityState?.(this.deviceName, this.room, entity);
                        this.onEntityChange(entity);
                    }
                }
                return;
        }
    }
    /** Entities of a satellite with a screen that take part in the conversation (see {@link CONFIRM_ENTITY}). */
    onEntityChange(entity) {
        if (entity.objectId === CONFIRM_ENTITY && entity.kind === 'event') {
            this.onConfirmButton(entity.value);
        }
        else if (entity.objectId === DISPLAY_LANGUAGE_ENTITY && entity.kind === 'select') {
            // Once per connect, with the state the device reports on subscribing: a language the user picks on the
            // device afterwards stays until the next connect (a change of the voice language restarts the adapter).
            if (!this.displayLanguageChecked) {
                this.displayLanguageChecked = true;
                this.syncDisplayLanguage(entity);
            }
        }
    }
    /** Show the device's screen in the voice language, if it offers that language. */
    syncDisplayLanguage(entity) {
        const language = this.opts.language;
        if (!language) {
            return;
        }
        const option = displayLanguageOption(entity.options ?? [], language);
        if (!option) {
            this.opts.log.debug(`ESPHome ${this.deviceName}: ${DISPLAY_LANGUAGE_ENTITY} has no option for "${language}" ` +
                `(${(entity.options ?? []).join(', ')})`);
            return;
        }
        if (entity.value === option) {
            return;
        }
        const shown = typeof entity.value === 'string' ? entity.value : '?';
        this.opts.log.info(`ESPHome ${this.deviceName}: display language ${shown} → ${option}`);
        this.setEntity(DISPLAY_LANGUAGE_ENTITY, option);
    }
    /** Whether a yes/no button press now answers a question the last reply asked. */
    questionOpen() {
        return !!this.capture?.answersQuestion || Date.now() < this.questionUntil;
    }
    /**
     * The user pressed yes or no on the device's screen. While a reply waits for an answer that is the answer: the
     * microphone opened for it is closed, the yes or no word goes on as the user's reply (pi-agent decides its
     * confirmation on it like on a spoken one), and the reply to that is announced on this device.
     */
    onConfirmButton(eventType) {
        const yes = confirmAnswerOf(eventType);
        if (yes === null) {
            this.opts.log.debug(`ESPHome ${this.deviceName}: ${CONFIRM_ENTITY} "${String(eventType)}" — not yes/no, ignored`);
            return;
        }
        if (!this.questionOpen()) {
            this.opts.log.debug(`ESPHome ${this.deviceName}: ${CONFIRM_ENTITY} "${yes ? 'yes' : 'no'}" without an open question — ignored`);
            return;
        }
        this.questionUntil = 0;
        // Pressed while the question still played: the device may open the microphone for it afterwards. Not if the
        // microphone is open already (our RUN_END closes it for good), and not if the device just stopped its
        // conversation itself — the firmware does that on the press, which also drops its continue flag.
        const micStillComes = !this.capture && Date.now() - this.stoppedAt >= CONFIRM_GRACE_MS;
        if (this.capture) {
            // A RUN_END while the microphone streams stops it and puts the device back to idle — without the error
            // display an empty recognition would end with.
            this.abortCapture();
            this.event(EVENT.RUN_END);
        }
        // Whatever is still in flight for the question stays silent; so does the follow-up microphone the device may
        // still open for it.
        const run = ++this.run;
        this.buttonAt = Date.now();
        this.ignoreFollowUpUntil = micStillComes ? Date.now() + IGNORE_FOLLOW_UP_MS : 0;
        void this.answerButton(yes, run);
    }
    /** Pass a button answer on and announce the reply (see {@link onConfirmButton}). */
    async answerButton(yes, run) {
        const text = yesNoWord(this.speechLanguage(), yes);
        this.opts.log.info(`ESPHome ${this.deviceName}: answered "${text}" with the button`);
        await this.answerAside(text, run, { button: yes ? 'yes' : 'no' });
    }
    /** Answer something that did not come from a recording of this run: the device is idle, so the reply is announced. */
    async answerAside(text, run, origin) {
        this.status('processing');
        try {
            const answer = (await this.opts.answer(text, {
                device: this.deviceName,
                room: this.room,
                language: this.speechLanguage(),
                purpose: this.conversationPurpose,
                ...origin,
            })).trim();
            if (run !== this.run) {
                return;
            }
            if (!answer) {
                this.status('idle');
                return;
            }
            const followUp = this.opts.expectsFollowUp?.(answer, this.deviceName) === true;
            const ttsStart = Date.now();
            const { pcm, sampleRate, spokenBy } = await this.opts.tts.synthesize(answer, this.speechLanguage());
            if (run !== this.run) {
                return;
            }
            this.opts.onSpoken?.(this.deviceName, {
                ms: Date.now() - ttsStart,
                audioMs: (pcm.length / 2 / sampleRate) * 1000,
                by: spokenBy,
            });
            await this.announce(pcm, sampleRate, followUp, answer);
        }
        catch (e) {
            this.opts.log.warn(`ESPHome ${this.deviceName}: answer to "${text}" failed — ${e.message}`);
            if (run === this.run) {
                this.status('idle');
            }
        }
    }
    /** Write one of the device's entities. See {@link EsphomeSatellites.setEntity}. */
    setEntity(objectId, value) {
        const message = this.entities.command(objectId, value);
        if (!message) {
            const entity = this.entities.get(objectId);
            const known = this.entities
                .list()
                .map(e => e.objectId)
                .join(', ');
            const options = entity?.options
                ? ` (one of: ${entity.options.join(', ')})`
                : entity?.kind === 'text'
                    ? ` (${entity.minLength || 0}–${entity.maxLength ?? '∞'} bytes${entity.pattern ? `, pattern ${entity.pattern}` : ''})`
                    : entity?.kind === 'light'
                        ? ` (on/off${entity.supportsBrightness ? ', brightness 0–100' : ''}${entity.supportsColor ? ', color #rrggbb' : ''}${entity.effects?.length ? `, effect: None, ${entity.effects.join(', ')}` : ''})`
                        : '';
            this.opts.log.warn(entity
                ? `ESPHome ${this.deviceName}: ${JSON.stringify(value)} is not a value "${objectId}" accepts${options}`
                : `ESPHome ${this.deviceName}: no entity "${objectId}" (have: ${known})`);
            return false;
        }
        this.send(message);
        this.opts.log.debug(`ESPHome ${this.deviceName}: ${objectId} := ${JSON.stringify(value)}`);
        return true;
    }
    /** Push one assistant timer to the device so it can show and ring it itself. */
    sendTimerEvent(event) {
        const message = new esphomeProto_1.pb.VoiceAssistantTimerEventResponse();
        message.setEventType(exports.TIMER_EVENT[event.type]);
        message.setTimerId(event.id);
        message.setName(event.name);
        message.setTotalSeconds(Math.max(0, Math.round(event.totalSeconds)));
        message.setSecondsLeft(Math.max(0, Math.round(event.secondsLeft)));
        message.setIsActive(event.active);
        this.send(message);
    }
    // ── voice pipeline ──────────────────────────────────────────────────────────────────────────────
    /** The conversation is over: the next one gets the language and the purpose of its own wake word. */
    endConversation() {
        this.conversationLanguage = '';
        this.conversationPurpose = 'home';
    }
    /** Language of the current conversation: the one of its wake word, else the voice language. */
    speechLanguage() {
        return this.conversationLanguage || this.opts.language;
    }
    onPipelineRequest(request, wakeAudio) {
        if (!request.getStart()) {
            this.onStopRequest();
            return;
        }
        if (this.capture) {
            this.opts.log.debug(`ESPHome ${this.deviceName}: pipeline already running — ignoring wake`);
            return;
        }
        this.cancelDialogReopen();
        const phrase = request.getWakeWordPhrase();
        if (Date.now() < this.ignoreFollowUpUntil) {
            // The microphone for the question a button already answered: close it at once. In this state the device
            // takes a RUN_END as "stop the microphone" and goes back to idle.
            this.ignoreFollowUpUntil = 0;
            this.opts.log.debug(`ESPHome ${this.deviceName}: follow-up of a question answered by button — closing it`);
            this.event(EVENT.RUN_END);
            return;
        }
        if (this.runOpen) {
            // The device started over while the last request was still being answered: that answer is not
            // wanted any more, and its events would land in the middle of the new run.
            this.opts.log.debug(`ESPHome ${this.deviceName}: new wake while answering — dropping the old reply`);
        }
        this.run++;
        // While a question is open the next request answers it. The phrase says nothing here: the follow-up
        // microphone carries the last wake word too. Should the user really have said the wake word, the utterance
        // is still the next one after the question — which is what pi-agent and askUser take as the answer anyway.
        const answersQuestion = Date.now() < this.questionUntil;
        // In dialog mode every microphone is the next turn: the phrase is the stale one of the last wake word.
        const dialog = this.dialogOn;
        const followUp = answersQuestion || !phrase || dialog;
        // Another phrase than last time was just said (a follow-up repeats the last one): its language counts, also
        // while a question is open or in dialog mode. Unknown after a restart of the adapter: then only a new
        // conversation sets the language, or the answer to a question from ioBroker would get the old wake word's.
        const newWakeWord = !!phrase && !!this.lastWakePhrase && phrase !== this.lastWakePhrase;
        if (phrase) {
            this.lastWakePhrase = phrase;
        }
        if (!followUp || newWakeWord) {
            // a new conversation: the language of its wake word; the follow-ups keep it
            this.conversationLanguage = this.opts.wakeWordLanguage?.(phrase, this.wakeWordConfig) || '';
            this.conversationPurpose = this.opts.wakeWordPurpose?.(phrase, this.wakeWordConfig) || 'home';
        }
        else if (!answersQuestion && !dialog) {
            // a conversation that starts without a wake word: the voice language, not the one of an old conversation
            this.endConversation();
        }
        // The device detected the wake word and asks us to check it: its recording starts shortly before the
        // detection, with the wake word in it. Only a new wake has one to check.
        const checkWake = !followUp && (request.getFlags() & REQUEST_USE_WAKE_WORD) !== 0;
        this.opts.log.debug(`ESPHome ${this.deviceName}: ${answersQuestion
            ? 'answer to the question'
            : dialog
                ? 'dialog'
                : followUp
                    ? 'follow-up'
                    : `wake "${phrase}"${checkWake ? ' — checking it' : ''}`}`);
        const response = new esphomeProto_1.pb.VoiceAssistantResponse();
        response.setPort(0); // 0 = stream the audio over this socket
        response.setError(false);
        this.send(response);
        const stallCheck = setInterval(() => this.checkStall(), STALL_CHECK_MS);
        stallCheck.unref();
        this.capture = {
            chunks: [],
            // A checked wake word has no chirp at the start: the device acknowledges it only once it is confirmed.
            detector: this.speechDetector(followUp, dialog, checkWake ? 0 : WAKE_CHIRP_MS),
            conversationId: request.getConversationId(),
            wakeWord: followUp ? '' : phrase,
            answersQuestion,
            timer: this.pipelineTimer(dialog),
            stallCheck,
            startedAt: Date.now(),
            lastAudioAt: 0,
            closed: false,
            dialog,
            wakeCheck: checkWake ? 'pending' : 'none',
            stripWake: false,
            wake: wakeAudio.bytes
                ? { phrase, before: wakeAudio.bytes, received: 0, chunks: [], probability: wakeAudio.probability }
                : undefined,
        };
        if (checkWake) {
            // Nothing to hear or see before the check: the device waits for WAKE_WORD_END (see checkWakeWord).
            this.event(EVENT.RUN_START);
            this.event(EVENT.WAKE_WORD_START);
            return;
        }
        this.status('listening');
        this.event(EVENT.RUN_START);
        if (!followUp) {
            this.event(EVENT.WAKE_WORD_END, { wake_word_phrase: phrase });
        }
        this.event(EVENT.STT_START);
        this.event(EVENT.STT_VAD_START);
    }
    /**
     * End-of-speech detection for one recording. `skipMs`: the wake chirp at its start.
     *
     * Microphone gain differs wildly between these devices, so fixed RMS levels do not travel: the levels are derived
     * from the room, once the chirp is out of the way. In dialog mode nobody may speak for a while — there the window
     * starts over (see {@link onAudio}) instead of the run ending, and a request may take longer.
     */
    speechDetector(followUp, dialog, skipMs) {
        const silenceMs = this.opts.silenceMs || DEFAULT_SILENCE_MS;
        return new vad_1.SpeechDetector({
            sampleRate: MIC_SAMPLE_RATE,
            silenceMs,
            longSilenceMs: Math.round(silenceMs * LONG_PAUSE_FACTOR),
            longAfterMs: LONG_REQUEST_MS,
            skipMs,
            adaptive: true,
            startTimeoutMs: dialog ? 0 : followUp ? NO_SPEECH_FOLLOW_UP_MS : NO_SPEECH_MS,
            maxMs: dialog ? DIALOG_WINDOW_MS + DIALOG_MAX_SPEECH_MS : undefined,
            minStartLevel: this.speechLevel || exports.DEFAULT_SPEECH_LEVEL,
            minEndLevel: Math.round((this.speechLevel || exports.DEFAULT_SPEECH_LEVEL) * SILENCE_SHARE),
            minSpeechMs: MIN_SPEECH_MS,
            minLoudSpeechMs: MIN_LOUD_SPEECH_MS,
        });
    }
    /** Last resort for a recording that never ends; in dialog mode per window. */
    pipelineTimer(dialog) {
        const ms = dialog ? DIALOG_WINDOW_MS + DIALOG_MAX_SPEECH_MS + 5000 : PIPELINE_TIMEOUT_MS;
        const timer = setTimeout(() => {
            this.opts.log.warn(`ESPHome ${this.deviceName}: no end of speech within ${ms} ms`);
            void this.finishCapture('pipeline-timeout');
        }, ms);
        timer.unref();
        return timer;
    }
    /**
     * Dialog mode on or off. On: every reply asks the device to open its microphone again (`continue_conversation`),
     * and while nobody speaks the recording just goes on. Switched on while nothing runs, `open` is played as an
     * announcement that opens the microphone. Off: a microphone that hears nothing is closed now; a request being
     * answered closes it with its reply.
     */
    setDialog(on, reason, open) {
        if (this.dialogOn === on) {
            return;
        }
        this.dialogOn = on;
        if (!on) {
            // the dialog was the conversation: the next one starts in the language of its own wake word
            this.endConversation();
        }
        this.dialogHeardAt = Date.now();
        this.dialogReplyAt = 0;
        this.cancelDialogReopen();
        if (this.dialogTimer) {
            clearInterval(this.dialogTimer);
            this.dialogTimer = null;
        }
        const why = reason === 'idle'
            ? ` (nothing said for ${exports.DIALOG_IDLE_MS / 60_000} min)`
            : reason === 'stop'
                ? ' (the device was stopped)'
                : reason === 'no-listen'
                    ? ' (the device did not listen again after the reply)'
                    : reason === 'offline'
                        ? ' (offline)'
                        : reason === 'error'
                            ? ' (the voice pipeline failed)'
                            : '';
        this.opts.log.info(`ESPHome ${this.deviceName}: dialog mode ${on ? 'on' : 'off'}${why}`);
        this.opts.onDialog?.(this.deviceName, this.room, on, reason);
        if (on) {
            this.dialogTimer = setInterval(() => this.checkDialogIdle(), DIALOG_CHECK_MS);
            this.dialogTimer.unref();
            if (open && this.online && !this.capture && !this.runOpen) {
                // switched on from ioBroker, not by a request: no wake word, the voice language
                this.endConversation();
                this.noteDialogReply((open.pcm.length / 2 / open.sampleRate) * 1000);
                void this.announce(open.pcm, open.sampleRate, true, '', false).catch(e => this.opts.log.warn(`ESPHome ${this.deviceName}: opening the microphone failed — ${e.message}`));
            }
            return;
        }
        const capture = this.capture;
        if (capture?.dialog && !capture.detector.hearing) {
            void this.finishCapture('no-speech'); // nobody talks: close the microphone now
        }
    }
    get dialog() {
        return this.dialogOn;
    }
    /** Dialog mode: switch it off when nothing was said for a long time — but not while somebody speaks or is answered. */
    checkDialogIdle() {
        if (!this.dialogOn || Date.now() - this.dialogHeardAt < exports.DIALOG_IDLE_MS) {
            return;
        }
        const capture = this.capture;
        if (capture ? capture.detector.hearing : this.runOpen) {
            return;
        }
        this.setDialog(false, 'idle');
    }
    /** Dialog mode: a reply went out after which the device should listen again. */
    noteDialogReply(ms) {
        if (this.dialogOn) {
            this.dialogReplyAt = Date.now();
            this.dialogReplyMs = ms;
        }
    }
    /**
     * Dialog mode: the device reports that its reply has played (or was stopped). It should open the microphone again
     * now; one that does not — its stop word or a tap ended the reply, or it dropped the conversation flag — would
     * leave the mode on while nobody listens. A wake word during the reply starts a new run in time and keeps it.
     */
    onReplyPlayed() {
        if (!this.dialogOn || !this.dialogReplyAt || this.capture) {
            return;
        }
        const playedMs = Date.now() - this.dialogReplyAt;
        const replyMs = this.dialogReplyMs;
        this.dialogReplyAt = 0;
        this.cancelDialogReopen();
        this.dialogReopenTimer = setTimeout(() => {
            this.dialogReopenTimer = null;
            if (!this.dialogOn || this.capture || this.runOpen) {
                return;
            }
            const s = (ms) => (ms / 1000).toFixed(1);
            this.opts.log.info(playedMs + REPLY_CUT_MS < replyMs
                ? `ESPHome ${this.deviceName}: the device stopped the reply after ${s(playedMs)} of ${s(replyMs)} s ` +
                    `(its stop word, a tap or its wake word) and does not listen again`
                : `ESPHome ${this.deviceName}: the device played the reply but did not open its microphone again`);
            this.setDialog(false, 'no-listen');
        }, DIALOG_REOPEN_MS);
        this.dialogReopenTimer.unref();
    }
    cancelDialogReopen() {
        if (this.dialogReopenTimer) {
            clearTimeout(this.dialogReopenTimer);
            this.dialogReopenTimer = null;
        }
    }
    /**
     * The device asks to end the conversation (`VoiceAssistantRequest{start:false}`): a button, or the wake word
     * said again while a request is running — that is how ESPHome's voice_assistant stops. While it waits for an
     * answer, the firmware leaves that state only on our RUN_END; without one it stays "in the conversation", and
     * every further wake word just sends another stop (field report 2026-11-03).
     */
    onStopRequest() {
        this.stoppedAt = Date.now();
        const capture = this.capture;
        const running = !!capture || this.runOpen;
        if (!running && Date.now() - this.buttonAt < CONFIRM_GRACE_MS) {
            // A device with yes/no buttons reports the press and then stops its conversation itself: the button
            // answer ended our run already, and its reply is on the way — nothing to end, nothing to drop. With the
            // stop the device dropped its continue flag too, so no microphone opens for the answered question.
            this.ignoreFollowUpUntil = 0;
            this.opts.log.debug(`ESPHome ${this.deviceName}: the device ended the conversation after the button`);
            return;
        }
        // A device with yes/no buttons may also stop the microphone on the press before it reports which button it
        // was (state messages can be batched): the question stays open a moment longer for that report.
        this.questionUntil = this.questionOpen() ? Math.max(this.questionUntil, Date.now() + CONFIRM_GRACE_MS) : 0;
        this.abortCapture();
        if (Date.now() - this.errorSentAt >= ERROR_ECHO_MS) {
            // Stopping the device ends the dialog, too (a reply in progress is dropped below, so it re-opens nothing)
            this.setDialog(false, 'stop');
        }
        if (running) {
            this.run++; // whatever is still being answered stays silent
            this.opts.log.debug(`ESPHome ${this.deviceName}: the device ended the conversation`);
            this.event(EVENT.RUN_END);
            this.status('idle');
            if (this.playback && Date.now() - this.playback.startedAt < REPLACED_CLIP_MS) {
                return; // not the user: an announcement of ours ended the conversation
            }
            if (Date.now() - this.ringAskedAt < RING_ACTIVE_MS) {
                this.ringStoppedAt = Date.now(); // whatever it was, a word or a tap: the ring is what it is about
            }
            else if (capture && !capture.dialog) {
                void this.answerStopWord(capture);
            }
            return;
        }
        if (Date.now() - this.errorSentAt < ERROR_ECHO_MS) {
            return; // the device's own reaction to our ERROR event
        }
        // Nothing is open on our side, but the device still thinks so (it missed a RUN_END): end it there too.
        this.opts.log.debug(`ESPHome ${this.deviceName}: stop outside a conversation — ending it on the device`);
        this.event(EVENT.RUN_END);
    }
    /**
     * The device ended a recording. linux-voice-assistant-cpp (ThirdReality) listens for its own stop word also then:
     * "stop" said more than a second after the wake word makes it drop the recording, and the word never became a
     * request — the music played on. So look whether it was said, and answer it like any other request.
     */
    async answerStopWord(capture) {
        const pcm = Buffer.concat(capture.chunks);
        const { speechStartMs, endLevel } = capture.detector.report();
        const notUnderstood = (sttMs) => {
            this.discard(capture, pcm, 'device-stop', { ...capture.detector.report(), end: 'stream' });
            this.opts.onNotUnderstood?.(this.deviceName, {
                room: this.room,
                wakeWord: capture.wakeWord,
                sttMs,
                audioMs: Math.round((pcm.length / 2 / MIC_SAMPLE_RATE) * 1000),
                byDevice: true,
            });
        };
        // The word can lie in the time of the chirp as well, which the detector does not look at.
        if (capture.detector.longestSoundMs <= 0 && !capture.detector.leadInSpeech) {
            notUnderstood(0); // a tap, nothing was said
            return;
        }
        const run = this.run;
        try {
            const speech = (0, speechAudio_1.prepareForStt)(pcm, MIC_SAMPLE_RATE, { startMs: speechStartMs, endLevel });
            const tail = Buffer.alloc(Math.round((MIC_SAMPLE_RATE * CUT_TAIL_MS) / 1000) * 2);
            const startedAt = Date.now();
            const language = this.speechLanguage();
            const text = (await this.opts.stt.transcribe(Buffer.concat([speech.pcm, tail]), MIC_SAMPLE_RATE, language)).trim();
            if (run !== this.run) {
                return;
            }
            if (!(0, nlu_1.isStopCommand)(text)) {
                this.opts.log.info(`ESPHome ${this.deviceName}: the device ended the recording, no stop word recognised ("${text}")`);
                notUnderstood(Date.now() - startedAt);
                return;
            }
            this.opts.log.info(`Voice Q (${this.deviceName}): ${text} (the device ended the recording at its stop word)`);
            await this.answerAside(text, run, {
                wakeWord: capture.wakeWord,
                sttMs: Date.now() - startedAt,
                audioMs: Math.round((pcm.length / 2 / MIC_SAMPLE_RATE) * 1000),
            });
        }
        catch (e) {
            this.opts.log.debug(`ESPHome ${this.deviceName}: stop word not checked — ${e.message}`);
        }
    }
    onAudio(audio) {
        const capture = this.capture;
        if (!capture || capture.closed) {
            return;
        }
        const chunk = this.takeWakeAudio(capture, Buffer.from(audio.getData_asU8()));
        if (chunk.length && (capture.wakeCheck === 'pending' || capture.wakeCheck === 'running')) {
            // The wake word is not confirmed yet: keep listening, but act on an end only once the check said yes.
            capture.lastAudioAt = Date.now();
            capture.chunks.push(chunk);
            if (!capture.pendingEnd) {
                capture.pendingEnd = capture.detector.push(chunk) || undefined;
            }
            const bytes = capture.chunks.reduce((sum, c) => sum + c.length, 0);
            if (capture.wakeCheck === 'pending' &&
                (capture.pendingEnd || bytes >= ((WAKE_CHECK_MS * MIC_SAMPLE_RATE) / 1000) * 2)) {
                void this.checkWakeWord(capture);
            }
        }
        else if (chunk.length) {
            capture.lastAudioAt = Date.now();
            capture.chunks.push(chunk);
            const end = capture.detector.push(chunk);
            if (end) {
                void this.finishCapture(end);
                return;
            }
            if (!capture.leadInChecked && capture.detector.analysedMs >= LEAD_IN_CHECK_MS) {
                capture.leadInChecked = true;
                if (capture.detector.leadInSpeech) {
                    void this.checkLeadIn(capture);
                }
            }
            if (capture.dialog && !capture.detector.hearing && capture.detector.analysedMs >= DIALOG_WINDOW_MS) {
                this.nextDialogWindow(capture);
            }
        }
        if (audio.getEnd()) {
            void this.finishCapture('stream');
        }
    }
    /**
     * "Alexa, stop" in one breath: the word lies in the time of the chirp, which the detector does not look at, so the
     * request ended after 5 s as "nobody spoke" (ThirdReality speaker 2027-01-02, the radio played on). Only a stop
     * word counts here: the end of the wake word is in this part as well, and the recognition makes words of it.
     */
    async checkLeadIn(capture) {
        const pcm = Buffer.concat(capture.chunks);
        try {
            const text = (await this.opts.stt.transcribe(pcm, MIC_SAMPLE_RATE, this.speechLanguage())).trim();
            if (this.capture === capture && !capture.detector.hearing && (0, nlu_1.isStopCommand)(text)) {
                capture.leadInText = text;
                void this.finishCapture('speech-end');
            }
        }
        catch (e) {
            this.opts.log.debug(`ESPHome ${this.deviceName}: start of the recording not checked — ${e.message}`);
        }
    }
    /**
     * Keep the audio of the wake word, and pass on what belongs to the request: the same as a device sends that was not
     * asked for more, so the wake word does not become part of the request.
     */
    takeWakeAudio(capture, chunk) {
        const wake = capture.wake;
        if (!wake || !chunk.length) {
            return chunk;
        }
        capture.lastAudioAt = Date.now();
        const bytes = (ms) => ((ms * MIC_SAMPLE_RATE) / 1000) * 2;
        const at = wake.received;
        wake.received += chunk.length;
        const keep = wake.before + bytes(WAKE_POST_ROLL_MS) - at;
        if (keep > 0) {
            wake.chunks.push(chunk.subarray(0, keep));
        }
        return chunk.subarray(Math.min(chunk.length, Math.max(0, wake.before - bytes(WAKE_PRE_ROLL_MS) - at)));
    }
    /** Hand the recording of the wake word to {@link EsphomeSatellitesOptions.onWakeRecorded}, once per capture. */
    reportWake(capture, outcome, request) {
        const wake = capture.wake;
        capture.wake = undefined;
        if (!wake?.chunks.length || !this.opts.onWakeRecorded) {
            return;
        }
        try {
            this.opts.onWakeRecorded({
                device: this.deviceName,
                room: this.room,
                wakeWord: wake.phrase,
                probability: wake.probability,
                outcome,
                request,
                pcm: Buffer.concat(wake.chunks),
                sampleRate: MIC_SAMPLE_RATE,
                detectedMs: Math.round(wake.before / 2 / (MIC_SAMPLE_RATE / 1000)),
            });
        }
        catch (e) {
            this.opts.log.debug(`ESPHome ${this.deviceName}: keeping the wake word failed — ${e.message}`);
        }
    }
    /**
     * Dialog mode, nobody spoke during a window: forget it and start a new one on the audio that keeps coming. Only
     * while nothing is heard, so a word that just began is not cut.
     */
    nextDialogWindow(capture) {
        capture.chunks = [];
        capture.detector = this.speechDetector(true, true, 0);
        clearTimeout(capture.timer);
        capture.timer = this.pipelineTimer(true);
    }
    /** End a capture whose device stopped sending audio without ending the stream. */
    checkStall() {
        const capture = this.capture;
        // An end already noted waits for the check of the wake word — no need to note it every 250 ms.
        if (!capture || capture.closed || capture.pendingEnd) {
            return;
        }
        const now = Date.now();
        const quietMs = capture.lastAudioAt ? now - capture.lastAudioAt : now - capture.startedAt;
        if (quietMs < (capture.lastAudioAt ? STREAM_STALL_MS : STREAM_START_MS)) {
            return;
        }
        const audioMs = Math.round(capture.chunks.reduce((sum, c) => sum + c.length, 0) / 2 / (MIC_SAMPLE_RATE / 1000));
        this.opts.log.info(`ESPHome ${this.deviceName}: the device ${capture.lastAudioAt ? `stopped sending audio after ${(audioMs / 1000).toFixed(2)} s` : 'sent no audio'} without ending the stream — closing the utterance after ${(quietMs / 1000).toFixed(1)} s of nothing`);
        void this.finishCapture('stall');
    }
    /**
     * Second check of a wake word the device detected: the start of the recording — which carries the wake word —
     * goes through the speech recognition, and the phrase has to be in its text. Confirmed: the device hears
     * WAKE_WORD_END and acknowledges the wake word only now. Not confirmed: the run ends without a sound.
     *
     * A request said in one breath ("Alisa, turn on the light") is in the recording already and stays; when only the
     * wake word was said, the request comes after the acknowledgement, and the recording starts over there.
     */
    async checkWakeWord(capture) {
        capture.wakeCheck = 'running';
        const phrase = capture.wakeWord;
        const pcm = Buffer.concat(capture.chunks);
        const window = pcm.subarray(0, Math.min(pcm.length, ((WAKE_CHECK_MS * MIC_SAMPLE_RATE) / 1000) * 2));
        const started = Date.now();
        let heard = '';
        let error;
        try {
            if (window.length) {
                const speech = (0, speechAudio_1.prepareForStt)(window, MIC_SAMPLE_RATE, {
                    startMs: 0,
                    endLevel: capture.detector.endLevel,
                });
                // No hints: Whisper writes a word it was given into noise, and the phrase is exactly what must not be
                // made up.
                heard = (await this.opts.stt.transcribe(speech.pcm, MIC_SAMPLE_RATE, this.speechLanguage())).trim();
            }
        }
        catch (e) {
            error = e.message;
        }
        if (capture !== this.capture || capture.closed) {
            return; // stopped meanwhile
        }
        // A failing recognition would fail the request too; it is no reason to stay deaf.
        const rest = error ? '' : (0, wakeCheck_1.afterWakePhrase)(heard, phrase);
        const confirmed = rest !== null;
        capture.wakeCheckReport = { heard, ms: Date.now() - started, confirmed, ...(error ? { error } : {}) };
        if (!confirmed) {
            this.rejectWake(capture);
            return;
        }
        if (error) {
            this.opts.log.warn(`ESPHome ${this.deviceName}: checking the wake word failed (${error}) — taking it as said`);
        }
        else {
            this.opts.log.debug(`ESPHome ${this.deviceName}: wake word "${phrase}" confirmed in ${capture.wakeCheckReport.ms} ms ("${heard}")`);
        }
        capture.wakeCheck = 'passed';
        if (rest || error) {
            capture.stripWake = true;
        }
        else {
            capture.chunks = [];
            // now with the chirp: the device acknowledges the wake word right after WAKE_WORD_END
            capture.detector = this.speechDetector(false, false, WAKE_CHIRP_MS);
            // what the old detector said was about the wake word; the end of the stream still counts
            if (capture.pendingEnd !== 'stream' && capture.pendingEnd !== 'stall') {
                capture.pendingEnd = undefined;
            }
            clearTimeout(capture.timer);
            capture.timer = this.pipelineTimer(false);
        }
        this.status('listening');
        this.event(EVENT.WAKE_WORD_END, { wake_word_phrase: phrase });
        this.event(EVENT.STT_START);
        this.event(EVENT.STT_VAD_START);
        if (capture.pendingEnd) {
            void this.finishCapture(capture.pendingEnd);
        }
    }
    /** End a run whose wake word the check did not confirm — without a sound, and without asking anybody. */
    rejectWake(capture) {
        capture.closed = true;
        this.capture = null;
        clearTimeout(capture.timer);
        clearInterval(capture.stallCheck);
        const report = capture.wakeCheckReport;
        this.opts.log.info(`ESPHome ${this.deviceName}: wake word "${capture.wakeWord}" not confirmed — the speech recognition heard ` +
            `${report?.heard ? `"${report.heard}"` : 'nothing'}; no answer`);
        this.discard(capture, Buffer.concat(capture.chunks), 'wake-rejected', {
            ...capture.detector.report(),
            end: capture.pendingEnd,
            wakeCheck: report,
        });
        this.event(EVENT.ERROR, WAKE_REJECTED_ERROR);
        this.event(EVENT.RUN_END);
        this.status('idle');
    }
    /** Hand a recording that never became a request to {@link EsphomeSatellitesOptions.onDiscarded}. */
    discard(capture, pcm, reason, vad) {
        this.reportWake(capture, reason);
        if (!this.opts.onDiscarded || !pcm.length) {
            return;
        }
        try {
            this.opts.onDiscarded({
                device: this.deviceName,
                room: this.room,
                wakeWord: capture.wakeWord,
                reason,
                pcm,
                sampleRate: MIC_SAMPLE_RATE,
                // The store writes its own level profile next to it.
                vad: { ...vad, levels: undefined },
            });
        }
        catch (e) {
            this.opts.log.debug(`ESPHome ${this.deviceName}: keeping the recording failed — ${e.message}`);
        }
    }
    /** Stop the mic stream and run STT → answer → TTS for what was captured. */
    async finishCapture(end) {
        const capture = this.capture;
        if (!capture || capture.closed) {
            return;
        }
        if (capture.wakeCheck === 'pending' || capture.wakeCheck === 'running') {
            // The wake word is not confirmed yet: the check decides, and ends the recording then.
            capture.pendingEnd ??= end;
            if (capture.wakeCheck === 'pending') {
                void this.checkWakeWord(capture);
            }
            return;
        }
        capture.closed = true;
        this.capture = null;
        clearTimeout(capture.timer);
        clearInterval(capture.stallCheck);
        const run = this.run;
        /** False once the run was ended elsewhere — then nothing more may be sent for it. */
        const current = () => {
            if (run === this.run) {
                return true;
            }
            this.opts.log.debug(`ESPHome ${this.deviceName}: conversation ended meanwhile — dropping the reply`);
            return false;
        };
        // Send this first: the device streams until it sees it.
        this.event(EVENT.STT_VAD_END);
        const pcm = Buffer.concat(capture.chunks);
        const seconds = pcm.length / 2 / MIC_SAMPLE_RATE;
        const vad = { ...capture.detector.report(), end, wakeCheck: capture.wakeCheckReport };
        const startedAt = vad.speechStartMs !== undefined ? `, speech from ${(vad.speechStartMs / 1000).toFixed(2)} s` : '';
        const endedBy = vad.end === 'speech-end' ? `ended after ${vad.silenceMs} ms of silence` : `ended by ${vad.end}`;
        this.opts.log.debug(`ESPHome ${this.deviceName}: captured ${seconds.toFixed(2)} s ` +
            `(peak RMS ${vad.peak}, noise floor ${vad.noiseFloor}, speech/silence gate ${vad.startLevel}/${vad.endLevel}` +
            `${startedAt}, ${endedBy})`);
        if (capture.answersQuestion) {
            // Spoken: that is the answer, a button press now would be a second one. Silent: the buttons still answer
            // for a moment, as the screen may still show them.
            this.questionUntil = capture.detector.sawSpeech
                ? 0
                : Math.max(this.questionUntil, Date.now() + CONFIRM_GRACE_MS);
        }
        if (!pcm.length || (!capture.detector.sawSpeech && !capture.leadInText)) {
            const loudest = Math.round(capture.detector.analysedPeak);
            const gate = Math.round(capture.detector.startLevel);
            if (capture.detector.longestSoundMs > 0) {
                // Something crossed the gate, but too briefly for a word: a click, a knock, a cough.
                this.opts.log.debug(`ESPHome ${this.deviceName}: only a short sound (${capture.detector.longestSoundMs} ms, ` +
                    `RMS ${loudest}) — too short for speech (${MIN_SPEECH_MS} ms), dropping the utterance`);
            }
            else if (pcm.length && loudest >= gate * QUIET_VOICE_SHARE) {
                // Not an empty room: something came close to the gate. Typically a microphone that is quieter
                // than the default threshold expects (a phone) — say where to change it.
                this.opts.log.info(`ESPHome ${this.deviceName}: dropped the utterance — the loudest sound (RMS ${loudest}) stayed ` +
                    `below the speech threshold ${gate}. If somebody spoke, lower "Speech threshold" for this ` +
                    `device in the ESPHome satellites table (Voice tab), e.g. to ${Math.max(30, Math.round((loudest * 0.6) / 10) * 10)}.`);
            }
            else {
                this.opts.log.debug(`ESPHome ${this.deviceName}: nothing but silence${end === 'no-speech' ? ' (nobody started speaking)' : ''} — dropping the utterance`);
            }
            if (capture.dialog && this.dialogOn && (end === 'timeout' || end === 'speech-end')) {
                // a long noise in dialog mode: listen on
                this.event(EVENT.INTENT_END, { continue_conversation: '1' });
                await this.reopenDialog(run);
                return;
            }
            if (!capture.dialog) {
                this.discard(capture, pcm, end === 'no-speech' ? 'no-speech' : 'silence', vad);
            }
            this.endWithoutRequest();
            if (capture.dialog) {
                // the device ended or stopped the stream itself: it does not want to listen any more
                this.setDialog(false, 'stop');
            }
            return;
        }
        this.status('processing');
        try {
            const hints = this.opts.getHints ? await this.opts.getHints(this.speechLanguage()) : undefined;
            if (!current()) {
                return;
            }
            // Talking already during the chirp: the start of the request is in it ("вы" of "выключи").
            const atOnce = capture.detector.speechAtOnce;
            const speech = (0, speechAudio_1.prepareForStt)(pcm, MIC_SAMPLE_RATE, {
                startMs: vad.speechStartMs,
                endLevel: vad.endLevel,
                leadInMs: atOnce ? capture.detector.skipMs : undefined,
            });
            vad.stt = { fromMs: speech.fromMs, toMs: speech.toMs, gain: speech.gain };
            this.opts.log.debug(`ESPHome ${this.deviceName}: speech recognition gets ${(speech.fromMs / 1000).toFixed(2)}–` +
                `${(speech.toMs / 1000).toFixed(2)} s${speech.gain > 1 ? `, amplified ×${speech.gain}` : ''}` +
                `${atOnce ? ' (speech started during the wake chirp, kept from the start)' : ''}`);
            const sttStart = Date.now();
            const heard = capture.leadInText ??
                (await this.opts.stt.transcribe(speech.pcm, MIC_SAMPLE_RATE, this.speechLanguage(), hints)).trim();
            const sttMs = Date.now() - sttStart;
            if (!current()) {
                return;
            }
            // Said in one breath with a checked wake word: "Alisa, turn on the light" → "turn on the light"
            const text = capture.stripWake ? ((0, wakeCheck_1.afterWakePhrase)(heard, capture.wakeWord) ?? heard) : heard;
            if (!text && heard) {
                this.opts.log.info(`Voice Q (${this.deviceName}): (only the wake word) "${heard}"`);
                this.endWithoutRequest();
                return;
            }
            if (!text) {
                // Speech was heard, so the user waits for an answer: say why none comes. Typically a word in another
                // language than the STT listens in (a German "Ja" to a Russian STT comes back empty).
                this.opts.log.info(`Voice Q (${this.deviceName}): (empty) — speech recognition returned no text for ${seconds.toFixed(1)} s of audio`);
                this.discard(capture, pcm, 'empty-stt', vad);
                this.opts.onNotUnderstood?.(this.deviceName, {
                    room: this.room,
                    wakeWord: capture.wakeWord,
                    sttMs,
                    audioMs: Math.round(seconds * 1000),
                });
                if (capture.answersQuestion) {
                    this.questionUntil = Math.max(this.questionUntil, Date.now() + CONFIRM_GRACE_MS);
                }
                if (capture.dialog && this.dialogOn) {
                    // a cough, the TV: listen on, without a word about it
                    this.event(EVENT.INTENT_END, { continue_conversation: '1' });
                    await this.reopenDialog(run);
                    return;
                }
                // No STT_END without text — like Home Assistant, which reports this case as an error only.
                this.endWithoutRequest();
                return;
            }
            if (capture.dialog) {
                this.dialogHeardAt = Date.now();
            }
            this.reportWake(capture, 'request', text);
            this.event(EVENT.STT_END, { text });
            this.event(EVENT.INTENT_START);
            const answer = (await this.opts.answer(text, {
                device: this.deviceName,
                room: this.room,
                wakeWord: capture.wakeWord,
                language: this.speechLanguage(),
                purpose: this.conversationPurpose,
                sttMs,
                audioMs: Math.round(seconds * 1000),
                // Numbers only, no audio: shows where a request was cut off without keeping recordings.
                vad: { ...vad, levels: (0, captures_1.levelProfile)(pcm, MIC_SAMPLE_RATE) },
            })).trim();
            if (!current()) {
                return;
            }
            const followUp = !!answer && this.opts.expectsFollowUp?.(answer, this.deviceName) === true;
            // Always say it, "0" included: ESPHome keeps the flag of the last INTENT_END that carried it, so after
            // one question every later reply re-opened the microphone (field report 2026-11-04). Home Assistant
            // sends "0" just the same. In dialog mode (switched on or off by this very request, too) always "1".
            const conversation = { continue_conversation: followUp || this.dialogOn ? '1' : '0' };
            this.event(EVENT.INTENT_END, conversation);
            if (!answer) {
                if (this.dialogOn) {
                    // A command done without words (the confirmation tone instead): the tone is the reply here, after
                    // it the device listens again. The adapter does not play it itself in dialog mode.
                    const tone = (0, tone_1.confirmationTone)();
                    await this.reopenDialog(run, tone.pcm, tone.sampleRate);
                    return;
                }
                this.event(EVENT.RUN_END);
                this.status('idle');
                return;
            }
            const ttsStart = Date.now();
            const { pcm: ttsPcm, sampleRate, spokenBy } = await this.opts.tts.synthesize(answer, this.speechLanguage());
            if (!current()) {
                return;
            }
            this.opts.onSpoken?.(this.deviceName, {
                ms: Date.now() - ttsStart,
                audioMs: (ttsPcm.length / 2 / sampleRate) * 1000,
                by: spokenBy,
            });
            const url = await this.publish(ttsPcm, sampleRate);
            if (!current()) {
                return;
            }
            this.status('speaking');
            this.event(EVENT.TTS_START, { text: answer });
            this.event(EVENT.TTS_END, { url });
            // linux-voice-assistant reads the flag here (ignoring "0"), ESPHome at INTENT_END
            this.event(EVENT.RUN_END, conversation);
            this.startPlayback((ttsPcm.length / 2 / sampleRate) * 1000);
            this.noteDialogReply((ttsPcm.length / 2 / sampleRate) * 1000);
            this.questionUntil = followUp ? Date.now() + (ttsPcm.length / 2 / sampleRate) * 1000 + QUESTION_OPEN_MS : 0;
            this.armPlaybackTimeout();
        }
        catch (e) {
            const reason = e.message;
            this.opts.log.error(`ESPHome ${this.deviceName}: voice pipeline failed — ${reason}`);
            if (run !== this.run) {
                return; // the conversation is over already — nothing to tell the device
            }
            // Without this the device stays ducked and its LED keeps spinning.
            this.event(EVENT.ERROR, { code: 'pipeline-failed', message: reason });
            this.event(EVENT.RUN_END);
            this.status('idle');
            this.setDialog(false, 'error');
        }
    }
    /**
     * Dialog mode: end the run with a reply that only makes the device listen again — silence when nothing was
     * recognised, else the given clip. ESPHome opens the microphone after a reply has played when the INTENT_END
     * (sent by the caller) said so; linux-voice-assistant reads the flag in RUN_END.
     */
    async reopenDialog(run, pcm, sampleRate = MIC_SAMPLE_RATE) {
        const clip = pcm ?? Buffer.alloc(Math.round((MIC_SAMPLE_RATE * DIALOG_PAUSE_MS) / 1000) * 2);
        try {
            const url = await this.publish(clip, sampleRate);
            if (run !== this.run) {
                return;
            }
            this.status('speaking');
            this.event(EVENT.TTS_START, { text: '' });
            this.event(EVENT.TTS_END, { url });
            this.event(EVENT.RUN_END, { continue_conversation: '1' });
            this.startPlayback((clip.length / 2 / sampleRate) * 1000);
            this.noteDialogReply((clip.length / 2 / sampleRate) * 1000);
            this.armPlaybackTimeout();
        }
        catch (e) {
            this.opts.log.warn(`ESPHome ${this.deviceName}: dialog cannot go on — ${e.message}`);
            if (run === this.run) {
                this.endWithoutRequest();
                this.setDialog(false, 'error');
            }
        }
    }
    /**
     * End a run that produced no request. A RUN_END right after STT_VAD_END gets lost: the firmware is still stopping
     * its microphone then, ignores RUN_END in that state, and afterwards waits for an answer that never comes — the
     * satellite stays in the conversation (field report 2026-11-03). An ERROR event puts it back to idle in any state,
     * so it goes first, with the code Home Assistant uses for this case.
     */
    endWithoutRequest() {
        this.event(EVENT.ERROR, NO_TEXT_ERROR);
        this.event(EVENT.RUN_END);
        this.status('idle');
    }
    /**
     * Select which wake words listen on this device. Unknown ids are dropped and the list is trimmed
     * to what the firmware allows, because the device answers a rejected list with silence rather than
     * an error — better to send something valid and report what we changed.
     *
     * The device persists the selection and echoes it back in a `VoiceAssistantConfigurationResponse`,
     * so we ask for one instead of assuming the write took.
     *
     * @param ids wake-word ids to listen for
     * @param onAnswer gets that answer (null: the connection dropped before it came)
     */
    setWakeWords(ids, onAnswer) {
        // Our own offers count as known even before the device echoed its list with them: every offer went out
        // with the configuration request sent when it was added, and the device handles messages in order, so
        // it has the offer when this SetConfiguration arrives (an install selects a word right after uploading).
        const offered = (this.opts.externalWakeWords?.() ?? []).map(w => w.id);
        const known = [...new Set([...(this.wakeWordConfig?.available.map(w => w.id) ?? []), ...offered])];
        const wanted = [...new Set(ids.map(i => i.trim()).filter(Boolean))];
        const unknown = wanted.filter(i => !known.includes(i));
        if (unknown.length) {
            this.opts.log.warn(`ESPHome ${this.deviceName}: unknown wake word(s) ${unknown.join(', ')} — ignored. ` +
                `Available: ${known.join(', ') || '(none reported)'}`);
        }
        let valid = wanted.filter(i => known.includes(i));
        const max = this.wakeWordConfig?.max || 0;
        if (max > 0 && valid.length > max) {
            this.opts.log.warn(`ESPHome ${this.deviceName}: device allows ${max} active wake word(s), keeping ${valid
                .slice(0, max)
                .join(', ')}`);
            valid = valid.slice(0, max);
        }
        const message = new esphomeProto_1.pb.VoiceAssistantSetConfiguration();
        message.setActiveWakeWordsList(valid);
        this.send(message);
        this.opts.log.info(`ESPHome ${this.deviceName}: wake words set to ${valid.join(', ') || '(none)'}`);
        // Read back, so the reported state is the device's and not our guess. The device resolves a
        // custom wake word (and downloads it) while handling the SetConfiguration, so this answer
        // already tells whether that worked.
        this.requestWakeWordConfig(valid, onAnswer);
    }
    /**
     * Ask the device for its wake-word configuration. The request always carries the current custom
     * wake words: the firmware replaces its list of offered models with every request, so one sent
     * without them would make an uploaded wake word vanish from the device until the next offer.
     *
     * @param check ids a SetConfiguration just asked for — warned about if the answer lacks them
     * @param done gets the answer (null: the connection dropped before it came)
     */
    requestWakeWordConfig(check = null, done) {
        const request = new esphomeProto_1.pb.VoiceAssistantConfigurationRequest();
        const offers = this.opts.externalWakeWords?.() ?? [];
        request.setExternalWakeWordsList(offers.map(offer => {
            const w = new esphomeProto_1.pb.VoiceAssistantExternalWakeWord();
            w.setId(offer.id);
            w.setWakeWord(offer.phrase);
            w.setTrainedLanguagesList(offer.languages);
            w.setModelType('micro');
            w.setModelSize(offer.size);
            w.setModelHash(offer.sha256);
            w.setUrl(this.mediaUrl(offer.path));
            return w;
        }));
        // A device that never answers must not let this grow without bound.
        if (this.configChecks.length < 16) {
            this.configChecks.push({ check, offered: offers.map(o => o.id), done });
        }
        else {
            done?.(null);
        }
        this.send(request);
    }
    /** Drop a half-finished capture (device went away, or told us to stop). */
    abortCapture() {
        const capture = this.capture;
        if (!capture) {
            return;
        }
        this.capture = null;
        capture.closed = true;
        clearTimeout(capture.timer);
        clearInterval(capture.stallCheck);
        this.reportWake(capture, 'stopped');
    }
    // ── announcements ───────────────────────────────────────────────────────────────────────────────
    /**
     * Speak a ready PCM buffer on this device (timers, alarms, `tts.text`, jingles). With
     * `startConversation` the microphone opens once the clip has played, to catch the answer to a question.
     * `fromOutside`: the question comes from ioBroker (a script, a trigger), not from a request of this device, so its
     * answer is heard in the voice language.
     */
    async announce(pcm, sampleRate, startConversation = false, text = '', question = true, fromOutside = false) {
        if (!this.online || !pcm.length) {
            return;
        }
        if (startConversation && fromOutside) {
            // A question of a script or trigger is asked in the voice language: the answer is heard in it, not in
            // the language of a wake word said hours ago.
            this.endConversation();
        }
        const url = await this.publish(pcm, sampleRate);
        const ms = (pcm.length / 2 / sampleRate) * 1000;
        if (startConversation) {
            // The microphone the device opens after it is wanted; for a question a button press answers it, too
            this.ignoreFollowUpUntil = 0;
            if (question) {
                this.questionUntil = Date.now() + ms + QUESTION_OPEN_MS;
            }
        }
        this.sendAnnounce(url, ms, text, startConversation);
    }
    sendAnnounce(url, ms, text = '', startConversation = false, ended) {
        const request = new esphomeProto_1.pb.VoiceAssistantAnnounceRequest();
        request.setMediaId(url);
        // What a device with a screen shows while it plays (its on_tts_start)
        request.setText(text);
        request.setPreannounceMediaId('');
        // Needs feature flag 32 (START_CONVERSATION); on a device without it the clip still plays and
        // only the microphone stays shut, so there is nothing to guard here.
        request.setStartConversation(startConversation);
        this.status('speaking');
        this.startPlayback(ms, ended);
        this.send(request);
        this.armPlaybackTimeout();
    }
    /** A clip was handed to the device; one still playing is replaced by it. */
    startPlayback(ms, ended) {
        if (this.playing) {
            this.replacedAt = Date.now();
        }
        this.endPlayback('replaced');
        this.playback = { startedAt: Date.now(), ms, ended };
    }
    endPlayback(end) {
        const playback = this.playback;
        this.playback = null;
        if (playback && !playback.ended) {
            this.spokeAt = Date.now();
        }
        playback?.ended?.(end);
    }
    /** A clip is playing, as far as we know: not every firmware reports the end of each one. */
    get playing() {
        return !!this.playback && Date.now() < this.playback.startedAt + this.playback.ms + PLAYBACK_GRACE_MS;
    }
    /** See {@link EsphomeSatellites.ring}. */
    async ring(pcm, sampleRate) {
        this.ringAskedAt = Date.now();
        if (Date.now() - this.ringStoppedAt < RING_ACTIVE_MS) {
            this.ringStoppedAt = 0;
            return 'stopped'; // after the wake word, see onStopRequest
        }
        const inUse = () => !!this.capture || this.runOpen || this.playing;
        if (inUse() || Date.now() - this.spokeAt < RING_RESUME_MS) {
            return 'busy';
        }
        let url;
        try {
            url = await this.publish(pcm, sampleRate);
        }
        catch (e) {
            this.opts.log.debug(`ESPHome ${this.deviceName}: ring not played — ${e.message}`);
            return 'failed';
        }
        if (!this.online || inUse()) {
            return this.online ? 'busy' : 'failed'; // the wake word was said meanwhile
        }
        const ms = (pcm.length / 2 / sampleRate) * 1000;
        const startedAt = Date.now();
        const run = this.run;
        const end = await new Promise(resolve => {
            const timer = setTimeout(() => resolve('finished'), ms + PLAYBACK_GRACE_MS);
            timer.unref();
            this.sendAnnounce(url, ms, '', false, how => {
                clearTimeout(timer);
                resolve(how);
            });
        });
        this.ringAskedAt = Date.now();
        const playedMs = Date.now() - startedAt;
        if (end === 'replaced') {
            return 'busy';
        }
        if (playedMs + REPLY_CUT_MS >= ms) {
            return 'played';
        }
        // Cut off. A wake word opens a request right after it: the ring waits for that. Else somebody stopped it.
        await new Promise(resolve => setTimeout(resolve, RING_WAKE_MS));
        this.ringAskedAt = Date.now();
        if (inUse() || this.run !== run) {
            return 'busy';
        }
        return playedMs < PLAYBACK_FAILED_MS ? 'failed' : 'stopped';
    }
    /** See {@link EsphomeSatellites.silenceRing}. */
    async silenceRing() {
        if (this.playing && this.playback?.ended) {
            // Nothing in the protocol stops an announcement, but the next one replaces it.
            await this.announce(Buffer.alloc(Math.round(MIC_SAMPLE_RATE / 10) * 2), MIC_SAMPLE_RATE);
        }
    }
    /** The format replies should have on this device, from what its media player announced. */
    replyFormat() {
        const formats = this.entities
            .list()
            .filter(e => e.kind === 'mediaPlayer')
            .flatMap(e => e.formats ?? []);
        return (0, replyFormat_1.chooseReplyFormat)(formats, !!this.opts.encodeAudio);
    }
    /**
     * Publish PCM on the media server, in the format the device plays, and build the URL it should fetch.
     *
     * The host matters: on a multi-homed ioBroker machine the device can usually only reach one of the
     * addresses, and the local end of *this* socket is by definition one it can talk to.
     */
    async publish(pcm, sampleRate) {
        let format = this.replyFormat();
        let encoded;
        try {
            encoded = await (0, replyFormat_1.encodeReply)(pcm, sampleRate, format, this.opts.encodeAudio);
        }
        catch (e) {
            // MP3/Opus need ffmpeg. Without it a native format is the only chance, whether the device lists it or not.
            const fallback = { ...format, codec: 'flac', source: `${format.source}, FLAC as fallback` };
            this.opts.log.warn(`ESPHome ${this.deviceName}: cannot write the reply as ${format.codec.toUpperCase()} ` +
                `(${e.message}) — sending FLAC, which the device may not play. Install ffmpeg.`);
            format = fallback;
            encoded = await (0, replyFormat_1.encodeReply)(pcm, sampleRate, format);
        }
        const key = `${format.codec}/${format.sampleRate}/${format.channels}`;
        if (key !== this.loggedFormat) {
            this.loggedFormat = key;
            const what = !format.source
                ? 'WAV (the device lists no formats)'
                : `${format.codec.toUpperCase()}${format.sampleRate ? ` ${format.sampleRate} Hz` : ''}` +
                    `${format.channels === 2 ? ' stereo' : ''} (device: ${format.source})`;
            this.opts.log.info(`ESPHome ${this.deviceName}: spoken replies as ${what}`);
        }
        return this.mediaUrl(this.opts.media.publish(encoded.body, encoded.contentType));
    }
    /** Absolute URL of a path on the media server, with a host this device can reach. */
    mediaUrl(path) {
        const local = (this.socket?.localAddress || '').replace(/^::ffff:/, '');
        const host = this.opts.mediaHost?.trim() || local || '127.0.0.1';
        // An IPv6 literal has to be bracketed in a URL.
        const authority = host.includes(':') ? `[${host}]` : host;
        return `http://${authority}:${this.opts.media.port}${path}`;
    }
    /** Fall back to `idle` if the device never reports that it finished playing. */
    armPlaybackTimeout() {
        if (this.playbackTimer) {
            clearTimeout(this.playbackTimer);
        }
        this.playbackTimer = setTimeout(() => {
            this.playbackTimer = null;
            this.status('idle');
        }, PLAYBACK_TIMEOUT_MS);
        this.playbackTimer.unref();
    }
    event(type, data) {
        if (type === EVENT.RUN_START) {
            this.runOpen = true;
        }
        else if (type === EVENT.RUN_END) {
            this.runOpen = false;
        }
        else if (type === EVENT.ERROR) {
            this.errorSentAt = Date.now();
        }
        const message = new esphomeProto_1.pb.VoiceAssistantEventResponse();
        message.setEventType(type);
        const items = [];
        for (const [name, value] of Object.entries(data || {})) {
            const item = new esphomeProto_1.pb.VoiceAssistantEventData();
            item.setName(name);
            item.setValue(value);
            items.push(item);
        }
        message.setDataList(items);
        this.send(message);
    }
}
//# sourceMappingURL=esphome.js.map