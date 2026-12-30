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
exports.readCentralKey = readCentralKey;
exports.resolveApiKey = resolveApiKey;
exports.readCentralValues = readCentralValues;
exports.resolveVoiceCredentials = resolveVoiceCredentials;
/**
 * Resolve the LLM API key from the adapter config.
 *
 * Two modes (`config.credentialType`):
 *  - 'manual':  the key is stored directly in the (encrypted) adapter config (`config.apiKey`).
 *  - 'manager': the config only stores the ID of a credential in the central ioBroker
 *               credential store (`system.credentials.*`); the real key is resolved at runtime
 *               via the Credentials API.
 *
 * The central Credentials API (`Credentials.getCredentials`) is only available with
 * js-controller >= 7.2 / a recent \@iobroker/adapter-core. We access it defensively so the
 * adapter still compiles and runs (in `manual` mode) on older controllers.
 */
const Credentials = __importStar(require("@iobroker/adapter-core/credentials"));
/** Read and decrypt a single credential's key from the central store; '' (and a warning) on error. */
async function readCentralKey(adapter, id) {
    if (!id) {
        return '';
    }
    if (!Credentials?.getCredentials) {
        adapter.log.warn(`Cannot read credential "${id}": the central Credentials API needs js-controller >= 7.2`);
        return '';
    }
    try {
        const cred = await Credentials.getCredentials(adapter, id);
        return (cred?.values?.key || '').trim();
    }
    catch (e) {
        adapter.log.warn(`Cannot read credential "${id}": ${e.message}`);
        return '';
    }
}
/**
 * Resolve the effective API key for the configured provider.
 * `overrideKey`/`overrideCredentialId` win over the stored config (used by the settings-dialog
 * Test button, where unsaved form values should be used).
 */
async function resolveApiKey(adapter, config, override) {
    const mode = override?.credentialType || config.credentialType || 'manual';
    if (mode === 'manager') {
        const id = (override?.credentialId || config.credentialIdApiKey || '').trim();
        return readCentralKey(adapter, id);
    }
    return (override?.apiKey || config.apiKey || '').trim();
}
/** Read and decrypt all fields of a credential from the central store; {} (and a warning) on error. */
async function readCentralValues(adapter, id) {
    if (!id) {
        return {};
    }
    if (!Credentials?.getCredentials) {
        adapter.log.warn(`Cannot read credential "${id}": the central Credentials API needs js-controller >= 7.2`);
        return {};
    }
    try {
        const cred = await Credentials.getCredentials(adapter, id);
        return cred?.values || {};
    }
    catch (e) {
        adapter.log.warn(`Cannot read credential "${id}": ${e.message}`);
        return {};
    }
}
/** Safe stringify of a credential/config field (values are strings/numbers/booleans). */
function str(v) {
    if (typeof v === 'string') {
        return v.trim();
    }
    if (typeof v === 'number' || typeof v === 'boolean') {
        return String(v);
    }
    return '';
}
/**
 * Resolve the speech (STT/TTS) credentials for OpenAI, OpenRouter, Azure and AWS.
 *  - 'manual':  the encrypted key/region config fields.
 *  - 'manager': the central credential store, keyed by the *CredentialId fields
 *               (azure values: { subscriptionKey, region }, `key` as fallback for old entries;
 *               aws values: { accessKeyId, secretAccessKey, region }).
 * The key of the cloud LLM (`llm`) is reused for OpenAI or OpenRouter speech when that speech vendor has no key of
 * its own and the LLM is of the same vendor.
 */
async function resolveVoiceCredentials(adapter, config, llm) {
    const openaiFallback = llm?.provider === 'openai' ? llm.apiKey : '';
    const openrouterFallback = llm?.provider === 'openrouter' ? llm.apiKey : '';
    if (config.voiceCredentialType === 'manager') {
        const openaiKey = config.voiceCredentialId
            ? await readCentralKey(adapter, config.voiceCredentialId)
            : openaiFallback;
        const openrouterKey = config.openrouterCredentialId
            ? await readCentralKey(adapter, config.openrouterCredentialId)
            : openrouterFallback;
        const azure = config.azureCredentialId ? await readCentralValues(adapter, config.azureCredentialId) : {};
        const aws = config.awsCredentialId ? await readCentralValues(adapter, config.awsCredentialId) : {};
        return {
            openaiKey,
            openrouterKey,
            azureKey: str(azure.subscriptionKey) || str(azure.key),
            azureRegion: str(azure.region),
            aws: {
                accessKeyId: str(aws.accessKeyId),
                secretAccessKey: str(aws.secretAccessKey),
                region: str(aws.region),
            },
        };
    }
    return {
        openaiKey: str(config.voiceApiKey) || openaiFallback,
        openrouterKey: str(config.openrouterSpeechKey) || openrouterFallback,
        azureKey: str(config.azureSpeechKey),
        azureRegion: str(config.azureSpeechRegion),
        aws: {
            accessKeyId: str(config.awsAccessKeyId),
            secretAccessKey: str(config.awsSecretAccessKey),
            region: str(config.awsRegion),
        },
    };
}
//# sourceMappingURL=credentials.js.map