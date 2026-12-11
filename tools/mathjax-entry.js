'use strict';

// A DOM-free MathJax entry point for Jibo's Electron runtime.
var mathjax = require('mathjax-full/js/mathjax.js').mathjax;
var TeX = require('mathjax-full/js/input/tex.js').TeX;
var SVG = require('mathjax-full/js/output/svg.js').SVG;
var liteAdaptor = require('mathjax-full/js/adaptors/liteAdaptor.js').liteAdaptor;
var RegisterHTMLHandler = require('mathjax-full/js/handlers/html.js').RegisterHTMLHandler;
require('mathjax-full/js/input/tex/ams/AmsConfiguration.js');

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const document = mathjax.document('', {
    InputJax: new TeX({ packages: ['base', 'ams'], maxBuffer: 4096, maxMacros: 200 }),
    OutputJax: new SVG({ fontCache: 'none' })
});

module.exports = function equationSvg(tex) {
    const output = document.convert(tex, { display: true });
    return adaptor.outerHTML(adaptor.firstChild(output));
};
