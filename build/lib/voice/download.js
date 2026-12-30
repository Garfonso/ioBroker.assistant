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
exports.downloadFile = downloadFile;
exports.extractArchive = extractArchive;
/**
 * Small download + extract helpers for the local engines (Piper binary/voices, Vosk models).
 * Files land in the writable instance data dir so they survive adapter upgrades.
 */
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const node_child_process_1 = require("node:child_process");
/** Download a file to `dest` (skips if it already exists). */
async function downloadFile(url, dest, log) {
    if (fs.existsSync(dest)) {
        return;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    log.info(`Downloading ${path.basename(dest)} …`);
    const res = await fetch(url);
    if (!res.ok) {
        throw new Error(`download ${url} failed: HTTP ${res.status}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    // Write to a temp file first so an interrupted download does not leave a truncated "valid" file.
    const tmp = `${dest}.part`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, dest);
    log.info(`Saved ${path.basename(dest)} (${(buf.length / 1e6).toFixed(1)} MB).`);
}
/** Extract a `.tar.gz`/`.tgz` (via `tar`) or `.zip` (via `unzip`) into `destDir`. */
function extractArchive(archive, destDir, log) {
    fs.mkdirSync(destDir, { recursive: true });
    const isZip = archive.endsWith('.zip');
    const cmd = isZip ? 'unzip' : 'tar';
    const args = isZip ? ['-o', archive, '-d', destDir] : ['-xzf', archive, '-C', destDir];
    return new Promise((resolve, reject) => {
        const child = (0, node_child_process_1.spawn)(cmd, args);
        child.stderr?.on('data', d => log.debug(`${cmd}: ${String(d).trim()}`));
        child.on('error', e => reject(new Error(`${cmd} failed: ${e.message} — is '${cmd}' installed?`)));
        child.on('close', code => (code === 0 ? resolve() : reject(new Error(`${cmd} exited with code ${code}`))));
    });
}
//# sourceMappingURL=download.js.map