'use strict';

const element = id => document.getElementById(id);
const value = id => element(id).value;
let code = '';
let selected = '';
let busy = false;

async function request(url, body, format) {
    const headers = { 'X-Anki-Code': code };
    if (body) headers['Content-Type'] = format || 'application/json';
    let response;
    try {
        response = await fetch('/api/' + url, {
            headers: headers, method: body ? 'POST' : 'GET',
            body: body ? (format ? body : JSON.stringify(body)) : undefined
        });
    } catch (error) { throw new Error('Could not reach Jibo. Check that Deck web is still open.'); }
    const reply = await response.json();
    if (response.status === 401) {
        element('manager').hidden = true;
        element('connect').hidden = false;
    }
    if (!response.ok) throw new Error(reply.error);
    return reply.result;
}

function select(deck) {
    selected = deck ? deck.id : '';
    element('edit').hidden = !deck;
    if (!deck) return;
    element('edit-title').textContent = deck.name;
    element('name').value = deck.name;
    element('add').hidden = !!(deck.counts && deck.counts.filtered);
}

async function decks() {
    const list = await request('decks');
    const container = element('decks');
    container.textContent = '';
    if (!list.length) container.appendChild(document.createElement('li')).textContent = 'No decks yet.';
    list.forEach(deck => {
        const row = container.appendChild(document.createElement('li'));
        const detail = row.appendChild(document.createElement('div'));
        detail.appendChild(document.createElement('strong')).textContent = deck.name;
        if (deck.counts) {
            detail.appendChild(document.createElement('small')).textContent =
                deck.counts.new + ' new · ' + deck.counts.learning + ' learning · ' + deck.counts.review + ' due';
        }
        const button = row.appendChild(document.createElement('button'));
        button.textContent = 'Manage';
        button.setAttribute('aria-label', 'Manage ' + deck.name);
        button.className = 'secondary';
        button.disabled = busy;
        button.onclick = () => { select(deck); element('name').focus(); };
    });
    select(list.find(deck => deck.id === selected));
}

async function run(action, success) {
    if (busy) return;
    busy = true;
    const status = element('status');
    const setDisabled = disabled => document.querySelectorAll('button').forEach(button => {
        button.disabled = disabled;
    });
    setDisabled(true);
    status.removeAttribute('data-error');
    status.textContent = 'Working on Jibo…';
    try { await action(); status.textContent = success; }
    catch (error) { status.setAttribute('data-error', ''); status.textContent = error.message; }
    finally { busy = false; setDisabled(false); }
}

function submit(id, action, success) {
    element(id).onsubmit = event => { event.preventDefault(); run(action, success); };
}

submit('connect', async () => {
    code = value('code').trim().toLowerCase();
    await decks();
    element('connect').reset();
    element('connect').hidden = true;
    element('manager').hidden = false;
}, 'Connected to Jibo.');
element('refresh').onclick = () => run(decks, 'Decks refreshed.');
submit('create', async () => {
    selected = await request('decks/create', { name: value('new-name') });
    element('create').reset();
    await decks();
}, 'Deck ready.');
submit('rename', async () => {
    await request('decks/rename', { deck: selected, name: value('name') });
    await decks();
}, 'Deck renamed.');
submit('add', async () => {
    await request('cards', { deck: selected, front: value('front'), back: value('back') });
    element('add').reset();
    await decks();
}, 'Card saved.');
submit('import', async () => {
    const file = element('file').files[0];
    if (!file || !/\.apkg$/i.test(file.name) || file.size > 32 * 1024 * 1024)
        throw new Error('Choose an .apkg file of 32 MB or smaller.');
    await request('import', file, 'application/octet-stream');
    element('import').reset();
    await decks();
}, 'Deck imported.');
