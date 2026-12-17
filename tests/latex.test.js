// The LaTeX <-> page converter (apps/macos/Resources/web/latex.js), with jsdom for the page.
//
//   cd tests && npm install && npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const katex = require('katex');
const L = require('../apps/macos/Resources/web/latex.js');

const SAMPLE = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample.tex'), 'utf8');

function page(tex, opts) {
    const dom = new JSDOM('<!doctype html><div id="page"></div>');
    const root = dom.window.document.getElementById('page');
    global.document = dom.window.document;          // KaTeX draws with the global document
    const state = L.render(L.parse(tex, opts), root, Object.assign({ katex }, opts));
    return { root, state, doc: dom.window.document, save: () => L.serialize(root, state),
        files: () => L.serializeFiles(root, state) };
}

function textNode(root, needle) {
    const w = root.ownerDocument.createTreeWalker(root, 4);
    for (let n = w.nextNode(); n; n = w.nextNode()) if (n.data.includes(needle)) return n;
    throw new Error('no text ' + needle);
}

test('an unchanged page gives back the file byte for byte', () => {
    assert.equal(page(SAMPLE).save(), SAMPLE);
    for (const tex of ['plain text\n', 'a\n\n\nb   \n', '\\section*{x}  % c\ny', 'no document, just $x$ and \\emph{y}.',
        '\\begin{document}\n\\begin{itemize}[leftmargin=*]\n\\item a\n\\end{itemize}\n\\end{document}\n',
        '\\begin{document}\n\\verb|a{b| and \\begin{center}\nmiddle\n\\end{center}\n\\end{document}']) {
        assert.equal(page(tex).save(), tex);
    }
});

test('editing one paragraph rewrites only that paragraph', () => {
    const p = page(SAMPLE);
    const t = textNode(p.root, 'As Section');
    t.data = t.data.replace('As Section', 'As we saw in Section');
    const out = p.save();
    assert.equal(out, SAMPLE.replace('As Section~\\ref{sec:intro} says', 'As we saw in Section~\\ref{sec:intro} says'));
});

test('a paragraph with maths, a comment and a footnote keeps them when edited', () => {
    const p = page(SAMPLE);
    const t = textNode(p.root, 'be independent draws');
    t.data = t.data.replace('independent', 'i.i.d.');
    const out = p.save();
    // its lines as they were
    assert.ok(out.includes('Let $X_1, \\dots, X_n$ be i.i.d. draws from a distribution on $\\R$ with\nmean $\\mu$'), out);
    assert.match(out, /% a comment that stays in the source\nThe sample mean is \\textbf\{unbiased\}/);
    assert.ok(out.includes('is given in\nequation~\\eqref{eq:var}.'));
    // everything else as it was
    const before = SAMPLE.split('\\begin{equation}')[1], after = out.split('\\begin{equation}')[1];
    assert.equal(after, before);
});

test('formatting from the toolbar becomes LaTeX, with its package', () => {
    const p = page('\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\nHello world.\n\\end{document}\n');
    const t = textNode(p.root, 'Hello');
    const d = p.doc;
    const b = d.createElement('b'); b.textContent = 'Hello';
    const s = d.createElement('s'); s.textContent = 'world';
    const sup = d.createElement('sup'); sup.textContent = '2';
    const parent = t.parentNode;
    parent.replaceChildren(b, d.createTextNode(' '), s, sup, d.createTextNode('.'));
    assert.equal(p.save(), '\\documentclass{article}\n\\usepackage{amsmath}\n\\usepackage[normalem]{ulem}\n' +
        '\\begin{document}\n\\textbf{Hello} \\sout{world}\\textsuperscript{2}.\n\\end{document}\n');
});

test('typed special characters are escaped, quotes and dashes written the LaTeX way', () => {
    const p = page('\\begin{document}\nx\n\\end{document}');
    textNode(p.root, 'x').data = 'He said "50% & $5 #1_a {b}" \u2014 ok ~ ^';
    assert.equal(p.save(), "\\begin{document}\nHe said ``50\\% \\& \\$5 \\#1\\_a \\{b\\}'' --- ok \\textasciitilde{} \\^{}\n\\end{document}");
});

test('a new paragraph, heading and list go in with blank lines', () => {
    const p = page('\\begin{document}\nOne.\n\\end{document}\n');
    const d = p.doc;
    const h = d.createElement('h3'); h.textContent = 'Next';
    const q = d.createElement('p'); q.textContent = 'Two.';
    const ul = d.createElement('ul');
    for (const x of ['a', 'b']) { const li = d.createElement('li'); li.textContent = x; ul.appendChild(li); }
    p.root.append(h, q, ul);
    assert.equal(p.save(), '\\begin{document}\nOne.\n\n\\subsection{Next}\n\nTwo.\n\n\\begin{itemize}\n  \\item a\n  \\item b\n\\end{itemize}\n\\end{document}\n');
});

test('a heading keeps its star, label and command when retitled', () => {
    const p = page(SAMPLE);
    const h = p.root.querySelector('h2');
    assert.equal(h.dataset.num, '1');
    h.textContent = 'Background';
    assert.ok(p.save().includes('\\section{Background}\n\\label{sec:intro}\n\nLet'));
});

test('a list edited on the page is written again, nesting included', () => {
    const p = page(SAMPLE);
    const li = p.root.querySelector('ul > li');
    li.firstChild.data = 'The draws are i.i.d.';
    const out = p.save();
    assert.ok(out.includes('\\begin{itemize}\n  \\item The draws are i.i.d.\n  \\item Their variance is finite:\n' +
        '  \\begin{enumerate}\n    \\item first nested point;\n    \\item second nested point.\n  \\end{enumerate}\n\\end{itemize}'), out);
});

test('the title edited on the page goes back into the preamble', () => {
    const p = page(SAMPLE);
    const t = p.root.querySelector('[data-field=title]');
    t.textContent = 'A Longer Note on Sampling';
    const out = p.save();
    assert.ok(out.includes('\\title{A Longer Note on Sampling}'));
    assert.ok(out.includes('\\author{Ada Lovelace \\and Charles Babbage}'));
    assert.equal(out.replace('A Longer Note', 'A Short Note'), SAMPLE);
});

test('a paragraph split in two (Return) keeps the untouched half as written', () => {
    const p = page('\\begin{document}\nFirst  line\nsecond.\n\n\\textbf{Keep}   me.\n\\end{document}');
    const second = p.root.children[1];
    const copy = second.cloneNode(true);           // WebKit copies the attributes of a split paragraph
    copy.textContent = 'Inserted.';
    p.root.insertBefore(copy, second);
    assert.equal(p.save(), '\\begin{document}\nFirst  line\nsecond.\n\nInserted.\n\n\\textbf{Keep}   me.\n\\end{document}');
});

test('maths, references and numbers are drawn', () => {
    const p = page(SAMPLE);
    assert.ok(p.root.querySelector('.dn-math .katex-display'));
    assert.equal(p.root.querySelector('.dn-eqnum').textContent, '(1)');
    const refs = [...p.root.querySelectorAll('.dn-ref')].map(r => r.textContent);
    assert.deepEqual(refs, ['(1)', '1', '1']);
    assert.equal(p.root.querySelector('.dn-caption-num').textContent, 'Figure 1: ');
    assert.equal(p.root.querySelectorAll('.dn-table tr').length, 3);
    assert.equal(p.root.querySelector('.dn-cite').textContent, '[?]');       // no .bib file
    assert.equal(p.root.querySelector('.dn-footnote-mark').textContent, '1');
});

test('inline LaTeX: declarations, accents, symbols', () => {
    const n = L.parseInline("{\\bfseries bold} caf\\'e na\\\"ive \\c{c}a \\ldots{} ``x''");
    assert.equal(n[0].t, 'group');
    assert.equal(n[0].c[0].s, 'b');
    assert.equal(n.filter(x => x.t === 'text').map(x => x.v).join('|'), ' caf\u00e9 na\u00efve \u00e7a \u2026 \u201cx\u201d');
});

test('a block is found by its offset in the file', () => {
    const p = page(SAMPLE);
    const at = SAMPLE.indexOf('The sample mean');
    assert.equal(L.blockAt(p.root, at).tagName, 'P');
    assert.equal(L.blockAt(p.root, SAMPLE.indexOf('first nested')).tagName, 'UL');
});

test('an edit inside an environment (the abstract) rewrites only its paragraph', () => {
    const p = page(SAMPLE);
    const t = textNode(p.root, 'estimator behaves');
    t.data = t.data.replace('behaves', 'works');
    assert.equal(p.save(), SAMPLE.replace('estimator behaves', 'estimator works'));
    const center = page('\\begin{document}\n\\begin{center}\nMiddle\n\\end{center}\n\\end{document}');
    textNode(center.root, 'Middle').data = 'Centre';
    assert.equal(center.save(), '\\begin{document}\n\\begin{center}\nCentre\n\\end{center}\n\\end{document}');
});

const BIB = `@article{knuth84, author = {Donald E. Knuth}, title = {Literate Programming}, journal = {The Computer Journal},
  volume = 27, number = 2, pages = {97--111}, year = 1984}
@book{lamport94, author = "Lamport, Leslie", title = {{\LaTeX}: A Document Preparation System}, publisher = {Addison-Wesley}, year = {1994}}
@inproceedings{a3, author = {A. One and B. Two and C. Three}, title = {Three}, booktitle = {Proc.}, year = 2001}`;

test('an \\input file is drawn in place and saved back to its own file', () => {
    const main = '\\documentclass{article}\n\\begin{document}\nIntro.\n\n\\input{chapters/one}\n\nEnd.\n\\end{document}\n';
    const one = '\\section{One}\nFirst chapter text.\n';
    const p = page(main, { path: 'main.tex', files: { 'chapters/one.tex': one } });
    assert.equal(p.root.querySelector('.dn-include').dataset.path, 'chapters/one.tex');
    assert.equal(p.root.querySelector('h2').dataset.num, '1');
    assert.deepEqual(p.files(), { 'main.tex': main, 'chapters/one.tex': one });
    textNode(p.root, 'First chapter').data = 'The first chapter text.';
    const out = p.files();
    assert.equal(out['main.tex'], main);
    assert.equal(out['chapters/one.tex'], '\\section{One}\nThe first chapter text.\n');
    assert.equal(L.blockAt(p.root, one.indexOf('First'), 'chapters/one.tex').tagName, 'P');
});

test('citations are numbered from the .bib, and the references listed', () => {
    const tex = '\\begin{document}\nSee \\cite{lamport94} and \\cite{knuth84,lamport94}, \\cite{nope}.\n\n\\bibliographystyle{unsrt}\n\\bibliography{refs}\n\\end{document}';
    const p = page(tex, { bibs: { 'refs.bib': BIB } });
    const cites = [...p.root.querySelectorAll('.dn-cite')].map(c => c.textContent);
    assert.deepEqual(cites, ['[1]', '[2, 1]', '[?]']);
    const refs = [...p.root.querySelectorAll('.dn-references li')].map(li => li.textContent);
    assert.equal(refs.length, 2);
    assert.match(refs[0], /^Leslie Lamport\. LaTeX: A Document Preparation System\. Addison-Wesley\. 1994\.$/);
    assert.match(refs[1], /^Donald E\. Knuth\. Literate Programming\. The Computer Journal, 27\(2\), 97\u201311?1\. 1984\.$/);
    assert.equal(p.save(), tex);
});

test('author-year citations with natbib', () => {
    const tex = '\\usepackage{natbib}\n\\begin{document}\n\\citet{knuth84} and \\citep{a3,lamport94}.\n\\end{document}';
    const p = page(tex, { bibs: { 'refs.bib': BIB } });
    assert.deepEqual([...p.root.querySelectorAll('.dn-cite')].map(c => c.textContent), ['Knuth (1984)', '(One et al., 2001; Lamport, 1994)']);
});

test('theorems are numbered as declared, and edited like paragraphs', () => {
    const tex = '\\usepackage{amsthm}\n\\newtheorem{theorem}{Theorem}[section]\n\\newtheorem{lemma}[theorem]{Lemma}\n\\begin{document}\n' +
        '\\begin{theorem}[Main]\nAll is well.\n\\end{theorem}\n\n\\begin{lemma}\nA step.\n\\end{lemma}\n\n\\begin{proof}\nObvious.\n\\end{proof}\n\\end{document}';
    const p = page(tex);
    assert.deepEqual([...p.root.querySelectorAll('.dn-env-head')].map(h => h.textContent), ['Theorem 1 (Main).', 'Lemma 2.', 'Proof.']);
    assert.equal(p.save(), tex);
    textNode(p.root, 'A step').data = 'A small step.';
    assert.equal(p.save(), tex.replace('A step.', 'A small step.'));
});

test('description lists keep their labels, edited too', () => {
    const tex = '\\begin{document}\n\\begin{description}\n  \\item[Alpha] first\n  \\item[Beta] second\n\\end{description}\n\\end{document}';
    const p = page(tex);
    assert.equal(p.save(), tex);
    p.root.querySelector('.dn-item-label').textContent = 'Gamma';
    assert.equal(p.save(), tex.replace('Alpha', 'Gamma'));
});

test('tracked changes and comments (the changes package) round-trip and are written for new edits', () => {
    const tex = '\\usepackage{changes}\n\\definechangesauthor[name={Ada}, color=orange]{AL}\n\\begin{document}\n' +
        'One \\added[id=AL]{new} word, \\deleted[id=AL]{old} text, \\replaced[id=AL]{this}{that}, \\highlight[id=AL, comment={why?}]{here}.\n\\end{document}';
    const p = page(tex);
    assert.equal(p.root.querySelector('ins.dn-added').dataset.author, 'Ada');
    assert.equal(p.root.querySelector('mark.dn-highlight').dataset.comment, 'why?');
    assert.equal(p.save(), tex);
    p.root.querySelector('mark.dn-highlight').dataset.comment = 'because';
    assert.ok(p.save().includes('\\highlight[id=AL, comment={because}]{here}'));
    // a suggestion by someone new declares them
    const q = page('\\documentclass{article}\n\\begin{document}\nPlain.\n\\end{document}', { me: { id: 'LP', name: 'Lior Pachter', color: 'blue' } });
    const para = q.root.querySelector('p');
    const ins = q.doc.createElement('ins'); ins.className = 'dn-added'; ins.dataset.id = 'LP'; ins.textContent = ' More.';
    para.appendChild(ins);
    assert.equal(q.save(), '\\documentclass{article}\n\\usepackage{changes}\n\\definechangesauthor[name={Lior Pachter}, color=blue]{LP}\n' +
        '\\begin{document}\nPlain.\\added[id=LP]{ More.}\n\\end{document}');
});

test('a table edited on the page: cells, a new row, the rest as written', () => {
    const p = page(SAMPLE);
    const table = p.root.querySelector('table.dn-tabedit');
    assert.ok(table);
    assert.equal(p.save(), SAMPLE);
    table.rows[1].cells[1].textContent = '0.99';
    const row = table.rows[2].cloneNode(true);
    row.dataset.before = '';
    row.cells[0].textContent = '1000'; row.cells[1].textContent = '1.00'; row.cells[2].textContent = '0.03';
    table.rows[2].after(row);
    const out = p.save();
    assert.ok(out.includes('    10 & 0.99 & 0.31 \\\\\n    100 & 1.01 & 0.10 \\\\\n    1000 & 1.00 & 0.03 \\\\\n    \\hline\n  \\end{tabular}\n  \\caption{Results.}'), out);
    assert.equal(out.replace(/\n    1000 & 1.00 & 0.03 \\\\/, '').replace('0.99', '0.98'), SAMPLE);
});

test("a figure's caption and picture size are edited in its source", () => {
    const p = page(SAMPLE);
    p.root.querySelector('.dn-caption-body').firstChild.data = 'The error ';
    const img = p.root.querySelector('img.dn-graphic');
    img.dataset.opts = L.withWidth(img.dataset.opts, 0.75);
    const out = p.save();
    assert.ok(out.includes('  \\includegraphics[width=0.75\\linewidth]{plot}\n  \\caption{The error $n$ grows.}\n  \\label{fig:error}'), out);
});

test('a figure inserted from the toolbar is written whole', () => {
    const p = page('\\begin{document}\nText.\n\\end{document}');
    const tex = '\\begin{figure}[h]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{figures/a.png}\n  \\caption{A caption.}\n\\end{figure}';
    for (const el of L.renderFragment(tex, p.root)) p.root.appendChild(el);
    p.root.querySelector('.dn-caption-body').textContent = 'New caption.';
    assert.equal(p.save(), '\\begin{document}\nText.\n\n' + tex.replace('A caption.', 'New caption.') + '\n\\end{document}');
});

test('beamer frames show their titles', () => {
    const tex = '\\begin{document}\n\\begin{frame}{Results}\n\\frametitle{Inner}\nPoint.\n\\end{frame}\n\\end{document}';
    const p = page(tex);
    assert.equal(p.root.querySelector('.dn-frame-title').textContent, 'Results');
    assert.equal(p.save(), tex);
});

test('a theorem and a proof put on the page are declared in the preamble', () => {
    const p = page('\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\nText.\n\\end{document}');
    for (const tex of ['\\begin{theorem}\nStatement.\n\\end{theorem}', '\\begin{proof}\nProof.\n\\end{proof}']) {
        for (const el of L.renderFragment(tex, p.root)) p.root.appendChild(el);
    }
    const out = p.save();
    assert.ok(out.includes('\\usepackage{amsmath}\n\\usepackage{amsthm}\n\\newtheorem{theorem}{Theorem}\n'), out);
    assert.ok(!out.includes('newtheorem{proof}'), out);
    // declared already, or by the class: nothing added
    const q = page('\\documentclass{article}\n\\usepackage{amsthm}\n\\newtheorem{theorem}{Theorem}[section]\n\\begin{document}\nText.\n\\end{document}');
    for (const el of L.renderFragment('\\begin{theorem}\nA.\n\\end{theorem}', q.root)) q.root.appendChild(el);
    assert.equal(q.save().match(/newtheorem/g).length, 1);
    const r = page('\\documentclass{llncs}\n\\begin{document}\nText.\n\\end{document}');
    for (const el of L.renderFragment('\\begin{lemma}\nA.\n\\end{lemma}', r.root)) r.root.appendChild(el);
    assert.ok(!/amsthm|newtheorem/.test(r.save()));
});

test('a horizontal line is drawn as a line and kept as written', () => {
    const p = page('\\begin{document}\nA.\n\n\\hrule\n\nB.\n\\end{document}');
    assert.ok(p.root.querySelector('.dn-hrule'));
    assert.equal(p.save(), '\\begin{document}\nA.\n\n\\hrule\n\nB.\n\\end{document}');
});

test('a click on the page is found in the source: across line breaks, quotes, dashes and escapes', () => {
    const src = "We compare PING to 16 published methods, including\ndeep-learning methods and two that build on ``foundation models''~\\cite{x}. The scaling of 50\\% cells --- fast.";
    const after = s => src.indexOf(s) + s.length;
    assert.equal(L.sourceOffsetAt(src, 'We compare PING to 16 published methods, including deep-lea', 'rning', 0.4), after('deep-lea'));
    assert.equal(L.sourceOffsetAt(src, 'two that build on “foundation', ' models', 0.6), after('foundation'));
    assert.equal(L.sourceOffsetAt(src, '[1]. The scaling of 50% ce', 'lls', 0.9), after('50\\% ce'));
    assert.equal(L.sourceOffsetAt(src, 'cells — fa', 'st.', 0.95), after('--- fa'));
    // a word said twice: the one at the same place in the block
    const twice = 'the cat and the dog and the bird';
    assert.equal(L.sourceOffsetAt(twice, 'the', ' bird', 0.8), twice.lastIndexOf('the') + 3);
    // nothing to go by: the same fraction of the source
    assert.equal(L.sourceOffsetAt('\\foo{}\\bar{}', '', '', 0.5), 6);
});

test('a place in the source is found on the page: the words after it, else before it', () => {
    const src = "We compare PING to 16 published methods, including\ndeep-learning methods and two that build on ``foundation models''~\\cite{x}. The scaling of 50\\% cells.";
    const text = 'We compare PING to 16 published methods, including deep-learning methods and two that build on “foundation models” [1]. The scaling of 50% cells.';
    const at = w => L.pageOffsetAt(text, src, src.indexOf(w));
    assert.equal(at('published'), text.indexOf('published'));
    assert.equal(at('deep-learning'), text.indexOf('deep-learning'));
    assert.equal(at('foundation'), text.indexOf('foundation'));
    assert.equal(at('scaling'), text.indexOf('scaling'));
    // the end of the block: after its last words
    assert.equal(L.pageOffsetAt(text, src, src.length), text.length);
});

test("the page's breaks inside a paragraph are not the document's: it saves as it was", () => {
    const tex = '\\documentclass{article}\n\\begin{document}\nOne two three four five six seven.\n\nNext.\n\\end{document}\n';
    const p = page(tex);
    const para = p.root.querySelector('p');
    const t = para.firstChild;
    const rest = t.splitText(8);
    for (const cls of ['dn-hyph', 'dn-endfill']) { const s = p.root.ownerDocument.createElement('span'); s.className = 'dn-chrome ' + cls; para.insertBefore(s, rest); }
    const gap = p.root.ownerDocument.createElement('div'); gap.className = 'dn-chrome dn-pagegap'; para.insertBefore(gap, rest);
    para.classList.add('dn-broken');
    assert.equal(L.serialize(p.root, p.state), tex);
});

test('\\hyperref[label]{text} shows its text and is kept as written', () => {
    const tex = '\\documentclass{article}\n\\begin{document}\nSee (\\hyperref[sec:m]{Methods, \\emph{Pairs}}) here.\n\\end{document}\n';
    const p = page(tex);
    const h = p.root.querySelector('.dn-hyperref');
    assert.equal(h.textContent, 'Methods, Pairs');
    assert.equal(L.serialize(p.root, p.state), tex);
});

test('headings numbered as \\renewcommand{\\thesubsection} says, in the text too', () => {
    const tex = '\\documentclass{article}\n\\begin{document}\n\\section*{Results}\n\\subsection{A}\n\\subsubsection{B}\n' +
        '\\section*{Methods}\n\\setcounter{subsection}{0}\n\\renewcommand{\\thesubsection}{M\\arabic{subsection}}\n\\subsection{C}\n\\label{sec:c}\nSee \\ref{sec:c}.\n\\end{document}\n';
    const dom = new JSDOM('<!doctype html><div id="page"></div>');
    const root = dom.window.document.getElementById('page');
    root._dnCounters = { subsection: '\\arabic{subsection}' };
    const state = L.render(L.parse(tex), root, { katex });
    const nums = Array.from(root.querySelectorAll('h3, h4')).map(h => h.dataset.num);
    assert.deepEqual(nums, ['1', '1.1', 'M1']);
    assert.equal(root.querySelector('.dn-ref').textContent, 'M1');
    assert.ok(root.querySelector('.dn-silent'), 'a command that prints nothing is marked so');
    assert.equal(L.serialize(root, state), tex);
});

test("natbib's citations: round, sorted and compressed, and \\citet with the authors", () => {
    const bib = '@article{a, author={Ann Smith and Bo Lee and C. Wu}, title={T}, year={2020}}\n@article{b, author={D. Ng}, title={U}, year={2021}}\n@article{c, author={E. Fox}, title={V}, year={2022}}\n';
    const tex = '\\documentclass{article}\n\\usepackage[numbers,sort&compress,round]{natbib}\n\\begin{document}\nX \\citep{a}, \\citep{c,a,b}, \\citet{a}.\n\\bibliography{refs}\n\\end{document}\n';
    const p = page(tex, { bibs: { 'refs.bib': bib } });
    const cites = Array.from(p.root.querySelectorAll('.dn-cite')).map(c => c.textContent);
    assert.deepEqual(cites, ['(1)', '(1\u20133)', 'Smith et al. (1)']);
    assert.equal(L.serialize(p.root, p.state), tex);
});

test('a p{2cm} column is that wide, and the affiliations after the authors have a span of their own', () => {
    const tex = '\\documentclass{article}\n\\author{A\\textsuperscript{1}\\\\\n\\textsuperscript{1}Place}\n\\begin{document}\n\\maketitle\n\\begin{tabular}{>{\\raggedright\\arraybackslash}p{2cm}l}\na & b \\\\\n\\end{tabular}\n\\end{document}\n';
    const p = page(tex);
    assert.match(p.root.querySelector('td').getAttribute('style'), /56\.91/);
    assert.equal(p.root.querySelector('.dn-author .dn-affil').textContent.trim(), '1Place');
    assert.equal(L.serialize(p.root, p.state), tex);
});
