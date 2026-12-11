'use strict';

const fs = require('fs');
const path = require('path');

const mediaRoot = '/opt/jibo/Knowledge/anki-review';

function fileUrl(file) {
    return 'file://' + file.split('/').map(encodeURIComponent).join('/');
}

function mediaFile(directory, filename) {
    if (path.dirname(directory) !== mediaRoot || !/\.media$/.test(directory) ||
        typeof filename !== 'string' || !filename || filename === '.' || filename === '..' ||
        /[\\/:\x00-\x1f]/.test(filename)) {
        throw new Error('Invalid card media path');
    }
    const file = path.join(directory, filename);
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('Card media is too large or unavailable');
    return fileUrl(file);
}

function image(src) {
    return new Promise((resolve, reject) => {
        const bitmap = new Image();
        bitmap.onload = () => resolve(bitmap);
        bitmap.onerror = () => reject(new Error('Could not decode card image'));
        bitmap.src = src;
    });
}

function formula(tex) {
    const equationSvg = require('./vendor/mathjax/render');
    const svg = new DOMParser().parseFromString(equationSvg(tex), 'image/svg+xml').documentElement;
    if (svg.localName !== 'svg' || svg.querySelector('[data-mml-node="merror"]')) throw new Error('Unsupported equation');
    const box = svg.getAttribute('viewBox').split(/\s+/).map(Number);
    const ratio = box[2] / box[3];
    if (!isFinite(ratio) || ratio <= 0) throw new Error('Invalid equation dimensions');
    const height = Math.max(1, Math.min(176, Math.round(585 / ratio)));
    svg.setAttribute('height', height);
    svg.setAttribute('width', Math.round(height * ratio));
    svg.setAttribute('color', '#ffffff');
    svg.style.color = '#ffffff';
    const colored = svg.querySelectorAll('[fill="currentColor"],[stroke="currentColor"]');
    for (let i = 0; i < colored.length; i++) {
        ['fill', 'stroke'].forEach(attribute => {
            if (colored[i].getAttribute(attribute) === 'currentColor') {
                colored[i].setAttribute(attribute, '#ffffff');
            }
        });
    }
    const xml = new XMLSerializer().serializeToString(svg);
    return image('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml));
}

class CardMedia {
    constructor(view, log) {
        this.view = view;
        this.log = log;
    }

    clearVisual() {
        this.frame = {};
        if (this.sprite) {
            this.view.stage.removeChild(this.sprite);
            this.sprite.destroy({ texture: true, baseTexture: true });
            this.sprite = null;
        }
    }

    show(visual, directory, failed) {
        this.clearVisual();
        const frame = this.frame;
        const load = Promise.resolve().then(() => visual.kind === 'math'
            ? formula(visual.tex) : image(mediaFile(directory, visual.file)));
        let timeout;
        const limit = new Promise((resolve, reject) => {
            timeout = setTimeout(() => reject(new Error('Card visual timed out')), 12000);
        });
        Promise.race([load, limit]).then(bitmap => {
            clearTimeout(timeout);
            if (this.frame !== frame) return;
            const pixi = global.PIXI || window.PIXI;
            const naturalWidth = bitmap.naturalWidth || bitmap.width;
            const naturalHeight = bitmap.naturalHeight || bitmap.height;
            if (!naturalWidth || !naturalHeight) throw new Error('Empty card image');
            const scale = Math.min(620 / naturalWidth, 175 / naturalHeight, 1.5);
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(naturalWidth * scale));
            canvas.height = Math.max(1, Math.round(naturalHeight * scale));
            canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            const sprite = this.sprite = new pixi.Sprite(pixi.Texture.fromCanvas(canvas));
            sprite.anchor.set(0.5);
            sprite.position.set(640, 294);
            this.view.stage.addChild(sprite);
        }).catch(error => {
            clearTimeout(timeout);
            if (this.frame !== frame) return;
            this.log.warn('Anki visual failed', error);
            failed();
        });
    }

    stopAudio() {
        this.audioTurn = {};
        if (this.player) {
            this.player.pause();
            this.player.src = '';
            this.player = null;
        }
    }

    play(files, directory, status) {
        this.stopAudio();
        const turn = this.audioTurn;
        const next = index => {
            if (this.audioTurn !== turn) return;
            if (index === files.length) { status(' '); return; }
            const fail = () => {
                if (this.audioTurn === turn) status('Card audio unavailable');
            };
            try {
                const audio = this.player = new Audio(mediaFile(directory, files[index]));
                audio.onplaying = () => { if (this.audioTurn === turn) status('Playing card audio'); };
                audio.onended = () => next(index + 1);
                audio.onerror = fail;
                Promise.resolve(audio.play()).catch(fail);
            } catch (error) { fail(); }
        };
        next(0);
    }

    clear() {
        this.clearVisual();
        this.stopAudio();
    }
}

module.exports = CardMedia;
