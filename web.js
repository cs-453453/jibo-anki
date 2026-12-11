'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const port = 6724;
const uploadLimit = 32 * 1024 * 1024;
const routes = {
    '/api/decks': { method: 'GET', action: 'decks' },
    '/api/decks/create': { method: 'POST', action: 'new_deck', fields: ['name'] },
    '/api/decks/rename': { method: 'POST', action: 'rename_deck', fields: ['deck', 'name'] },
    '/api/cards': { method: 'POST', action: 'add', fields: ['deck', 'front', 'back'] },
    '/api/import': { method: 'POST', action: 'import' }
};

function requestError(status, message) {
    return Object.assign(new Error(message), { status: status });
}

function readBody(request, limit, consume) {
    return new Promise((resolve, reject) => {
        let bytes = 0;
        request.on('data', chunk => {
            bytes += chunk.length;
            if (bytes > limit) {
                reject(requestError(413, 'The upload exceeds the size limit.'));
                request.destroy();
                return;
            }
            consume(chunk);
        });
        request.once('end', resolve);
        request.once('aborted', () => reject(requestError(400, 'The upload was interrupted.')));
        request.once('error', reject);
    });
}

function parseFields(request, fields) {
    const chunks = [];
    return readBody(request, 8192, chunk => chunks.push(chunk)).then(() => {
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch (error) { throw requestError(400, 'Invalid request.'); }
        const result = {};
        fields.forEach(field => {
            const limit = field === 'name' ? 100 : 500;
            if (!body || typeof body[field] !== 'string' || !body[field].trim() ||
                body[field].length > limit || (field === 'deck' && !/^[0-9]{1,20}$/.test(body[field]))) {
                throw requestError(400, 'Check the ' + field + ' field.');
            }
            result[field] = body[field];
        });
        return result;
    });
}

function importDeck(request, directory, run) {
    const file = path.join(directory, 'web-import-' + crypto.randomBytes(12).toString('hex') + '.apkg');
    return new Promise((resolve, reject) => {
        const writer = fs.createWriteStream(file, { flags: 'wx', mode: 384 });
        writer.once('error', reject);
        writer.once('close', resolve);
        request.once('aborted', () => writer.destroy(requestError(400, 'The upload was interrupted.')));
        request.once('error', error => writer.destroy(error));
        let bytes = 0;
        request.on('data', chunk => {
            bytes += chunk.length;
            if (bytes > uploadLimit) {
                writer.destroy(requestError(413, 'Deck packages must be 32 MB or smaller.'));
                request.destroy();
            }
        });
        request.pipe(writer);
    }).then(() => run('import', { path: file })).then(result => {
        fs.unlink(file, () => {});
        return result;
    }, error => {
        fs.unlink(file, () => {});
        throw error;
    });
}

function open(run, directory, onError, onVisit) {
    const interfaces = os.networkInterfaces();
    const address = [].concat(...Object.keys(interfaces).map(name => interfaces[name])).find(item =>
        item.family === 'IPv4' && !item.internal);
    const code = crypto.randomBytes(6).toString('hex');
    const token = Buffer.from(code);
    const sockets = new Set();
    let active;
    let closed = false;

    const server = http.createServer((request, response) => {
        const send = (status, type, body) => {
            if (response.finished || response.socket === null || response.socket.destroyed) return;
            response.writeHead(status, {
                'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
                'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
                'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"
            });
            response.end(body);
        };
        const json = (status, body) => send(status, 'application/json; charset=utf-8', JSON.stringify(body));
        const origin = 'http://' + request.headers.host;
        if (request.headers.origin && request.headers.origin !== origin) {
            json(403, { error: 'Cross-site requests are blocked.' });
            return;
        }
        if (request.method === 'GET' && (request.url === '/' || request.url === '/web-client.js')) {
            const page = request.url === '/';
            if (page && onVisit) {
                try { onVisit(); } catch (error) { onError(error); }
            }
            fs.readFile(path.join(__dirname, page ? 'web.html' : 'web-client.js'), (error, body) => {
                if (error) json(500, { error: 'Could not load the deck manager.' });
                else send(200, page ? 'text/html; charset=utf-8' : 'application/javascript; charset=utf-8', body);
            });
            return;
        }

        const route = Object.prototype.hasOwnProperty.call(routes, request.url) && routes[request.url];
        if (!route || request.method !== route.method) { json(404, { error: 'Page not found.' }); return; }
        const supplied = Buffer.from(request.headers['x-anki-code'] || '');
        let difference = supplied.length ^ token.length;
        for (let index = 0; index < token.length; index++) difference |= token[index] ^ (supplied[index] || 0);
        if (difference) {
            json(401, { error: 'Enter the code shown on Jibo.' });
            return;
        }
        if (active || closed) { json(409, { error: 'Jibo is still working. Try again in a moment.' }); return; }
        const upload = route.action === 'import';
        if (request.method === 'POST' && request.headers['content-type'] !==
            (upload ? 'application/octet-stream' : 'application/json')) {
            json(415, { error: 'Unsupported request format.' });
            return;
        }
        if (Number(request.headers['content-length']) > (upload ? uploadLimit : 8192)) {
            json(413, { error: upload ? 'Deck packages must be 32 MB or smaller.' : 'Request is too large.' });
            return;
        }

        const call = (action, params) => {
            if (closed) throw requestError(409, 'The deck manager was closed on Jibo.');
            return run(action, params);
        };
        active = Promise.resolve().then(() => {
            if (upload) return importDeck(request, directory, call);
            if (route.fields) return parseFields(request, route.fields).then(params => call(route.action, params));
            return call(route.action);
        }).then(result => json(200, { result: result }), error => {
            if (!error.status) onError(error);
            json(error.status || 400, { error: error.status ? error.message :
                (upload ? 'Jibo could not import this Anki package.' : 'Jibo could not complete the deck operation.') });
        }).then(() => { active = null; });
    });
    server.on('connection', socket => {
        sockets.add(socket);
        socket.setTimeout(60000, () => socket.destroy());
        socket.once('close', () => sockets.delete(socket));
    });
    const ready = new Promise((resolve, reject) => {
        server.on('error', reject);
        server.listen(port, '0.0.0.0', resolve);
    });
    return {
        url: 'http://' + (address ? address.address : 'JIBO-IP') + ':' + port,
        code: code,
        ready: ready,
        close: () => {
            if (!closed) {
                closed = true;
                server.close();
                sockets.forEach(socket => socket.destroy());
            }
            return active || Promise.resolve();
        }
    };
}

module.exports = open;
