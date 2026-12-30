"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SYSTEM_AI_ID = void 0;
exports.systemAiSelection = systemAiSelection;
exports.systemAiFingerprint = systemAiFingerprint;
exports.usesSystemAi = usesSystemAi;
exports.readSystemAi = readSystemAi;
exports.resolveSystemLlm = resolveSystemLlm;
exports.resolveLlm = resolveLlm;
const credentials_1 = require("./credentials");
const llm_1 = require("./llm");
/** ID of the object with the system-wide AI settings */
exports.SYSTEM_AI_ID = 'system.ai';
/** Fields of `system.ai` the assistant uses — a change of the others (like admin's chat button) needs no restart */
const USED_FIELDS = ['provider', 'model', 'credentialId', 'baseUrl', 'reasoningEffort'];
/** Reasoning efforts OpenAI knows; '' = the model's default */
const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high'];
/** Where to set them up, for the log */
const WHERE = 'admin → System settings → tab "AI"';
function text(value) {
    return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}
function reasoningEffort(value) {
    const effort = text(value);
    return REASONING_EFFORTS.includes(effort) ? effort : '';
}
/**
 * Provider, model, credential and address of `system.ai`; `null` if it names no provider the assistant knows.
 *
 * @param native the `native` of `system.ai`
 */
function systemAiSelection(native) {
    const provider = text(native?.provider);
    if (!provider || !Object.prototype.hasOwnProperty.call(llm_1.PROVIDER_PRESETS, provider)) {
        return null;
    }
    return {
        provider: provider,
        model: text(native?.model),
        credentialId: text(native?.credentialId),
        baseUrl: provider === 'custom' ? text(native?.baseUrl) : '',
        reasoningEffort: reasoningEffort(native?.reasoningEffort),
    };
}
/**
 * What of `system.ai` the assistant depends on; a change of it restarts the instance.
 *
 * @param native the `native` of `system.ai`
 */
function systemAiFingerprint(native) {
    return JSON.stringify(USED_FIELDS.map(field => text(native?.[field])));
}
/**
 * Whether the instance takes the cloud LLM from `system.ai`: provider `system`, or a provider that needs a key
 * without one (neither in the adapter nor a credential) — the custom endpoint often works without a key.
 *
 * @param cfg the configuration of the instance
 */
function usesSystemAi(cfg) {
    const provider = cfg.provider || 'openai';
    if (provider === 'system') {
        return true;
    }
    if (provider === 'none' || provider === 'pi-agent' || provider === 'custom') {
        return false;
    }
    return cfg.credentialType === 'manager' ? !text(cfg.credentialIdApiKey) : !text(cfg.apiKey);
}
/**
 * Read `system.ai`; a missing object (or one the adapter may not read) gives `undefined`.
 *
 * @param adapter the adapter
 */
async function readSystemAi(adapter) {
    try {
        const obj = await adapter.getForeignObjectAsync(exports.SYSTEM_AI_ID);
        return obj?.native;
    }
    catch {
        return undefined;
    }
}
/**
 * The cloud LLM of `system.ai`, or why there is none.
 *
 * @param adapter the adapter (reads the credential)
 * @param native the `native` of `system.ai`
 * @param explicit the provider `system` was chosen (otherwise the instance only has no key of its own)
 */
async function resolveSystemLlm(adapter, native, explicit) {
    const sel = systemAiSelection(native);
    if (!sel) {
        return {
            error: explicit
                ? `The system-wide AI settings have no provider — set one up in ${WHERE} or choose a provider here.`
                : `No API key configured — enter one in the adapter settings or set up the system-wide AI settings in ${WHERE}.`,
        };
    }
    if (sel.provider === 'custom' && !sel.baseUrl) {
        return { error: `The system-wide AI settings use an OpenAI-compatible server without address (${WHERE}).` };
    }
    const apiKey = (0, llm_1.effectiveApiKey)(sel.provider, await (0, credentials_1.readCentralKey)(adapter, sel.credentialId));
    if (!apiKey) {
        return { error: `The system-wide AI settings have no API key for ${sel.provider} (${WHERE}).` };
    }
    const preset = (0, llm_1.resolveProvider)(sel.provider, sel.baseUrl);
    return {
        provider: sel.provider,
        apiKey,
        model: sel.model || preset.defaultModel,
        baseUrl: preset.baseUrl,
        reasoningEffort: sel.reasoningEffort,
        system: true,
    };
}
/**
 * The cloud LLM of the instance: its own provider and key, or those of `system.ai` (see {@link usesSystemAi}).
 * Not for the providers `none` and `pi-agent`, which have no LLM of their own.
 *
 * @param adapter the adapter
 * @param cfg the configuration of the instance
 */
async function resolveLlm(adapter, cfg) {
    if (usesSystemAi(cfg)) {
        return resolveSystemLlm(adapter, await readSystemAi(adapter), cfg.provider === 'system');
    }
    const provider = (cfg.provider || 'openai');
    const apiKey = (0, llm_1.effectiveApiKey)(provider, await (0, credentials_1.resolveApiKey)(adapter, cfg));
    const preset = (0, llm_1.resolveProvider)(provider, cfg.baseUrl);
    return {
        provider,
        apiKey,
        model: cfg.model || preset.defaultModel,
        baseUrl: preset.baseUrl,
        reasoningEffort: '',
        system: false,
    };
}
//# sourceMappingURL=systemAi.js.map