// Word documents (apps/macos/Resources/web/docx.js): the page written as .docx parts, read back as LaTeX, and a
// co-author's edits shown as suggestions (with merge.js).
//
//   cd tests && npm install && npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const katex = require('katex');
const L = require('../apps/macos/Resources/web/latex.js');
const M = require('../apps/macos/Resources/web/merge.js');
const D = require('../apps/macos/Resources/web/docx.js');

const PRE = '\\documentclass{article}\n\\usepackage{amsmath}\n\\usepackage{changes}\n\\title{A Title}\n\\author{Ann Author}\n\\begin{document}\n\\maketitle\n';
const BODY = [
    '\\begin{abstract}\nWe study \\emph{things}.\n\\end{abstract}',
    '\\section{Introduction}\\label{sec:intro}\nPrograms are literature~\\cite{knuth84}. As Section~\\ref{sec:intro} says, $a^2+b^2=c^2$ holds.',
    'A second paragraph with \\textbf{bold} words\\footnote{A note.} and more.',
    '\\begin{equation}\\label{eq:one}\n\\int_0^1 f(x)\\,dx = \\frac{1}{2}\n\\end{equation}',
    '\\begin{itemize}\n\\item First item\n\\item Second item\n\\end{itemize}',
    '\\begin{table}\n\\caption{The numbers.}\n\\begin{tabular}{ll}\na & 1 \\\\\nb & 2 \\\\\n\\end{tabular}\n\\end{table}',
    '\\bibliographystyle{plain}\n\\bibliography{refs}',
].join('\n\n');
const TEX = PRE + '\n' + BODY + '\n\\end{document}\n';
const BIB = '@article{knuth84, author={Donald E. Knuth}, title={Literate Programming}, journal={The Computer Journal}, year={1984}}';

function setup(tex) {
    const dom = new JSDOM('<!doctype html><div id="m"></div><div id="b"></div><div id="t"></div>');
    const d = dom.window.document;
    global.document = d;
    const opts = { bibs: { 'refs.bib': BIB } };
    const state = L.render(L.parse(tex || TEX, opts), d.getElementById('m'), { katex });
    return { dom, d, state, page: d.getElementById('m'), opts };
}

/** What the reader needs from the page: citation numbers and heading commands. */
function ctxOf(page, dom) {
    const cites = {};
    for (const c of page.querySelectorAll('.dn-cite')) {
        const keys = (c.dataset.keys || '').split(',').map(x => x.trim());
        const nums = c.textContent.replace(/[[\]]/g, '').split(',').map(x => x.trim());
        keys.forEach((k, i) => { if (/^\d+$/.test(nums[i] || '')) cites[nums[i]] = k; });
    }
    return { cites, DOMParser: dom.window.DOMParser };
}

/** Their .docx (parts) read back and merged into my page. */
function importInto(s, sent, theirs) {
    const ctx = ctxOf(s.page, s.dom);
    const pre = s.state.doc.pre;
    const draw = (parts, id) => {
        const r = D.read(parts, ctx);
        L.render(L.parse(pre + '\n' + r.body + '\\end{document}\n', s.opts), s.d.getElementById(id), { katex });
        return r;
    };
    draw(sent, 'b');
    const r = draw(theirs, 't');
    const author = { id: 'CA', name: r.author || 'Word' };
    s.state.authorNames = { CA: { name: author.name } };
    const res = M.suggest(s.page, s.d.getElementById('b'), s.d.getElementById('t'), author, { whole: false });
    return Object.assign(res, { saved: L.serialize(s.page, s.state), read: r });
}

test('the parts are well-formed XML', () => {
    const s = setup();
    const { parts, media } = D.write(s.page, { id: 'x1', title: 'A Title', author: 'Ann' });
    for (const [p, x] of Object.entries(parts)) {
        const doc = new s.dom.window.DOMParser().parseFromString(x.replace(/__C[XY]_[^_]+__/g, '1'), 'application/xml');
        assert.equal(doc.getElementsByTagName('parsererror').length, 0, p);
    }
    assert.equal(media.length, 0);
    const xml = parts['word/document.xml'];
    assert.ok(xml.includes('<w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t xml:space="preserve">1 </w:t>'), 'heading number');
    assert.ok(xml.includes('<m:oMathPara>') && xml.includes('<m:nary>') && xml.includes('<m:f>'), 'equations');
    assert.ok(xml.includes('<w:footnoteReference w:id="1"/>'));
    assert.ok(xml.includes('[1] '), 'the references list');
    assert.ok(parts['word/footnotes.xml'].includes('A note.'));
});

test('read back unchanged, nothing is marked', () => {
    const s = setup();
    const { parts } = D.write(s.page, { id: 'x1' });
    const r = importInto(s, parts, parts);
    assert.equal(r.suggested, 0, JSON.stringify(r));
    assert.equal(r.saved, TEX);
});

test('the LaTeX read from Word', () => {
    const s = setup();
    const { parts } = D.write(s.page, { id: 'x1' });
    const body = D.read(parts, ctxOf(s.page, s.dom)).body;
    assert.ok(body.includes('Programs are literature \\cite{knuth84}.') || body.includes('Programs are literature~\\cite{knuth84}.') || body.includes('literature\u00a0\\cite') || /literature.\\cite\{knuth84\}/.test(body), body);
    assert.ok(body.includes('$a^2+b^2=c^2$'), 'the equation as written');
    assert.ok(body.includes('\\begin{equation}\\label{eq:one}'), 'the display equation as written');
    assert.ok(body.includes('\\textbf{bold} words\\footnote{A note.}'), body);
    assert.ok(body.includes('\\begin{itemize}\n  \\item First item'), body);
    assert.ok(body.includes('\\section{Introduction}'), body);
    assert.ok(body.includes('\\caption{The numbers.}\n\\begin{tabular}{ll}'), body);
});

test('a co-author\'s edits come back as suggestions; citations, references and maths stay', () => {
    const s = setup();
    const { parts } = D.write(s.page, { id: 'x1' });
    const theirs = Object.assign({}, parts);
    theirs['word/document.xml'] = parts['word/document.xml']
        .replace('>A second paragraph with <', '>A revised second paragraph with <')
        .replace('> holds.<', '> always holds.<')
        .replace('>Second item<', '>Second item, edited<')
        .replace('>The numbers.<', '>The new numbers.<');
    theirs['docProps/core.xml'] = parts['docProps/core.xml'].replace(/<cp:lastModifiedBy>[^<]*</, '<cp:lastModifiedBy>Carol Coauthor<');
    const r = importInto(s, parts, theirs);
    const out = r.saved;
    assert.ok(out.includes('\\added[id=CA]{revised }') || out.includes('A\\added[id=CA]{ revised} second'), out);
    assert.ok(out.includes('Programs are literature~\\cite{knuth84}. As Section~\\ref{sec:intro} says, $a^2+b^2=c^2$\\added[id=CA]{ always} holds.'), out);
    assert.ok(out.includes('\\item Second item\\added[id=CA]{, edited}'), out);
    assert.ok(out.includes('\\caption{The \\added[id=CA]{new }numbers.}') || out.includes('\\caption{The\\added[id=CA]{ new} numbers.}'), out);
    assert.ok(out.includes('\\definechangesauthor[name={Carol Coauthor}]{CA}'), out);
    assert.ok(out.includes('\\begin{equation}\\label{eq:one}\n\\int_0^1 f(x)\\,dx = \\frac{1}{2}\n\\end{equation}'), 'the equation untouched');
});

test('Word\'s own tracked changes and comments', () => {
    const s = setup();
    const { parts } = D.write(s.page, { id: 'x1' });
    const theirs = Object.assign({}, parts);
    theirs['word/document.xml'] = parts['word/document.xml'].replace('<w:r><w:t xml:space="preserve">A second paragraph with </w:t></w:r>',
        '<w:r><w:t xml:space="preserve">A </w:t></w:r><w:del w:id="1" w:author="Carol"><w:r><w:delText>second</w:delText></w:r></w:del>' +
        '<w:ins w:id="2" w:author="Carol"><w:r><w:t>2nd</w:t></w:r></w:ins><w:commentRangeStart w:id="7"/><w:r><w:t xml:space="preserve"> paragraph with </w:t></w:r><w:commentRangeEnd w:id="7"/>' +
        '<w:r><w:commentReference w:id="7"/></w:r>');
    theirs['word/comments.xml'] = parts['word/comments.xml'].replace('</w:comments>',
        '<w:comment w:id="7" w:author="Carol Coauthor"><w:p><w:r><w:t>Is this right?</w:t></w:r></w:p></w:comment></w:comments>');
    const out = importInto(s, parts, theirs).saved;
    assert.ok(out.includes('A \\deleted[id=CA]{second}\\added[id=CA]{2nd}'), out);
    assert.ok(/\\comment\[id=CC\]\{Is this right\?\}/.test(out), out);
});

test('a new equation typed in Word becomes LaTeX', () => {
    const omml = '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup>' +
        '<m:r><m:t>+</m:t></m:r><m:f><m:num><m:r><m:t>α</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f><m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e><m:r><m:t>y</m:t></m:r></m:e></m:rad></m:oMath>';
    const dom = new JSDOM('');
    const n = new dom.window.DOMParser().parseFromString(omml, 'application/xml').documentElement;
    const tex = D.texOfOmml(n);
    assert.equal(tex.replace(/\s+/g, ''), '{x}^{2}+\\frac{\\alpha}{2}\\sqrt{y}');
    // and KaTeX draws it
    assert.doesNotThrow(() => katex.renderToString(tex, { throwOnError: true }));
});

test('equations go to Word and back to the same LaTeX structure', () => {
    const dom = new JSDOM(''); global.document = dom.window.document;
    for (const tex of ['x^2', '\\frac{a}{b}', '\\sqrt{x+1}', '\\sum_{i=1}^n i', '\\alpha + \\beta', 'x_i^2', '\\left( a \\right)', '\\hat{x}']) {
        const tree = D.ommlOf(tex, false, {}, dom.window.document, katex);
        const xml = D.ommlXml(tree).replace('<m:oMath', '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"');
        const n = new dom.window.DOMParser().parseFromString(xml, 'application/xml').documentElement;
        assert.equal(D.sigOfXml(n), D.sigOfTree(tree), tex);
        const back = D.texOfOmml(n);
        assert.equal(katex.renderToString(back, { output: 'mathml', throwOnError: true }).replace(/<annotation[^]*?<\/annotation>/, ''),
            katex.renderToString(tex, { output: 'mathml', throwOnError: true }).replace(/<annotation[^]*?<\/annotation>/, ''), tex + ' -> ' + back);
    }
});

test('suggestions and comments on the page go to Word as tracked changes and comments', () => {
    const s = setup(PRE + 'Some \\added[id=ME]{new} text \\deleted[id=ME]{gone} and \\highlight[id=ME, comment={Check}]{this}.\n\\end{document}\n');
    const { parts } = D.write(s.page, { id: 'x1', author: 'Me' });
    const xml = parts['word/document.xml'];
    assert.ok(/<w:ins w:id="\d+" w:author="ME"[^>]*><w:r><w:t xml:space="preserve">new<\/w:t><\/w:r><\/w:ins>/.test(xml), xml);
    assert.ok(/<w:del [^>]*><w:r><w:delText xml:space="preserve">gone<\/w:delText><\/w:r><\/w:del>/.test(xml));
    assert.ok(xml.includes('<w:commentRangeStart w:id="0"/>'));
    assert.ok(parts['word/comments.xml'].includes('Check'));
});

test('the document\'s font goes to Word', () => {
    const s = setup();
    const styles = D.write(s.page, { katex, font: 'Aptos' }).parts['word/styles.xml'];
    assert.ok(styles.includes('w:ascii="Aptos"'));
    assert.ok(!styles.includes('Times New Roman'));
    assert.ok(D.write(s.page, { katex }).parts['word/styles.xml'].includes('w:ascii="Times New Roman"'));
});
