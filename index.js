'use strict';

const Engine = require('./engine');
const download = require('./download');
const path = require('path');
const jibo = require('jibo');
const BeSkill = require('@be/be-framework').BeSkill;
const buttons = ['previous', 'next', 'study', 'reveal', 'again', 'hard', 'good', 'easy',
    'decks', 'repeat', 'add', 'retry', 'import'];
const alphabet = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const symbols = ['1234567890', '.,?!:;@#-_', "\'/&()+="];
const functions = ['shift', 'symbols', 'space', 'backspace', 'done', 'cancel'];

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
        const positions = [430, 850, 640, 640, 355, 545, 735, 925, 470, 810, 545, 640, 735];
        const button = (id, x, y, texture) => ({
            type: 'Button', id: id, position: { x: x, y: y },
            assets: [{ id: id, type: 'texture', src: path.join(__dirname, 'assets', texture + '.png') }],
            action: { type: views.ActionData.CALLBACK, data: { callback: () => {
                if (this.session === s && !s.busy && s.actions[id]) s.actions[id]();
            } } }
        });
        const controls = buttons.map((id, i) => button(id, positions[i], i < 8 ? 476 : 570, id));
        s.keys = [];
        [alphabet, symbols].forEach((rows, mode) => {
            rows.forEach((row, r) => {
                row.split('').forEach((character, c) => {
                    const id = 'key-' + mode + '-' + r + '-' + c;
                    s.keys.push({ id: id, character: character, mode: mode });
                    controls.push(button(id, 640 + (c - (row.length - 1) / 2) * 66, 310 + r * 69, id));
                });
            });
        });
        functions.forEach((id, i) => controls.push(button(id, 640 + (i - 2.5) * 108, 530, id)));
        s.view = views.createView('View', {
            viewConfig: { type: 'View', id: 'anki-review', category: 'gui', ignoreSwipeDown: true, transitionStageOnly: true },
            componentConfigs: [label('title', 150, 38, '#9bdcf8'), label('body', 305, 42, '#fff'), label('editor', 221, 32, '#fff')].concat(controls)
        });
        s.view.addAction(views.ActionData.CALLBACK, { callback: () => this.exit({ noElementsOfSurprise: true }) },
            true, false, views.GESTURE.SWIPE_DOWN);
        this.render(s, 'Anki Review', 'Connecting…', {});
        views.changeView({ addView: s.view, transitionOpen: views.TRANSITION.IN, transitionClose: views.TRANSITION.OUT },
            () => {
                if (this.session === s) { s.engine = this.makeEngine(); this.loadDecks(s); }
            },
            error => { this.log.warn('Opening Anki Review failed', error); this.exit({ noElementsOfSurprise: true }); });
    }

    render(s, title, body, actions) {
        s.actions = actions;
        s.view.getComponentById('title').text = title;
        s.view.getComponentById('body').text = body || ' ';
        s.view.getComponentById('editor').text = ' ';
        buttons.concat(functions, s.keys.map(key => key.id)).forEach(id => {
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
        s.engine.request(action, params).then(result => {
            if (this.session !== s) return;
            s.busy = false;
            done(result);
        }).catch(error => {
            if (this.session !== s) return;
            s.busy = false;
            this.log.warn('Anki review request failed', error);
            this.render(s, 'Anki Review', 'Could not complete that action.', { retry: () => {
                if (s.engine.failure) { s.engine.close(); s.engine = this.makeEngine(); }
                this.loadDecks(s);
            } });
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
            this.render(s, 'Choose a deck', 'Add a card to get started.', { add: () => this.addCard(s), import: () => this.enterImport(s) });
            return;
        }
        const actions = { study: () => this.nextCard(s, deck.id), add: () => this.addCard(s),
            import: () => this.enterImport(s) };
        if (s.selection > 0) actions.previous = () => { s.selection--; this.chooseDeck(s); };
        if (s.selection + 1 < s.decks.length) actions.next = () => { s.selection++; this.chooseDeck(s); };
        this.render(s, 'Choose a deck', this.preview(deck.name), actions);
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
            const reveal = () => this.run(s, 'reveal', {}, answer => {
                const read = () => this.speak(s, answer);
                const actions = { decks: back, repeat: read };
                ['again', 'hard', 'good', 'easy'].forEach((grade, index) => {
                    actions[grade] = () => this.run(s, 'grade', { ease: index + 1 },
                        () => this.nextCard(s, id));
                });
                this.render(s, 'Answer', this.preview(answer), actions);
                read();
            });
            this.render(s, 'Question', this.preview(card.front), { reveal: reveal, decks: back, repeat: front });
            front();
        });
    }

    makeEngine() {
        return new Engine(error => this.log.warn('On-device Anki', error));
    }

    addCard(s) {
        s.draft = { front: '', back: '', side: 'front', shift: true, mode: 0 };
        this.editCard(s);
    }

    enterImport(s) {
        s.draft = { url: '', side: 'url', shift: false, mode: 0 };
        this.editCard(s);
    }

    importDeck(s, address) {
        s.busy = true;
        this.render(s, 'Import deck', 'Downloading and opening deck…', {});
        const task = s.download = download(address, Engine.dataDirectory);
        task.promise.then(file => {
            if (this.session === s) return s.engine.request('import', { path: file });
        }).then(() => {
            if (this.session !== s) return;
            s.busy = false;
            this.speak(s, 'Deck imported.');
            this.render(s, 'Deck imported', 'Your deck is ready to study.', { decks: () => this.loadDecks(s) });
        }).catch(error => {
            if (this.session !== s) return;
            s.busy = false;
            this.log.warn('Anki deck import failed', error);
            this.render(s, 'Import failed', 'Check the direct HTTPS deck link and try again.',
                { retry: () => this.editCard(s), decks: () => this.loadDecks(s) });
        }).then(() => {
            try { task.remove(); } catch (error) { this.log.warn('Could not remove temporary deck', error); }
            if (s.download === task) s.download = null;
        });
    }

    editCard(s) {
        const draft = s.draft;
        const side = draft.side;
        const actions = {
            shift: () => { draft.shift = !draft.shift; this.editCard(s); },
            symbols: () => { draft.mode = 1 - draft.mode; this.editCard(s); },
            backspace: () => { draft[side] = draft[side].slice(0, -1); this.editCard(s); },
            space: () => this.addCharacter(s, ' '),
            cancel: () => this.chooseDeck(s)
        };
        s.keys.filter(key => key.mode === draft.mode).forEach(key => {
            actions[key.id] = () => this.addCharacter(s, draft.shift ? key.character.toUpperCase() : key.character);
        });
        if (draft[side].trim()) actions.done = () => {
            if (side === 'url') {
                this.importDeck(s, draft.url.trim());
            } else if (side === 'front') {
                draft.side = 'back';
                draft.shift = true;
                draft.mode = 0;
                this.editCard(s);
            } else {
                this.run(s, 'add', { front: draft.front, back: draft.back }, () => {
                    this.speak(s, 'Card saved in My Cards.');
                    s.busy = false;
                    this.render(s, 'Card saved', 'Added to My Cards.', {
                        add: () => this.addCard(s), decks: () => this.loadDecks(s)
                    });
                });
            }
        };
        this.render(s, side === 'url' ? 'Type the HTTPS deck link' : (side === 'front' ? 'Type the question' : 'Type the answer'), ' ', actions);
        const value = draft[side];
        const display = value.length > 104 ? '…' + value.slice(-103) : value;
        s.view.getComponentById('editor').text = display + '│' + (draft.shift && !draft.mode ? '   ⇧' : '');
    }

    addCharacter(s, character) {
        const draft = s.draft;
        if (draft[draft.side].length < 500) draft[draft.side] += character;
        if (!draft.mode && /[a-z]/i.test(character)) draft.shift = false;
        this.editCard(s);
    }

    preview(text) {
        return text.length > 145 ? text.slice(0, 145) + '…' : text;
    }

    close(done) {
        const s = this.session;
        this.session = null;
        if (s && s.download) s.download.cancel();
        Promise.all([
            s && s.engine && s.engine.close(),
            Promise.resolve(s && s.stop).catch(() => {}).then(() => jibo.embodied.speech.stop()).catch(() => {})
        ]).catch(error => this.log.warn('Closing Anki Review failed', error))
            .then(() => jibo.face.views.viewStackCleanup()).then(() => done(), done);
    }
}

module.exports = AnkiReview;
