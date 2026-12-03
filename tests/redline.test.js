// The redline (apps/macos/Resources/web/redline.js): two versions drawn, the newer marked with what changed.
//
//   cd tests && npm install && npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const katex = require('katex');
const L = require('../apps/macos/Resources/web/latex.js');
const R = require('../apps/macos/Resources/web/redline.js');

function redline(older, newer, opts) {
    const dom = new JSDOM('<!doctype html><div id="a"></div><div id="b"></div>');
    const d = dom.window.document;
    global.document = d;
    const a = d.getElementById('a'), b = d.getElementById('b');
    L.render(L.parse(older, opts), a, { katex });
    L.render(L.parse(newer, opts), b, { katex });
    const r = R.compare(a, b);
    return Object.assign(r, { b, ins: Array.from(b.querySelectorAll('.rl-ins')).map(e => e.textContent),
        del: Array.from(b.querySelectorAll('.rl-del')).map(e => e.textContent) });
}

const doc = body => '\\documentclass{article}\n\\begin{document}\n' + body + '\n\\end{document}\n';

test('the same text twice has no changes', () => {
    const r = redline(doc('One two.\n\nThree $x^2$.'), doc('One two.\n\nThree $x^2$.'));
    assert.equal(r.changes.length, 0);
    assert.equal(r.added + r.deleted, 0);
});

test('a word replaced shows the old struck and the new inserted', () => {
    const r = redline(doc('The quick brown fox jumps.'), doc('The slow brown fox jumps.'));
    assert.deepEqual(r.ins, ['slow']);
    assert.deepEqual(r.del, ['quick']);
    assert.equal(r.b.querySelector('p').textContent.replace(/\s+/g, ' '), 'The quick slow brown fox jumps.');
    assert.equal(r.changes.length, 1);
});

test('words taken out and put in elsewhere in a paragraph', () => {
    const r = redline(doc('We measure the error in each run carefully.'), doc('We measure the error in each run, and report it.'));
    assert.ok(r.ins.join(' ').includes('and report it'), r.ins);
    assert.ok(r.del.join(' ').includes('carefully'), r.del);
    assert.equal(r.added, 4);       // , and report it
});

test('formatting counts: a word made bold is a change', () => {
    const r = redline(doc('A key point.'), doc('A \\textbf{key} point.'));
    assert.deepEqual(r.ins, ['key']);
    assert.deepEqual(r.del, ['key']);
    assert.ok(r.b.querySelector('ins.rl-ins').closest('b, strong'));
    assert.ok(r.b.querySelector('del.rl-del b, del.rl-del strong') === null);
});

test('maths and citations are single words', () => {
    const r = redline(doc('So $a+b$ holds \\cite{x}.'), doc('So $a+c$ holds \\cite{x}.'));
    assert.equal(r.added, 1);
    assert.equal(r.deleted, 1);
    assert.ok(r.b.querySelector('ins.rl-ins [data-tex]').dataset.tex.includes('a+c'));
});

test('a new paragraph and a gone one are marked whole', () => {
    const r = redline(doc('First.\n\nGone paragraph here.\n\nLast.'), doc('First.\n\nLast.\n\nBrand new words entirely.'));
    const gone = r.b.querySelector('.rl-del-block');
    assert.equal(gone.textContent, 'Gone paragraph here.');
    assert.equal(gone.previousElementSibling.textContent, 'First.');
    assert.equal(r.b.querySelector('.rl-ins-block').textContent, 'Brand new words entirely.');
    assert.equal(r.changes.length, 2);
    assert.ok(r.changes[0] === gone);
});

test('a changed equation is shown old then new', () => {
    const r = redline(doc('Text.\n\\begin{equation}\nE = mc^2\n\\end{equation}'), doc('Text.\n\\begin{equation}\nE = mc^3\n\\end{equation}'));
    const gone = r.b.querySelector('.rl-del-block');
    assert.ok(gone && gone.dataset.tex.includes('mc^2'));
    assert.ok(gone.nextElementSibling.classList.contains('rl-ins-block'));
});

test('list items added and removed', () => {
    const r = redline(doc('\\begin{itemize}\n\\item Apples\n\\item Pears\n\\item Plums\n\\end{itemize}'),
        doc('\\begin{itemize}\n\\item Apples\n\\item Plums\n\\item Figs\n\\end{itemize}'));
    const items = Array.from(r.b.querySelectorAll('li')).map(li => li.textContent.trim());
    assert.deepEqual(items, ['Apples', 'Pears', 'Plums', 'Figs']);
    assert.ok(r.b.querySelectorAll('li')[1].classList.contains('rl-del-block'));
    assert.ok(r.b.querySelectorAll('li')[3].classList.contains('rl-ins-block'));
    assert.equal(r.b.querySelectorAll('ul').length, 1);
});

test('a section edited across an \\input file', () => {
    const opts = { files: { 'ch.tex': '\\section{Methods}\nWe used a ruler.\n' } };
    const opts2 = { files: { 'ch.tex': '\\section{Our Methods}\nWe used a laser.\n' } };
    const dom = new JSDOM('<!doctype html><div id="a"></div><div id="b"></div>');
    const d = dom.window.document; global.document = d;
    L.render(L.parse(doc('Intro.\n\\input{ch}'), opts), d.getElementById('a'), { katex });
    L.render(L.parse(doc('Intro.\n\\input{ch}'), opts2), d.getElementById('b'), { katex });
    const r = R.compare(d.getElementById('a'), d.getElementById('b'));
    const ins = Array.from(d.querySelectorAll('#b .rl-ins')).map(e => e.textContent);
    assert.deepEqual(ins, ['Our', 'laser']);
    assert.equal(r.changes.length, 2);
});

test('an item edited inside a nested list', () => {
    const r = redline(doc('\\begin{enumerate}\n\\item Top\n\\begin{itemize}\n\\item inner one\n\\end{itemize}\n\\end{enumerate}'),
        doc('\\begin{enumerate}\n\\item Top\n\\begin{itemize}\n\\item inner two\n\\end{itemize}\n\\end{enumerate}'));
    assert.deepEqual(r.ins, ['two']);
    assert.deepEqual(r.del, ['one']);
});

test('a whole list taken out comes back as a list', () => {
    const r = redline(doc('Before.\n\\begin{itemize}\n\\item A\n\\item B\n\\end{itemize}\nAfter.'), doc('Before.\n\nAfter.'));
    const ul = r.b.querySelector('ul');
    assert.ok(ul, r.b.innerHTML);
    assert.equal(ul.querySelectorAll('li.rl-del-block').length, 2);
    assert.equal(ul.previousElementSibling.textContent, 'Before.');
});

test('a redline becomes tracked changes for Word', () => {
    const D = require('../apps/macos/Resources/web/docx.js');
    const r = redline(doc('The quick brown fox jumps.\n\nGone paragraph here.'), doc('The slow brown fox jumps.\n\nA new paragraph entirely different.'));
    const copy = r.b.cloneNode(true);
    copy._dnState = r.b._dnState;
    R.asSuggestions(copy, 'Ann');
    assert.equal(copy.querySelectorAll('.rl-ins, .rl-del, .rl-ins-block, .rl-del-block').length, 0);
    const xml = D.write(copy, { katex, author: 'Ann', font: 'Aptos' }).parts['word/document.xml'];
    const ins = Array.from(xml.matchAll(/<w:ins [^>]*w:author="Ann"[^>]*>(.*?)<\/w:ins>/g)).map(m => m[1].replace(/<[^>]+>/g, ''));
    const del = Array.from(xml.matchAll(/<w:del [^>]*w:author="Ann"[^>]*>(.*?)<\/w:del>/g)).map(m => m[1].replace(/<[^>]+>/g, ''));
    assert.ok(ins.includes('slow'), ins);
    assert.ok(del.includes('quick'), del);
    assert.ok(ins.some(t => t.includes('A new paragraph entirely different.')), ins);
    assert.ok(del.some(t => t.includes('Gone paragraph here.')), del);
});
