"use strict";
/**
 * The shared commands of other adapters (`HELP.md` of this repository). Every instance with
 * `common.supportedMessages.help` answers the message `help` with `{help, commands: [{command, write, standard?}]}`;
 * a command that follows the catalog carries `standard: "<family>.<command>"` (e.g. `camera.snapshot`). The registry
 * asks all running instances and keeps `standard → [instances]`, so "zeige …", "ruf … an" or "spiel … auf …" work with
 * every adapter of a kind instead of one parser per adapter.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.StandardRegistry = exports.HELP_TIMEOUT_MS = exports.REGISTRY_TTL_MS = exports.STANDARD_RE = void 0;
exports.parseHelpCommands = parseHelpCommands;
exports.compareInstances = compareInstances;
exports.standardError = standardError;
exports.listOf = listOf;
exports.pictureOf = pictureOf;
exports.redactPictures = redactPictures;
exports.playerState = playerState;
/** `family.command`: a lower-case family and a camelCase command. */
exports.STANDARD_RE = /^[a-z][a-z0-9]*\.[a-z][A-Za-z0-9]*$/;
/** How long the commands of an instance are trusted before `help` is asked again. */
exports.REGISTRY_TTL_MS = 10 * 60_000;
/** The time an instance gets to answer `help`. */
exports.HELP_TIMEOUT_MS = 5_000;
/** At most this many `help` messages at the same time (a Raspberry Pi with 40 adapters). */
const CONCURRENCY = 4;
/**
 * The catalog commands of one `help` answer. Commands without `standard`, with a malformed one or without a name are
 * left out; `standard` may also be a list, for a command that serves two families (`send` = `message.send` and
 * `speech.speak` of a messenger with voice).
 *
 * @param instance the instance that answered, e.g. `frigate.0`
 * @param answer its answer to `help`
 */
function parseHelpCommands(instance, answer) {
    const commands = answer?.commands;
    if (!Array.isArray(commands)) {
        return [];
    }
    const adapter = instance.replace(/\.\d+$/, '');
    const out = [];
    const seen = new Set();
    for (const entry of commands) {
        const c = entry;
        const command = typeof c?.command === 'string' ? c.command.trim() : '';
        if (!command) {
            continue;
        }
        const standards = Array.isArray(c?.standard) ? c.standard : [c?.standard];
        for (const s of standards) {
            const standard = typeof s === 'string' ? s.trim() : '';
            if (!exports.STANDARD_RE.test(standard) || seen.has(standard)) {
                continue;
            }
            seen.add(standard);
            out.push({ instance, adapter, command, standard, write: c?.write === true });
        }
    }
    return out;
}
/**
 * `standard → [instances]` of all running instances. Filled at the first use and again after {@link REGISTRY_TTL_MS};
 * an instance that was stopped is asked when it runs again at the next refresh. Instances whose version did not
 * change are not asked again before their TTL.
 */
class StandardRegistry {
    host;
    ttlMs;
    timeoutMs;
    known = new Map();
    loadedAt = 0;
    loading = null;
    constructor(host, opts = {}) {
        this.host = host;
        this.ttlMs = opts.ttlMs ?? exports.REGISTRY_TTL_MS;
        this.timeoutMs = opts.timeoutMs ?? exports.HELP_TIMEOUT_MS;
    }
    /** Ask `help` of every running instance that supports it; concurrent calls share one run. */
    refresh() {
        this.loading ??= this.load().finally(() => {
            this.loading = null;
        });
        return this.loading;
    }
    /** The next {@link find} asks the instances again. */
    invalidate() {
        this.loadedAt = 0;
    }
    /** All catalog commands known now, without asking anybody. */
    list() {
        return [...this.known.values()].flatMap(i => i.commands);
    }
    /**
     * The instances that offer a standard command, in the order of their ids (`a.0` before `b.0`, `x.0` before `x.1`).
     *
     * @param standard e.g. `camera.snapshot`
     */
    async find(standard) {
        if (!this.loadedAt || Date.now() - this.loadedAt > this.ttlMs) {
            await this.refresh();
        }
        return this.list().filter(c => c.standard === standard);
    }
    /** Whether an instance offers a standard command (from what is known now). */
    has(instance, standard) {
        return !!this.known.get(instance)?.commands.some(c => c.standard === standard);
    }
    /** The command an instance offers for a standard, or null. */
    commandOf(instance, standard) {
        return this.known.get(instance)?.commands.find(c => c.standard === standard) || null;
    }
    async load() {
        const view = await this.host
            .getObjectViewAsync('system', 'instance', { startkey: 'system.adapter.', endkey: 'system.adapter.香' })
            .catch(() => ({ rows: [] }));
        const candidates = [];
        for (const row of view.rows) {
            const obj = row.value;
            const instance = row.id.replace(/^system\.adapter\./, '');
            const help = obj?.common?.supportedMessages
                ?.help;
            if (!obj || !help || instance === this.host.namespace) {
                continue;
            }
            candidates.push({ instance, version: String(obj.common?.version ?? '') });
        }
        const next = new Map();
        const queue = [...candidates];
        const worker = async () => {
            for (let c = queue.shift(); c; c = queue.shift()) {
                const info = await this.ask(c.instance, c.version);
                if (info) {
                    next.set(c.instance, info);
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
        const before = this.list().length;
        this.known = new Map([...next.entries()].sort(([a], [b]) => compareInstances(a, b)));
        this.loadedAt = Date.now();
        const after = this.list();
        if (after.length !== before) {
            this.host.log.info(`Shared commands of other adapters: ${after.length ? after.map(c => `${c.instance} ${c.standard}`).join(', ') : 'none'}.`);
        }
    }
    /** The commands of one instance: asked when it runs; a stopped one keeps nothing (it cannot answer anyway). */
    async ask(instance, version) {
        const alive = await this.host.getForeignStateAsync(`system.adapter.${instance}.alive`).catch(() => null);
        if (!alive?.val) {
            return null;
        }
        const old = this.known.get(instance);
        if (old && old.version === version && this.loadedAt && Date.now() - this.loadedAt <= this.ttlMs) {
            return old;
        }
        try {
            const answer = await this.host.sendToAsync(instance, 'help', {}, { timeout: this.timeoutMs });
            return { version, commands: parseHelpCommands(instance, answer) };
        }
        catch (e) {
            this.host.log.debug(`${instance} did not answer "help": ${e.message}`);
            return old || null;
        }
    }
}
exports.StandardRegistry = StandardRegistry;
/** `a.0` before `a.1` before `a.10` before `b.0`. */
function compareInstances(a, b) {
    const [an, ai] = [a.replace(/\.\d+$/, ''), Number(a.match(/\.(\d+)$/)?.[1] ?? 0)];
    const [bn, bi] = [b.replace(/\.\d+$/, ''), Number(b.match(/\.(\d+)$/)?.[1] ?? 0)];
    return an === bn ? ai - bi : an < bn ? -1 : 1;
}
/** The error of a catalog answer (`{error, reason?}`, rule 4), or null when it succeeded. */
function standardError(answer) {
    if (answer === undefined || answer === null) {
        return { error: 'no answer', reason: 'NO_ANSWER', candidates: [] };
    }
    if (typeof answer !== 'object') {
        return null;
    }
    const a = answer;
    if (!a.error) {
        return null;
    }
    return {
        error: typeof a.error === 'string' ? a.error : JSON.stringify(a.error),
        reason: typeof a.reason === 'string' ? a.reason : '',
        candidates: Array.isArray(a.candidates) ? a.candidates.filter((c) => typeof c === 'string') : [],
    };
}
/**
 * The things of a list answer (rule 5: `{<things>: [{id, name, room?, …}]}`), e.g. `cameras` of `camera.getCameras`.
 * Also takes the bare array and the `[{value, label}]` of admin selects, which some adapters answer.
 *
 * @param answer the answer
 * @param key `cameras`, `screens`, `players`, `recipients` …
 */
function listOf(answer, key) {
    const a = answer;
    const list = Array.isArray(answer) ? answer : Array.isArray(a?.[key]) ? a[key] : [];
    const out = [];
    for (const item of list) {
        if (typeof item === 'string') {
            out.push({ id: item, name: item, raw: { id: item } });
            continue;
        }
        const i = item;
        if (!i) {
            continue;
        }
        const id = textOf(i.id) || textOf(i.value) || textOf(i.name);
        const name = textOf(i.name) || textOf(i.label) || id;
        if (!id && !name) {
            continue;
        }
        out.push({
            id: id || name,
            name: name || id,
            ...(typeof i.room === 'string' && i.room ? { room: i.room } : {}),
            raw: i,
        });
    }
    return out;
}
/** A string or a number as text; anything else ''. */
function textOf(v) {
    return typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
}
/**
 * A picture of a catalog answer (rule 7) as a data URL: `{data, contentType}` with base64, or a data URL in `data`,
 * `image` or `url`. Null for anything else (a Buffer, a path on another host).
 */
function pictureOf(answer) {
    const a = answer;
    if (!a || typeof a !== 'object') {
        return typeof answer === 'string' && answer.startsWith('data:image/') ? answer : null;
    }
    for (const key of ['data', 'image', 'url']) {
        const v = a[key];
        if (typeof v === 'string' && v.startsWith('data:image/')) {
            return v;
        }
    }
    const data = a.data;
    const type = typeof a.contentType === 'string' ? a.contentType : typeof a.mimeType === 'string' ? a.mimeType : '';
    if (typeof data === 'string' &&
        data &&
        type.startsWith('image/') &&
        /^[A-Za-z0-9+/=\r\n]+$/.test(data.slice(0, 200))) {
        return `data:${type};base64,${data}`;
    }
    return null;
}
/** Long base64 and data URLs of a message or an answer as `<image/jpeg, 180 KB>`, for the log and the trace. */
function redactPictures(value, depth = 0) {
    if (typeof value === 'string') {
        if (value.length < 1000) {
            return value;
        }
        const m = value.match(/^data:([\w/+.-]+);base64,/);
        return `<${m ? m[1] : 'data'}, ${Math.round((value.length * 3) / 4 / 1024)} KB>`;
    }
    if (!value || typeof value !== 'object' || depth > 6) {
        return value;
    }
    if (Array.isArray(value)) {
        return value.length > 50 && value.every(v => typeof v === 'number')
            ? `<${value.length} bytes>`
            : value.map(v => redactPictures(v, depth + 1));
    }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactPictures(v, depth + 1)]));
}
/** Roles of the states that control a player, the best one first. */
const PLAYER_ROLES = {
    pause: ['media.pause', 'button.pause', 'media.stop', 'button.stop'],
    next: ['media.next', 'button.next'],
    previous: ['media.prev', 'button.prev'],
    volume: ['level.volume'],
};
/**
 * The state that controls a player of `media.getPlayers`: pause, next, previous and volume need no command (`HELP.md`,
 * rule 10). It is a writable one with the role and the id of the player as a part of its own id. Null when the adapter
 * has none.
 *
 * @param states the states of the instance
 * @param playerId id of the player
 * @param action what to do; a player without a pause is stopped
 */
function playerState(states, playerId, action) {
    const own = states.filter(o => o.common?.write !== false && o._id.includes(`.${playerId}.`));
    for (const role of PLAYER_ROLES[action]) {
        const state = own.find(o => o.common.role === role);
        if (state) {
            return state;
        }
    }
    return null;
}
//# sourceMappingURL=standards.js.map