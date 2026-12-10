'use strict';

const http = require('http');
const path = require('path');
const jibo = require('jibo');
const BeSkill = require('@be/be-framework').BeSkill;
const buttons = ['previous', 'next', 'study', 'reveal', 'again', 'hard', 'good', 'easy', 'decks', 'repeat'];

function request(config, action, params) {
    return new Promise((resolve, reject) => {
        const body = JSON.stringify({ action: action, params: params });
        const req = http.request({
            hostname: config.host, port: config.port, path: '/review', method: 'POST',
            headers: {
                Authorization: 'Bearer ' + config.token,
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body)
            }
        }, response => {
            let data = '';
            response.setEncoding('utf8');
            response.on('error', reject);
            response.on('data', chunk => {
                data += chunk;
                if (data.length > 262144) req.destroy(new Error('Response too large'));
            });
            response.on('end', () => {
                try {
                    const message = JSON.parse(data);
                    if (response.statusCode !== 200) throw new Error(message.error);
                    resolve(message.result);
                } catch (error) { reject(error); }
            });
        });
        req.setTimeout(7000, () => req.destroy(new Error('Connection timed out')));
        req.on('error', reject);
        req.end(body);
    });
}

class AnkiReview extends BeSkill {
    open() {
        if (this.session) return;
        const s = this.session = { busy: true, decks: [], selection: 0, actions: {} };
        const views = jibo.face.views;
        const label = (id, y, size, color) => ({
            type: 'Label', id: id, text: ' ', position: { x: 640, y: y },
            targetAnchor: { x: 0.5, y: 0.5 }, style: {
                fontFamily: 'Proxima Nova Soft', fontSize: size, fill: color,
                align: 'center', wordWrap: true, wordWrapWidth: 650
            }
        });
        const positions = [430, 850, 640, 640, 355, 545, 735, 925, 470, 810];
        const controls = buttons.map((id, i) => ({
            type: 'Button', id: id, position: { x: positions[i], y: i < 8 ? 476 : 570 },
            assets: [{ id: id, type: 'texture', src: path.join(__dirname, 'assets', id + '.png') }],
            action: { type: views.ActionData.CALLBACK, data: { callback: () => {
                if (this.session === s && !s.busy && s.actions[id]) s.actions[id]();
            } } }
        }));
        s.view = views.createView('View', {
            viewConfig: { type: 'View', id: 'anki-review', category: 'gui', ignoreSwipeDown: true, transitionStageOnly: true },
            componentConfigs: [label('title', 150, 38, '#9bdcf8'), label('body', 305, 42, '#fff')].concat(controls)
        });
        s.view.addAction(views.ActionData.CALLBACK, { callback: () => this.exit({ noElementsOfSurprise: true }) },
            true, false, views.GESTURE.SWIPE_DOWN);
        this.render(s, 'Anki Review', 'Connecting…', {});
        views.changeView({ addView: s.view, transitionOpen: views.TRANSITION.IN, transitionClose: views.TRANSITION.OUT },
            () => { if (this.session === s) this.loadDecks(s); },
            error => { this.log.warn('Opening Anki Review failed', error); this.exit({ noElementsOfSurprise: true }); });
    }

    render(s, title, body, actions) {
        s.actions = actions;
        s.view.getComponentById('title').text = title;
        s.view.getComponentById('body').text = body || ' ';
        buttons.forEach(id => {
            const button = s.view.getComponentById(id);
            button.display.visible = Boolean(actions[id]);
            button.lockInput(!actions[id]);
        });
    }

    speak(s, text) {
        const speech = jibo.embodied.speech;
        const turn = s.turn = {};
        s.stop = (s.stop || Promise.resolve()).catch(() => {}).then(() => speech.stop());
        s.stop.then(() => {
            if (this.session !== s || s.turn !== turn) return;
            const safe = text.slice(0, 1000).replace(/[<>&]/g, ' ');
            return safe ? speech.speak(safe, {}) : undefined;
        }).catch(error => this.log.warn('Anki speech failed', error));
    }

    run(s, action, params, done) {
        s.busy = true;
        this.speak(s, '');
        this.render(s, 'Anki Review', 'Working…', {});
        let config;
        try { config = require('./config.json'); } catch (error) {
            s.busy = false;
            this.render(s, 'Anki Review', 'Add config.json and reinstall the skill.', {});
            return;
        }
        request(config, action, params).then(result => {
            if (this.session !== s) return;
            s.busy = false;
            done(result);
        }).catch(error => {
            if (this.session !== s) return;
            s.busy = false;
            this.log.warn('Anki review request failed', error);
            this.render(s, 'Anki Review', 'Check the companion, then tap Decks.', { decks: () => this.loadDecks(s) });
        });
    }

    loadDecks(s) {
        this.run(s, 'decks', {}, decks => {
            s.decks = decks;
            s.selection = Math.min(s.selection, decks.length - 1);
            if (s.selection < 0) s.selection = 0;
            this.chooseDeck(s);
        });
    }

    chooseDeck(s) {
        const deck = s.decks[s.selection];
        if (!deck) {
            this.render(s, 'Choose a deck', 'Import a deck on your computer.', { decks: () => this.loadDecks(s) });
            return;
        }
        const actions = { study: () => this.nextCard(s, deck.id) };
        if (s.selection > 0) actions.previous = () => { s.selection--; this.chooseDeck(s); };
        if (s.selection + 1 < s.decks.length) actions.next = () => { s.selection++; this.chooseDeck(s); };
        this.render(s, 'Choose a deck', deck.name, actions);
    }

    nextCard(s, id) {
        this.run(s, 'next', { deck: id }, card => {
            const back = () => { this.speak(s, ''); this.chooseDeck(s); };
            if (!card) {
                this.render(s, 'Review complete', 'No cards are due.', { decks: back });
                this.speak(s, 'No cards are due.');
                return;
            }
            const front = () => this.speak(s, card.front);
            const reveal = () => this.run(s, 'reveal', { ticket: card.ticket }, answer => {
                const read = () => this.speak(s, answer);
                const actions = { decks: back, repeat: read };
                ['again', 'hard', 'good', 'easy'].forEach((grade, index) => {
                    actions[grade] = () => this.run(s, 'grade', { ticket: card.ticket, ease: index + 1 },
                        () => this.nextCard(s, id));
                });
                this.render(s, 'Answer', this.preview(answer), actions);
                read();
            });
            this.render(s, 'Question', this.preview(card.front), { reveal: reveal, decks: back, repeat: front });
            front();
        });
    }

    preview(text) {
        return text.length > 145 ? text.slice(0, 145) + '…' : text;
    }

    close(done) {
        const s = this.session;
        this.session = null;
        Promise.resolve(s && s.stop).catch(() => {}).then(() => jibo.embodied.speech.stop()).catch(() => {})
            .then(() => jibo.face.views.viewStackCleanup()).then(() => done(), done);
    }
}

module.exports = AnkiReview;
