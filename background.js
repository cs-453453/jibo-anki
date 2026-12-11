'use strict';

const fs = require('fs');
const Engine = require('./engine');
const openWeb = require('./web');

// BEam can reload the foreground modules without stopping the background script.
const key = Symbol.for('@be/anki-review/background');

exports.current = () => process[key] || null;

exports.start = function (api) {
    const previous = process[key];
    let queue = previous ? previous.stop() : Promise.resolve();
    let engine;
    let stopped = false;
    let pairing = false;
    let showPairing;
    let lastPopup = 0;
    try { fs.mkdirSync(Engine.dataDirectory, 448); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }

    function request(action, params) {
        const job = queue.then(() => {
            if (stopped) throw new Error('Anki Review is restarting.');
            const closing = engine && engine.failure ? engine.close() : Promise.resolve();
            return closing.then(() => {
                if (!engine || engine.failure) engine = new Engine(error => api.log.warn(error));
                return engine.request(action, params);
            });
        });
        queue = job.catch(() => {});
        return job;
    }

    const web = openWeb((action, params) => {
        if (api.isOpen() && !pairing) {
            const error = new Error('Finish studying on Jibo or open Deck web before editing decks.');
            error.status = 409;
            throw error;
        }
        return request(action, params);
    }, Engine.dataDirectory, error => api.log.warn(error), () => {
        const now = Date.now();
        if (stopped || pairing || now - lastPopup < 30000) return;
        if (api.isOpen()) {
            if (showPairing && showPairing()) lastPopup = now;
        } else if (api.open({ deckWeb: true })) {
            lastPopup = now;
        }
    });

    const service = {
        web: web,
        request: request,
        pairing: enabled => { pairing = enabled; },
        onPairing: callback => { showPairing = callback; },
        stop: () => {
            stopped = true;
            const closed = web.close();
            return Promise.all([closed, queue]).then(() => engine && engine.close());
        }
    };
    process[key] = service;
    web.ready.catch(error => api.log.warn('Could not open port 6724:', error));
};

exports.stop = function () {
    const service = exports.current();
    if (service) service.stop().catch(error => console.warn('Stopping Anki Review:', error));
};
