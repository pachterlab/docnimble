/* Docnimble's Word documents (.docx), without pandoc.
 *
 * write(page, opts) turns the drawn page into the XML parts of a .docx: paragraphs and headings (with their numbers),
 * bold/italic/..., lists, tables, figures with captions, footnotes, the references list, maths as Word equations
 * (from KaTeX's MathML), suggestions as Word's tracked changes and comments as Word comments. The app zips the parts
 * with the pictures. A custom XML part keeps the export's id and the LaTeX of each equation, so that equations a
 * co-author didn't touch come back exactly as written.
 *
 * read(parts, ctx) turns the XML of a .docx (as it comes back from a co-author) into LaTeX for the body of the
 * document: their text with its formatting, lists, headings, captions, tables, footnotes, comments (\comment),
 * citations ("[2]" back to \cite) and equations. Their tracked changes are taken as accepted: the app then shows
 * everything they changed as suggestions (merge.js), against the version that was sent.
 *
 * Runs in the app's page and under Node for the tests.
 */
(function (root) {
'use strict';

const NS = {
    w: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
    m: 'http://schemas.openxmlformats.org/officeDocument/2006/math',
    r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
    wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
    a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
    pic: 'http://schemas.openxmlformats.org/drawingml/2006/picture',
};
const DN_NS = 'urn:docnimble:export';
const L = root.DNLatex || (typeof require === 'function' ? require('./latex.js') : null);
const EMU = 914400;                      // per inch
const TEXT_WIDTH = 6.0;                  // inches

function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// --- maths: KaTeX's MathML to OMML (Word's equations), and OMML back to LaTeX -------------------------------------------

const LARGE_OPS = new Set(['∑', '∏', '∐', '∫', '∬', '∭', '∮', '⋃', '⋂', '⨁', '⨂', '⋁', '⋀']);

/** OMML as a small tree: {n: name, a: attrs, k: kids} or {t: text}; `sig` reads it the way it reads Word's XML. */
function el(n, kids, a) { return { n, k: kids || [], a: a || {} }; }
function run(text, plain) {
    const kids = [];
    if (plain) kids.push(el('m:rPr', [el('m:sty', [], { 'm:val': 'p' })]));
    kids.push(el('m:t', [{ t: text }], /^\s|\s$/.test(text) ? { 'xml:space': 'preserve' } : {}));
    return el('m:r', kids);
}
function wrapE(name, kids) { return el(name, kids); }

function ommlXml(node) {
    if (node.t !== undefined) return esc(node.t);
    const attrs = Object.entries(node.a).map(([k, v]) => ' ' + k + '="' + esc(v) + '"').join('');
    return '<' + node.n + attrs + (node.k.length ? '>' + node.k.map(ommlXml).join('') + '</' + node.n + '>' : '/>');
}

/** An equation's signature: its structure and text, the same for our tree and Word's XML of it (Word splits runs and
 *  adds properties; neither changes this). */
function sigOfTree(node) {
    if (node.t !== undefined) return node.t;
    const name = node.n.replace(/^m:/, '');
    if (/Pr$/.test(name) || node.n.startsWith('w:')) return '';
    const inner = node.k.map(sigOfTree).join('');
    if (name === 'r' || name === 't' || name === 'oMath' || name === 'oMathPara') return inner;
    return name + '(' + inner + ')';
}
function sigOfXml(node) {
    if (node.nodeType === 3) return node.parentNode && node.parentNode.localName === 't' ? node.data : '';
    if (node.nodeType !== 1) return '';
    const name = node.localName;
    if (/Pr$/.test(name) || node.namespaceURI === NS.w) return '';
    const inner = Array.from(node.childNodes).map(sigOfXml).join('');
    if (name === 'r' || name === 't' || name === 'oMath' || name === 'oMathPara') return inner;
    return name + '(' + inner + ')';
}

function mmlKids(n) { return Array.from(n.childNodes).filter(c => c.nodeType === 1); }
function mmlText(n) { return n.textContent.replace(/[\u2061\u2062\u2063]/g, ''); }

/** MathML (an element) as OMML nodes. */
function fromMml(n) {
    const name = n.localName;
    const kids = mmlKids(n);
    const one = k => wrapE('m:e', k ? fromMml(k) : []);
    switch (name) {
    case 'math': case 'semantics': case 'mstyle': case 'mpadded': case 'mrow': case 'mfenced':
        return rowOf(name === 'semantics' ? kids.filter(k => k.localName !== 'annotation' && k.localName !== 'annotation-xml') : kids);
    case 'annotation': case 'annotation-xml': case 'mphantom': return [];
    case 'mi': {
        const t = mmlText(n);
        if (!t) return [];
        return [run(t, t.length > 1 || n.getAttribute('mathvariant') === 'normal')];
    }
    case 'mn': case 'mo': case 'mtext': case 'ms': { const t = mmlText(n); return t ? [run(t, true)] : []; }
    case 'mspace': return [run(' ', true)];
    case 'msup': return [el('m:sSup', [one(kids[0]), el('m:sup', fromMml(kids[1]))])];
    case 'msub': return [el('m:sSub', [one(kids[0]), el('m:sub', fromMml(kids[1]))])];
    case 'msubsup': return [el('m:sSubSup', [one(kids[0]), el('m:sub', fromMml(kids[1])), el('m:sup', fromMml(kids[2]))])];
    case 'mfrac': {
        const pr = n.getAttribute('linethickness') === '0' || n.getAttribute('linethickness') === '0px'
            ? [el('m:fPr', [el('m:type', [], { 'm:val': 'noBar' })])] : [];
        return [el('m:f', pr.concat([el('m:num', fromMml(kids[0])), el('m:den', fromMml(kids[1]))]))];
    }
    case 'msqrt': return [el('m:rad', [el('m:radPr', [el('m:degHide', [], { 'm:val': '1' })]), el('m:deg'), wrapE('m:e', rowOf(kids))])];
    case 'mroot': return [el('m:rad', [el('m:deg', fromMml(kids[1])), one(kids[0])])];
    case 'mover': case 'munder': case 'munderover': {
        const base = kids[0];
        if (name === 'mover' && n.getAttribute('accent') === 'true') {
            const chr = mmlText(kids[1]);
            if (chr === '‾' || chr === '¯' || chr === '_') return [el('m:bar', [el('m:barPr', [el('m:pos', [], { 'm:val': 'top' })]), one(base)])];
            return [el('m:acc', [el('m:accPr', [el('m:chr', [], { 'm:val': chr })]), one(base)])];
        }
        if (name === 'munder' && n.getAttribute('accentunder') === 'true') return [el('m:bar', [el('m:barPr', [el('m:pos', [], { 'm:val': 'bot' })]), one(base)])];
        if (name === 'munder') return [el('m:limLow', [one(base), el('m:lim', fromMml(kids[1]))])];
        if (name === 'mover') return [el('m:limUpp', [one(base), el('m:lim', fromMml(kids[1]))])];
        return [el('m:limUpp', [wrapE('m:e', [el('m:limLow', [one(base), el('m:lim', fromMml(kids[1]))])]), el('m:lim', fromMml(kids[2]))])];
    }
    case 'mtable': {
        const rows = kids.filter(k => k.localName === 'mtr' || k.localName === 'mlabeledtr');
        return [el('m:m', rows.map(r => el('m:mr', mmlKids(r).filter(c => c.localName === 'mtd').map(c => wrapE('m:e', rowOf(mmlKids(c)))))))];
    }
    case 'menclose': return [el('m:borderBox', [wrapE('m:e', rowOf(kids))])];
    default: return rowOf(kids);
    }
}

/** A row of MathML: a large operator takes what follows as its body; a fenced group becomes Word's delimiters. */
function rowOf(kids) {
    const out = [];
    for (let i = 0; i < kids.length; i++) {
        const k = kids[i];
        const nm = k.localName;
        const opBase = (nm === 'msubsup' || nm === 'munderover' || nm === 'msub' || nm === 'munder' || nm === 'msup' || nm === 'mover')
            && mmlKids(k)[0] && mmlKids(k)[0].localName === 'mo' && LARGE_OPS.has(mmlText(mmlKids(k)[0]));
        const bareOp = nm === 'mo' && LARGE_OPS.has(mmlText(k));
        if (opBase || bareOp) {
            const parts = bareOp ? [k] : mmlKids(k);
            const chr = mmlText(parts[0]);
            const below = /sub|under/.test(nm) && !bareOp ? parts[1] : null;
            const above = nm === 'msup' || nm === 'mover' ? parts[1] : (nm === 'msubsup' || nm === 'munderover') ? parts[2] : null;
            const pr = [el('m:chr', [], { 'm:val': chr }), el('m:limLoc', [], { 'm:val': /under|over/.test(nm) ? 'undOvr' : 'subSup' })];
            if (!below) pr.push(el('m:subHide', [], { 'm:val': '1' }));
            if (!above) pr.push(el('m:supHide', [], { 'm:val': '1' }));
            const next = kids[i + 1];
            out.push(el('m:nary', [el('m:naryPr', pr), el('m:sub', below ? fromMml(below) : []), el('m:sup', above ? fromMml(above) : []),
                wrapE('m:e', next ? fromMml(next) : [])]));
            if (next) i++;
            continue;
        }
        // \left( ... \right)
        if (nm === 'mo' && k.getAttribute('fence') === 'true' && k.getAttribute('stretchy') !== 'false') {
            let depth = 0, j = i;
            for (; j < kids.length; j++) {
                const f = kids[j];
                if (f.localName === 'mo' && f.getAttribute('fence') === 'true') {
                    if (j === i) { depth++; continue; }
                    const open = /^[([{⟨|‖⌈⌊]$/.test(mmlText(f)) && f.getAttribute('form') !== 'postfix';
                    if (open && f.getAttribute('form') === 'prefix') depth++;
                    else { depth--; if (depth === 0) break; }
                }
            }
            if (j < kids.length && j > i) {
                const pr = el('m:dPr', [el('m:begChr', [], { 'm:val': mmlText(k) }), el('m:endChr', [], { 'm:val': mmlText(kids[j]) })]);
                out.push(el('m:d', [pr, wrapE('m:e', rowOf(kids.slice(i + 1, j)))]));
                i = j;
                continue;
            }
        }
        out.push(...fromMml(k));
    }
    return out;
}

/** LaTeX maths (as KaTeX takes it) as an OMML tree: oMath, or oMathPara for display. */
function ommlOf(tex, display, macros, d, katexLib) {
    const katex = katexLib || root.katex;
    let mathml = '';
    try { mathml = katex.renderToString(tex, { output: 'mathml', displayMode: display, throwOnError: false, macros: Object.assign({}, macros || {}), strict: 'ignore' }); }
    catch (e) { mathml = ''; }
    const holder = d.createElement('div');
    holder.innerHTML = mathml;
    const math = holder.querySelector('math');
    let body = math ? fromMml(math) : [run(tex, true)];
    // aligned rows: Word's equation array
    if (body.length === 1 && body[0].n === 'm:m' && display) {
        body = [el('m:eqArr', body[0].k.map(r => wrapE('m:e', [].concat(...r.k.map(c => c.k)))))];
    }
    const m = el('m:oMath', body);
    return display ? el('m:oMathPara', [m]) : m;
}

const SYM = {
    'α': '\\alpha', 'β': '\\beta', 'γ': '\\gamma', 'δ': '\\delta', 'ε': '\\epsilon', 'ϵ': '\\epsilon', 'ζ': '\\zeta', 'η': '\\eta',
    'θ': '\\theta', 'ϑ': '\\vartheta', 'ι': '\\iota', 'κ': '\\kappa', 'λ': '\\lambda', 'μ': '\\mu', 'ν': '\\nu', 'ξ': '\\xi',
    'π': '\\pi', 'ϖ': '\\varpi', 'ρ': '\\rho', 'ϱ': '\\varrho', 'σ': '\\sigma', 'ς': '\\varsigma', 'τ': '\\tau', 'υ': '\\upsilon',
    'φ': '\\varphi', 'ϕ': '\\phi', 'χ': '\\chi', 'ψ': '\\psi', 'ω': '\\omega', 'Γ': '\\Gamma', 'Δ': '\\Delta', 'Θ': '\\Theta',
    'Λ': '\\Lambda', 'Ξ': '\\Xi', 'Π': '\\Pi', 'Σ': '\\Sigma', 'Υ': '\\Upsilon', 'Φ': '\\Phi', 'Ψ': '\\Psi', 'Ω': '\\Omega',
    '∞': '\\infty', '∂': '\\partial', '∇': '\\nabla', '±': '\\pm', '∓': '\\mp', '×': '\\times', '·': '\\cdot', '⋅': '\\cdot',
    '÷': '\\div', '≤': '\\le', '≥': '\\ge', '≠': '\\neq', '≈': '\\approx', '≡': '\\equiv', '∼': '\\sim', '≃': '\\simeq',
    '≅': '\\cong', '∝': '\\propto', '→': '\\to', '←': '\\leftarrow', '↔': '\\leftrightarrow', '⇒': '\\Rightarrow',
    '⇐': '\\Leftarrow', '⇔': '\\Leftrightarrow', '↦': '\\mapsto', '∈': '\\in', '∉': '\\notin', '∋': '\\ni', '⊂': '\\subset',
    '⊆': '\\subseteq', '⊃': '\\supset', '⊇': '\\supseteq', '∪': '\\cup', '∩': '\\cap', '∅': '\\emptyset', '∀': '\\forall',
    '∃': '\\exists', '¬': '\\neg', '∧': '\\wedge', '∨': '\\vee', '…': '\\ldots', '⋯': '\\cdots', '⋮': '\\vdots', '⋱': '\\ddots',
    'ℓ': '\\ell', 'ℝ': '\\mathbb{R}', 'ℕ': '\\mathbb{N}', 'ℤ': '\\mathbb{Z}', 'ℚ': '\\mathbb{Q}', 'ℂ': '\\mathbb{C}',
    '∘': '\\circ', '⊗': '\\otimes', '⊕': '\\oplus', '⟨': '\\langle', '⟩': '\\rangle', '‖': '\\|', '∖': '\\setminus',
    '∣': '\\mid', '⊥': '\\perp', '∥': '\\parallel', '′': "'", '″': "''", '−': '-', '∗': '*', '≪': '\\ll', '≫': '\\gg',
    '∑': '\\sum', '∏': '\\prod', '∫': '\\int', '∬': '\\iint', '∮': '\\oint', '⋃': '\\bigcup', '⋂': '\\bigcap', '√': '\\surd',
    '°': '^\\circ', '†': '\\dagger', 'ħ': '\\hbar', '∠': '\\angle', '△': '\\triangle', '□': '\\square', '⊤': '\\top',
    '{': '\\{', '}': '\\}', '%': '\\%', '#': '\\#', '&': '\\&', '$': '\\$',
};
const FUNCS = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'log', 'ln', 'exp', 'lim', 'max', 'min', 'det', 'sup', 'inf',
    'arg', 'deg', 'gcd', 'sinh', 'cosh', 'tanh', 'arcsin', 'arccos', 'arctan', 'dim', 'ker', 'hom', 'Pr', 'liminf', 'limsup']);
const ACCENTS = { '\u0302': '\\hat', '^': '\\hat', '\u0303': '\\tilde', '~': '\\tilde', '\u0304': '\\bar', '¯': '\\bar',
    '\u20d7': '\\vec', '→': '\\vec', '\u0307': '\\dot', '˙': '\\dot', '\u0308': '\\ddot', '¨': '\\ddot', '\u030c': '\\check', 'ˇ': '\\check',
    '\u0306': '\\breve', '˘': '\\breve' };
const NARY = { '∑': '\\sum', '∏': '\\prod', '∐': '\\coprod', '∫': '\\int', '∬': '\\iint', '∭': '\\iiint', '∮': '\\oint',
    '⋃': '\\bigcup', '⋂': '\\bigcap', '⨁': '\\bigoplus', '⨂': '\\bigotimes', '⋁': '\\bigvee', '⋀': '\\bigwedge' };

function mChild(n, name) { return Array.from(n.childNodes).find(c => c.nodeType === 1 && c.localName === name); }
function mVal(n, name) { const p = n && mChild(n, name); return p ? (p.getAttributeNS(NS.m, 'val') || p.getAttribute('m:val')) : null; }

/** An OMML element as LaTeX. */
function texOfOmml(n) {
    if (!n) return '';
    if (n.nodeType !== 1) return '';
    const name = n.localName;
    const kids = Array.from(n.childNodes).filter(c => c.nodeType === 1 && !/Pr$/.test(c.localName));
    const all = () => kids.map(texOfOmml).join('');
    const arg = c => '{' + texOfOmml(c) + '}';
    const pr = mChild(n, name + 'Pr');
    switch (name) {
    case 'oMathPara': return Array.from(n.childNodes).filter(c => c.localName === 'oMath').map(texOfOmml).join(' \\\\ ');
    case 'oMath': case 'e': case 'num': case 'den': case 'sub': case 'sup': case 'deg': case 'lim': case 'fName': case 'box':
    case 'borderBox': case 'phant': return all();
    case 'r': {
        const rPr = mChild(n, 'rPr');
        const plain = rPr && mVal(rPr, 'sty') === 'p';
        const t = Array.from(n.childNodes).filter(c => c.localName === 't').map(c => c.textContent).join('');
        if (plain && FUNCS.has(t.trim())) return '\\' + t.trim() + ' ';
        if (plain && /^[A-Za-z]{2,}$/.test(t.trim())) return '\\mathrm{' + t.trim() + '}';
        return Array.from(t).map(c => SYM[c] ? SYM[c] + (/[a-zA-Z]$/.test(SYM[c]) ? ' ' : '') : c).join('');
    }
    case 'sSup': return '{' + texOfOmml(mChild(n, 'e')) + '}^' + arg(mChild(n, 'sup'));
    case 'sSub': return '{' + texOfOmml(mChild(n, 'e')) + '}_' + arg(mChild(n, 'sub'));
    case 'sSubSup': return '{' + texOfOmml(mChild(n, 'e')) + '}_' + arg(mChild(n, 'sub')) + '^' + arg(mChild(n, 'sup'));
    case 'sPre': return '{}_' + arg(mChild(n, 'sub')) + '^' + arg(mChild(n, 'sup')) + texOfOmml(mChild(n, 'e'));
    case 'f': {
        const type = mVal(pr, 'type');
        if (type === 'noBar') return '\\binom' + arg(mChild(n, 'num')) + arg(mChild(n, 'den'));
        if (type === 'lin') return texOfOmml(mChild(n, 'num')) + '/' + texOfOmml(mChild(n, 'den'));
        return '\\frac' + arg(mChild(n, 'num')) + arg(mChild(n, 'den'));
    }
    case 'rad': {
        const deg = mChild(n, 'deg');
        const hide = mVal(pr, 'degHide') === '1' || mVal(pr, 'degHide') === 'on' || !deg || !deg.textContent.trim();
        return '\\sqrt' + (hide ? '' : '[' + texOfOmml(deg) + ']') + arg(mChild(n, 'e'));
    }
    case 'nary': {
        const chr = mVal(pr, 'chr') || '∫';
        let s = NARY[chr] || chr;
        const sub = mChild(n, 'sub'), sup = mChild(n, 'sup');
        if (sub && sub.textContent.trim()) s += '_' + arg(sub);
        if (sup && sup.textContent.trim()) s += '^' + arg(sup);
        return s + ' ' + texOfOmml(mChild(n, 'e'));
    }
    case 'd': {
        const beg = mVal(pr, 'begChr'), end = mVal(pr, 'endChr'), sep = mVal(pr, 'sepChr') || '|';
        const delim = (c, dflt) => {
            const ch = c === null ? dflt : c;
            if (ch === '') return '.';
            return { '{': '\\{', '}': '\\}', '⟨': '\\langle', '⟩': '\\rangle', '‖': '\\|', '⌈': '\\lceil', '⌉': '\\rceil', '⌊': '\\lfloor', '⌋': '\\rfloor' }[ch] || ch;
        };
        const es = Array.from(n.childNodes).filter(c => c.localName === 'e').map(texOfOmml);
        return '\\left' + delim(beg, '(') + es.join(sep === '|' ? ' \\mid ' : sep) + '\\right' + delim(end, ')');
    }
    case 'acc': { const chr = mVal(pr, 'chr') || '\u0302'; return (ACCENTS[chr] || '\\hat') + arg(mChild(n, 'e')); }
    case 'bar': return (mVal(pr, 'pos') === 'bot' ? '\\underline' : '\\overline') + arg(mChild(n, 'e'));
    case 'groupChr': return (mVal(pr, 'pos') === 'top' ? '\\overbrace' : '\\underbrace') + arg(mChild(n, 'e'));
    case 'func': return texOfOmml(mChild(n, 'fName')).trim() + ' ' + texOfOmml(mChild(n, 'e'));
    case 'limLow': {
        const e = texOfOmml(mChild(n, 'e')).trim(), lim = texOfOmml(mChild(n, 'lim'));
        if (/^\\(lim|max|min|sup|inf|liminf|limsup)$/.test(e)) return e + '_{' + lim + '}';
        return '\\underset{' + lim + '}{' + e + '}';
    }
    case 'limUpp': return '\\overset' + arg(mChild(n, 'lim')) + arg(mChild(n, 'e'));
    case 'eqArr': return '\\begin{aligned}' + Array.from(n.childNodes).filter(c => c.localName === 'e').map(texOfOmml).join(' \\\\ ') + '\\end{aligned}';
    case 'm': return '\\begin{matrix}' + Array.from(n.childNodes).filter(c => c.localName === 'mr')
        .map(r => Array.from(r.childNodes).filter(c => c.localName === 'e').map(texOfOmml).join(' & ')).join(' \\\\ ') + '\\end{matrix}';
    default: return all();
    }
}

// --- writing -------------------------------------------------------------------------------------------------------------

/** The drawn page as the parts of a .docx. opts: {id (this export's), title, author, date (ISO), macros, font}.
 *  Returns {parts: {path: xml}, media: [{name, path, src, width}]}: the app adds each picture as word/media/<name>,
 *  sized from its file (`width`: of the text width, or 0 for its own size), replacing __CX_<name>__/__CY_<name>__. */
function write(page, opts) {
    opts = opts || {};
    const d = page.ownerDocument;
    const st = page._dnState || {};
    const w = {
        body: [], comments: [], footnotes: [], rels: [], media: [], lists: [], math: {}, ids: 0, rid: 0, author: opts.author || 'Docnimble',
        date: opts.date || new Date().toISOString().replace(/\.\d+Z$/, 'Z'), macros: (st.doc && st.doc.macros) || opts.macros || {},
    };
    const rel = (type, target, external) => {
        const id = 'rId' + (100 + ++w.rid);
        w.rels.push('<Relationship Id="' + id + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/' + type +
            '" Target="' + esc(target) + '"' + (external ? ' TargetMode="External"' : '') + '/>');
        return id;
    };

    function rPr(f) {
        let s = '';
        if (f.style) s += '<w:rStyle w:val="' + f.style + '"/>';
        if (f.code) s += '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/>';
        if (f.b) s += '<w:b/>';
        if (f.i) s += '<w:i/>';
        if (f.sc) s += '<w:smallCaps/>';
        if (f.s) s += '<w:strike/>';
        if (f.color) s += '<w:color w:val="' + f.color + '"/>';
        if (f.size) s += '<w:sz w:val="' + f.size + '"/>';
        if (f.u) s += '<w:u w:val="single"/>';
        if (f.sup) s += '<w:vertAlign w:val="superscript"/>';
        if (f.sub) s += '<w:vertAlign w:val="subscript"/>';
        return s ? '<w:rPr>' + s + '</w:rPr>' : '';
    }
    const textRun = (text, f, deleted) => text ? '<w:r>' + rPr(f) + '<w:' + (deleted ? 'delText' : 't') + ' xml:space="preserve">' + esc(text) + '</w:' + (deleted ? 'delText' : 't') + '></w:r>' : '';

    function commentAt(text, author) {
        const id = w.comments.length;
        w.comments.push({ id, text, author: author || w.author });
        return id;
    }

    function mathRun(tex, display) {
        const { tex: t } = L.mathOf(tex);
        const tree = ommlOf(t, display, w.macros, d, opts.katex || st.katex);
        w.math[sigOfTree(tree)] = tex;
        return ommlXml(tree);
    }

    function hex(c) {
        const h = L.hexOf ? L.hexOf(c) : null;
        return h ? h.replace('#', '').toUpperCase() : null;
    }

    /** The runs of an element's inline content. f: the formatting around it; ctx: {deleted, ins: author}. */
    function runs(n, f, ctx) {
        let out = '';
        for (const c of Array.from(n.childNodes)) {
            if (c.nodeType === 3) { out += textRun(c.data.replace(/\n/g, ' '), f, ctx.deleted); continue; }
            if (c.nodeType !== 1) continue;
            const tag = c.tagName, cls = c.classList;
            if (cls.contains('dn-chrome')) continue;
            if (tag === 'UL' || tag === 'OL') continue;
            if (tag === 'BR') { out += '<w:r><w:br/></w:r>'; continue; }
            if (cls.contains('dn-added') || cls.contains('dn-deleted')) {
                const del = cls.contains('dn-deleted');
                const inner = runs(c, f, Object.assign({}, ctx, { deleted: del || ctx.deleted }));
                const who = esc(c.dataset.author || c.dataset.id || w.author);
                out += '<w:' + (del ? 'del' : 'ins') + ' w:id="' + (++w.ids + 1000) + '" w:author="' + who + '" w:date="' + w.date + '">' + inner + '</w:' + (del ? 'del' : 'ins') + '>';
                continue;
            }
            if (cls.contains('dn-replaced')) {
                const del = c.querySelector(':scope > del'), ins = c.querySelector(':scope > ins');
                const who = esc(c.dataset.author || c.dataset.id || w.author);
                if (del) out += '<w:del w:id="' + (++w.ids + 1000) + '" w:author="' + who + '" w:date="' + w.date + '">' + runs(del, f, Object.assign({}, ctx, { deleted: true })) + '</w:del>';
                if (ins) out += '<w:ins w:id="' + (++w.ids + 1000) + '" w:author="' + who + '" w:date="' + w.date + '">' + runs(ins, f, ctx) + '</w:ins>';
                continue;
            }
            if (cls.contains('dn-highlight')) {
                const id = commentAt(c.dataset.comment || '', c.dataset.author || c.dataset.id);
                out += '<w:commentRangeStart w:id="' + id + '"/>' + runs(c, f, ctx) + '<w:commentRangeEnd w:id="' + id + '"/>' +
                    '<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="' + id + '"/></w:r>';
                continue;
            }
            const kind = c.dataset ? c.dataset.kind : null;
            if (cls.contains('dn-inline-math') || (kind === 'math' && c.dataset.tex !== undefined)) {
                const display = cls.contains('dn-display');
                out += mathRun(c.dataset.tex, display);
                continue;
            }
            if (kind === 'cmt') {
                const id = commentAt(c.dataset.comment || '', c.dataset.id);
                out += '<w:commentRangeStart w:id="' + id + '"/><w:commentRangeEnd w:id="' + id + '"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="' + id + '"/></w:r>';
                continue;
            }
            if (kind === 'footnote') {
                const id = w.footnotes.length + 1;
                const body = c.querySelector('.dn-footnote-text');
                w.footnotes.push({ id, runs: body ? runs(body, {}, {}) : '' });
                out += '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="' + id + '"/></w:r>';
                continue;
            }
            if (kind === 'label' || kind === 'comment') continue;
            if (kind === 'graphics') { const img = c.querySelector('img'); if (img) out += picture(img); continue; }
            if (kind === 'verb') { out += textRun(c.textContent, Object.assign({}, f, { code: true }), ctx.deleted); continue; }
            if (c.dataset && c.dataset.tex !== undefined) { out += textRun(c.textContent, f, ctx.deleted); continue; }
            if (tag === 'A') {
                const href = c.getAttribute('href') || '';
                if (/^(https?|mailto):/.test(href)) {
                    const id = rel('hyperlink', href, true);
                    out += '<w:hyperlink r:id="' + id + '">' + runs(c, Object.assign({}, f, { style: 'Hyperlink' }), ctx) + '</w:hyperlink>';
                    continue;
                }
            }
            const g = Object.assign({}, f);
            if (tag === 'B' || tag === 'STRONG') g.b = true;
            if (tag === 'I' || tag === 'EM') g.i = true;
            if (tag === 'U') g.u = true;
            if (tag === 'S' || tag === 'STRIKE') g.s = true;
            if (tag === 'SUP') g.sup = true;
            if (tag === 'SUB') g.sub = true;
            if (tag === 'CODE') g.code = true;
            if (cls.contains('dn-sc')) g.sc = true;
            const color = c.getAttribute('color') || (c.style && c.style.color);
            if (color) { const h = hex(color); if (h) g.color = h; }
            const size = c.dataset && c.dataset.size;
            if (size) { const pt = { tiny: 5, scriptsize: 7, footnotesize: 8, small: 9, large: 12, Large: 14.4, LARGE: 17.3, huge: 20.7, Huge: 24.9 }[size]; if (pt) g.size = Math.round(pt * 2); }
            if (c.style && (c.style.fontWeight === 'bold' || +c.style.fontWeight >= 600)) g.b = true;
            if (c.style && c.style.fontStyle === 'italic') g.i = true;
            out += runs(c, g, ctx);
        }
        return out;
    }

    function para(content, style, extra) {
        const pPr = (style ? '<w:pStyle w:val="' + style + '"/>' : '') + (extra || '');
        return '<w:p>' + (pPr ? '<w:pPr>' + pPr + '</w:pPr>' : '') + content + '</w:p>';
    }
    const jc = el => {
        const a = (el.style && el.style.textAlign) || (el.getAttribute && el.getAttribute('align')) || '';
        return a === 'center' ? '<w:jc w:val="center"/>' : a === 'right' ? '<w:jc w:val="right"/>' : '';
    };

    function picture(img) {
        const n = w.media.length + 1;
        const src = img.getAttribute('src') || '';
        const ext = (/\.(png|jpe?g|gif)$/i.exec(img.dataset.path || src) || [, 'png'])[1].toLowerCase().replace('jpeg', 'jpg');
        const name = 'image' + n + '.' + (ext === 'jpg' ? 'jpg' : 'png');
        const m = /width\s*=\s*([\d.]+)\s*\\(linewidth|textwidth|columnwidth)/.exec(img.dataset.opts || '');
        w.media.push({ name, path: img.dataset.path || '', src, width: m ? +m[1] : 0 });
        const id = rel('image', 'media/' + name);
        return '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="__CX_' + name + '__" cy="__CY_' + name + '__"/>' +
            '<wp:docPr id="' + n + '" name="Picture ' + n + '"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
            '<pic:pic><pic:nvPicPr><pic:cNvPr id="' + n + '" name="' + name + '"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="' + id + '"/>' +
            '<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="__CX_' + name + '__" cy="__CY_' + name + '__"/></a:xfrm>' +
            '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
    }

    function table(t) {
        let x = '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/><w:jc w:val="center"/>' +
            '<w:tblBorders><w:top w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="2"/></w:tblBorders></w:tblPr>';
        const cols = Math.max(1, ...Array.from(t.querySelectorAll('tr')).map(tr => Array.from(tr.children).reduce((n, td) => n + (+td.getAttribute('colspan') || 1), 0)));
        x += '<w:tblGrid>' + '<w:gridCol w:w="' + Math.floor(9000 / cols) + '"/>'.repeat(cols) + '</w:tblGrid>';
        for (const tr of t.querySelectorAll('tr')) {
            x += '<w:tr>';
            for (const td of tr.children) {
                const span = +td.getAttribute('colspan') || 1;
                x += '<w:tc><w:tcPr>' + (span > 1 ? '<w:gridSpan w:val="' + span + '"/>' : '') + '</w:tcPr>' + para(runs(td, {}, {}), null, jc(td)) + '</w:tc>';
            }
            x += '</w:tr>';
        }
        return x + '</w:tbl>';
    }

    function list(l, depth) {
        const numbered = l.tagName === 'OL';
        const num = w.lists.length + 1;
        w.lists.push(numbered ? 2 : 1);
        for (const li of l.children) {
            if (li.tagName !== 'LI') continue;
            let content = '';
            const label = li.querySelector(':scope > .dn-item-label');
            if (label) content += runs(label, { b: true }, {}) + textRun(' ', {});
            const rest = li.cloneNode(true);
            for (const x of Array.from(rest.children)) if (x.tagName === 'UL' || x.tagName === 'OL' || x.classList.contains('dn-item-label')) x.remove();
            content += runs(rest, {}, {});
            w.body.push(para(content, 'ListParagraph', label ? '<w:ind w:left="' + (360 * (depth + 1)) + '"/>' : '<w:numPr><w:ilvl w:val="' + depth + '"/><w:numId w:val="' + num + '"/></w:numPr>'));
            for (const x of li.children) if (x.tagName === 'UL' || x.tagName === 'OL') list(x, depth + 1);
        }
    }

    function block(b) {
        if (b.nodeType !== 1) return;
        const tag = b.tagName, cls = b.classList;
        if (cls.contains('dn-chrome') && !cls.contains('dn-env-head')) return;
        if (cls.contains('dn-include')) { for (const c of b.children) block(c); return; }
        if (cls.contains('dn-maketitle')) {
            const f = name => b.querySelector('[data-field=' + name + ']') || b.querySelector('.dn-' + name);
            if (f('title') && f('title').textContent.trim()) w.body.push(para(runs(f('title'), {}, {}), 'Title'));
            if (f('author') && f('author').textContent.trim()) w.body.push(para(runs(f('author'), {}, {}), 'DNAuthor'));
            if (f('date') && f('date').textContent.trim()) w.body.push(para(runs(f('date'), {}, {}), 'DNDate'));
            return;
        }
        if (cls.contains('dn-env')) {
            for (const c of b.children) {
                if (c.classList.contains('dn-env-head')) {
                    const proof = c.classList.contains('dn-proof-head');
                    w.body.push(para(textRun(c.textContent, proof ? { i: true } : { b: true }), 'DNChrome', c.classList.contains('dn-abstract-title') ? '<w:jc w:val="center"/>' : ''));
                } else block(c);
            }
            return;
        }
        if (/^H[1-6]$/.test(tag)) {
            if (cls.contains('dn-references-title')) { w.body.push(para(runs(b, {}, {}), 'DNChrome')); return; }
            const num = b.dataset.num ? textRun(b.dataset.num + ' ', {}) : '';
            w.body.push(para(num + runs(b, {}, {}), 'Heading' + tag[1]));
            return;
        }
        if (tag === 'P') { w.body.push(para(runs(b, {}, {}), null, jc(b))); return; }
        if (tag === 'UL' || tag === 'OL') { list(b, 0); return; }
        if (tag === 'BLOCKQUOTE') { for (const c of b.children) { if (c.tagName === 'P') w.body.push(para(runs(c, {}, {}), 'Quote')); else block(c); } if (!b.children.length) w.body.push(para(runs(b, {}, {}), 'Quote')); return; }
        if (b.dataset && b.dataset.kind === 'math') {
            const n = b.querySelector('.dn-eqnum');
            w.body.push(para(mathRun(b.dataset.tex, true) + (n && n.textContent ? '<w:r><w:tab/></w:r>' + textRun(n.textContent, {}) : ''), 'DNEquation'));
            return;
        }
        if (cls.contains('dn-float')) {
            const isTable = b.dataset.counter === 'table';
            const cap = b.querySelector('figcaption');
            const capPara = cap ? para(runs(cap, {}, {}), 'Caption', '<w:jc w:val="center"/>') : null;
            if (isTable && capPara) w.body.push(capPara);
            for (const c of b.children) {
                if (c.tagName === 'IMG') w.body.push(para(picture(c), 'DNFigure', '<w:jc w:val="center"/>'));
                else if (c.tagName === 'TABLE') w.body.push(table(c));
                else if (c.querySelector && c.tagName !== 'FIGCAPTION') { const t = c.querySelector('table'); if (t) w.body.push(table(t)); const i = c.querySelectorAll('img'); i.forEach(img => w.body.push(para(picture(img), 'DNFigure', '<w:jc w:val="center"/>'))); }
            }
            if (!isTable && capPara) w.body.push(capPara);
            return;
        }
        if (cls.contains('dn-tabular')) { const t = b.querySelector('table'); if (t) w.body.push(table(t)); return; }
        if (cls.contains('dn-references')) {
            const title = b.querySelector('.dn-references-title');
            w.body.push(para(textRun(title ? title.textContent : 'References', { b: true }), 'DNChrome'));
            Array.from(b.querySelectorAll('li')).forEach((li, k) => {
                const lab = li.dataset.label || li.dataset.num || String(k + 1);
                w.body.push(para(textRun('[' + lab + '] ', {}) + runs(li, {}, {}), 'DNReference'));
            });
            return;
        }
        if (tag === 'PRE') { for (const line of b.textContent.split('\n')) w.body.push(para(textRun(line, {}), 'DNCode')); return; }
        if (cls.contains('dn-pagebreak')) { w.body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>'); return; }
        // raw LaTeX the page shows as written: not for Word
    }

    for (const c of page.children) block(c);

    const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    const wns = 'xmlns:w="' + NS.w + '" xmlns:m="' + NS.m + '" xmlns:r="' + NS.r + '" xmlns:wp="' + NS.wp + '" xmlns:a="' + NS.a + '" xmlns:pic="' + NS.pic + '"';
    const parts = {};
    parts['word/document.xml'] = header + '<w:document ' + wns + '><w:body>' + w.body.join('') +
        '<w:sectPr><w:footnotePr><w:numFmt w:val="decimal"/></w:footnotePr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>';
    parts['word/comments.xml'] = header + '<w:comments ' + wns + '>' + w.comments.map(c =>
        '<w:comment w:id="' + c.id + '" w:author="' + esc(c.author) + '" w:date="' + w.date + '" w:initials="' + esc(initials(c.author)) + '"><w:p><w:pPr><w:pStyle w:val="CommentText"/></w:pPr>' +
        textRun(c.text, {}) + '</w:p></w:comment>').join('') + '</w:comments>';
    parts['word/footnotes.xml'] = header + '<w:footnotes ' + wns + '>' +
        '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
        w.footnotes.map(f => '<w:footnote w:id="' + f.id + '"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>' +
            textRun(' ', {}) + f.runs + '</w:p></w:footnote>').join('') + '</w:footnotes>';
    parts['word/numbering.xml'] = header + numbering(w.lists);
    // the document's font (\setmainfont), else Times New Roman
    const font = opts.font ? esc(opts.font) : '';
    parts['word/styles.xml'] = header + (font ? STYLES.replace(/"Times New Roman"/g, '"' + font + '"') : STYLES);
    parts['word/settings.xml'] = header + '<w:settings xmlns:w="' + NS.w + '"><w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>';
    parts['word/_rels/document.xml.rels'] = header + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        ['styles', 'numbering', 'comments', 'footnotes', 'settings'].map((t, k) => '<Relationship Id="rId' + (k + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/' + t + '" Target="' + t + '.xml"/>').join('') +
        '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item1.xml"/>' +
        w.rels.join('') + '</Relationships>';
    parts['customXml/item1.xml'] = header + '<docnimble xmlns="' + DN_NS + '"><export id="' + esc(opts.id || '') + '"/>' +
        Object.entries(w.math).map(([k, v]) => '<math><key>' + esc(k) + '</key><tex>' + esc(v) + '</tex></math>').join('') + '</docnimble>';
    parts['customXml/itemProps1.xml'] = header + '<ds:datastoreItem ds:itemID="{6B1E5B1C-3D2A-4C55-9A0E-D0C5A1B1E001}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="' + DN_NS + '"/></ds:schemaRefs></ds:datastoreItem>';
    parts['customXml/_rels/item1.xml.rels'] = header + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps" Target="itemProps1.xml"/></Relationships>';
    parts['docProps/core.xml'] = header + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
        '<dc:title>' + esc(opts.title || '') + '</dc:title><dc:creator>' + esc(w.author) + '</dc:creator><cp:lastModifiedBy>' + esc(w.author) + '</cp:lastModifiedBy>' +
        '<dcterms:created xsi:type="dcterms:W3CDTF">' + w.date + '</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">' + w.date + '</dcterms:modified></cp:coreProperties>';
    parts['_rels/.rels'] = header + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>';
    parts['[Content_Types].xml'] = header + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
        '<Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
        '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>' +
        '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' +
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' +
        '<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/>' +
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>';
    return { parts, media: w.media };
}

function initials(name) { return String(name).split(/\s+/).map(x => x[0] || '').join('').toUpperCase().replace(/[^A-Z0-9]/g, '') || 'X'; }

function numbering(lists) {
    const bullets = ['•', '◦', '▪', '•', '◦', '▪', '•', '◦', '▪'];
    const lvl = (k, fmt, text) => '<w:lvl w:ilvl="' + k + '"><w:start w:val="1"/><w:numFmt w:val="' + fmt + '"/><w:lvlText w:val="' + text + '"/><w:lvlJc w:val="left"/>' +
        '<w:pPr><w:ind w:left="' + (720 + 360 * k) + '" w:hanging="360"/></w:pPr></w:lvl>';
    let x = '<w:numbering xmlns:w="' + NS.w + '">';
    x += '<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>' + bullets.map((b, k) => lvl(k, 'bullet', b)).join('') + '</w:abstractNum>';
    x += '<w:abstractNum w:abstractNumId="2"><w:multiLevelType w:val="hybridMultilevel"/>' + [0, 1, 2, 3, 4, 5, 6, 7, 8].map(k =>
        lvl(k, ['decimal', 'lowerLetter', 'lowerRoman'][k % 3], '%' + (k + 1) + '.')).join('') + '</w:abstractNum>';
    lists.forEach((a, k) => {
        x += '<w:num w:numId="' + (k + 1) + '"><w:abstractNumId w:val="' + a + '"/>' + (a === 2 ? '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride>' : '') + '</w:num>';
    });
    return x + '</w:numbering>';
}

const STYLES = '<w:styles xmlns:w="' + NS.w + '">' +
    '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman" w:eastAsia="Times New Roman"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>' +
    '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:pPr><w:jc w:val="both"/></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:jc w:val="center"/><w:spacing w:after="240"/></w:pPr><w:rPr><w:sz w:val="36"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:customStyle="1" w:styleId="DNAuthor"><w:name w:val="Author"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:sz w:val="26"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:customStyle="1" w:styleId="DNDate"><w:name w:val="Date"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:spacing w:after="360"/></w:pPr></w:style>' +
    [1, 2, 3, 4, 5, 6].map(k => '<w:style w:type="paragraph" w:styleId="Heading' + k + '"><w:name w:val="heading ' + k + '"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
        '<w:pPr><w:keepNext/><w:spacing w:before="' + (k < 4 ? 280 : 160) + '" w:after="120"/><w:jc w:val="left"/><w:outlineLvl w:val="' + (k - 1) + '"/></w:pPr><w:rPr><w:b/><w:sz w:val="' + [34, 30, 26, 22, 22, 22][k - 1] + '"/></w:rPr></w:style>').join('') +
    '<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:jc w:val="center"/><w:spacing w:after="240"/></w:pPr><w:rPr><w:sz w:val="20"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="720" w:right="720"/></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720"/><w:spacing w:after="60"/><w:jc w:val="left"/></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:customStyle="1" w:styleId="DNChrome"><w:name w:val="Docnimble Label"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="160" w:after="60"/></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:customStyle="1" w:styleId="DNReference"><w:name w:val="Reference"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="360" w:hanging="360"/><w:jc w:val="left"/></w:pPr><w:rPr><w:sz w:val="20"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:customStyle="1" w:styleId="DNEquation"><w:name w:val="Equation"/><w:basedOn w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="right" w:pos="9360"/></w:tabs><w:jc w:val="center"/></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:customStyle="1" w:styleId="DNFigure"><w:name w:val="Figure"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:jc w:val="center"/></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:customStyle="1" w:styleId="DNCode"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/><w:jc w:val="left"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="18"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/></w:pPr><w:rPr><w:sz w:val="18"/></w:rPr></w:style>' +
    '<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="CommentText"><w:name w:val="annotation text"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="20"/></w:rPr></w:style>' +
    '<w:style w:type="character" w:styleId="CommentReference"><w:name w:val="annotation reference"/><w:rPr><w:sz w:val="16"/></w:rPr></w:style>' +
    '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>' +
    '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>' +
    '</w:styles>';

// --- reading -------------------------------------------------------------------------------------------------------------

function xml(s, DOMParserImpl) {
    if (!s) return null;
    const P = DOMParserImpl || root.DOMParser;
    const doc = new P().parseFromString(s, 'application/xml');
    // a broken part would read as far as its first error: say so instead
    if (doc.getElementsByTagName('parsererror').length) throw new Error('The Word document is damaged (its XML doesn\'t read).');
    return doc;
}
function wAttr(n, name) { return n ? (n.getAttributeNS(NS.w, name) || n.getAttribute('w:' + name)) : null; }
function kidsOf(n, name) { return Array.from(n.childNodes).filter(c => c.nodeType === 1 && (!name || c.localName === name)); }
function first(n, name) { return n ? kidsOf(n, name)[0] || null : null; }

function escTex(s) {
    return s.replace(/\\/g, '\u0000').replace(/([{}&%$#_])/g, '\\$1').replace(/\^/g, '\\^{}').replace(/~/g, '\\~{}')
        .replace(/\u0000/g, '\\textbackslash{}').replace(/\u00a0/g, '~');
}

/** What a .docx's custom part says: {id, math: {signature: LaTeX}}. */
function exportInfo(parts, P) {
    const out = { id: null, math: {} };
    for (const [path, text] of Object.entries(parts)) {
        if (!/^customXml\/item\d+\.xml$/.test(path) || !text.includes(DN_NS)) continue;
        const doc = xml(text, P);
        const ex = doc.getElementsByTagNameNS(DN_NS, 'export')[0];
        if (ex) out.id = ex.getAttribute('id');
        for (const m of Array.from(doc.getElementsByTagNameNS(DN_NS, 'math'))) {
            const k = m.getElementsByTagNameNS(DN_NS, 'key')[0], t = m.getElementsByTagNameNS(DN_NS, 'tex')[0];
            if (k && t) out.math[k.textContent] = t.textContent;
        }
    }
    return out;
}

/** The author of a .docx's latest edits (docProps/core.xml), and of its tracked changes. */
function authorOf(parts, P) {
    const core = xml(parts['docProps/core.xml'], P);
    const last = core && Array.from(core.getElementsByTagName('*')).find(n => n.localName === 'lastModifiedBy');
    return last && last.textContent.trim() ? last.textContent.trim() : null;
}

/** A .docx's XML parts as LaTeX for the body of a document. ctx: {cites: {number: key}, headings: {level: command},
 *  DOMParser}. Returns {body, authors: {id: name}, id (the export's, if it was ours), comments}. */
function read(parts, ctx) {
    ctx = ctx || {};
    const P = ctx.DOMParser;
    const doc = xml(parts['word/document.xml'], P);
    const info = exportInfo(parts, P);
    const authors = {};
    const idOf = name => {
        const base = initials(name || 'Word');
        let id = base, n = 2;
        while (authors[id] && authors[id] !== name) id = base + n++;
        authors[id] = name || 'Word';
        return id;
    };
    // comments, footnotes, links, list formats
    const comments = {};
    const cdoc = xml(parts['word/comments.xml'], P);
    if (cdoc) for (const c of Array.from(cdoc.getElementsByTagNameNS(NS.w, 'comment'))) {
        comments[wAttr(c, 'id')] = { author: wAttr(c, 'author') || 'Word', text: Array.from(c.getElementsByTagNameNS(NS.w, 't')).map(t => t.textContent).join('').trim() };
    }
    const footnotes = {};
    const fdoc = xml(parts['word/footnotes.xml'], P);
    if (fdoc) for (const f of Array.from(fdoc.getElementsByTagNameNS(NS.w, 'footnote'))) footnotes[wAttr(f, 'id')] = f;
    const links = {};
    const rdoc = xml(parts['word/_rels/document.xml.rels'], P);
    if (rdoc) for (const r of Array.from(rdoc.getElementsByTagName('Relationship'))) links[r.getAttribute('Id')] = r.getAttribute('Target');
    const formats = {};
    const ndoc = xml(parts['word/numbering.xml'], P);
    if (ndoc) {
        const abs = {};
        for (const a of Array.from(ndoc.getElementsByTagNameNS(NS.w, 'abstractNum'))) {
            abs[wAttr(a, 'abstractNumId')] = Array.from(a.getElementsByTagNameNS(NS.w, 'lvl')).map(l => wAttr(first(l, 'numFmt'), 'val'));
        }
        for (const n of Array.from(ndoc.getElementsByTagNameNS(NS.w, 'num'))) formats[wAttr(n, 'numId')] = abs[wAttr(first(n, 'abstractNumId'), 'val')] || [];
    }
    // the names Word gives the styles (a co-author's Word may have its own ids)
    const styleNames = {};
    const sdoc = xml(parts['word/styles.xml'], P);
    if (sdoc) for (const s of Array.from(sdoc.getElementsByTagNameNS(NS.w, 'style'))) styleNames[wAttr(s, 'styleId')] = (wAttr(first(s, 'name'), 'val') || '').toLowerCase();
    const styleOf = p => {
        const id = wAttr(first(first(p, 'pPr'), 'pStyle'), 'val') || '';
        const name = styleNames[id] || id.toLowerCase();
        if (/^heading\s?\d$/.test(name) || /^Heading\d$/.test(id)) return 'h' + (name.match(/\d/) || id.match(/\d/))[0];
        if (id === 'Title' || name === 'title' || name === 'subtitle') return 'skip';
        if (/^DN(Author|Date|Chrome|Reference|Figure)$/.test(id) || /^(author|date|docnimble label|reference)$/.test(name)) return 'skip';
        if (/^toc/.test(name) || name === 'bibliography') return 'skip';
        if (id === 'Caption' || name === 'caption') return 'caption';
        if (id === 'Quote' || name === 'quote' || name === 'intense quote') return 'quote';
        if (id === 'DNCode' || name === 'code') return 'code';
        if (id === 'DNEquation') return 'equation';
        return 'p';
    };

    const cites = ctx.cites || {};
    /** "[1]", "[1, 3]", "[2–4]" back to \cite when every number is a reference of the document. */
    function citesBack(s) {
        return s.replace(/\[(\d+(?:\s*[,\u2013-]\s*\d+)*)\]/g, (all, inner) => {
            const keys = [];
            for (const part of inner.split(',')) {
                const m = /^\s*(\d+)\s*(?:[\u2013-]\s*(\d+))?\s*$/.exec(part);
                if (!m) return all;
                const a = +m[1], b = m[2] ? +m[2] : a;
                for (let k = a; k <= b; k++) { if (!cites[k]) return all; keys.push(cites[k]); }
            }
            return '\\cite{' + keys.join(',') + '}';
        });
    }

    function fmtOf(r) {
        const p = first(r, 'rPr');
        const f = {};
        if (!p) return f;
        const on = name => { const e = first(p, name); return e && !/^(0|false|none)$/.test(wAttr(e, 'val') || ''); };
        if (on('b')) f.b = true;
        if (on('i')) f.i = true;
        if (on('u')) f.u = true;
        if (on('strike') || on('dstrike')) f.s = true;
        if (on('smallCaps')) f.sc = true;
        const va = wAttr(first(p, 'vertAlign'), 'val');
        if (va === 'superscript') f.sup = true;
        if (va === 'subscript') f.sub = true;
        const font = first(p, 'rFonts');
        if (font && /courier|mono|consolas|menlo/i.test(wAttr(font, 'ascii') || '')) f.code = true;
        const style = wAttr(first(p, 'rStyle'), 'val') || '';
        if (style === 'FootnoteReference' || style === 'CommentReference') f.ref = true;
        return f;
    }
    const WRAP = [['code', 'texttt'], ['sc', 'textsc'], ['sub', 'textsubscript'], ['sup', 'textsuperscript'], ['s', 'sout'], ['u', 'underline'], ['i', 'textit'], ['b', 'textbf']];
    const wrapTex = (f, body) => { for (const [k, cmd] of WRAP) if (f[k] && body.trim()) body = '\\' + cmd + '{' + body + '}'; return body; };

    /** The inline content of a paragraph (or a run container) as LaTeX. */
    function inline(n, state) {
        let out = '';
        let buf = '', bufFmt = null;
        const flush = () => { if (buf) out += wrapTex(bufFmt, citesBack(escTex(buf))); buf = ''; bufFmt = null; };
        const text = (t, f) => {
            const key = JSON.stringify(f);
            if (bufFmt && JSON.stringify(bufFmt) !== key) flush();
            bufFmt = f; buf += t;
        };
        const walk = node => {
            for (const c of kidsOf(node)) {
                const name = c.localName;
                if (c.namespaceURI === NS.m && (name === 'oMath' || name === 'oMathPara')) {
                    flush();
                    const kept = info.math[sigOfXml(c)];
                    out += kept && !/^\\begin|^\\\[|^\$\$/.test(kept) ? kept : '$' + texOfOmml(c).trim() + '$';
                    continue;
                }
                if (name === 'del' || name === 'moveFrom' || name === 'pPr' || name === 'rPr' || name === 'proofErr' || name === 'bookmarkStart' || name === 'bookmarkEnd') continue;
                if (name === 'ins' || name === 'moveTo' || name === 'smartTag' || name === 'sdt' || name === 'sdtContent' || name === 'customXml' || name === 'fldSimple') { walk(c); continue; }
                if (name === 'hyperlink') {
                    flush();
                    const target = links[c.getAttributeNS(NS.r, 'id') || c.getAttribute('r:id')];
                    const inner = inline(c, state).trim();
                    out += target ? '\\href{' + target.replace(/([%#])/g, '\\$1') + '}{' + inner + '}' : inner;
                    continue;
                }
                if (name === 'commentRangeStart') continue;
                if (name === 'commentRangeEnd' || (name === 'r' && first(c, 'commentReference'))) {
                    const id = name === 'r' ? wAttr(first(c, 'commentReference'), 'id') : wAttr(c, 'id');
                    if (state.commented.has(id)) continue;
                    state.commented.add(id);
                    const cm = comments[id];
                    if (cm && cm.text) { flush(); out += '\\comment[id=' + idOf(cm.author) + ']{' + escTex(cm.text) + '}'; }
                    continue;
                }
                if (name !== 'r') continue;
                const f = fmtOf(c);
                for (const k of kidsOf(c)) {
                    const kn = k.localName;
                    if (kn === 't') text(k.textContent, f.ref ? {} : f);
                    else if (kn === 'tab') text(' ', f);
                    else if (kn === 'br') { if (wAttr(k, 'type') !== 'page') { flush(); out += '\\\\\n'; } }
                    else if (kn === 'noBreakHyphen') text('-', f);
                    else if (kn === 'footnoteReference') {
                        flush();
                        const fn = footnotes[wAttr(k, 'id')];
                        if (fn) out += '\\footnote{' + kidsOf(fn, 'p').map(p => inline(p, state).trim()).join(' ').replace(/^\s+/, '') + '}';
                    } else if (kn === 'sym') {
                        const ch = wAttr(k, 'char');
                        if (ch) text(String.fromCharCode(parseInt(ch, 16) & 0xffff), f);
                    }
                }
            }
        };
        walk(n);
        flush();
        return out.replace(/[ \t]+$/, '').replace(/^[ \t]+/, '');
    }

    const blocks = [];
    const state = { commented: new Set() };
    let list = [];                                   // the open lists: [{env, level}]
    const closeLists = level => { while (list.length && list[list.length - 1].level >= level) blocks.push('  '.repeat(list.length - 1) + '\\end{' + list.pop().env + '}'); };
    let quote = false;
    const endQuote = () => { if (quote) { blocks.push('\\end{quote}'); quote = false; } };
    let pendingCaption = null;
    const body = doc.getElementsByTagNameNS(NS.w, 'body')[0];
    const items = [];
    (function collect(n) { for (const c of kidsOf(n)) { if (c.localName === 'sdt') collect(first(c, 'sdtContent') || c); else items.push(c); } })(body);

    function captionText(p) {
        let t = inline(p, state);
        return t.replace(/^(Figure|Fig\.|Table)\s*[\dA-Z.]+\s*[:.]\s*/, '');
    }
    function tableTex(tbl) {
        const rows = kidsOf(tbl, 'tr').map(tr => kidsOf(tr, 'tc').map(tc => kidsOf(tc, 'p').map(p => inline(p, state)).join(' ')));
        const cols = Math.max(1, ...rows.map(r => r.length));
        return '\\begin{tabular}{' + 'l'.repeat(cols) + '}\n' + rows.map(r => r.join(' & ') + ' \\\\').join('\n') + '\n\\end{tabular}';
    }

    for (let k = 0; k < items.length; k++) {
        const it = items[k];
        if (it.localName === 'tbl') {
            closeLists(0); endQuote();
            if (pendingCaption && pendingCaption.table) {
                blocks.push('\\begin{table}\n\\caption{' + pendingCaption.text + '}\n' + tableTex(it) + '\n\\end{table}');
                pendingCaption = null;
            } else blocks.push(tableTex(it));
            continue;
        }
        if (it.localName !== 'p') continue;
        if (pendingCaption) { blocks.push('\\begin{figure}\n\\caption{' + pendingCaption.text + '}\n\\end{figure}'); pendingCaption = null; }
        const style = styleOf(it);
        const numPr = first(first(it, 'pPr'), 'numPr');
        const math = kidsOf(it).find(c => c.localName === 'oMathPara');
        if (style === 'skip') { closeLists(0); endQuote(); continue; }
        if (math || style === 'equation') {
            closeLists(0); endQuote();
            const m = math || kidsOf(it).find(c => c.localName === 'oMath');
            if (!m) continue;
            const kept = info.math[sigOfXml(m)];
            blocks.push(kept || '\\[\n' + texOfOmml(m).trim() + '\n\\]');
            continue;
        }
        if (style === 'caption') {
            closeLists(0); endQuote();
            const raw = Array.from(it.getElementsByTagNameNS(NS.w, 't')).map(t => t.textContent).join('');
            pendingCaption = { text: captionText(it), table: /^\s*Table/.test(raw) };
            if (!pendingCaption.table) { blocks.push('\\begin{figure}\n\\caption{' + pendingCaption.text + '}\n\\end{figure}'); pendingCaption = null; }
            continue;
        }
        const tex = inline(it, state);
        if (/^h\d$/.test(style)) {
            closeLists(0); endQuote();
            const level = +style[1];
            const cmd = (ctx.headings && ctx.headings[level]) || ['section', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'][level - 1];
            blocks.push('\\' + cmd + '{' + tex.replace(/^([\dA-Z]+(\.\d+)*)\.?\s+/, '') + '}');
            continue;
        }
        if (numPr) {
            endQuote();
            const level = +(wAttr(first(numPr, 'ilvl'), 'val') || 0);
            const fmt = (formats[wAttr(first(numPr, 'numId'), 'val')] || [])[level] || 'bullet';
            const env = fmt === 'bullet' || fmt === 'none' ? 'itemize' : 'enumerate';
            closeLists(level + 1);
            if (list.length && list[list.length - 1].level === level && list[list.length - 1].env !== env) closeLists(level);
            while (!list.length || list[list.length - 1].level < level) {
                const at = list.length ? list[list.length - 1].level + 1 : 0;
                list.push({ env: at === level ? env : 'itemize', level: at });
                blocks.push('  '.repeat(list.length - 1) + '\\begin{' + list[list.length - 1].env + '}');
            }
            blocks.push('  '.repeat(list.length) + '\\item ' + tex);
            continue;
        }
        closeLists(0);
        if (!tex.trim()) { endQuote(); continue; }
        if (style === 'quote') { if (!quote) { blocks.push('\\begin{quote}'); quote = true; } blocks.push(tex); continue; }
        endQuote();
        if (style === 'code') { blocks.push('\\begin{verbatim}\n' + Array.from(it.getElementsByTagNameNS(NS.w, 't')).map(t => t.textContent).join('') + '\n\\end{verbatim}'); continue; }
        blocks.push(tex);
    }
    if (pendingCaption) blocks.push('\\begin{figure}\n\\caption{' + pendingCaption.text + '}\n\\end{figure}');
    closeLists(0); endQuote();
    // a list's items and a quote's lines together; blocks apart
    let out = '';
    for (let k = 0; k < blocks.length; k++) {
        const b = blocks[k], prev = blocks[k - 1];
        const tight = prev !== undefined && (/^\s*\\(item|begin\{(itemize|enumerate)\}|end\{(itemize|enumerate)\})/.test(b) || /^\s*\\begin\{(itemize|enumerate)\}/.test(prev) && /^\s*\\item/.test(b));
        out += (k === 0 ? '' : tight ? '\n' : '\n\n') + b;
    }
    return { body: out + '\n', authors, id: info.id, author: authorOf(parts, P) };
}

const api = { write, read, exportInfo, ommlOf, texOfOmml, sigOfTree, sigOfXml, ommlXml, initials };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
root.DNDocx = api;
})(typeof window !== 'undefined' ? window : globalThis);
