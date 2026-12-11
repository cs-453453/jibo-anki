'use strict';

const fs = require('fs');
const randomBytes = require('crypto').randomBytes;
const path = require('path');
const readline = require('readline');
const spawn = require('child_process').spawn;

const data = '/opt/jibo/Knowledge/anki-review';
const cachedEngine = /^anki-core-[a-f0-9]{40}(?:-[a-zA-Z0-9.-]+)?$/;

function removeOldEngines(current, onError) {
    try {
        fs.readdirSync(data).forEach(name => {
            if (!cachedEngine.test(name) || name.endsWith('.tmp')) return;
            const file = path.join(data, name);
            if (file === current) return;
            try {
                if (fs.lstatSync(file).isFile()) fs.unlinkSync(file);
            } catch (error) {
                if (error.code !== 'ENOENT') onError(error);
            }
        });
    } catch (error) { onError(error); }
}

function prepare() {
    const metadata = require('./upstream.json');
    const build = metadata.commit;
    if (!/^[a-f0-9]{40}$/.test(build)) throw new Error('Invalid Anki build metadata');
    const revision = metadata.skill_commit || require('./package.json').version;
    if (!/^[a-zA-Z0-9.-]+$/.test(revision)) throw new Error('Invalid skill build metadata');
    try { fs.mkdirSync(data, 448); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const dest = path.join(data, 'anki-core-' + build + '-' + revision);
    return new Promise((resolve, reject) => {
        fs.access(dest, (fs.constants || fs).X_OK, error => {
            if (!error) { resolve(dest); return; }
            const temp = dest + '.' + randomBytes(8).toString('hex') + '.tmp';
            const input = fs.createReadStream(path.join(__dirname, 'anki-core'));
            const output = fs.createWriteStream(temp, { mode: 448 });
            let failed = false;
            const fail = error => { failed = true; input.destroy(); output.destroy(); reject(error); };
            input.on('error', fail);
            output.on('error', fail);
            output.on('close', () => {
                if (failed) {
                    fs.unlink(temp, () => {});
                    return;
                }
                try {
                    fs.chmodSync(temp, 448);
                    fs.renameSync(temp, dest);
                    resolve(dest);
                } catch (error) {
                    fs.unlink(temp, () => {});
                    reject(error);
                }
            });
            input.pipe(output);
        });
    });
}

class Engine {
    constructor(onError) {
        this.onError = onError;
        this.ready = Promise.resolve().then(prepare).then(binary => {
            if (this.stopped) throw new Error('Session closed');
            this.installedBinary = binary;
            const process = this.process = spawn(binary, [path.join(data, 'collection.anki2')], {
                stdio: ['pipe', 'pipe', 'pipe']
            });
            readline.createInterface({ input: process.stdout }).on('line', line => this.receive(line));
            process.stderr.on('data', data => this.onError(String(data)));
            process.stdin.on('error', error => this.fail(error));
            process.on('error', error => this.fail(error));
            process.on('exit', code => this.fail(new Error('Anki exited with code ' + code)));
            process.on('close', () => { this.closed = true; });
        }).catch(error => {
            this.failure = error;
            throw error;
        });
    }

    request(action, params) {
        return this.ready.then(() => new Promise((resolve, reject) => {
            if (this.stopped || this.failure) { reject(this.failure || new Error('Session closed')); return; }
            if (this.pending) { reject(new Error('Anki is busy')); return; }
            const timer = setTimeout(() => {
                this.fail(new Error('Anki took too long to respond'));
                this.process.kill();
            }, 45000);
            this.pending = { resolve: resolve, reject: reject, timer: timer };
            this.process.stdin.write(JSON.stringify(Object.assign({ action: action }, params)) + '\n');
        }));
    }

    receive(line) {
        const pending = this.pending;
        this.pending = null;
        if (!pending) return;
        clearTimeout(pending.timer);
        try {
            const response = JSON.parse(line);
            if (response.error) throw new Error(response.error);
            // Keep the previous engine until the replacement answers successfully.
            if (this.installedBinary && Object.prototype.hasOwnProperty.call(response, 'result')) {
                const binary = this.installedBinary;
                this.installedBinary = null;
                removeOldEngines(binary, this.onError);
            }
            pending.resolve(response.result);
        } catch (error) { pending.reject(error); }
    }

    fail(error) {
        this.failure = error;
        if (this.pending) {
            clearTimeout(this.pending.timer);
            this.pending.reject(error);
            this.pending = null;
        }
    }

    close() {
        this.stopped = true;
        const process = this.process;
        if (!process || this.closed || process.exitCode !== null || process.signalCode) return Promise.resolve();
        return new Promise(resolve => {
            const timer = setTimeout(() => { process.kill(); resolve(); }, 3000);
            process.once('close', () => { clearTimeout(timer); resolve(); });
            process.stdin.end();
        });
    }
}

Engine.dataDirectory = data;
module.exports = Engine;
