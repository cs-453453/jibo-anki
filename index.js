'use strict';

const path = require('path');
const jibo = require('jibo');
const BeSkill = require('@be/be-framework').BeSkill;
const buttons = ['previous', 'next', 'study', 'reveal', 'again', 'hard', 'good', 'easy',
    'decks', 'repeat', 'add', 'retry', 'import', 'account', 'sync', 'sign-in', 'sign-out',
    'upload', 'download', 'confirm', 'tools', 'undo', 'bury', 'suspend', 'flag', 'clear-flag',
    'browse', 'search', 'stats', 'new-deck', 'rename', 'back', 'edit', 'restore', 'import-deck', 'practice', 'audio', 'next-media'];
const alphabet = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const symbols = ['1234567890', '.,?!:;@#-_', "\'/&()+="];
const moreSymbols = ['!$%^*_~`|', '[]{}<>:"?', '\\'];
const functions = ['shift', 'symbols', 'space', 'backspace', 'done', 'cancel'];

class AnkiReview extends BeSkill {
    open() {
        try { this.openReview(); }
        catch (error) { this.showStartupError(error); }
    }

    showStartupError(error) {
        this.log.warn('Anki Review startup failed', error);
        const views = jibo.face.views;
        const view = views.createView('View', {
            viewConfig: { type: 'View', id: 'anki-startup-error', category: 'gui' },
            componentConfigs: [{
                type: 'Label', id: 'error', text: 'Anki could not start\n' + String(error.message || error).slice(0, 170),
                position: { x: 640, y: 360 }, targetAnchor: { x: 0.5, y: 0.5 },
                style: { fontSize: 31, fill: '#fff', align: 'center', wordWrap: true, wordWrapWidth: 650 }
            }]
        });
        view.addAction(views.ActionData.CALLBACK, { callback: () => this.exit({ noElementsOfSurprise: true }) },
            true, false, views.GESTURE.SWIPE_DOWN);
        views.changeView({ addView: view, transitionOpen: views.TRANSITION.IN });
    }

    openReview() {
        if (this.session) return;
        const s = this.session = { busy: true, decks: [], selection: 0, actions: {} };
        const views = jibo.face.views;
        const label = (id, y, size, color, x) => ({
            type: 'Label', id: id, text: ' ', position: { x: x || 640, y: y },
            targetAnchor: { x: 0.5, y: 0.5 }, style: {
                fontFamily: 'Proxima Nova Soft', fontSize: size, fill: color,
                align: 'center', wordWrap: true, wordWrapWidth: 650
            }
        });
        const positions = [
            [360, 453], [920, 453], [640, 453], [640, 453],
            [330, 453], [536, 453], [744, 453], [950, 453],
            [400, 570], [880, 570], [400, 570], [640, 570],
            [640, 570], [867, 570], [640, 453], [400, 453], [880, 453],
            [400, 453], [880, 453], [640, 453],
            [640, 570], [326, 453], [536, 453], [744, 453], [950, 453], [640, 570],
            [330, 453], [537, 453], [743, 453], [950, 453], [640, 570], [400, 570],
            [330, 453], [570, 453], [880, 570], [810, 453], [640, 665], [880, 665]
        ];
        const button = (id, x, y, width, height) => ({
            type: 'Button', id: id, position: { x: x - width / 2, y: y - height / 2 },
            assets: [{ id: id, type: 'texture', src: path.join(__dirname, 'assets', id + '.png') }],
            action: { type: views.ActionData.CALLBACK, data: { callback: () => {
                if (this.session !== s || s.busy || !s.actions[id]) return;
                const now = Date.now();
                if (s.lastTap && now - s.lastTap.at < 160 &&
                    (s.lastTap.id === id || s.lastTap.actions !== s.actions)) return;
                s.lastTap = { at: now, id: id, actions: s.actions };
                s.actions[id]();
            } } }
        });
        const controls = buttons.map((id, i) => button(id, positions[i][0], positions[i][1], 192, 90));
        s.keys = [];
        [alphabet, symbols, moreSymbols].forEach((rows, mode) => {
            rows.forEach((row, r) => {
                row.split('').forEach((character, c) => {
                    const id = 'key-' + mode + '-' + r + '-' + c;
                    s.keys.push({ id: id, character: character, mode: mode });
                    controls.push(button(id, 640 + (c - (row.length - 1) / 2) * 92, 300 + r * 95, 84, 85));
                });
            });
        });
        functions.forEach((id, i) => controls.push(button(id, 640 + (i - 2.5) * 139, 600, 130, 85)));
        s.view = views.createView('View', {
            viewConfig: { type: 'View', id: 'anki-review', category: 'gui', ignoreSwipeDown: true, transitionStageOnly: true },
            componentConfigs: [
                label('title', 126, 42, '#9bdcf8'),
                label('body', 260, 42, '#fff'),
                label('editor', 204, 36, '#fff'),
                label('details', 353, 29, '#a6d9ed'), label('stats-summary', 500, 27, '#d6e5ed'), label('media-status', 665, 25, '#d6e5ed', 320)
            ].concat(Array.from({length: 7}, (_, i) => label('chart-' + i, 191 + i * 42, 29, '#9bdcf8')),
                [330, 536, 744, 950].map((x, i) => label('interval-' + i, 390, 24, '#a6d9ed', x)), controls)
        });
        s.view.addAction(views.ActionData.CALLBACK, { callback: () => {
            if (!s.syncBusy) this.exit({ noElementsOfSurprise: true });
        } },
            true, false, views.GESTURE.SWIPE_DOWN);
        views.changeView({ addView: s.view, transitionOpen: views.TRANSITION.IN, transitionClose: views.TRANSITION.OUT },
            () => {
                if (this.session !== s) return;
                try {
                    const CardMedia = require('./media');
                    s.media = new CardMedia(s.view, this.log);
                    s.engine = this.makeEngine();
                    this.loadDecks(s);
                } catch (error) { this.showStartupError(error); }
            },
            error => { this.log.warn('Opening Anki Review failed', error); this.exit({ noElementsOfSurprise: true }); });
    }

    render(s, title, body, actions) {
        if (s.media) s.media.clear();
        s.actions = actions;
        this.mediaStatus(s, ' ');
        const bodyLabel = s.view.getComponentById('body');
        if (bodyLabel.setTargetPosition) bodyLabel.setTargetPosition(640, 260, true);
        s.view.getComponentById('title').text = title;
        s.view.getComponentById('body').text = body || ' ';
        s.view.getComponentById('editor').text = ' ';
        this.details(s, ' ');
        s.view.getComponentById('stats-summary').text = ' ';
        for (let i = 0; i < 7; i++) s.view.getComponentById('chart-' + i).text = ' ';
        for (let i = 0; i < 4; i++) s.view.getComponentById('interval-' + i).text = ' ';
        buttons.concat(functions, s.keys.map(key => key.id)).forEach(id => {
            const button = s.view.getComponentById(id);
            if (button.display) button.display.visible = Boolean(actions[id]);
            button.lockInput(!actions[id]);
        });
    }

    mediaStatus(s, text) {
        s.view.getComponentById('media-status').text = text || ' ';
    }

    renderSide(s, title, content, directory, actions, autoplay) {
        const side = typeof content === 'string' ? { text: content, visuals: [], audio: [] } : content;
        const visuals = side.visuals || [];
        const audio = side.audio || [];
        let index = 0;
        const status = text => this.mediaStatus(s, text);
        const show = () => {
            const visual = visuals[index];
            const count = visuals.length > 1 ? (index + 1) + ' / ' + visuals.length : '';
            this.details(s, count || ' ');
            s.media.show(visual, directory, () => this.details(s, visual.kind === 'math'
                ? 'Equation could not render' : 'Image unavailable · Sync now'));
        };
        const read = () => {
            s.media.stopAudio();
            status(' ');
            this.speak(s, side.text);
        };
        const play = () => {
            this.speak(s, '');
            s.stop.then(() => {
                if (this.session === s && s.actions === actions) s.media.play(audio, directory, status);
            }).catch(() => {});
        };

        if (side.text) actions.repeat = read;
        if (audio.length) actions.audio = play;
        if (visuals.length > 1) actions['next-media'] = () => { index = (index + 1) % visuals.length; show(); };

        this.render(s, title, visuals.length && side.text.length > 72 ? side.text.slice(0, 72) + '…' : this.preview(side.text), actions);
        if (visuals.length) {
            const body = s.view.getComponentById('body');
            if (body.setTargetPosition) body.setTargetPosition(640, 181, true);
            show();
        }
        if (autoplay && audio.length) play();
        else if (autoplay && side.text) read();
    }

    details(s, text) {
        s.view.getComponentById('details').text = text;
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

    run(s, action, params, done, failed) {
        s.busy = true;
        this.speak(s, '');
        if (['login', 'logout', 'sync', 'full_sync', 'import', 'new_deck', 'rename_deck'].indexOf(action) !== -1) {
            s.undoDeck = null;
        }
        s.syncBusy = ['login', 'sync', 'full_sync'].indexOf(action) !== -1;
        this.render(s, s.syncBusy ? 'AnkiWeb' : 'Anki Review',
            s.syncBusy ? 'Connecting and checking for changes…' : 'Working…', {});
        s.engine.request(action, params).then(result => {
            if (this.session !== s) return;
            s.busy = s.syncBusy = false;
            done(result);
        }).catch(error => {
            if (this.session !== s) return;
            s.busy = s.syncBusy = false;
            if (failed && !s.engine.failure) { failed(error); return; }
            this.log.warn('Anki review request failed', error);
            this.render(s, 'Anki Review', this.preview(error.message || 'Could not complete that action.'), { retry: () => {
                if (s.engine.failure) { s.engine.close(); s.engine = this.makeEngine(); }
                this.loadDecks(s);
            } });
        });
    }

    loadDecks(s, preferred) {
        this.run(s, 'decks', {}, decks => {
            s.decks = decks;
            if (preferred) s.selection = Math.max(0, decks.findIndex(deck => deck.id === preferred));
            s.selection = Math.min(s.selection, decks.length - 1);
            if (s.selection < 0) s.selection = 0;
            this.chooseDeck(s);
        });
    }

    chooseDeck(s) {
        const deck = s.decks[s.selection];
        const actions = {
            add: () => this.addCard(s, deck),
            tools: () => this.deckTools(s, deck),
            account: () => this.openAnkiWeb(s)
        };
        if (!deck) {
            this.render(s, 'Choose a deck', 'Add a card or sync with AnkiWeb.', actions);
            return;
        }
        actions.study = () => this.nextCard(s, deck.id);
        if (deck.counts && deck.counts.filtered) delete actions.add;
        if (s.selection > 0) actions.previous = () => { s.selection--; this.chooseDeck(s); };
        if (s.selection + 1 < s.decks.length) actions.next = () => { s.selection++; this.chooseDeck(s); };
        this.render(s, 'Choose a deck', this.preview(deck.name), actions);
        const counts = deck.counts;
        if (counts) this.details(s, counts.new + ' new  ·  ' + counts.learning + ' learning  ·  ' + counts.review + ' review');
    }

    nextCard(s, id) {
        this.run(s, 'next', { deck: id }, card => {
            const back = () => { this.speak(s, ''); this.loadDecks(s, id); };
            if (!card) {
                const actions = { decks: back };
                if (s.undoDeck === id) actions.undo = () => this.undoReview(s, id);
                this.render(s, 'Review complete', 'No cards are due.', actions);
                this.speak(s, 'No cards are due.');
                return;
            }
            const question = (speak) => {
                this.renderSide(s, 'Question', card.content || card.front, card.media_dir, {
                    reveal: reveal, decks: back,
                    tools: () => this.reviewTools(s, id, () => question(false))
                }, speak);
            };
            const showAnswer = (answer, speak) => {
                const actions = { decks: back,
                    tools: () => this.reviewTools(s, id, () => showAnswer(answer, false)) };
                ['again', 'hard', 'good', 'easy'].forEach((grade, index) => {
                    actions[grade] = () => this.run(s, 'grade', { ease: index + 1 }, () => {
                        s.undoDeck = id;
                        this.nextCard(s, id);
                    });
                });
                this.renderSide(s, 'Answer', answer, card.media_dir, actions, speak);
                (card.intervals || []).forEach((interval, i) => {
                    s.view.getComponentById('interval-' + i).text = interval || ' ';
                });
            };
            const reveal = () => this.run(s, 'reveal', {}, answer => showAnswer(answer, true));
            question(true);
        });
    }

    undoReview(s, deck) {
        this.run(s, 'undo', {}, () => {
            s.undoDeck = null;
            this.nextCard(s, deck);
        });
    }

    reviewTools(s, deck, back) {
        this.speak(s, '');
        const actions = {
            bury: () => this.changeReviewCard(s, 'bury', deck),
            suspend: () => this.changeReviewCard(s, 'suspend', deck),
            flag: () => this.run(s, 'flag', { value: 1 }, () => { s.undoDeck = null; back(); }),
            'clear-flag': () => this.run(s, 'flag', { value: 0 }, () => { s.undoDeck = null; back(); }),
            back: back
        };
        if (s.undoDeck === deck) actions.undo = () => this.undoReview(s, deck);
        this.render(s, 'Study tools', 'Bury hides this card until tomorrow. Suspend hides it until you restore it.', actions);
    }

    changeReviewCard(s, action, deck) {
        this.run(s, action, {}, () => {
            s.undoDeck = deck;
            this.nextCard(s, deck);
        });
    }

    deckTools(s, deck) {
        const actions = {
            'new-deck': () => this.editInput(s, 'new_deck', '', deck),
            'import-deck': () => this.enterImport(s),
            back: () => this.chooseDeck(s)
        };
        if (deck) {
            actions.browse = () => this.searchDeck(s, deck, '');
            actions.search = () => this.editInput(s, 'search', '', deck);
            actions.stats = () => this.deckStats(s, deck);
            actions.rename = () => this.editInput(s, 'rename_deck', deck.name, deck);
        }
        this.render(s, 'Deck tools', deck ? this.preview(deck.name) : 'Create or import a deck.', actions);
    }

    deckStats(s, deck) {
        this.run(s, 'stats', { deck: deck.id }, stats => {
            this.render(s, 'Reviews in the last 7 days', ' ', { back: () => this.deckTools(s, deck) });
            const maximum = Math.max(1, ...stats.history);
            stats.history.forEach((value, i) => {
                const label = i === 6 ? 'Today' : (6 - i) + 'd ago';
                const bar = '■'.repeat(Math.round(value / maximum * 14));
                s.view.getComponentById('chart-' + i).text = label + '   ' + value + '  ' + bar;
            });
            const total = deck.counts ? deck.counts.total : 0;
            const accuracy = stats.today ? ' · ' + Math.round(100 * stats.correct / stats.today) + '% correct' : '';
            s.view.getComponentById('title').text = 'Last 7 days · ' + total + ' cards';
            s.view.getComponentById('stats-summary').text =
                'Today: ' + stats.today + ' reviews · ' + Math.round(stats.seconds / 60) + ' min' + accuracy;
        });
    }

    makePractice(s, deck, query) {
        this.render(s, 'Create practice deck?', 'Practice up to 100 matching cards without changing their due dates.', {
            confirm: () => this.run(s, 'practice', { deck: deck.id, query: query }, id => {
                s.undoDeck = null;
                this.loadDecks(s, id);
            }, () => this.render(s, 'Practice deck unavailable', 'Try a search that matches cards in this deck.', {
                back: () => this.deckTools(s, deck)
            })),
            back: () => this.browseCard(s)
        });
    }

    searchDeck(s, deck, query) {
        this.run(s, 'search', { deck: deck.id, query: query }, total => {
            s.browser = { deck: deck, total: total, index: 0, query: query };
            if (total) this.browseCard(s);
            else this.render(s, 'Browse cards', 'No matching cards.', {
                search: () => this.editInput(s, 'search', query, deck), back: () => this.deckTools(s, deck)
            });
        }, () => this.render(s, 'Search could not run', 'Check the search text and try again.', {
            search: () => this.editInput(s, 'search', query, deck), back: () => this.deckTools(s, deck)
        }));
    }

    browseCard(s) {
        this.run(s, 'browse', { index: s.browser.index }, card => this.showBrowseCard(s, card, false));
    }

    showBrowseCard(s, card, answer) {
        const browser = s.browser;
        const refresh = () => this.browseCard(s);
        const flip = () => this.showBrowseCard(s, card, !answer);
        const actions = {
            reveal: flip,
            back: () => { this.speak(s, ''); this.deckTools(s, browser.deck); },
            tools: () => this.browseTools(s, card, refresh)
        };
        if (browser.index > 0) actions.previous = () => { browser.index--; refresh(); };
        if (browser.index + 1 < browser.total) actions.next = () => { browser.index++; refresh(); };
        const content = answer ? (card.back_content || card.back) : (card.front_content || card.front);
        this.renderSide(s, 'Card ' + (browser.index + 1) + ' of ' + browser.total, content, card.media_dir, actions, false);
        if (!content.visuals || !content.visuals.length) {
            this.details(s, (answer ? 'Answer' : 'Question') + '  ·  ' + card.reviews + ' reviews' +
                (card.flag ? '  ·  Flagged' : '') + (card.hidden ? '  ·  Hidden' : ''));
        }
    }

    browseTools(s, card, back) {
        const amend = (action, args) => () => this.run(s, action, args, () => { s.undoDeck = null; back(); });
        const actions = {
            back: back,
            flag: amend('flag', { card: card.id, value: card.flag ? 0 : 1 })
        };
        if (card.edit) actions.edit = () => {
            s.draft = { front: card.edit[0], back: card.edit[1], side: 'front',
                shift: false, mode: 0, card: card.id, returnTo: back };
            this.editCard(s);
        };
        if (!(s.browser.deck.counts && s.browser.deck.counts.filtered)) {
            actions.practice = () => this.makePractice(s, s.browser.deck, s.browser.query);
        }
        if (card.hidden) actions.restore = amend('restore', { card: card.id });
        this.render(s, 'Card tools', card.flag ? 'This card is flagged.' : 'Manage this card.', actions);
    }

    editInput(s, task, value, deck) {
        s.draft = { text: value, side: 'text', task: task, deck: deck, shift: false, mode: 0 };
        this.editCard(s);
    }

    makeEngine() {
        const Engine = require('./engine');
        return new Engine(error => this.log.warn('On-device Anki', error));
    }

    openAnkiWeb(s) {
        this.run(s, 'account', {}, email => {
            const decks = () => this.loadDecks(s);
            if (!email) {
                this.render(s, 'AnkiWeb', 'Sign in to sync your decks and review progress.',
                    { 'sign-in': () => this.enterLogin(s, ''), decks: decks });
                return;
            }
            const actions = {
                sync: () => this.syncAnkiWeb(s, email),
                'sign-out': () => this.confirmSignOut(s, email),
                decks: decks
            };
            this.render(s, 'AnkiWeb', this.preview(email), actions);
        });
    }

    enterLogin(s, email) {
        s.draft = { email: email, password: '', side: email ? 'password' : 'email', shift: false, mode: 0 };
        this.editCard(s);
    }

    login(s, email, password) {
        s.draft = null;
        this.run(s, 'login', { email: email, password: password }, account => {
            s.selection = 0;
            this.syncAnkiWeb(s, account);
        }, error => {
            this.render(s, 'Sign-in failed', this.preview(error.message), {
                retry: () => this.enterLogin(s, email), decks: () => this.loadDecks(s)
            });
        });
    }

    syncAnkiWeb(s, email) {
        this.run(s, 'sync', {}, choice => {
            if (!choice) { this.syncFinished(s); return; }
            const actions = { decks: () => this.loadDecks(s) };
            if (choice.download) actions.download = () => this.confirmFullSync(s, email, false);
            if (choice.upload) actions.upload = () => this.confirmFullSync(s, email, true);
            this.render(s, 'Choose sync direction', 'AnkiWeb needs a one-way sync.', actions);
        }, error => this.syncFailed(s, email, error));
    }

    confirmFullSync(s, email, upload) {
        const title = upload ? 'Upload to AnkiWeb?' : 'Download from AnkiWeb?';
        const body = upload ? 'Replace the AnkiWeb collection with Jibo’s copy?'
            : 'Replace this account’s collection on Jibo with the AnkiWeb copy?';
        this.render(s, title, body, {
            confirm: () => this.run(s, 'full_sync', { upload: upload },
                () => this.syncFinished(s), error => this.syncFailed(s, email, error)),
            decks: () => this.loadDecks(s)
        });
    }

    syncFinished(s) {
        s.selection = 0;
        this.render(s, 'Sync complete', 'Decks and review progress are up to date.',
            { decks: () => this.loadDecks(s) });
    }

    syncFailed(s, email, error) {
        const actions = {
            retry: () => this.syncAnkiWeb(s, email),
            decks: () => this.loadDecks(s)
        };
        if (/sign.in again/i.test(error.message)) actions['sign-in'] = () => this.enterLogin(s, email);
        this.render(s, 'Sync failed', this.preview(error.message), actions);
    }

    confirmSignOut(s, email) {
        this.render(s, 'Sign out of AnkiWeb?', 'Sync first to send any recent reviews. Jibo keeps this account’s local copy.',
            { confirm: () => this.run(s, 'logout', {}, () => { s.selection = 0; this.loadDecks(s); }),
                sync: () => this.syncAnkiWeb(s, email), decks: () => this.openAnkiWeb(s) });
    }

    addCard(s, deck) {
        s.draft = { front: '', back: '', side: 'front', shift: true, mode: 0, deck: deck };
        this.editCard(s);
    }

    enterImport(s) {
        s.draft = { url: '', side: 'url', shift: false, mode: 0 };
        this.editCard(s);
    }

    importDeck(s, address) {
        s.busy = true;
        this.render(s, 'Import deck', 'Downloading and opening deck…', {});
        const download = require('./download');
        const task = s.download = download(address, require('./engine').dataDirectory);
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
            symbols: () => { draft.mode = (draft.mode + 1) % 3; this.editCard(s); },
            backspace: () => { draft[side] = draft[side].slice(0, -1); this.editCard(s); },
            space: () => this.addCharacter(s, ' '),
            cancel: () => {
                s.draft = null;
                if (draft.returnTo) draft.returnTo();
                else if (side === 'text') this.deckTools(s, draft.deck);
                else if (side === 'email' || side === 'password') this.openAnkiWeb(s);
                else this.chooseDeck(s);
            }
        };
        s.keys.filter(key => key.mode === draft.mode).forEach(key => {
            actions[key.id] = () => this.addCharacter(s, draft.shift ? key.character.toUpperCase() : key.character);
        });
        const value = draft[side];
        if ((side === 'password' ? value.length : value.trim()) || draft.task === 'search') actions.done = () => {
            if (side === 'password') {
                this.login(s, draft.email, draft.password);
            } else if (side === 'email') {
                draft.side = 'password';
                draft.shift = false;
                draft.mode = 0;
                this.editCard(s);
            } else if (side === 'text') {
                if (draft.task === 'search') this.searchDeck(s, draft.deck, draft.text);
                else this.run(s, draft.task, { name: draft.text, deck: draft.deck && draft.deck.id },
                    id => { s.undoDeck = null; this.loadDecks(s, id); });
            } else if (side === 'url') {
                this.importDeck(s, draft.url.trim());
            } else if (side === 'front') {
                draft.side = 'back';
                draft.shift = true;
                draft.mode = 0;
                this.editCard(s);
            } else {
                const deck = draft.deck;
                const action = draft.card ? 'edit' : 'add';
                this.run(s, action, { card: draft.card, front: draft.front, back: draft.back, deck: deck && deck.id }, () => {
                    s.undoDeck = null;
                    if (draft.returnTo) { draft.returnTo(); return; }
                    this.speak(s, 'Card saved.');
                    this.render(s, 'Card saved', 'Added to ' + (deck ? this.preview(deck.name) : 'My Cards') + '.', {
                        add: () => this.addCard(s, deck), decks: () => this.loadDecks(s, deck && deck.id)
                    });
                });
            }
        };
        const titles = {
            url: 'Type the HTTPS deck link', front: 'Type the question', back: 'Type the answer',
            email: 'AnkiWeb email', password: 'AnkiWeb password',
            text: draft.task === 'search' ? 'Search this deck' : 'Deck name'
        };
        this.render(s, titles[side], ' ', actions);
        const visible = side === 'password' ? '•'.repeat(value.length) : value;
        const display = visible.length > 74 ? '…' + visible.slice(-73) : visible;
        s.view.getComponentById('editor').text = display + '|' + (draft.shift && !draft.mode ? '   [Shift]' : '');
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
        if (s && s.media) s.media.clear();
        Promise.all([
            s && s.engine && s.engine.close(),
            Promise.resolve(s && s.stop).catch(() => {}).then(() => jibo.embodied.speech.stop()).catch(() => {})
        ]).catch(error => this.log.warn('Closing Anki Review failed', error))
            .then(() => jibo.face.views.viewStackCleanup()).then(() => done(), done);
    }
}

module.exports = AnkiReview;
