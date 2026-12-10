'use strict';

const fs = require('fs');
const crypto = require('crypto');
const https = require('https');
const path = require('path');
const url = require('url');

const limit = 32 * 1024 * 1024;

function download(input, directory) {
    const filename = path.join(directory, 'import-' + crypto.randomBytes(12).toString('hex') + '.apkg');
    let request, writer, complete, timer;
    const remove = () => {
        try { fs.unlinkSync(filename); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    };
    const fail = error => {
        if (complete) return;
        complete = true;
        clearTimeout(timer);
        if (request) request.destroy();
        if (writer) writer.destroy();
        rejectDownload(error);
    };
    let rejectDownload;
    const promise = new Promise((resolve, reject) => {
        rejectDownload = reject;
        const get = (address, redirects) => {
            const parsed = url.parse(address);
            if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.auth) {
                fail(new Error('Enter a direct HTTPS link to an Anki deck.'));
                return;
            }
            request = https.get(parsed, response => {
                const location = response.headers.location;
                if ([301, 302, 303, 307, 308].indexOf(response.statusCode) !== -1 && location && redirects < 3) {
                    response.resume();
                    get(url.resolve(address, location), redirects + 1);
                    return;
                }
                if (response.statusCode !== 200) {
                    fail(new Error('The deck link could not be downloaded.'));
                    return;
                }
                if (Number(response.headers['content-length']) > limit) {
                    fail(new Error('The deck ZIP exceeds 32 MB.'));
                    return;
                }
                let bytes = 0;
                writer = fs.createWriteStream(filename, { mode: 384 });
                writer.on('error', fail);
                response.on('error', fail);
                response.on('aborted', () => fail(new Error('Download interrupted.')));
                response.on('data', chunk => {
                    bytes += chunk.length;
                    if (bytes > limit) fail(new Error('The deck ZIP exceeds 32 MB.'));
                });
                writer.on('close', () => {
                    if (complete) return;
                    complete = true;
                    clearTimeout(timer);
                    resolve(filename);
                });
                response.pipe(writer);
            });
            request.on('error', fail);
        };
        timer = setTimeout(() => fail(new Error('The download timed out.')), 45000);
        try { get(input, 0); } catch (error) { fail(error); }
    });
    return { promise: promise, cancel: () => fail(new Error('Download canceled.')), remove: remove };
}

module.exports = download;
