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
exports.PiperTts = void 0;
exports.voiceConfigProblem = voiceConfigProblem;
exports.listPiperVoices = listPiperVoices;
/**
 * Local TTS via Piper (https://github.com/rhasspy/piper). The binary + a voice model are downloaded
 * into the instance data dir on first use, then `piper --output_raw` is spawned to synthesise 16-bit
 * PCM. No cloud, no API key.
 *
 * ⚠️ Binary/voice download + spawn are platform-specific — validate on the target device.
 */
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const node_child_process_1 = require("node:child_process");
const download_1 = require("./download");
const voiceGender_1 = require("./voiceGender");
const PIPER_RELEASE = 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2';
/** Voice repository on Hugging Face; the revision follows in the path. */
const PIPER_VOICES = 'https://huggingface.co/rhasspy/piper-voices/resolve';
/**
 * Revision the voices come from. `main` moved to the format of Piper 1.5: five of the default voices (de thorsten,
 * fr siwis, es sharvard, pl darkman, pt tugão) got phonemes of several codepoints (diphthongs `aɪ`, `aʊ`, …) and a
 * re-exported model, and the binary above aborts on them with "Phonemes must be one codepoint (phoneme id map)"
 * (issue #55). The tag v1.0.0 has every default voice in the old format.
 */
const PIPER_VOICES_REVISION = 'v1.0.0';
/** Voices added after that tag exist only here. */
const PIPER_VOICES_LATEST = 'main';
/** Release asset for the current platform/arch. */
function piperAsset() {
    const p = process.platform;
    const a = process.arch;
    if (p === 'linux') {
        if (a === 'arm64') {
            return 'piper_linux_aarch64.tar.gz';
        }
        if (a === 'arm') {
            return 'piper_linux_armv7l.tar.gz';
        }
        return 'piper_linux_x86_64.tar.gz';
    }
    if (p === 'darwin') {
        return a === 'arm64' ? 'piper_macos_aarch64.tar.gz' : 'piper_macos_x64.tar.gz';
    }
    if (p === 'win32') {
        return 'piper_windows_amd64.zip';
    }
    throw new Error(`Piper: unsupported platform ${p}/${a}`);
}
/** Reasonable default Piper voice per language (rhasspy/piper-voices). */
const DEFAULT_VOICE = {
    de: 'de_DE-thorsten-medium',
    en: 'en_US-lessac-medium',
    ru: 'ru_RU-irina-medium',
    fr: 'fr_FR-siwis-medium',
    it: 'it_IT-riccardo-x_low',
    es: 'es_ES-sharvard-medium',
    nl: 'nl_NL-mls-medium',
    pl: 'pl_PL-darkman-medium',
    pt: 'pt_PT-tugão-medium',
    uk: 'uk_UA-ukrainian_tts-medium',
    zh: 'zh_CN-huayan-medium',
};
/** Build the two voice-file URLs (.onnx + .onnx.json) from a voice name like `de_DE-thorsten-medium`. */
function voiceUrls(repository, revision, voice) {
    // name = <locale>-<speaker>-<quality>; path = <lang>/<locale>/<speaker>/<quality>/<name>.onnx
    const [locale, speaker, quality] = voice.split('-');
    const lang = locale.split('_')[0].toLowerCase();
    const base = `${repository}/${revision}/${lang}/${locale}/${speaker}/${quality}/${voice}`;
    return { onnx: `${base}.onnx`, json: `${base}.onnx.json` };
}
/**
 * What keeps the bundled Piper from speaking a voice with this config ('' = nothing): phonemes of more than one
 * codepoint, which it aborts on, or a config that is no JSON.
 */
function voiceConfigProblem(config) {
    let map;
    try {
        map = JSON.parse(config).phoneme_id_map;
    }
    catch {
        return 'has an unreadable config';
    }
    const multi = Object.keys(map || {}).filter(phoneme => [...phoneme].length !== 1);
    return multi.length ? `has phonemes of several characters (${multi.join(', ')})` : '';
}
function sampleRateOf(config) {
    try {
        return JSON.parse(config).audio?.sample_rate || 22050;
    }
    catch {
        return 22050;
    }
}
/** The text at `url`, or null when the file does not exist there (404). */
async function fetchText(url) {
    const res = await fetch(url);
    if (res.status === 404) {
        return null;
    }
    if (!res.ok) {
        throw new Error(`download ${url} failed: HTTP ${res.status}`);
    }
    return res.text();
}
class PiperTts {
    dataDir;
    voice;
    log;
    repository;
    binaryPath = '';
    ready = null;
    /** Voices checked (and downloaded if needed) since the start. */
    voices = new Map();
    /** Voices that exist only in a format this Piper cannot speak, with the reason — nothing is downloaded again. */
    unusable = new Map();
    constructor(dataDir, 
    /** Voice name (e.g. de_DE-thorsten-medium); '' → default per language. */
    voice, log, 
    /** Where the voices come from (tests use a local server). */
    repository = PIPER_VOICES) {
        this.dataDir = dataDir;
        this.voice = voice;
        this.log = log;
        this.repository = repository;
    }
    voiceGender(lang) {
        return Promise.resolve((0, voiceGender_1.knownVoiceGender)('piper', this.voiceFor(lang)));
    }
    /** Download + unpack the binary once; concurrent calls share one init. */
    ensure() {
        if (!this.ready) {
            this.ready = this.doEnsure().catch(e => {
                this.ready = null; // allow a retry on the next call
                throw e;
            });
        }
        return this.ready;
    }
    async doEnsure() {
        // 1. binary
        const piperDir = path.join(this.dataDir, 'piper');
        const exe = path.join(piperDir, 'piper', process.platform === 'win32' ? 'piper.exe' : 'piper');
        if (!fs.existsSync(exe)) {
            const asset = piperAsset();
            const archive = path.join(piperDir, asset);
            await (0, download_1.downloadFile)(`${PIPER_RELEASE}/${asset}`, archive, this.log);
            await (0, download_1.extractArchive)(archive, piperDir, this.log);
            if (process.platform !== 'win32') {
                try {
                    fs.chmodSync(exe, 0o755);
                }
                catch {
                    /* best effort */
                }
            }
        }
        this.binaryPath = exe;
    }
    voiceFor(lang) {
        const iso = (lang || 'en').split('-')[0].toLowerCase();
        // The chosen voice speaks one language (de_DE-thorsten-medium: German). An answer in another language gets
        // the default voice of that language; a German voice would spell Cyrillic letters one by one.
        if (this.voice && this.voice.split('_')[0].toLowerCase() === iso) {
            return this.voice;
        }
        return DEFAULT_VOICE[iso] || this.voice || DEFAULT_VOICE.en;
    }
    /**
     * The model and sample rate of `voice`, downloaded if missing. A voice stored in the format of Piper 1.5 (by an
     * earlier version, which loaded from `main`) is replaced by the one of {@link PIPER_VOICES_REVISION}.
     */
    async ensureVoice(voice) {
        const known = this.voices.get(voice);
        if (known) {
            return known;
        }
        const unusable = this.unusable.get(voice);
        if (unusable) {
            throw new Error(unusable);
        }
        const dir = path.join(this.dataDir, 'piper-voices');
        const onnx = path.join(dir, `${voice}.onnx`);
        const json = path.join(dir, `${voice}.onnx.json`);
        let config = fs.existsSync(onnx) && fs.existsSync(json) ? fs.readFileSync(json, 'utf8') : '';
        const problem = config ? voiceConfigProblem(config) : 'missing';
        if (problem) {
            if (config) {
                this.log.info(`Piper voice ${voice} ${problem} — loading it from piper-voices ${PIPER_VOICES_REVISION}`);
            }
            config = await this.downloadVoice(voice, onnx, json);
        }
        const result = { onnx, sampleRate: sampleRateOf(config) };
        this.voices.set(voice, result);
        return result;
    }
    /** Download config and model of one revision: the pinned one, or `main` for a voice added after it. */
    async downloadVoice(voice, onnx, json) {
        let revision = PIPER_VOICES_REVISION;
        let config = await fetchText(voiceUrls(this.repository, revision, voice).json);
        if (config === null) {
            revision = PIPER_VOICES_LATEST;
            config = await fetchText(voiceUrls(this.repository, revision, voice).json);
        }
        if (config === null) {
            throw new Error(`Piper voice ${voice} does not exist in rhasspy/piper-voices`);
        }
        const problem = voiceConfigProblem(config);
        if (problem) {
            // Checked before the model (tens of MB) is loaded.
            const message = `Piper voice ${voice} ${problem}: it exists only in the format of Piper 1.5, which the bundled Piper cannot speak — choose another voice`;
            this.unusable.set(voice, message);
            throw new Error(message);
        }
        // Model and config belong together: drop whatever is stored, the model first, the config last.
        fs.rmSync(json, { force: true });
        fs.rmSync(onnx, { force: true });
        await (0, download_1.downloadFile)(voiceUrls(this.repository, revision, voice).onnx, onnx, this.log);
        fs.writeFileSync(`${json}.part`, config);
        fs.renameSync(`${json}.part`, json);
        return config;
    }
    /** Warm-up: download the Piper binary + the voice for `lang` so the first command isn't slow. */
    async prepare(lang) {
        await this.ensure();
        await this.ensureVoice(this.voiceFor(lang));
    }
    async synthesize(text, lang) {
        await this.ensure();
        const voice = this.voiceFor(lang);
        const { onnx, sampleRate } = await this.ensureVoice(voice);
        return new Promise((resolve, reject) => {
            const child = (0, node_child_process_1.spawn)(this.binaryPath, ['--model', onnx, '--output_raw'], {
                cwd: path.dirname(this.binaryPath), // finds bundled espeak-ng-data / libs
            });
            const chunks = [];
            let lastLine = '';
            child.stdout.on('data', (d) => chunks.push(d));
            child.stderr.on('data', (d) => {
                const text = String(d).trim();
                this.log.debug(`piper: ${text}`);
                lastLine = text.split('\n').pop()?.trim() || lastLine;
            });
            child.on('error', e => reject(new Error(`piper failed: ${e.message}`)));
            child.on('close', (code, signal) => {
                if (code === 0) {
                    resolve({ pcm: Buffer.concat(chunks), sampleRate });
                }
                else {
                    // A crash ends with a signal (code null); its last line says why.
                    const end = signal ? `signal ${signal}` : `code ${code}`;
                    reject(new Error(`piper exited with ${end}${lastLine ? ` — ${lastLine}` : ''}`));
                }
            });
            child.stdin.end(text);
        });
    }
}
exports.PiperTts = PiperTts;
/** Voices offered in the settings dropdown for Piper (the built-in per-language defaults). */
function listPiperVoices() {
    return Object.values(DEFAULT_VOICE);
}
//# sourceMappingURL=piper.js.map