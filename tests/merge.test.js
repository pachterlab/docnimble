// The merge (apps/macos/Resources/web/merge.js): their edits (base to theirs) as suggestions on my page.
//
//   cd tests && npm install && npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const katex = require('katex');
const L = require('../apps/macos/Resources/web/latex.js');
const M = require('../apps/macos/Resources/web/merge.js');

const AI = { id: 'AI', name: 'Claude' };
const doc = body => '\\documentclass{article}\n\\usepackage{changes}\n\\begin{document}\n' + body + '\n\\end{document}\n';

/** Draw base, theirs and mine (mine edited by `edit` first), merge, and give back mine saved. */
function merge(base, theirs, mine, opts) {
    const dom = new JSDOM('<!doctype html><div id="b"></div><div id="t"></div><div id="m"></div>');
    const d = dom.window.document;
    global.document = d;
    const draw = (tex, id) => L.render(L.parse(tex, opts && opts.parse), d.getElementById(id), { katex });
    draw(base, 'b'); draw(theirs, 't');
    const state = draw(mine === undefined ? base : mine, 'm');
    state.authorNames = { AI: { name: 'Claude', color: 'orange' } };
    const r = M.suggest(d.getElementById('m'), d.getElementById('b'), d.getElementById('t'), AI, opts);
    return Object.assign(r, { saved: L.serializeFiles(d.getElementById('m'), state), page: d.getElementById('m') });
}
const main = r => r.saved['main.tex'];

test('nothing changed, nothing marked', () => {
    const tex = doc('One two three.\n\nFour five.');
    const r = merge(tex, tex);
    assert.equal(main(r), tex);
    assert.equal(r.suggested, 0);
});

test('a word they replaced becomes \\deleted then \\added', () => {
    const r = merge(doc('The quick brown fox.\n\nOther.'), doc('The slow brown fox.\n\nOther.'));
    assert.ok(main(r).includes('The \\deleted[id=AI]{quick}\\added[id=AI]{slow} brown fox.'), main(r));
    assert.ok(main(r).includes('\\definechangesauthor[name={Claude}, color=orange]{AI}'), main(r));
    assert.ok(main(r).includes('\n\nOther.'));
});

test('words they added and took out', () => {
    const r = merge(doc('We measure the error carefully.'), doc('We measure the error in each run.'));
    const out = main(r);
    assert.ok(/\\deleted\[id=AI\]\{carefully\.?\}/.test(out), out);
    assert.ok(out.includes('\\added[id=AI]{in each run'), out);
});

test('an insertion keeps its spaces and formatting', () => {
    const r = merge(doc('A point.'), doc('A \\emph{key} point.'));
    assert.ok(main(r).includes('A\\added[id=AI]{ \\emph{key}} point.') || main(r).includes('A \\added[id=AI]{\\emph{key}} point.'), main(r));
});

test('my edits since stay; only their changes are marked', () => {
    const base = doc('First paragraph here.\n\nSecond paragraph here.');
    const theirs = doc('First paragraph here.\n\nSecond paragraph there.');
    const mine = doc('First paragraph, edited by me.\n\nSecond paragraph here.');
    const out = main(merge(base, theirs, mine));
    assert.ok(out.includes('First paragraph, edited by me.'), out);
    assert.ok(out.includes('\\deleted[id=AI]{here}\\added[id=AI]{there}'), out);
});

test('their edit of a paragraph I edited too lands on mine', () => {
    const base = doc('Alpha beta gamma delta.');
    const theirs = doc('Alpha beta gamma epsilon.');
    const mine = doc('Alpha BETA gamma delta.');
    const out = main(merge(base, theirs, mine));
    assert.ok(out.includes('\\deleted[id=AI]{delta}\\added[id=AI]{epsilon}'), out);
});

test('citations, references and maths stay as they were written', () => {
    const base = doc('\\section{Intro}\\label{s:i}\nAs in Section~\\ref{s:i} and \\cite{k}, $a+b$ holds.');
    const theirs = doc('\\section{Intro}\\label{s:i}\nAs in Section~\\ref{s:i} and \\cite{k}, $a+b$ always holds.');
    const out = main(merge(base, theirs));
    assert.ok(out.includes('Section~\\ref{s:i} and \\cite{k}, $a+b$\\added[id=AI]{ always} holds.'), out);
});

test('a reference that came back as plain text (from Word) is still the reference', () => {
    // in Word the \ref is just "1"
    const base = doc('\\section{Intro}\\label{s:i}\nSee Section~\\ref{s:i} for more.');
    const theirs = doc('\\section{Intro}\nSee Section 1 for much more.');
    const out = main(merge(base, base, undefined, {}) && merge(base, theirs, base));
    assert.ok(out.includes('Section~\\ref{s:i} for\\added[id=AI]{ much} more.'), out);
});

test('a new paragraph and a removed one', () => {
    const r = merge(doc('Keep.\n\nRemove this one.\n\nEnd.'), doc('Keep.\n\nEnd.\n\nA brand new closing thought.'));
    const out = main(r);
    assert.ok(out.includes('\\deleted[id=AI]{Remove this one.}'), out);
    assert.ok(out.includes('End.\n\n\\added[id=AI]{A brand new closing thought.}'), out);
});

test('list items', () => {
    const out = main(merge(doc('\\begin{itemize}\n\\item Apples\n\\item Pears\n\\end{itemize}'),
        doc('\\begin{itemize}\n\\item Apples\n\\item Ripe pears\n\\item Figs\n\\end{itemize}')));
    assert.ok(out.includes('\\added[id=AI]{Ripe }') || out.includes('\\deleted[id=AI]{Pears}'), out);
    assert.ok(out.includes('\\item \\added[id=AI]{Figs}'), out);
});

test('an equation they changed is replaced whole (and reported)', () => {
    const r = merge(doc('Text.\n\\begin{equation}\nE = mc^2\n\\end{equation}'), doc('Text.\n\\begin{equation}\nE = mc^3\n\\end{equation}'));
    assert.ok(main(r).includes('E = mc^3'), main(r));
    assert.equal(r.direct.length, 1);
    const kept = merge(doc('Text.\n\\[x\\]'), doc('Text.\n\\[y\\]'), undefined, { whole: false });
    assert.ok(main(kept).includes('\\[x\\]'));
    assert.equal(kept.skipped.length, 1);
});

test('a caption edited word by word, the figure kept', () => {
    const fig = c => doc('Text.\n\\begin{figure}\n\\includegraphics{a.png}\n\\caption{' + c + '}\n\\end{figure}');
    const out = main(merge(fig('The old caption.'), fig('The new caption.')));
    assert.ok(out.includes('\\includegraphics{a.png}\n\\caption{The \\deleted[id=AI]{old}\\added[id=AI]{new} caption.}'), out);
});

test('a table cell', () => {
    const tab = c => doc('\\begin{tabular}{ll}\na & ' + c + ' \\\\\n\\end{tabular}');
    const out = main(merge(tab('one'), tab('two')));
    assert.ok(out.includes('a & \\deleted[id=AI]{one}\\added[id=AI]{two}'), out);
});

test('their edit in an \\input file goes to that file', () => {
    const p = { parse: { files: { 'ch.tex': 'Chapter text here.\n' } } };
    const dom = new JSDOM('<!doctype html><div id="b"></div><div id="t"></div><div id="m"></div>');
    const d = dom.window.document; global.document = d;
    const tex = doc('Intro.\n\\input{ch}');
    L.render(L.parse(tex, p.parse), d.getElementById('b'), { katex });
    L.render(L.parse(tex, { files: { 'ch.tex': 'Chapter text there.\n' } }), d.getElementById('t'), { katex });
    const st = L.render(L.parse(tex, p.parse), d.getElementById('m'), { katex });
    M.suggest(d.getElementById('m'), d.getElementById('b'), d.getElementById('t'), AI);
    const files = L.serializeFiles(d.getElementById('m'), st);
    assert.equal(files['ch.tex'], 'Chapter text \\deleted[id=AI]{here}\\added[id=AI]{there}.\n');
    assert.equal(files['main.tex'].includes('Intro.'), true);
});

test('a second round of their edits replaces their first suggestions', () => {
    const base = doc('One two three.');
    const first = merge(base, doc('One four three.'));
    const v1 = main(first);
    // their next version starts from their first (the file on disk); my page has their suggestions
    const r = merge(doc('One four three.'), doc('One five three.'), v1);
    const out = main(r);
    assert.ok(out.includes('\\deleted[id=AI]{two}'), out);
    assert.ok(out.includes('\\added[id=AI]{five}'), out);
    assert.ok(!out.includes('four'), out);
});
