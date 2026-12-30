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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.VOICE_FEATURES = exports.PROBE_MS = exports.BROWSE_MS = exports.ESPHOME_SERVICE = void 0;
exports.voiceFeatures = voiceFeatures;
exports.parseTxt = parseTxt;
exports.browseEsphome = browseEsphome;
exports.probeEsphome = probeEsphome;
exports.rowOf = rowOf;
exports.discoverSatellites = discoverSatellites;
exports.movedDevices = movedDevices;
/**
 * Finding ESPHome voice satellites in the network.
 *
 * Every ESPHome device announces itself by mDNS as `_esphomelib._tcp` — the ESP32 firmware (Voice PE, Waveshare and
 * the like) and linux-voice-assistant (ThirdReality) alike, because that is how Home Assistant finds them. The
 * announcement names the device, its address and port, its MAC and whether its API is encrypted (TXT
 * `api_encryption`), but not whether it is a voice satellite: a light switch looks the same. That only the device
 * info says (`voice_assistant_feature_flags`), so a device found is asked once: Hello and DeviceInfoRequest, nothing
 * subscribed, then disconnect. Both firmwares take several API clients at a time, so this does not disturb a client
 * that is connected; an encrypted device cannot be asked without its key.
 *
 * The same search keeps a table row up to date when the router gives its device another address: the adapter keeps
 * the MAC of every satellite that connected once (`native.mac` of `satellites.<id>`), and a row that stays offline is
 * looked up by it ({@link movedDevices}).
 *
 * mDNS reaches only the own network segment: devices in another VLAN (without an mDNS reflector) and an ioBroker in
 * Docker without host networking find nothing — the address is then entered by hand, as before.
 */
const net = __importStar(require("node:net"));
const multicast_dns_1 = __importDefault(require("multicast-dns"));
const esphome_1 = require("./esphome");
const esphomeProto_1 = require("./esphomeProto");
exports.ESPHOME_SERVICE = '_esphomelib._tcp.local';
/** How long a search listens for answers. Devices answer within a few hundred ms; a second query covers a lost one. */
exports.BROWSE_MS = 4000;
/** How long a device may take to say what it is. */
exports.PROBE_MS = 3000;
/** Devices asked at the same time. */
const PROBE_PARALLEL = 4;
/** `voice_assistant_feature_flags` of the device info (`VoiceAssistantFeature` in ESPHome's api.proto). */
exports.VOICE_FEATURES = [
    [1, 'voice'],
    [2, 'speaker'],
    [4, 'apiAudio'],
    [8, 'timers'],
    [16, 'announce'],
    [32, 'startConversation'],
];
/** Names of the voice features in a flag value. */
function voiceFeatures(flags) {
    return exports.VOICE_FEATURES.filter(([bit]) => (flags & bit) !== 0).map(([, name]) => name);
}
const SERVICE_SUFFIX = `.${exports.ESPHOME_SERVICE}`;
/** TXT data as multicast-dns decodes it (a list of `key=value` buffers) → lower-case keys and their values. */
function parseTxt(data) {
    const out = {};
    const entries = Array.isArray(data) ? data : data == null ? [] : [data];
    for (const entry of entries) {
        const text = Buffer.isBuffer(entry) ? entry.toString('utf8') : typeof entry === 'string' ? entry : '';
        const eq = text.indexOf('=');
        if (eq > 0) {
            out[text.slice(0, eq).toLowerCase()] = text.slice(eq + 1);
        }
    }
    return out;
}
/** Puts the records of all answers together: one answer can hold everything, or the PTR alone and the rest later. */
class Announcements {
    /** Instance name (lower case) → its spelling and who announced it. */
    instances = new Map();
    srv = new Map();
    txt = new Map();
    hosts = new Map();
    add(response, from) {
        const records = [...(response.answers || []), ...(response.additionals || [])];
        for (const record of records) {
            const key = String(record?.name || '').toLowerCase();
            if (record.type === 'PTR' && key === exports.ESPHOME_SERVICE && typeof record.data === 'string') {
                const instance = record.data.toLowerCase();
                if (instance.endsWith(SERVICE_SUFFIX) && !this.instances.has(instance)) {
                    this.instances.set(instance, { name: record.data, from });
                }
            }
            else if (record.type === 'SRV' && key.endsWith(SERVICE_SUFFIX)) {
                const data = record.data;
                if (typeof data?.target === 'string' && data.target) {
                    this.srv.set(key, { target: data.target, port: Number(data.port) || esphome_1.DEFAULT_PORT });
                }
            }
            else if (record.type === 'TXT' && key.endsWith(SERVICE_SUFFIX)) {
                this.txt.set(key, parseTxt(record.data));
            }
            else if (record.type === 'A' && typeof record.data === 'string' && net.isIPv4(record.data)) {
                this.hosts.set(key, record.data);
            }
        }
    }
    /** Questions for what an announcement left out: SRV and TXT of an instance, the address of its host. */
    missing() {
        const questions = [];
        for (const [key, { name }] of this.instances) {
            const srv = this.srv.get(key);
            if (!srv) {
                questions.push({ name, type: 'SRV' });
            }
            else if (!this.hosts.has(srv.target.toLowerCase())) {
                questions.push({ name: srv.target, type: 'A' });
            }
            if (!this.txt.has(key)) {
                questions.push({ name, type: 'TXT' });
            }
        }
        return questions;
    }
    devices() {
        const devices = [];
        for (const [key, { name, from }] of this.instances) {
            const srv = this.srv.get(key);
            const txt = this.txt.get(key) || {};
            const address = (srv && this.hosts.get(srv.target.toLowerCase())) || (net.isIPv4(from) ? from : '');
            if (!address) {
                continue;
            }
            devices.push({
                name: name.slice(0, name.length - SERVICE_SUFFIX.length),
                host: srv?.target || '',
                address,
                port: srv?.port || esphome_1.DEFAULT_PORT,
                mac: (0, esphome_1.normalizeMac)(txt.mac),
                friendlyName: txt.friendly_name || '',
                version: txt.version || '',
                platform: txt.platform || '',
                board: txt.board || '',
                project: txt.project_name || '',
                encryption: txt.api_encryption ? 'required' : txt.api_encryption_supported ? 'supported' : '',
            });
        }
        return devices.sort((a, b) => a.name.localeCompare(b.name));
    }
}
function defaultMdns(options) {
    return (0, multicast_dns_1.default)(options.interface ? { interface: options.interface } : undefined);
}
/**
 * Ask the network for ESPHome devices and collect the answers for `timeoutMs`. Rejects only if mDNS could not be
 * used at all (e.g. UDP 5353 taken without sharing) and nothing was found.
 */
function browseEsphome(options = {}) {
    const timeoutMs = options.timeoutMs || exports.BROWSE_MS;
    return new Promise((resolve, reject) => {
        let mdns;
        try {
            mdns = (options.mdns || defaultMdns)({ interface: options.interface || undefined });
        }
        catch (e) {
            reject(e);
            return;
        }
        const announcements = new Announcements();
        const asked = new Set();
        let failed = null;
        let done = false;
        let again;
        let end;
        const ask = (questions) => {
            const fresh = questions.filter(q => {
                const key = `${q.type} ${q.name.toLowerCase()}`;
                return !asked.has(key) && !!asked.add(key);
            });
            if (fresh.length) {
                try {
                    mdns.query({ questions: fresh });
                }
                catch (e) {
                    failed = e;
                }
            }
        };
        const browse = () => {
            try {
                mdns.query({ questions: [{ name: exports.ESPHOME_SERVICE, type: 'PTR' }] });
            }
            catch (e) {
                failed = e;
            }
        };
        const finish = () => {
            if (done) {
                return;
            }
            done = true;
            clearTimeout(again);
            clearTimeout(end);
            try {
                mdns.destroy();
            }
            catch {
                /* already closed */
            }
            const devices = announcements.devices();
            if (failed && !devices.length) {
                reject(failed);
            }
            else {
                resolve(devices);
            }
        };
        mdns.on('response', (response, rinfo) => {
            announcements.add(response, rinfo?.address || '');
            ask(announcements.missing());
        });
        mdns.on('error', error => {
            failed = error;
            finish();
        });
        // Malformed packets of other devices in the network — not ours to report.
        mdns.on('warning', () => { });
        browse();
        if (!done) {
            again = setTimeout(browse, Math.min(1000, Math.round(timeoutMs / 3)));
            end = setTimeout(finish, timeoutMs);
        }
    });
}
/**
 * Ask a device what it is: Hello and DeviceInfoRequest over the plain-text API, then disconnect. Both are allowed
 * before authentication, and nothing is subscribed — another client of the device sees nothing of it.
 */
function probeEsphome(host, port = esphome_1.DEFAULT_PORT, timeoutMs = exports.PROBE_MS) {
    return new Promise(resolve => {
        let rx = Buffer.alloc(0);
        let settled = false;
        const socket = net.createConnection({ host, port });
        const settle = (result) => {
            if (settled) {
                return;
            }
            settled = true;
            socket.setTimeout(0);
            if (result.ok) {
                try {
                    socket.write((0, esphomeProto_1.encode)(new esphomeProto_1.pb.DisconnectRequest()));
                }
                catch {
                    /* gone already */
                }
                socket.end();
                setTimeout(() => socket.destroy(), 200).unref();
            }
            else {
                socket.destroy();
            }
            resolve(result);
        };
        // Inactivity: no connection, or no answer after our request.
        socket.setTimeout(timeoutMs);
        socket.on('timeout', () => settle({ ok: false, error: 'timeout', message: `no answer within ${timeoutMs / 1000} s` }));
        socket.setNoDelay(true);
        socket.on('connect', () => {
            const hello = new esphomeProto_1.pb.HelloRequest();
            hello.setClientInfo('ioBroker.assistant (search)');
            hello.setApiVersionMajor(1);
            hello.setApiVersionMinor(10);
            socket.write(Buffer.concat([(0, esphomeProto_1.encode)(hello), (0, esphomeProto_1.encode)(new esphomeProto_1.pb.DeviceInfoRequest())]));
        });
        socket.on('data', data => {
            rx = rx.length ? Buffer.concat([rx, data]) : data;
            let frames;
            try {
                ({ frames, rest: rx } = (0, esphomeProto_1.decode)(rx));
            }
            catch (e) {
                // A device with an encryption key answers plain text with a frame of the encrypted transport.
                const encrypted = rx[0] === 1;
                settle({
                    ok: false,
                    error: encrypted ? 'encrypted' : 'protocol',
                    message: encrypted ? 'the API is encrypted' : e.message,
                });
                return;
            }
            for (const frame of frames) {
                if (frame.name === 'DeviceInfoResponse' && frame.message) {
                    const info = frame.message;
                    settle({
                        ok: true,
                        info: {
                            name: info.getName() || '',
                            friendlyName: info.getFriendlyName?.() || '',
                            model: info.getModel() || '',
                            manufacturer: info.getManufacturer?.() || '',
                            mac: (0, esphome_1.normalizeMac)(info.getMacAddress?.()),
                            version: info.getEsphomeVersion() || '',
                            voiceFlags: info.getVoiceAssistantFeatureFlags?.() || 0,
                        },
                    });
                    return;
                }
            }
        });
        socket.on('error', e => settle({ ok: false, error: 'unreachable', message: e.message }));
        socket.on('close', () => settle({ ok: false, error: 'protocol', message: 'the device closed the connection without an answer' }));
    });
}
/** The table row that belongs to a device found, -1 if none. */
function rowOf(rows, device, known) {
    const address = (0, esphome_1.esphomeAddress)({ ip: device.address, port: device.port });
    const host = device.host.toLowerCase().replace(/\.$/, '');
    const name = device.name.toLowerCase();
    const byMac = device.mac ? known.find(k => k.mac === device.mac)?.address : undefined;
    return rows.findIndex(row => {
        const own = (0, esphome_1.esphomeAddress)(row);
        const ip = (row.ip || '').trim().toLowerCase().replace(/\.$/, '');
        const samePort = (Number(row.port) || esphome_1.DEFAULT_PORT) === device.port;
        return (own === address ||
            own === byMac ||
            (samePort && !!ip && (ip === host || ip === name || ip === `${name}.local`)));
    });
}
/** Run `work` over `items`, at most `parallel` at a time. */
async function inBatches(items, parallel, work) {
    const out = new Array(items.length);
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const i = next++;
            out[i] = await work(items[i]);
        }
    };
    await Promise.all(Array.from({ length: Math.min(parallel, items.length) }, worker));
    return out;
}
/**
 * Search the network and ask every device found that is not in the table yet. Voice satellites first, then
 * devices that could not be asked, then the others; devices of the table last.
 */
async function discoverSatellites(options) {
    const probe = options.probe || probeEsphome;
    const found = await options.browse();
    const devices = await inBatches(found, PROBE_PARALLEL, async (device) => {
        const result = {
            ...device,
            configured: rowOf(options.rows, device, options.known) >= 0,
            model: '',
            manufacturer: '',
            voice: null,
            features: [],
            problem: '',
        };
        if (result.configured) {
            return result;
        }
        if (device.encryption === 'required') {
            result.problem = 'encrypted';
            return result;
        }
        const answer = await probe(device.address, device.port);
        if (!answer.ok) {
            result.problem = answer.error;
            return result;
        }
        const { info } = answer;
        result.friendlyName = result.friendlyName || info.friendlyName;
        result.model = info.model;
        result.manufacturer = info.manufacturer;
        result.mac = result.mac || info.mac;
        result.version = result.version || info.version;
        result.voice = (info.voiceFlags & 1) !== 0;
        result.features = voiceFeatures(info.voiceFlags);
        return result;
    });
    const rank = (d) => (d.configured ? 3 : d.voice === true ? 0 : d.voice === null ? 1 : 2);
    return devices.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
/**
 * Rows to point to a new address: the row is switched on and `offline`, its IP is an address (a host name is the
 * resolver's business), its satellite reported a MAC once, and a device with that MAC answers under another address
 * that no other row has.
 */
function movedDevices(rows, known, found, offline) {
    const addresses = rows.map(row => (0, esphome_1.esphomeAddress)(row));
    const moved = [];
    rows.forEach((row, index) => {
        const from = addresses[index];
        // A row switched off is offline on purpose: it is not connected, so there is nothing to follow.
        if (!from || !(0, esphome_1.esphomeDeviceEnabled)(row) || !net.isIPv4((row.ip || '').trim()) || !offline(from)) {
            return;
        }
        const mac = known.find(k => k.address === from)?.mac;
        if (!mac) {
            return;
        }
        const now = found.filter(d => d.mac === mac);
        if (now.length !== 1) {
            return;
        }
        const to = (0, esphome_1.esphomeAddress)({ ip: now[0].address, port: now[0].port });
        if (to !== from && !addresses.includes(to) && !moved.some(m => (0, esphome_1.esphomeAddress)(m) === to)) {
            moved.push({ index, from, ip: now[0].address, port: now[0].port });
        }
    });
    return moved;
}
//# sourceMappingURL=esphomeDiscovery.js.map