/* Docnimble's LaTeX <-> page converter.
 *
 * parse(tex) splits a .tex file into the preamble, the blocks of its body (paragraphs, headings, lists, maths,
 * environments) and what follows \end{document}, keeping each block's source and where it sits in the file.
 * render(doc, root) draws the blocks as an editable page. serialize(root) turns the page back into the file:
 * a block whose page form is as it was drawn gives back its source byte for byte, so only the paragraphs edited on
 * the page are rewritten, and the LaTeX around them stays exactly as written.
 *
 * Runs in the app's page (WebKit) and under Node for the tests (with jsdom for the page half).
 */
(function (root) {
'use strict';

// --- what the parser knows -------------------------------------------------------------------------------------

const SECTIONS = { part: 1, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6,
    frametitle: 3, framesubtitle: 4 };
// headings that take no number
const UNNUMBERED = new Set(['frametitle', 'framesubtitle']);
const HEADING_TAG = { 1: 'H1', 2: 'H2', 3: 'H3', 4: 'H4', 5: 'H5', 6: 'H6' };
const TAG_COMMAND = { H1: 'section', H2: 'section', H3: 'subsection', H4: 'subsubsection', H5: 'paragraph', H6: 'subparagraph' };
const LIST_ENVS = { itemize: 'UL', enumerate: 'OL', description: 'UL' };
const MATH_ENVS = new Set(['equation', 'equation*', 'align', 'align*', 'gather', 'gather*', 'multline', 'multline*',
    'displaymath', 'eqnarray', 'eqnarray*', 'flalign', 'flalign*', 'alignat', 'alignat*', 'math', 'split']);
const CONTAINER_ENVS = { quote: 'quote', quotation: 'quote', abstract: 'abstract', center: 'center',
    flushleft: 'left', flushright: 'right', frame: 'frame', proof: 'proof', frontmatter: 'frontmatter', keyword: 'keyword',
    keywords: 'keyword', IEEEkeywords: 'keyword' };
// theorem-like environments a document uses without declaring them (amsthm's \newtheorem declares the rest)
const THEOREMS = { theorem: 'Theorem', lemma: 'Lemma', proposition: 'Proposition', corollary: 'Corollary',
    definition: 'Definition', remark: 'Remark', example: 'Example', conjecture: 'Conjecture', claim: 'Claim',
    exercise: 'Exercise', problem: 'Problem', fact: 'Fact', observation: 'Observation', note: 'Note',
    assumption: 'Assumption', hypothesis: 'Hypothesis' };
// the changes package's tracked edits and comments
const CHANGES = { added: 'added', deleted: 'deleted', highlight: 'highlight' };
// commands that bring in another file
const INCLUDES = new Set(['input', 'include', 'subfile']);
const FLOAT_ENVS = new Set(['figure', 'figure*', 'table', 'table*', 'wrapfigure']);
const TABULAR_ENVS = new Set(['tabular', 'tabular*', 'tabularx', 'longtable']);
const VERBATIM_ENVS = new Set(['verbatim', 'verbatim*', 'lstlisting', 'minted', 'Verbatim', 'comment']);
// commands that stand as a block of their own at the start of a line
const BLOCK_COMMANDS = new Set(['maketitle', 'tableofcontents', 'listoffigures', 'listoftables', 'newpage', 'clearpage',
    'cleardoublepage', 'pagebreak', 'bibliography', 'bibliographystyle', 'printbibliography', 'input', 'include',
    'appendix', 'vspace', 'bigskip', 'medskip', 'smallskip', 'vfill', 'hrule', 'centering', 'addbibresource',
    'frontmatter', 'mainmatter', 'backmatter', 'newcommand', 'renewcommand', 'providecommand', 'setlength',
    'setcounter', 'addtocontents', 'addcontentsline', 'thispagestyle', 'pagestyle', 'onecolumn', 'twocolumn',
    'nocite', 'def', 'let', 'graphicspath', 'subfile', 'titlepage', 'definechangesauthor', 'listofchanges',
    // the front matter journal classes write in the body (revtex, acmart, elsarticle)
    'title', 'author', 'affiliation', 'address', 'email', 'journal', 'keywords', 'date', 'thanks']);

const STYLE_COMMANDS = { textbf: 'b', textit: 'i', emph: 'em', underline: 'u', sout: 's', texttt: 'code',
    textsuperscript: 'sup', textsubscript: 'sub', textsc: 'sc', textsf: 'sf', textsl: 'sl', textrm: 'rm',
    textup: 'rm', textmd: 'rm', textnormal: 'rm' };
// declarations that style the rest of their group: {\bfseries ...}
const STYLE_DECLS = { bfseries: 'b', bf: 'b', itshape: 'i', it: 'i', em: 'em', ttfamily: 'code', tt: 'code',
    scshape: 'sc', sc: 'sc', sffamily: 'sf', sf: 'sf', slshape: 'sl', sl: 'sl', rmfamily: 'rm', upshape: 'rm',
    mdseries: 'rm', normalfont: 'rm' };
const SIZES = { tiny: 1, scriptsize: 1, footnotesize: 1, small: 2, normalsize: 3, large: 4, Large: 5, LARGE: 6,
    huge: 7, Huge: 7 };
// the editor's font sizes 1-7 (<font size>) as LaTeX's
const SIZE_NAMES = { 1: 'footnotesize', 2: 'small', 4: 'large', 5: 'Large', 6: 'LARGE', 7: 'huge' };
const SIZE_CSS = { tiny: '0.5em', scriptsize: '0.7em', footnotesize: '0.8em', small: '0.9em', normalsize: '1em',
    large: '1.2em', Large: '1.44em', LARGE: '1.73em', huge: '2.07em', Huge: '2.49em' };
const SYMBOLS = { ldots: '\u2026', dots: '\u2026', textbackslash: '\\', textasciitilde: '~', textasciicircum: '^',
    S: '\u00a7', P: '\u00b6', copyright: '\u00a9', textregistered: '\u00ae', texttrademark: '\u2122',
    textendash: '\u2013', textemdash: '\u2014', textbullet: '\u2022', dag: '\u2020', ddag: '\u2021',
    pounds: '\u00a3', euro: '\u20ac', textdegree: '\u00b0', i: '\u0131', j: '\u0237', ss: '\u00df', o: '\u00f8',
    O: '\u00d8', ae: '\u00e6', AE: '\u00c6', oe: '\u0153', OE: '\u0152', aa: '\u00e5', AA: '\u00c5', l: '\u0142',
    L: '\u0141', quad: '\u2003', qquad: '\u2003\u2003', textquoteleft: '\u2018', textquoteright: '\u2019',
    textquotedblleft: '\u201c', textquotedblright: '\u201d' };
// symbols that read back as their command (the others become plain characters once their paragraph is edited)
const SYMBOL_SOURCE = { '\u2026': '\\ldots{}', '\u00a7': '\\S{}', '\u00b6': '\\P{}', '\u2003': '\\quad{}' };
const ACCENTS = { "'": '\u0301', '`': '\u0300', '^': '\u0302', '"': '\u0308', '~': '\u0303', '=': '\u0304',
    '.': '\u0307', u: '\u0306', v: '\u030c', H: '\u030b', c: '\u0327', k: '\u0328', r: '\u030a', d: '\u0323',
    b: '\u0331' };
const LOGOS = { LaTeX: 'LaTeX', TeX: 'TeX', LaTeXe: 'LaTeX2\u03b5', BibTeX: 'BibTeX' };
const REF_COMMANDS = new Set(['ref', 'eqref', 'pageref', 'autoref', 'cref', 'Cref', 'nameref']);
const CITE_COMMANDS = new Set(['cite', 'citep', 'citet', 'citealp', 'citealt', 'citeauthor', 'citeyear', 'parencite',
    'textcite', 'autocite', 'footcite', 'Cite', 'Citep', 'Citet', 'citenum']);

// --- scanning --------------------------------------------------------------------------------------------------

function isLetter(c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'); }
function isSpace(c) { return c === ' ' || c === '\t' || c === '\n' || c === '\r'; }

/** The command name after the backslash at s[i]: {name, end}. */
function commandAt(s, i) {
    let j = i + 1;
    if (j >= s.length) return { name: '', end: j };
    if (!isLetter(s[j])) return { name: s[j], end: j + 1 };
    while (j < s.length && isLetter(s[j])) j++;
    return { name: s.slice(i + 1, j), end: j };
}

/** The end of the comment starting at s[i] ('%'): the index of its newline (or the end). */
function commentEnd(s, i) {
    const n = s.indexOf('\n', i);
    return n < 0 ? s.length : n;
}

/** A balanced {...} or [...] group opening at s[i]: {inner, end} (end just past the closer). */
function readGroup(s, i) {
    const open = s[i], close = open === '{' ? '}' : ']';
    let depth = 0, brace = 0;
    for (let j = i; j < s.length; j++) {
        const c = s[j];
        if (c === '\\') { j++; continue; }
        if (c === '%') { j = commentEnd(s, j); continue; }
        if (open === '[') {
            if (c === '{') brace++;
            else if (c === '}') brace--;
            else if (brace === 0 && c === '[') depth++;
            else if (brace === 0 && c === ']') { depth--; if (depth === 0) return { inner: s.slice(i + 1, j), end: j + 1 }; }
        } else if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) return { inner: s.slice(i + 1, j), end: j + 1 }; }
    }
    return { inner: s.slice(i + 1), end: s.length };
}

/** Skip spaces and tabs (and one newline when `newline`) from i. */
function skipBlank(s, i, newline) {
    let seen = false;
    while (i < s.length) {
        if (s[i] === ' ' || s[i] === '\t') i++;
        else if (newline && s[i] === '\n' && !seen) { seen = true; i++; }
        else break;
    }
    return i;
}

/** The arguments right after a command ending at i: a star, then [..] and {..} groups: {args, opts, star, end}. */
function readArgs(s, i, max, blanks) {
    const args = [], opts = [];
    let star = false;
    if (s[i] === '*') { star = true; i++; }
    for (;;) {
        if (max !== undefined && args.length >= max) break;
        const j = blanks ? skipBlank(s, i, false) : i;
        if (s[j] === '{') { const g = readGroup(s, j); args.push(g.inner); i = g.end; }
        else if (s[j] === '[') { const g = readGroup(s, j); opts.push(g.inner); i = g.end; }
        else break;
    }
    return { args, opts, star, end: i };
}

/** The end of an environment whose \begin{name} ends at i: just past the matching \end{name}. */
function envEnd(s, i, name) {
    const begin = '\\begin{' + name + '}', end = '\\end{' + name + '}';
    if (VERBATIM_ENVS.has(name)) {
        const k = s.indexOf(end, i);
        return k < 0 ? s.length : k + end.length;
    }
    let depth = 1;
    for (let j = i; j < s.length; j++) {
        const c = s[j];
        if (c === '%') { j = commentEnd(s, j); continue; }
        if (c !== '\\') continue;
        if (s.startsWith(begin, j)) { depth++; j += begin.length - 1; continue; }
        if (s.startsWith(end, j)) { depth--; if (depth === 0) return j + end.length; j += end.length - 1; continue; }
        j++;
    }
    return s.length;
}

function envNameAt(s, i) {
    if (!s.startsWith('\\begin{', i)) return null;
    const k = s.indexOf('}', i + 7);
    return k < 0 ? null : s.slice(i + 7, k);
}

// --- the file and its blocks ------------------------------------------------------------------------------------

// the file being parsed, and the project's others (for \input), while parse runs
let ctx = { file: 'main.tex', files: {}, seen: new Set(), theorems: {} };

/** A .tex file split up: {pre, blocks, trailing, post, bodyStart, macros, title, ...}. `opts.path`: its path in the
 *  project (relative to the main file's folder); `opts.files`: the project's other files by path, so that \input
 *  and \include draw them on the page; `opts.bibs`: its .bib files' text by path. */
function parse(tex, opts) {
    opts = opts || {};
    const path = opts.path || 'main.tex';
    const pre0 = tex.slice(0, Math.max(0, findOutside(tex, '\\begin{document}', 0)));
    ctx = { file: path, files: opts.files || {}, seen: new Set([path]), theorems: theoremsOf(pre0) };
    const doc = parseFile(tex, path);
    doc.macros = macrosOf(doc.pre);
    doc.title = titleOf(doc.pre);
    doc.authors = authorsOf(doc.pre);
    doc.theorems = ctx.theorems;
    doc.cites = citeStyleOf(doc.pre);
    doc.bib = {};
    for (const [p, text] of Object.entries(opts.bibs || {})) Object.assign(doc.bib, parseBib(text, p));
    return doc;
}

/** One file of the project: {path, tex, pre, blocks, trailing, post, bodyStart, hasDocument}. */
function parseFile(tex, path) {
    const saved = ctx.file;
    ctx.file = path;
    const b = findOutside(tex, '\\begin{document}', 0);
    let pre = '', post = '', body = tex, bodyStart = 0;
    if (b >= 0) {
        bodyStart = b + '\\begin{document}'.length;
        const e = findOutside(tex, '\\end{document}', bodyStart);
        const end = e < 0 ? tex.length : e;
        pre = tex.slice(0, bodyStart);
        body = tex.slice(bodyStart, end);
        post = tex.slice(end);
    }
    const { blocks, trailing } = parseBlocks(body, bodyStart);
    ctx.file = saved;
    return { path, tex, pre, blocks, trailing, post, bodyStart, hasDocument: b >= 0 };
}

/** The project path an \input{name} refers to, when the project has that file. */
function includedPath(name) {
    const clean = name.trim().replace(/^\.\//, '');
    for (const p of [clean, clean + '.tex']) {
        const n = normalize(p);
        if (Object.prototype.hasOwnProperty.call(ctx.files, n)) return n;
    }
    return null;
}

function normalize(p) {
    const out = [];
    for (const part of p.split('/')) {
        if (part === '' || part === '.') continue;
        if (part === '..') out.pop(); else out.push(part);
    }
    return out.join('/');
}

/** The first `needle` in s from i that is not in a comment. */
function findOutside(s, needle, i) {
    for (let j = i; j < s.length; j++) {
        if (s[j] === '\\' && s.startsWith(needle, j)) return j;
        if (s[j] === '\\') { j++; continue; }
        if (s[j] === '%') j = commentEnd(s, j);
    }
    return -1;
}

/** The blocks of a stretch of body text, at file offset `base`: {blocks, trailing}. Each block has the
 *  whitespace before it (`sep`), its source and its offsets in the file. */
function parseBlocks(s, base) {
    const blocks = [];
    let i = 0;
    for (;;) {
        let j = i;
        while (j < s.length && isSpace(s[j])) j++;
        if (j >= s.length) return { blocks, trailing: s.slice(i) };
        const b = readBlock(s, j);
        b.sep = s.slice(i, j);
        b.src = s.slice(j, b.end);
        b.from = base + j; b.to = base + b.end;
        b.file = ctx.file;
        refine(b, s, base);
        blocks.push(b);
        i = b.end;
    }
}

/** Whether a block starts at s[i] (a line start): a heading, an environment, display maths, a block command. */
function startsBlock(s, i) {
    if (s.startsWith('\\[', i) || s.startsWith('$$', i) || s.startsWith('\\begin{', i)) return true;
    if (s[i] !== '\\') return false;
    const { name } = commandAt(s, i);
    return name in SECTIONS || BLOCK_COMMANDS.has(name) || name === 'item';
}

function readBlock(s, j) {
    if (s[j] === '%') {                              // comment lines
        let e = commentEnd(s, j);
        for (;;) {
            const k = skipBlank(s, e + 1, false);
            if (e < s.length && s[k] === '%' && s[e] === '\n') e = commentEnd(s, k); else break;
        }
        return { kind: 'comment', end: e };
    }
    const env = envNameAt(s, j);
    if (env !== null) {
        const open = j + 7 + env.length + 1;
        return { kind: 'env', env, open, end: envEnd(s, open, env) };
    }
    if (s.startsWith('\\[', j)) {
        const k = s.indexOf('\\]', j + 2);
        return { kind: 'math', display: '\\[', end: k < 0 ? s.length : k + 2 };
    }
    if (s.startsWith('$$', j)) {
        const k = s.indexOf('$$', j + 2);
        return { kind: 'math', display: '$$', end: k < 0 ? s.length : k + 2 };
    }
    if (s[j] === '\\') {
        const { name, end } = commandAt(s, j);
        if (name in SECTIONS) {
            const a = readArgs(s, end, 1, true);
            let e = a.end;
            // a \label on the same line or the next belongs to the heading
            const k = skipBlank(s, e, true);
            if (s.startsWith('\\label{', k)) e = readGroup(s, k + 6).end;
            return { kind: 'heading', command: name, star: a.star, opt: a.opts[0], title: a.args[0] || '',
                level: SECTIONS[name], titleEnd: a.end, end: e };
        }
        if (BLOCK_COMMANDS.has(name)) {
            const a = readArgs(s, end, undefined, true);
            let e = a.end;
            if (name === 'def' || name === 'let') e = commentEnd(s, j);
            if (INCLUDES.has(name) && a.args.length) {
                const path = includedPath(a.args[0]);
                if (path && !ctx.seen.has(path)) {
                    ctx.seen.add(path);
                    const doc = parseFile(ctx.files[path], path);
                    ctx.seen.delete(path);
                    return { kind: 'include', command: name, path, doc, end: e };
                }
            }
            return { kind: name === 'maketitle' ? 'maketitle' : 'command', command: name, end: e };
        }
    }
    // a paragraph: lines up to a blank line or a line that starts a block
    let k = j;
    for (;;) {
        const nl = s.indexOf('\n', k);
        if (nl < 0) { k = s.length; break; }
        let next = nl + 1;
        const t = skipBlank(s, next, false);
        if (t >= s.length || s[t] === '\n' || s[t] === '\r' || startsBlock(s, t)) { k = nl; break; }
        // an environment or group still open carries on across the line
        k = next;
    }
    let e = k;
    while (e > j && isSpace(s[e - 1])) e--;
    // a paragraph ending in a comment keeps it whole
    return { kind: 'paragraph', end: e };
}

/** Fill in what a block holds: list items, a container's blocks, a float's caption. */
function refine(b, s, base) {
    if (b.kind !== 'env') return;
    const env = b.env;
    const innerStart = b.open, closer = '\\end{' + env + '}';
    const innerEnd = s.startsWith(closer, b.end - closer.length) ? b.end - closer.length : b.end;
    const thm = ctx.theorems[env] || (THEOREMS[env.replace('*', '')] && { title: THEOREMS[env.replace('*', '')], counter: env.replace('*', ''), numbered: !env.endsWith('*') });
    if (env in LIST_ENVS) {
        b.kind = 'list'; b.tag = LIST_ENVS[env];
        // the options after \begin{enumerate}[...] stay with the opening
        let i = innerStart;
        const k = skipBlank(s, i, false);
        if (s[k] === '[') i = readGroup(s, k).end;
        b.openSrc = s.slice(b.end - b.src.length, i);
        b.items = parseItems(s.slice(i, innerEnd), base + i);
    } else if (MATH_ENVS.has(env)) {
        b.kind = 'math'; b.display = 'env';
    } else if (env in CONTAINER_ENVS || thm) {
        b.kind = 'container'; b.role = thm && env !== 'proof' ? 'theorem' : CONTAINER_ENVS[env];
        if (thm && env !== 'proof') b.thm = thm;
        let i = innerStart;
        let k = skipBlank(s, i, false);
        if (s[k] === '[') { const g = readGroup(s, k); b.note = g.inner; i = g.end; }
        // a frame's options and title: \begin{frame}[fragile]{Title}{Subtitle}
        if (env === 'frame') {
            for (;;) {
                k = skipBlank(s, i, false);
                if (s[k] === '{' || s[k] === '<' || s[k] === '[') {
                    if (s[k] === '<') { const e = s.indexOf('>', k); i = e < 0 ? k + 1 : e + 1; continue; }
                    const g = readGroup(s, k);
                    if (s[k] === '{' && b.frameTitle === undefined) b.frameTitle = g.inner;
                    i = g.end;
                } else break;
            }
        }
        b.openSrc = s.slice(b.from - base, i);
        b.closeSrc = s.slice(innerEnd, b.end);
        b.inner = parseBlocks(s.slice(i, innerEnd), base + i);
    } else if (FLOAT_ENVS.has(env)) {
        b.kind = 'float';
    } else if (TABULAR_ENVS.has(env)) {
        b.kind = 'tabular';
    } else if (env === 'thebibliography') {
        b.kind = 'thebibliography';
        b.items = bibItems(s.slice(innerStart, innerEnd));
    } else if (VERBATIM_ENVS.has(env)) {
        b.kind = 'verbatim'; b.code = s.slice(innerStart, innerEnd).replace(/^\n/, '');
    } else {
        b.kind = 'raw';
    }
}

/** The \items of a list's inside: [{label, blocks}]. */
function parseItems(s, base) {
    const items = [];
    let depth = 0, brace = 0;
    const starts = [];
    for (let j = 0; j < s.length; j++) {
        const c = s[j];
        if (c === '%') { j = commentEnd(s, j); continue; }
        if (c === '{') { brace++; continue; }
        if (c === '}') { brace--; continue; }
        if (c !== '\\') continue;
        if (s.startsWith('\\begin{', j)) { depth++; j += 6; continue; }
        if (s.startsWith('\\end{', j)) { depth--; j += 4; continue; }
        const { name, end } = commandAt(s, j);
        if (name === 'item' && depth === 0 && brace === 0) starts.push([j, end]);
        j = end - 1;
    }
    for (let n = 0; n < starts.length; n++) {
        const [at, end] = starts[n];
        const stop = n + 1 < starts.length ? starts[n + 1][0] : s.length;
        let i = end, label = null;
        const k = skipBlank(s, i, false);
        if (s[k] === '[') { const g = readGroup(s, k); label = g.inner; i = g.end; }
        items.push({ label, blocks: parseBlocks(s.slice(i, stop), base + i).blocks });
    }
    return items;
}

/** \newcommand, \renewcommand, \def and \DeclareMathOperator of the preamble, as KaTeX macros. */
function macrosOf(pre) {
    const out = {};
    const re = /\\(newcommand|renewcommand|providecommand|DeclareMathOperator)\*?\s*\{?\\([A-Za-z]+)\}?/g;
    let m;
    while ((m = re.exec(pre))) {
        let i = re.lastIndex;
        const a = readArgs(pre, i);
        const body = a.args[a.args.length - 1];
        if (body === undefined) continue;
        out['\\' + m[2]] = m[1] === 'DeclareMathOperator' ? '\\operatorname{' + body + '}' : body;
    }
    const def = /\\def\\([A-Za-z]+)\s*\{/g;
    while ((m = def.exec(pre))) out['\\' + m[1]] = readGroup(pre, def.lastIndex - 1).inner;
    return out;
}

/** \title, \author and \date in the preamble: {field: {text, from, to}} (offsets of the text inside the braces). */
function titleOf(pre) {
    const out = {};
    for (const field of ['title', 'author', 'date']) {
        const re = new RegExp('\\\\' + field + '\\s*\\{', 'g');
        let m, found = null;
        while ((m = re.exec(pre))) {
            const lineStart = pre.lastIndexOf('\n', m.index) + 1;
            if (pre.slice(lineStart, m.index).includes('%')) continue;
            found = m;
        }
        if (!found) continue;
        const open = found.index + found[0].length - 1, g = readGroup(pre, open);
        out[field] = { text: g.inner, from: open + 1, to: g.end - 1 };
    }
    return out;
}

/** \newtheorem declarations: {env: {title, counter, numbered}}. A theorem with [shared] counts with that one. */
function theoremsOf(pre) {
    const out = {};
    const re = /\\newtheorem(\*?)\s*\{([^}]*)\}/g;
    let m;
    while ((m = re.exec(pre))) {
        let i = re.lastIndex, counter = m[2];
        const a = readArgs(pre, i, 1, true);
        if (a.opts.length && a.args.length) counter = a.opts[0];          // \newtheorem{lemma}[theorem]{Lemma}
        if (!a.args.length) continue;
        out[m[2]] = { title: a.args[0], counter, numbered: m[1] !== '*' };
    }
    return out;
}

/** The changes package's authors: {id: {name, color}}. */
function authorsOf(pre) {
    const out = {};
    const re = /\\definechangesauthor\s*(\[[^\]]*\])?\s*\{([^}]*)\}/g;
    let m;
    while ((m = re.exec(pre))) {
        const o = parseOpts(m[1] ? m[1].slice(1, -1) : '');
        out[m[2]] = { name: o.name || m[2], color: o.color || '' };
    }
    return out;
}

/** key=value options, values in braces kept whole: {key: value}. */
function parseOpts(s) {
    const out = {};
    for (const part of splitTop(s || '', ',')) {
        const k = part.indexOf('=');
        if (k < 0) { if (part.trim()) out[part.trim()] = true; continue; }
        let v = part.slice(k + 1).trim();
        if (v.startsWith('{') && v.endsWith('}')) v = v.slice(1, -1);
        out[part.slice(0, k).trim()] = v;
    }
    return out;
}

/** How citations look: 'authoryear' (natbib without numbers, biblatex authoryear) or 'numeric'; and the order of
 *  the references ('alpha' sorts them by author, 'cited' keeps the order they are first cited in). */
function citeStyleOf(pre) {
    const nat = /\\usepackage\s*(\[([^\]]*)\])?\s*\{natbib\}/.exec(pre);
    const bl = /\\usepackage\s*(\[([^\]]*)\])?\s*\{biblatex\}/.exec(pre);
    const bst = /\\bibliographystyle\s*\{([^}]*)\}/.exec(pre);
    let style = 'numeric';
    if (nat && !/numbers/.test(nat[2] || '')) style = 'authoryear';
    if (bl && /style\s*=\s*(authoryear|apa|chicago)/.test(bl[2] || '')) style = 'authoryear';
    const out = { style, sorted: !!(bst && /^(plain|abbrv|alpha|plainnat|abbrvnat|apalike|siam|ieeetr_sorted)/.test(bst[1])) };
    // natbib's brackets: round unless [square]; sort&compress
    if (nat) Object.assign(out, { natbib: true, open: /square/.test(nat[2] || '') ? '[' : '(', close: /square/.test(nat[2] || '') ? ']' : ')',
        sort: /sort/.test(nat[2] || ''), compress: /compress/.test(nat[2] || '') });
    return out;
}

/** A .bib file's entries: {key: {type, fields, file}}. */
function parseBib(text, file) {
    const out = {};
    const re = /@([A-Za-z]+)\s*[{(]/g;
    let m;
    while ((m = re.exec(text))) {
        const type = m[1].toLowerCase();
        if (type === 'comment' || type === 'preamble' || type === 'string') continue;
        const open = re.lastIndex - 1;
        const close = text.indexOf(')', open);
        const g = text[open] === '{' ? readGroup(text, open) : { inner: text.slice(open + 1, close < 0 ? text.length : close), end: close < 0 ? text.length : close + 1 };
        const body = g.inner;
        const comma = body.indexOf(',');
        if (comma < 0) continue;
        const key = body.slice(0, comma).trim();
        const fields = {};
        for (const part of bibFields(body.slice(comma + 1))) {
            const k = part.indexOf('=');
            if (k < 0) continue;
            let v = part.slice(k + 1).trim();
            if ((v.startsWith('{') && v.endsWith('}')) || (v.startsWith('"') && v.endsWith('"'))) v = v.slice(1, -1);
            fields[part.slice(0, k).trim().toLowerCase()] = v.replace(/\s+/g, ' ');
        }
        out[key] = { type, fields, file };
        re.lastIndex = g.end;
    }
    return out;
}

/** A .bib entry's fields split at their commas (not those in braces or quotes). */
function bibFields(s) {
    const out = [];
    let depth = 0, quoted = false, from = 0;
    for (let j = 0; j < s.length; j++) {
        const c = s[j];
        if (c === '\\') { j++; continue; }
        if (c === '{') depth++;
        else if (c === '}') depth--;
        else if (c === '"' && depth === 0) quoted = !quoted;
        else if (c === ',' && depth === 0 && !quoted) { out.push(s.slice(from, j)); from = j + 1; }
    }
    out.push(s.slice(from));
    return out;
}

/** thebibliography's \bibitem[label]{key} text: [{key, label, text}]. */
function bibItems(s) {
    const out = [];
    const re = /\\bibitem\s*(\[[^\]]*\])?\s*\{([^}]*)\}/g;
    const found = [];
    let m;
    while ((m = re.exec(s))) found.push({ at: m.index, end: re.lastIndex, label: m[1] ? m[1].slice(1, -1) : null, key: m[2] });
    found.forEach((f, n) => out.push({ key: f.key, label: f.label, text: s.slice(f.end, n + 1 < found.length ? found[n + 1].at : s.length).trim() }));
    return out;
}

/** Plain text of a bit of LaTeX (a .bib field): accents and dashes made characters, braces and commands dropped. */
function plain(s) {
    const walk = ns => ns.map(n => n.t === 'text' ? n.v : n.t === 'tie' ? ' ' : n.t === 'math' ? n.tex :
        n.c ? walk(n.c) : n.text || '').join('');
    return walk(parseInline(s || '')).replace(/\s+/g, ' ').trim();
}

/** A .bib entry's authors' last names. */
function lastNames(f) {
    const who = f.author || f.editor || '';
    return splitTop(who.replace(/\s+and\s+/g, '\u0001'), '\u0001').map(a => {
        a = a.trim();
        if (a.includes(',')) return plain(a.split(',')[0]);
        const parts = plain(a).split(' ');
        return parts[parts.length - 1];
    }).filter(Boolean);
}

/** "Knuth", "Knuth and Levy", "Knuth et al." */
function authorShort(f) {
    const n = lastNames(f);
    if (!n.length) return plain(f.title || '?').split(' ').slice(0, 3).join(' ');
    return n.length === 1 ? n[0] : n.length === 2 ? n[0] + ' and ' + n[1] : n[0] + ' et al.';
}

/** A reference as the list shows it: authors, title, where, year. */
function referenceText(e) {
    const f = e.fields;
    const authors = splitTop((f.author || f.editor || '').replace(/\s+and\s+/g, '\u0001'), '\u0001').map(a => {
        a = plain(a.trim());
        if (a.includes(',')) { const [last, first] = a.split(',').map(x => x.trim()); return (first ? first + ' ' : '') + last; }
        return a;
    }).filter(Boolean);
    const who = authors.length > 2 ? authors.slice(0, -1).join(', ') + ', and ' + authors[authors.length - 1] : authors.join(' and ');
    const where = plain(f.journal || f.booktitle || f.publisher || f.school || f.institution || f.howpublished || '');
    const bits = [who, plain(f.title || ''), [where, f.volume && plain(f.volume) + (f.number ? '(' + plain(f.number) + ')' : ''),
        f.pages && plain(f.pages)].filter(Boolean).join(', '), plain(f.year || '')].filter(Boolean);
    return bits.join('. ') + '.';
}

// --- inline text -----------------------------------------------------------------------------------------------

/** Inline LaTeX as nodes: text, br, style, color, size, link, math, atom (kept as written), tie, comment. */
function parseInline(s) {
    const out = [];
    let text = '';
    const flush = () => { if (text) { out.push({ t: 'text', v: text }); text = ''; } };
    const push = n => { flush(); out.push(n); };
    let i = 0;
    while (i < s.length) {
        const c = s[i];
        if (c === '%') {
            const e = commentEnd(s, i);
            push({ t: 'atom', kind: 'comment', src: s.slice(i, Math.min(e + 1, s.length)) });
            i = e + 1;
            // the line break after a comment is not a space
            while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
            continue;
        }
        if (c === '$') {
            const display = s[i + 1] === '$';
            const open = display ? 2 : 1;
            let k = i + open;
            for (; k < s.length; k++) {
                if (s[k] === '\\') { k++; continue; }
                if (s[k] === '$') break;
            }
            const close = display ? s.indexOf('$$', k) : k;
            const end = close < 0 ? s.length : close + open;
            push({ t: 'math', display, tex: s.slice(i + open, close < 0 ? s.length : close), src: s.slice(i, end) });
            i = end;
            continue;
        }
        if (c === '{') {
            const g = readGroup(s, i);
            push({ t: 'group', c: parseInline(g.inner), src: s.slice(i, g.end) });
            i = g.end;
            continue;
        }
        if (c === '}') { i++; continue; }
        if (c === '~') { push({ t: 'tie' }); i++; continue; }
        if (c === '\\') {
            const n = inlineCommand(s, i);
            if (n.text !== undefined) { text += n.text; i = n.end; continue; }
            if (n.decl) {
                // a declaration styles what follows to the end of its group
                flush();
                const rest = parseInline(s.slice(n.end));
                out.push(Object.assign(n.node, { c: rest, decl: s.slice(i, n.end) }));
                return out;
            }
            push(n.node);
            i = n.end;
            continue;
        }
        if (isSpace(c)) {
            let k = i;
            while (k < s.length && isSpace(s[k])) k++;
            text += ' ';
            i = k;
            continue;
        }
        if (c === '`' || c === "'" || c === '-') {
            if (s.startsWith('``', i)) { text += '\u201c'; i += 2; continue; }
            if (s.startsWith("''", i)) { text += '\u201d'; i += 2; continue; }
            if (s.startsWith('---', i)) { text += '\u2014'; i += 3; continue; }
            if (s.startsWith('--', i)) { text += '\u2013'; i += 2; continue; }
            if (c === '`') { text += '\u2018'; i++; continue; }
            if (c === "'") { text += '\u2019'; i++; continue; }
        }
        text += c;
        i++;
    }
    flush();
    return out;
}

/** The inline command at s[i]: {text} for a character, {node}, or {decl, node} for a declaration; and its end. */
function inlineCommand(s, i) {
    const { name, end } = commandAt(s, i);
    const atomOf = (e, kind, extra) => ({ node: Object.assign({ t: 'atom', kind, src: s.slice(i, e) }, extra || {}), end: e });
    if (name.length === 1 && !isLetter(name)) {
        if ('&%$#_{}'.includes(name)) return { text: name, end };
        if (name === '\\') {                         // a line break, with its options
            let e = end;
            if (s[e] === '*') e++;
            const k = skipBlank(s, e, false);
            if (s[k] === '[') e = readGroup(s, k).end;
            return { node: { t: 'br', src: s.slice(i, e) }, end: e };
        }
        if (name === ' ') return { text: ' ', end };
        if (name === ',') return { text: '\u2009', end };
        if (name === '(' ) {
            const k = s.indexOf('\\)', end);
            const e = k < 0 ? s.length : k + 2;
            return { node: { t: 'math', display: false, tex: s.slice(end, k < 0 ? s.length : k), src: s.slice(i, e) }, end: e };
        }
        if (name === '[') {
            const k = s.indexOf('\\]', end);
            const e = k < 0 ? s.length : k + 2;
            return { node: { t: 'math', display: true, tex: s.slice(end, k < 0 ? s.length : k), src: s.slice(i, e) }, end: e };
        }
        if (name in ACCENTS) {
            let e = end, base = '';
            if (s[e] === '{') { const g = readGroup(s, e); base = g.inner; e = g.end; }
            else if (s[e] === '\\') { const c = commandAt(s, e); base = SYMBOLS[c.name] || c.name; e = c.end; }
            else { base = s[e] || ''; e++; }
            return { text: (base + ACCENTS[name]).normalize('NFC'), end: e };
        }
        if (name === '@' || name === '/' || name === '-') return { text: '', end };
        return atomOf(end, 'raw');
    }
    if (name in ACCENTS && name.length === 1) {      // \c{c}, \v{s}, \H{o}, ...
        let e = end, base = '';
        const k = skipBlank(s, e, false);
        if (s[k] === '{') { const g = readGroup(s, k); base = g.inner; e = g.end; }
        else if (s[k] && isLetter(s[k])) { base = s[k]; e = k + 1; }
        if (base) return { text: (base + ACCENTS[name]).normalize('NFC'), end: e };
    }
    if (name in SYMBOLS && !(name in ACCENTS)) {
        let e = end;
        if (s.startsWith('{}', e)) e += 2;
        else if (isLetter(name[0])) e = skipBlank(s, e, false);
        const ch = SYMBOLS[name];
        if (SYMBOL_SOURCE[ch] !== undefined && SYMBOL_SOURCE[ch] !== '\\' + name + '{}') return atomOf(e, 'symbol', { text: ch });
        return { text: ch, end: e };
    }
    if (name in LOGOS) {
        let e = end;
        if (s.startsWith('{}', e)) e += 2;
        return atomOf(e, 'logo', { text: LOGOS[name] });
    }
    if (name === 'today') {
        let e = end;
        if (s.startsWith('{}', e)) e += 2;
        return atomOf(e, 'today');
    }
    if (name in STYLE_COMMANDS) {
        const k = skipBlank(s, end, false);
        if (s[k] === '{') {
            const g = readGroup(s, k);
            return { node: { t: 'style', s: STYLE_COMMANDS[name], cmd: name, c: parseInline(g.inner) }, end: g.end };
        }
    }
    if (name in STYLE_DECLS) return { decl: true, node: { t: 'style', s: STYLE_DECLS[name], cmd: name }, end: skipBlank(s, end, false) };
    if (name in SIZES) return { decl: true, node: { t: 'size', size: name }, end: skipBlank(s, end, false) };
    if (name === 'textcolor' || name === 'color') {
        const a = readArgs(s, end, name === 'color' ? 1 : 2, true);
        if (name === 'textcolor' && a.args.length === 2) {
            return { node: { t: 'color', color: a.args[0], model: a.opts[0] || null, c: parseInline(a.args[1]) }, end: a.end };
        }
        if (name === 'color' && a.args.length === 1) {
            return { decl: true, node: { t: 'color', color: a.args[0], model: a.opts[0] || null }, end: skipBlank(s, a.end, false) };
        }
    }
    if (name === 'href') {
        const a = readArgs(s, end, 2, true);
        if (a.args.length === 2) return { node: { t: 'link', href: a.args[0], c: parseInline(a.args[1]) }, end: a.end };
    }
    // \hyperref[label]{text}: the text, a link to the label
    if (name === 'hyperref' && s[end] === '[') {
        const a = readArgs(s, end, 1, true);
        if (a.args.length === 1) return atomOf(a.end, 'hyperref', { key: a.opts[0] || '', c: parseInline(a.args[0]) });
    }
    if (name === 'url') {
        const a = readArgs(s, end, 1, true);
        if (a.args.length === 1) return { node: { t: 'link', href: a.args[0], url: true, c: [{ t: 'text', v: a.args[0] }] }, end: a.end };
    }
    if (name in CHANGES || name === 'replaced') {
        const a = readArgs(s, end, name === 'replaced' ? 2 : 1, true);
        const opts = a.opts.length ? a.opts[0] : null;
        if (name === 'replaced' && a.args.length === 2) {
            return { node: { t: 'replaced', opts, c: parseInline(a.args[0]), old: parseInline(a.args[1]) }, end: a.end };
        }
        if (a.args.length === 1) return { node: { t: 'change', kind: name, opts, c: parseInline(a.args[0]) }, end: a.end };
    }
    if (name === 'comment' && s[end] === '[' || name === 'comment' && s[end] === '{') {
        const a = readArgs(s, end, 1, true);
        return { node: { t: 'atom', kind: 'cmt', src: s.slice(i, a.end), opts: a.opts[0] || '', text: a.args[0] || '' }, end: a.end };
    }
    if (name === 'newline') return { node: { t: 'br', src: s.slice(i, end) }, end: skipBlank(s, end, false) };
    if (name === 'verb' || name === 'lstinline') {
        let k = end;
        if (s[k] === '*') k++;
        if (name === 'lstinline' && s[k] === '[') k = readGroup(s, k).end;
        const delim = s[k] === '{' ? '}' : s[k];
        const close = delim ? s.indexOf(delim, k + 1) : -1;
        const e = close < 0 ? s.length : close + 1;
        return { node: { t: 'atom', kind: 'verb', src: s.slice(i, e), text: s.slice(k + 1, close < 0 ? s.length : close) }, end: e };
    }
    if (name === 'begin' && envNameAt(s, i) !== null) {
        const env = envNameAt(s, i);
        const e = envEnd(s, i + 7 + env.length + 1, env);
        if (MATH_ENVS.has(env)) return { node: { t: 'math', display: true, env, tex: s.slice(i, e), src: s.slice(i, e) }, end: e };
        return atomOf(e, TABULAR_ENVS.has(env) ? 'tabular' : 'raw');
    }
    const a = readArgs(s, end);
    if (REF_COMMANDS.has(name)) return atomOf(a.end, 'ref', { key: a.args[0] || '', cmd: name });
    if (CITE_COMMANDS.has(name)) return atomOf(a.end, 'cite', { key: a.args[0] || '' });
    if (name === 'label') return atomOf(a.end, 'label', { key: a.args[0] || '' });
    if (name === 'footnote') return atomOf(a.end, 'footnote', { c: parseInline(a.args[0] || '') });
    if (name === 'includegraphics') return atomOf(a.end, 'graphics', { path: a.args[0] || '', opt: a.opts[0] || '' });
    // a command the page doesn't know: kept as written
    let e = a.end;
    if (a.args.length === 0 && a.opts.length === 0 && !a.star && isLetter(name[0])) {
        // a control word eats the space after it
        if (s.startsWith('{}', e)) e += 2;
    }
    return atomOf(e, 'raw');
}

// --- the page ---------------------------------------------------------------------------------------------------

/** Draw `doc` (from parse) into `root`. Returns the page state serialize() needs. */
function render(doc, rootEl, opts) {
    opts = opts || {};
    const d = rootEl.ownerDocument;
    const state = { doc, entries: [], katex: opts.katex || root.katex, base: opts.base || '', d, me: opts.me || null };
    rootEl.innerHTML = '';
    rootEl._dnState = state;
    for (const b of doc.blocks) rootEl.appendChild(renderBlock(b, state));
    canonize(rootEl, state);
    // each block's page form as drawn: a block that still serializes to it is unchanged
    for (const e of state.entries) e.canon = serializeBlock(e.el, state, null);
    state.titleCanon = {};
    for (const el of rootEl.querySelectorAll('[data-field]')) state.titleCanon[el.dataset.field] = inlineOf(el, state, null);
    number(rootEl);
    return state;
}

/** The page form, as drawn, of the parts of a figure or table edited on their own (a caption, a picture's size,
 *  a table's cells): they go back into the figure's source only when they change. */
function canonize(rootEl, state) {
    for (const el of rootEl.querySelectorAll('[data-seg-from]')) el.dataset.canon = serializeSeg(el, state, null);
}

/** LaTeX blocks drawn for the page as new ones (a table or figure inserted from the toolbar): no source of their own. */
function renderFragment(tex, rootEl) {
    const state = rootEl._dnState;
    const saved = ctx;
    ctx = Object.assign({}, ctx, { file: '', seen: new Set() });
    const { blocks } = parseBlocks(tex, 0);
    ctx = saved;
    const holder = state.d.createElement('div');
    for (const b of blocks) holder.appendChild(renderBlock(b, Object.assign({}, state, { entries: [] })));
    canonize(holder, state);
    for (const el of holder.querySelectorAll('[data-b]')) { delete el.dataset.b; delete el.dataset.from; delete el.dataset.to; delete el.dataset.file; }
    return Array.from(holder.childNodes);
}

/** Inline LaTeX drawn for the page (a citation or footnote inserted from the toolbar): its nodes. */
function inlineFragment(tex, rootEl) {
    const state = rootEl._dnState;
    const holder = state.d.createElement('span');
    appendInline(holder, parseInline(tex), state);
    return Array.from(holder.childNodes);
}

function register(b, el, state) {
    el.dataset.b = String(state.entries.length);
    el.dataset.from = String(b.from); el.dataset.to = String(b.to);
    el.dataset.file = b.file || '';
    state.entries.push({ b, el });
    return el;
}

function renderBlock(b, state) {
    const d = state.d;
    let el;
    switch (b.kind) {
    case 'paragraph':
        el = d.createElement('p');
        appendInline(el, parseInline(b.src), state);
        break;
    case 'heading': {
        el = d.createElement(HEADING_TAG[b.level]);
        el.dataset.cmd = b.command;
        if (b.star || UNNUMBERED.has(b.command)) el.dataset.star = b.star ? '1' : '';
        if (UNNUMBERED.has(b.command)) el.dataset.nonum = '1';
        if (b.opt !== undefined) el.dataset.opt = b.opt;
        const tail = b.src.slice(b.titleEnd - b.end + b.src.length);
        if (tail) {
            el.dataset.after = tail;
            const m = /\\label\{([^}]*)\}/.exec(tail);
            if (m) el.dataset.label = m[1];
        }
        appendInline(el, parseInline(b.title), state);
        break;
    }
    case 'list':
        el = renderList(b, state);
        break;
    case 'container': {
        el = d.createElement(b.role === 'quote' ? 'blockquote' : 'div');
        el.className = 'dn-env dn-' + b.role;
        el.dataset.env = b.env;
        if (b.role === 'center') el.style.textAlign = 'center';
        if (b.role === 'right') el.style.textAlign = 'right';
        const head = text => {
            const h = d.createElement('div');
            h.className = 'dn-chrome dn-env-head'; h.contentEditable = 'false'; h.textContent = text;
            el.appendChild(h);
            return h;
        };
        if (b.role === 'abstract') head('Abstract').classList.add('dn-abstract-title');
        if (b.role === 'keyword') head('Keywords').classList.add('dn-keyword-title');
        if (b.role === 'theorem') {
            const h = head(b.thm.title);
            h.classList.add('dn-thm-head');
            h.dataset.title = b.thm.title;
            h.dataset.counter = b.thm.numbered ? b.thm.counter : '';
            if (b.note !== undefined) h.dataset.note = plain(b.note);
        }
        if (b.role === 'proof') head(b.note !== undefined ? plain(b.note) + '.' : 'Proof.').classList.add('dn-proof-head');
        if (b.role === 'frame' && b.frameTitle !== undefined) head(plain(b.frameTitle)).classList.add('dn-frame-title');
        for (const c of b.inner.blocks) el.appendChild(renderBlock(c, state));
        el.dataset.trailing = b.inner.trailing;
        break;
    }
    case 'math':
        el = d.createElement('div');
        el.className = 'dn-math';
        el.dataset.kind = 'math';
        el.contentEditable = 'false';
        el.dataset.tex = b.src;
        drawMath(el, state);
        break;
    case 'maketitle':
        el = renderTitle(b, state);
        break;
    case 'float':
        el = renderFloat(b, state);
        break;
    case 'tabular': {
        el = d.createElement('div');
        el.className = 'dn-tabular';
        el.contentEditable = 'false';
        el.dataset.tex = b.src;
        const t = renderTabular(b.src, state, true);
        el.dataset.kind = t.classList.contains('dn-tabedit') ? 'tabedit' : 'tabular';
        el.appendChild(t);
        break;
    }
    case 'include': {
        el = d.createElement('div');
        el.className = 'dn-include';
        el.dataset.kind = 'include';
        el.dataset.tex = b.src;
        el.dataset.path = b.path;
        const chip = d.createElement('div');
        chip.className = 'dn-chrome dn-include-label';
        chip.contentEditable = 'false';
        chip.textContent = b.path;
        el.appendChild(chip);
        for (const c of b.doc.blocks) el.appendChild(renderBlock(c, state));
        el.dataset.trailing = b.doc.trailing;
        state.docs = state.docs || {};
        state.docs[b.path] = b.doc;
        break;
    }
    case 'thebibliography': {
        el = d.createElement('div');
        el.className = 'dn-references dn-thebibliography';
        el.dataset.kind = 'raw';
        el.contentEditable = 'false';
        el.dataset.tex = b.src;
        const h = d.createElement('h2');
        h.className = 'dn-references-title'; h.textContent = 'References';
        el.appendChild(h);
        const ol = d.createElement('ol');
        b.items.forEach(it => {
            const li = d.createElement('li');
            li.dataset.key = it.key;
            if (it.label) li.dataset.label = it.label;
            appendInline(li, parseInline(it.text), state);
            ol.appendChild(li);
        });
        el.appendChild(ol);
        break;
    }
    case 'verbatim':
        el = d.createElement('pre');
        el.className = 'dn-verbatim';
        el.dataset.kind = 'verbatim';
        el.contentEditable = 'false';
        el.dataset.tex = b.src;
        el.textContent = b.code.replace(/\n?\\end\{[^}]*\}$/, '');
        break;
    case 'comment':
        el = d.createElement('div');
        el.className = 'dn-comment';
        el.dataset.kind = 'comment';
        el.contentEditable = 'false';
        el.dataset.tex = b.src;
        el.textContent = b.src;
        break;
    default:                                        // a command or an environment the page shows as written
        el = d.createElement('div');
        el.className = 'dn-raw' + (b.kind === 'command' ? ' dn-command' : '');
        el.dataset.kind = 'raw';
        el.contentEditable = 'false';
        el.dataset.tex = b.src;
        el.textContent = b.src;
        if (b.kind === 'command' && /^\\(newpage|clearpage|cleardoublepage|pagebreak)\b/.test(b.src)) el.classList.add('dn-pagebreak');
        if (b.kind === 'command' && /^\\tableofcontents\b/.test(b.src)) el.classList.add('dn-toc');
        if (b.kind === 'command' && /^\\hrule\b/.test(b.src)) el.classList.add('dn-hrule');
        // a command that sets something and prints nothing (\setcounter, \renewcommand): no room on a page set like the PDF
        if (b.kind === 'command' && /^\\(setcounter|addtocounter|stepcounter|renewcommand|newcommand|providecommand|def|gdef|let|setlength|addtolength|newlength|label|noindent|nocite|bibliographystyle|graphicspath|makeatletter|makeatother|pagestyle|thispagestyle|hypersetup|captionsetup|setlist|newtheorem|DeclareMathOperator|newcounter|raggedbottom|flushbottom|sloppy|fussy|frenchspacing|pagenumbering|externaldocument)\b/.test(b.src)) el.classList.add('dn-silent');
        if (b.kind === 'command' && /^\\(bibliography|printbibliography)\b/.test(b.src)) {
            // the references list, filled in by number() from the .bib files
            el.className = 'dn-references';
            el.textContent = '';
            const h = d.createElement('h2');
            h.className = 'dn-references-title'; h.textContent = 'References';
            el.appendChild(h);
            el.appendChild(d.createElement('ol'));
            el.dataset.bib = '1';
        }
    }
    return register(b, el, state);
}

function renderList(b, state) {
    const d = state.d;
    const el = d.createElement(b.tag.toLowerCase());
    el.dataset.open = b.openSrc;
    el.dataset.env = b.env;
    if (b.env === 'description') el.className = 'dn-description';
    for (const item of b.items) {
        const li = d.createElement('li');
        if (item.label !== null) {
            const lab = d.createElement('span');
            lab.className = 'dn-item-label';
            appendInline(lab, parseInline(item.label), state);
            li.appendChild(lab);
            li.appendChild(d.createTextNode(' '));
            li.classList.add('dn-labelled');
        }
        let first = true;
        for (const c of item.blocks) {
            if (c.kind === 'list') { li.appendChild(renderList(c, state)); continue; }
            if (c.kind === 'paragraph') {
                if (!first) li.appendChild(d.createElement('br'));
                appendInline(li, parseInline(c.src), state);
            } else {
                appendInline(li, [{ t: 'atom', kind: 'raw', src: c.src }], state);
            }
            first = false;
        }
        el.appendChild(li);
    }
    return el;
}

function renderTitle(b, state) {
    const d = state.d, t = state.doc.title;
    const el = d.createElement('div');
    el.className = 'dn-maketitle';
    el.dataset.kind = 'maketitle';
    el.contentEditable = 'false';
    el.dataset.tex = b.src;
    for (const field of ['title', 'author', 'date']) {
        const f = d.createElement('div');
        f.className = 'dn-' + field;
        if (t[field]) {
            f.contentEditable = 'true';
            f.dataset.field = field;
            appendInline(f, parseInline(t[field].text.replace(/\\and\b/g, '\\quad ')), state);
            // the lines after the authors' (affiliations, an address) in a span of their own, for the class's
            // font for them (authblk's \Affilfont)
            const br = field === 'author' && Array.from(f.childNodes).find(n => n.nodeName === 'BR');
            if (br && br.nextSibling) {
                const rest = d.createElement('span');
                rest.className = 'dn-affil';
                while (br.nextSibling) rest.appendChild(br.nextSibling);
                f.appendChild(rest);
            }
        } else if (field === 'date') {
            f.textContent = today();
        } else continue;
        el.appendChild(f);
    }
    return el;
}

function renderFloat(b, state) {
    const d = state.d;
    const el = d.createElement('figure');
    el.className = 'dn-float';
    el.dataset.kind = 'float';
    el.dataset.env = b.env;
    el.contentEditable = 'false';
    el.dataset.tex = b.src;
    const body = b.src;
    const isTable = b.env.startsWith('table');
    let captionNode = null, label = null;
    // its pictures, tables and caption, in order
    const re = /\\(includegraphics|caption|label|begin)\b/g;
    let m;
    while ((m = re.exec(body))) {
        const at = m.index, end = at + m[0].length;
        if (m[1] === 'begin') {
            const env = envNameAt(body, at);
            if (!TABULAR_ENVS.has(env)) continue;
            const e = envEnd(body, at + 7 + env.length + 1, env);
            const t = renderTabular(body.slice(at, e), state, true);
            if (t.classList.contains('dn-tabedit')) { t.dataset.segFrom = String(at); t.dataset.segTo = String(e); }
            el.appendChild(t);
            re.lastIndex = e;
            continue;
        }
        const a = readArgs(body, end, undefined, m[1] === 'caption');
        re.lastIndex = a.end;
        if (m[1] === 'includegraphics') {
            const img = graphic(a.args[0] || '', a.opts[0] || '', state);
            img.dataset.segFrom = String(at); img.dataset.segTo = String(a.end);
            img.dataset.path = a.args[0] || ''; img.dataset.opts = a.opts[0] || '';
            el.appendChild(img);
        } else if (m[1] === 'caption') {
            // where the caption's text sits: inside its last {...}
            let k = skipBlank(body, end, false);
            if (body[k] === '[') k = skipBlank(body, readGroup(body, k).end, false);
            if (body[k] === '{') {
                const g = readGroup(body, k);
                captionNode = { nodes: parseInline(g.inner), from: k + 1, to: g.end - 1 };
            }
        } else if (m[1] === 'label') label = a.args[0];
    }
    if (captionNode) {
        const cap = d.createElement('figcaption');
        const lead = d.createElement('span');
        lead.className = 'dn-caption-num';
        lead.contentEditable = 'false';
        lead.dataset.prefix = isTable ? 'Table' : 'Figure';
        cap.appendChild(lead);
        const text = d.createElement('span');
        text.className = 'dn-caption-body';
        text.contentEditable = 'true';
        text.dataset.segFrom = String(captionNode.from); text.dataset.segTo = String(captionNode.to);
        appendInline(text, captionNode.nodes, state);
        cap.appendChild(text);
        if (isTable) el.insertBefore(cap, el.firstChild); else el.appendChild(cap);
    }
    el.dataset.counter = isTable ? 'table' : 'figure';
    if (label) el.dataset.label = label;
    // a size set for the whole float (\footnotesize before its tabular): the page's format draws it at that size
    const sized = /\\(tiny|scriptsize|footnotesize|small|normalsize|large|Large)\b/.exec(body.slice(0, Math.max(0, body.search(/\\begin\{(tabular|tabularx|longtable)/)) || body.length));
    if (sized) el.dataset.size = sized[1];
    // \setlength{\tabcolsep}{4pt} and \renewcommand{\arraystretch}{1.1} for its tables
    const tcs = /\\setlength\s*\{?\\tabcolsep\}?\s*\{\s*([\d.]+)\s*pt\s*\}/.exec(body);
    const as = /\\renewcommand\s*\{?\\arraystretch\}?\s*\{\s*([\d.]+)\s*\}/.exec(body);
    if (tcs) el.style.setProperty('--dn-tcs', tcs[1]);
    if (as) el.style.setProperty('--dn-as', as[1]);
    return el;
}

function graphic(path, opt, state) {
    const d = state.d;
    const img = d.createElement('img');
    img.className = 'dn-graphic';
    sizeGraphic(img, opt);
    const tries = /\.[A-Za-z0-9]+$/.test(path) ? [path] : [path + '.pdf', path + '.png', path + '.jpg', path + '.jpeg', path];
    let n = 0;
    const next = () => {
        if (n >= tries.length) { img.onerror = null; img.alt = path; img.classList.add('dn-missing'); return; }
        img.src = resolve(tries[n++], state.base);
    };
    img.onerror = next;
    next();
    return img;
}

/** A picture's width on the page from its \includegraphics options. */
function sizeGraphic(img, opt) {
    img.style.width = '';
    const w = /width\s*=\s*([0-9.]*)\s*\\(textwidth|linewidth|columnwidth)/.exec(opt);
    if (w) img.style.width = (parseFloat(w[1] || '1') * 100) + '%';
    const abs = /width\s*=\s*([0-9.]+)\s*(cm|mm|in|pt)/.exec(opt);
    if (abs) img.style.width = abs[1] + abs[2];
}

/** \includegraphics options with the width set to `fraction` of the line. */
function withWidth(opt, fraction) {
    const w = 'width=' + (Math.round(fraction * 100) / 100) + '\\linewidth';
    const parts = splitTop(opt || '', ',').map(x => x.trim()).filter(x => x && !/^(width|scale)\s*=/.test(x));
    return [w].concat(parts).join(', ');
}

function resolve(path, base) {
    if (!base) return path;
    try { return new URL(path, base).href; } catch (e) { return path; }
}

const RULES = /^(\s*(\\(hline|toprule|midrule|bottomrule|addlinespace|morecmidrules)\b(\[[^\]]*\])?|\\cline\{[^}]*\}|\\cmidrule(\([^)]*\))?(\[[^\]]*\])?\{[^}]*\})\s*)+/;

/** A tabular environment taken apart: {env, pre, spec, rows: [{before, cells, end}], tail, indent, closeIndent,
 *  simple}. `simple`: plain cells the page can edit (no \multicolumn, \multirow or cells spanning rows). */
function tabularModel(src) {
    const env = envNameAt(src, 0) || 'tabular';
    let i = 7 + env.length + 1;
    // tabular*{width}{spec}, tabularx{width}{spec}
    if (env !== 'tabular' && env !== 'longtable') { const k = skipBlank(src, i, false); if (src[k] === '{') i = readGroup(src, k).end; }
    let k = skipBlank(src, i, false);
    if (src[k] === '[') { i = readGroup(src, k).end; k = skipBlank(src, i, false); }
    let spec = '', pre = src.slice(0, k);
    if (src[k] === '{') { const g = readGroup(src, k); spec = g.inner; i = g.end; }
    const close = src.lastIndexOf('\\end{');
    const inner = src.slice(i, close < 0 ? src.length : close);
    const lineStart = src.lastIndexOf('\n', close) + 1;
    const closeIndent = /^[ \t]*$/.test(src.slice(lineStart, close)) ? src.slice(lineStart, close) : '';
    const firstLine = /\n([ \t]*)\S/.exec(inner);
    const indent = firstLine ? firstLine[1] : '  ';
    const rows = [];
    let tail = '', simple = !/\\(multicolumn|multirow|cellcolor|rowcolor)\b/.test(inner);
    const chunks = splitTop(inner, '\\\\');
    chunks.forEach((chunk, n) => {
        let rest = chunk;
        // a row's spacing, \\[2pt], belongs to the row before
        const sp = /^\[[^\]]*\]/.exec(rest);
        if (sp && rows.length) { rows[rows.length - 1].end += sp[0]; rest = rest.slice(sp[0].length); }
        const r = RULES.exec(rest);
        const before = r ? r[0].trim().replace(/\s*\n\s*/g, ' ') : '';
        if (r) rest = rest.slice(r[0].length);
        const lastChunk = n === chunks.length - 1;
        if (lastChunk && !rest.trim()) { tail = before; return; }
        if (/\n\s*\n/.test(rest)) simple = false;
        // the last row may end without \\
        rows.push({ before, cells: splitTop(rest, '&').map(c => c.trim()), end: lastChunk ? '' : '\\\\' });
    });
    const width = Math.max(0, ...rows.map(r => r.cells.length));
    if (rows.some(r => r.cells.length !== width)) simple = false;
    return { env, pre, spec, rows, tail, indent, closeIndent, simple };
}

/** The columns of a tabular spec: [{text, column}] (a column: l, c, r, X, p{..}; the rest: rules, @{}, >{}). */
function specTokens(spec) {
    const out = [];
    const re = /\s+|\|+|[lcrXSJL]|[pmbw]\{[^}]*\}|[@!><]\{[^}]*\}|\*\{\d+\}\{[^}]*\}|./g;
    let m;
    while ((m = re.exec(spec))) {
        const t = m[0];
        const star = /^\*\{(\d+)\}\{(.*)\}$/.exec(t);
        if (star) { for (let n = 0; n < +star[1]; n++) out.push(...specTokens(star[2])); continue; }
        out.push({ text: t, column: /^([lcrXSJL]|[pmbw]\{)/.test(t) });
    }
    return out;
}

/** A tabular environment as an HTML table: cells the page can edit when `editable` and the table is simple. */
function renderTabular(src, state, editable) {
    const d = state.d;
    const t = tabularModel(src);
    const table = d.createElement('table');
    table.className = 'dn-table';
    const aligns = specTokens(t.spec).filter(x => x.column).map(x => x.text[0] === 'c' ? 'center' : x.text[0] === 'r' ? 'right' : 'left');
    const edit = editable && t.simple && t.rows.length > 0;
    if (edit) {
        table.classList.add('dn-tabedit');
        Object.assign(table.dataset, { env: t.env, pre: t.pre, spec: t.spec, tail: t.tail, indent: t.indent, closeIndent: t.closeIndent });
    }
    // p{1.9cm} columns: that wide
    const widths = specTokens(t.spec).filter(x => x.column).map(x => { const m = /^[pmb]\{\s*([\d.]+)\s*(cm|mm|in|pt|em)\s*\}/.exec(x.text); return m ? +m[1] * { cm: 72.27 / 2.54, mm: 72.27 / 25.4, in: 72.27, pt: 1, em: 10 }[m[2]] : null; });
    t.rows.forEach((row, k) => {
        const tr = d.createElement('tr');
        if (/\\(hline|toprule|midrule|cmidrule)\b/.test(row.before)) tr.classList.add('dn-rule-above');
        if (t.rows[k + 1] && /\\(hline|toprule|midrule|cmidrule)\b/.test(t.rows[k + 1].before)) tr.classList.add('dn-before-rule');
        if (edit) { tr.dataset.before = row.before; tr.dataset.end = row.end; }
        row.cells.forEach((cell, n) => {
            const td = d.createElement('td');
            td.style.textAlign = aligns[n] || 'left';
            // (WebKit counts a cell's padding, \tabcolsep each side, in its width)
            if (widths[n]) td.style.width = 'calc(var(--pt, 1.4px) * (' + widths[n].toFixed(2) + ' + 2 * var(--dn-tcs, 6)))';
            if (edit) td.contentEditable = 'true';
            appendInline(td, parseInline(cell), state);
            tr.appendChild(td);
        });
        table.appendChild(tr);
    });
    if (/\\(hline|bottomrule|midrule)\b/.test(t.tail) && table.lastChild) table.lastChild.classList.add('dn-rule');
    return table;
}

/** An editable table back to its tabular environment. */
function tabularOf(table, state, need) {
    const ds = table.dataset, indent = ds.indent || '  ';
    const lines = [ds.pre + '{' + ds.spec + '}'];
    for (const tr of table.querySelectorAll(':scope > tr, :scope > tbody > tr')) {
        if (tr.dataset.before) lines.push(indent + tr.dataset.before);
        const cells = Array.from(tr.children).filter(c => c.tagName === 'TD' || c.tagName === 'TH').map(td => inlineOf(td, state, need));
        lines.push(indent + cells.join(' & ') + (tr.dataset.end !== undefined ? (tr.dataset.end ? ' ' + tr.dataset.end : '') : ' \\\\'));
    }
    if (ds.tail) lines.push(indent + ds.tail);
    lines.push((ds.closeIndent || '') + '\\end{' + (ds.env || 'tabular') + '}');
    return lines.join('\n');
}

/** A part of a figure edited on its own, as LaTeX. */
function serializeSeg(el, state, need) {
    if (el.tagName === 'IMG') return '\\includegraphics' + (el.dataset.opts ? '[' + el.dataset.opts + ']' : '') + '{' + el.dataset.path + '}';
    if (el.tagName === 'TABLE') return tabularOf(el, state, need);
    return inlineOf(el, state, need);
}

/** A figure or table with its edited parts spliced into its source. */
function floatOf(el, state, need) {
    let src = el.dataset.tex;
    const segs = Array.from(el.querySelectorAll('[data-seg-from]')).sort((a, b) => +b.dataset.segFrom - +a.dataset.segFrom);
    for (const seg of segs) {
        const now = serializeSeg(seg, state, need);
        if (now !== seg.dataset.canon) src = src.slice(0, +seg.dataset.segFrom) + now + src.slice(+seg.dataset.segTo);
    }
    return src;
}

/** s split at `sep` outside braces and environments. */
function splitTop(s, sep) {
    const out = [];
    let depth = 0, from = 0;
    for (let j = 0; j < s.length; j++) {
        const c = s[j];
        if (c === '%') { j = commentEnd(s, j); continue; }
        if (c === '{') depth++;
        else if (c === '}') depth--;
        else if (depth === 0 && s.startsWith(sep, j)) {
            if (sep === '&' && s[j - 1] === '\\') continue;
            out.push(s.slice(from, j)); from = j + sep.length; j += sep.length - 1; continue;
        } else if (c === '\\') {
            if (s.startsWith('\\begin{', j)) depth++;
            else if (s.startsWith('\\end{', j)) depth--;
            j++;
        }
    }
    out.push(s.slice(from));
    return out;
}

function today() {
    return new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

function appendInline(parent, nodes, state) {
    const d = state.d;
    for (const n of nodes) {
        switch (n.t) {
        case 'text': parent.appendChild(d.createTextNode(n.v)); break;
        case 'br': {
            const br = d.createElement('br');
            if (n.src !== '\\\\') br.dataset.tex = n.src;
            parent.appendChild(br);
            break;
        }
        case 'tie': {
            const s = d.createElement('span');
            s.className = 'dn-tie';
            s.textContent = '\u00a0';
            parent.appendChild(s);
            break;
        }
        case 'group': appendInline(parent, n.c, state); break;
        case 'style': {
            const tag = { b: 'b', i: 'i', em: 'em', u: 'u', s: 's', code: 'code', sup: 'sup', sub: 'sub' }[n.s];
            const el = d.createElement(tag || 'span');
            if (!tag) el.className = 'dn-' + n.s;
            if (n.decl || !(n.cmd in { textbf: 1, textit: 1, emph: 1, underline: 1, sout: 1, texttt: 1, textsuperscript: 1, textsubscript: 1 })) {
                el.dataset.cmd = n.cmd;
                if (n.decl) el.dataset.decl = n.decl;
            }
            appendInline(el, n.c || [], state);
            parent.appendChild(el);
            break;
        }
        case 'size': {
            const el = d.createElement('span');
            el.className = 'dn-size';
            el.dataset.size = n.size;
            el.style.fontSize = SIZE_CSS[n.size] || '1em';
            appendInline(el, n.c || [], state);
            parent.appendChild(el);
            break;
        }
        case 'color': {
            const el = d.createElement('font');
            el.setAttribute('color', cssColor(n.color, n.model));
            el.dataset.color = n.color;
            if (n.model) el.dataset.model = n.model;
            if (n.decl) el.dataset.decl = '1';
            appendInline(el, n.c || [], state);
            parent.appendChild(el);
            break;
        }
        case 'link': {
            const a = d.createElement('a');
            a.setAttribute('href', n.href);
            if (n.url) a.dataset.url = '1';
            appendInline(a, n.c, state);
            parent.appendChild(a);
            break;
        }
        case 'math': {
            const el = d.createElement('span');
            el.className = 'dn-atom dn-inline-math' + (n.display ? ' dn-display' : '');
            el.contentEditable = 'false';
            el.dataset.tex = n.src;
            el.dataset.kind = 'math';
            drawMath(el, state);
            parent.appendChild(el);
            break;
        }
        case 'atom': parent.appendChild(atom(n, state)); break;
        case 'change': {
            const el = d.createElement({ added: 'ins', deleted: 'del', highlight: 'mark' }[n.kind]);
            el.className = 'dn-' + n.kind;
            changeAttrs(el, n.opts, state);
            appendInline(el, n.c, state);
            parent.appendChild(el);
            break;
        }
        case 'replaced': {
            const el = d.createElement('span');
            el.className = 'dn-replaced';
            changeAttrs(el, n.opts, state);
            const ins = d.createElement('ins'); ins.className = 'dn-new'; appendInline(ins, n.c, state);
            const del = d.createElement('del'); del.className = 'dn-old'; appendInline(del, n.old, state);
            el.append(ins, del);
            parent.appendChild(el);
            break;
        }
        }
    }
}

/** A tracked change's options on its element: who (data-id, the author's colour) and its comment. */
function changeAttrs(el, opts, state) {
    if (opts !== null && opts !== undefined) el.dataset.opts = opts;
    const o = parseOpts(opts || '');
    if (o.id) el.dataset.id = o.id;
    if (o.comment !== undefined) el.dataset.comment = o.comment;
    const a = o.id && state.doc.authors && state.doc.authors[o.id];
    if (a && a.color) el.style.setProperty('--author', cssColor(a.color));
    if (a) el.dataset.author = a.name;
}

/** The options of a tracked change for its element: as written when its author and comment are as they were. */
function changeOpts(el) {
    const was = parseOpts(el.dataset.opts || '');
    const id = el.dataset.id, comment = el.dataset.comment;
    if (el.dataset.opts !== undefined && was.id === id && was.comment === comment) return '[' + el.dataset.opts + ']';
    const parts = [];
    if (id) parts.push('id=' + id);
    if (comment !== undefined) parts.push('comment={' + comment + '}');
    for (const k in was) if (k !== 'id' && k !== 'comment') parts.push(was[k] === true ? k : k + '=' + was[k]);
    return parts.length ? '[' + parts.join(', ') + ']' : '';
}

function atom(n, state) {
    const d = state.d;
    const el = d.createElement('span');
    el.className = 'dn-atom dn-' + n.kind;
    el.contentEditable = 'false';
    el.dataset.tex = n.src;
    el.dataset.kind = n.kind;
    switch (n.kind) {
    case 'comment': el.title = n.src.trim(); break;
    case 'logo': el.textContent = n.text; break;
    case 'verb': el.textContent = n.text; break;
    case 'symbol': el.textContent = n.text; break;
    case 'today': el.textContent = today(); break;
    case 'ref': el.dataset.key = n.key; el.dataset.cmd = n.cmd; el.textContent = '??'; el.title = n.src; break;
    case 'hyperref': el.dataset.key = n.key; el.title = n.src; appendInline(el, n.c, state); break;
    case 'cite':
        el.dataset.keys = n.key;
        el.dataset.cmd = commandAt(n.src, 0).name;
        el.textContent = '[' + n.key.split(',').map(x => x.trim()).join(', ') + ']';
        el.title = n.src;
        break;
    case 'cmt': {
        const o = parseOpts(n.opts);
        el.dataset.id = o.id || '';
        el.dataset.comment = plain(n.text);
        el.textContent = '\u{1F4AC}';
        el.title = (o.id ? o.id + ': ' : '') + plain(n.text);
        break;
    }
    case 'label': el.dataset.key = n.key; el.title = n.src; break;
    case 'footnote': {
        const mark = d.createElement('sup');
        mark.className = 'dn-footnote-mark';
        el.appendChild(mark);
        const body = d.createElement('span');
        body.className = 'dn-footnote-text';
        appendInline(body, n.c, state);
        el.appendChild(body);
        el.title = body.textContent;
        break;
    }
    case 'graphics': el.appendChild(graphic(n.path, n.opt, state)); break;
    case 'tabular': el.appendChild(renderTabular(n.src, state)); break;
    default: el.textContent = n.src;
    }
    return el;
}

const NAMED = { red: '#e00', green: '#0a0', blue: '#00e', cyan: '#0bb', magenta: '#c0c', yellow: '#cc0',
    black: '#000', white: '#fff', gray: '#808080', grey: '#808080', darkgray: '#404040', lightgray: '#bfbfbf',
    brown: '#963', lime: '#bf0', olive: '#808000', orange: '#f80', pink: '#fbb', purple: '#bf0040',
    teal: '#008080', violet: '#800080' };

function cssColor(c, model) {
    if (model === 'HTML') return '#' + c;
    if (model === 'rgb') { const v = c.split(',').map(x => Math.round(parseFloat(x) * 255)); return 'rgb(' + v.join(',') + ')'; }
    if (model === 'RGB') return 'rgb(' + c + ')';
    if (model === 'gray') { const v = Math.round(parseFloat(c) * 255); return 'rgb(' + v + ',' + v + ',' + v + ')'; }
    const m = /^([a-z]+)!(\d+)(?:!([a-z]+))?$/.exec(c);
    if (m) return NAMED[m[1]] || m[1];
    return NAMED[c] || c;
}

/** Typeset the maths of an element from its data-tex. */
function drawMath(el, state) {
    const src = el.dataset.tex;
    const { tex, display, numbered } = mathOf(src);
    el.dataset.numbered = numbered ? '1' : '';
    const m = /\\label\{([^}]*)\}/.exec(src);
    if (m) el.dataset.label = m[1]; else delete el.dataset.label;
    el.innerHTML = '';
    const target = state.d.createElement('span');
    target.className = 'dn-math-body';
    el.appendChild(target);
    const katex = state.katex;
    if (!katex) { target.textContent = src; return; }
    const options = { displayMode: display, throwOnError: false, macros: Object.assign({}, state.doc.macros), strict: 'ignore', trust: false };
    try { katex.render(tex, target, options); }
    catch (e) { target.textContent = src; target.className += ' dn-math-error'; }
    if (numbered && display) {
        const num = state.d.createElement('span');
        num.className = 'dn-eqnum';
        el.appendChild(num);
    }
}

/** What KaTeX draws for a piece of maths written as `src`: {tex, display, numbered}. */
function mathOf(src) {
    let tex = src, display = true, numbered = false;
    const env = envNameAt(src, 0);
    if (src.startsWith('$$')) tex = src.slice(2, -2);
    else if (src.startsWith('$')) { tex = src.slice(1, -1); display = false; }
    else if (src.startsWith('\\(')) { tex = src.slice(2, -2); display = false; }
    else if (src.startsWith('\\[')) tex = src.slice(2, -2);
    else if (env) {
        const inner = src.slice(7 + env.length + 1, src.lastIndexOf('\\end{'));
        const base = env.replace('*', '');
        numbered = !env.endsWith('*') && base !== 'displaymath' && base !== 'math';
        if (base === 'equation' || base === 'displaymath' || base === 'math') tex = inner;
        else if (base === 'align' || base === 'flalign' || base === 'eqnarray') tex = '\\begin{aligned}' + inner + '\\end{aligned}';
        else if (base === 'gather') tex = '\\begin{gathered}' + inner + '\\end{gathered}';
        else if (base === 'multline') tex = '\\begin{gathered}' + inner + '\\end{gathered}';
        else if (base === 'alignat') tex = '\\begin{alignedat}' + inner + '\\end{alignedat}';
        else tex = inner;
        if (env === 'math') display = false;
    }
    tex = tex.replace(/\\label\{[^}]*\}/g, '').replace(/\\(nonumber|notag)\b/g, '');
    return { tex, display, numbered };
}

/** Section, equation, figure and table numbers, and the \refs to them. */
const LEVEL_OF = { chapter: 1, section: 2, subsection: 3, subsubsection: 4 };
const COUNTER_OF = { 1: 'chapter', 2: 'section', 3: 'subsection', 4: 'subsubsection' };

/** A heading's number as \the<counter> shows it, when the class or the document says how; else null. */
function counterText(name, counters, sec, appendix, depth) {
    const parent = { subsection: 'section', subsubsection: 'subsection' }[name];
    let t = counters[name];
    if (t === undefined) {
        // only a heading under one that is set its own way
        if (!parent || (depth || 0) > 4) return null;
        const up = counterText(parent, counters, sec, appendix, (depth || 0) + 1);
        if (up === null) return null;
        t = '\\the' + parent + '.\\arabic{' + name + '}';
    }
    const value = c => sec[LEVEL_OF[c]] || 0;
    const roman = n => { let s = ''; for (const [v, r] of [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]) while (n >= v) { s += r; n -= v; } return s; };
    const show = (how, n) => how === 'Alph' ? String.fromCharCode(64 + n) : how === 'alph' ? String.fromCharCode(96 + n) : how === 'roman' ? roman(n) : how === 'Roman' ? roman(n).toUpperCase() : String(n);
    return t.replace(/\\the([a-z]+)/g, (m, c) => LEVEL_OF[c] ? (counterText(c, counters, sec, appendix, (depth || 0) + 1) ?? (c === 'section' && appendix ? show('Alph', value(c)) : String(value(c)))) : m)
        .replace(/\\(arabic|Alph|alph|roman|Roman)\s*\{([a-z]+)\}/g, (m, how, c) => show(how, value(c)))
        .replace(/\\@(arabic|Alph|alph|roman|Roman)\s*\\c@([a-z]+)/g, (m, how, c) => show(how, value(c)))
        .replace(/[{}]/g, '').trim();
}

function number(rootEl) {
    const st = rootEl._dnState;
    const counters = Object.assign({}, rootEl._dnCounters || {});
    const sec = [0, 0, 0, 0, 0, 0, 0];
    let eq = 0, fig = 0, tab = 0, fn = 0, appendix = false;
    const thm = {};
    const labels = {};
    const walk = rootEl.querySelectorAll('h1,h2,h3,h4,h5,h6,.dn-math,.dn-float,.dn-footnote-mark,.dn-label,.dn-command,.dn-thm-head');
    let last = '';
    for (const el of walk) {
        if (el.classList.contains('dn-command')) {
            const tex = el.dataset.tex || '';
            if (/^\\appendix\b/.test(tex)) { appendix = true; sec[2] = 0; }
            // \renewcommand{\thesubsection}{M\arabic{subsection}} and \setcounter{subsection}{0} in the text
            const fm = /^\\renewcommand\*?\s*\{?\\the(part|chapter|section|subsection|subsubsection)\}?\s*\{([\s\S]*)\}\s*$/.exec(tex.trim());
            if (fm) counters[fm[1]] = fm[2];
            const sc = /^\\setcounter\s*\{(chapter|section|subsection|subsubsection)\}\s*\{(\d+)\}/.exec(tex.trim());
            if (sc) sec[LEVEL_OF[sc[1]]] = +sc[2];
            continue;
        }
        if (/^H[1-6]$/.test(el.tagName)) {
            if (el.classList.contains('dn-references-title')) continue;
            const level = { H1: 1, H2: 2, H3: 3, H4: 4, H5: 5, H6: 6 }[el.tagName];
            if (el.dataset.star || el.dataset.nonum || level > 4) { el.dataset.num = ''; }
            else {
                sec[level]++;
                for (let k = level + 1; k < sec.length; k++) sec[k] = 0;
                const top = appendix ? String.fromCharCode(64 + sec[2]) : String(sec[2]);
                const parts = level === 1 ? [String(sec[1])] : [top].concat(sec.slice(3, level + 1).map(String));
                el.dataset.num = counterText(COUNTER_OF[level], counters, sec, appendix) ?? parts.join('.');
                last = el.dataset.num;
            }
            if (el.dataset.label) labels[el.dataset.label] = el.dataset.num;
            continue;
        }
        if (el.classList.contains('dn-thm-head')) {
            const c = el.dataset.counter;
            let text = el.dataset.title;
            if (c) { thm[c] = (thm[c] || 0) + 1; text += ' ' + thm[c]; last = String(thm[c]); }
            if (el.dataset.note) text += ' (' + el.dataset.note + ')';
            el.textContent = text + '.';
            continue;
        }
        if (el.classList.contains('dn-math')) {
            if (el.dataset.numbered) {
                eq++;
                const num = el.querySelector('.dn-eqnum');
                if (num) num.textContent = '(' + eq + ')';
                if (el.dataset.label) labels[el.dataset.label] = String(eq);
            }
            continue;
        }
        if (el.classList.contains('dn-float')) {
            const n = el.dataset.counter === 'table' ? ++tab : ++fig;
            const lead = el.querySelector('.dn-caption-num');
            // the document's format names them (bioRxiv's "Fig. 1."); else LaTeX's "Figure 1: "
            const ds = rootEl.dataset || {};
            const name = (el.dataset.counter === 'table' ? ds.tableName : ds.figureName) || lead && lead.dataset.prefix;
            if (lead) lead.textContent = name + ' ' + n + (ds.captionSep !== undefined ? ds.captionSep : ': ');
            el.dataset.num = String(n);
            if (el.dataset.label) labels[el.dataset.label] = String(n);
            continue;
        }
        if (el.classList.contains('dn-footnote-mark')) { el.textContent = String(++fn); continue; }
        if (el.classList.contains('dn-label') && el.dataset.key) labels[el.dataset.key] = last;
    }
    // labels of another document (xr's \externaldocument), from its .aux
    const external = rootEl._dnExternal || {};
    for (const r of rootEl.querySelectorAll('.dn-ref')) {
        const n = labels[r.dataset.key] !== undefined ? labels[r.dataset.key] : external[r.dataset.key];
        r.textContent = n === undefined ? '??' : (r.dataset.cmd === 'eqref' ? '(' + n + ')' : n);
        r.classList.toggle('dn-unresolved', n === undefined);
    }
    citations(rootEl, st);
}

/** Citations and the references list, from the .bib files (or a thebibliography). */
function citations(rootEl, st) {
    const bib = (st && st.doc.bib) || {};
    const style = (st && st.doc.cites) || { style: 'numeric', sorted: false };
    const items = {};
    const own = rootEl.querySelector('.dn-thebibliography');
    if (own) own.querySelectorAll('li[data-key]').forEach((li, n) => { items[li.dataset.key] = { num: li.dataset.label || String(n + 1), li }; });
    const cites = Array.from(rootEl.querySelectorAll('.dn-cite'));
    // the references: those cited, in order (or sorted by author), and all of them for \nocite{*}
    const used = [];
    for (const c of cites) for (const k of (c.dataset.keys || '').split(',').map(x => x.trim()).filter(Boolean)) if (!used.includes(k)) used.push(k);
    if (rootEl.querySelector('.dn-command[data-tex^="\\\\nocite{*}"]')) for (const k in bib) if (!used.includes(k)) used.push(k);
    let listed = used.filter(k => bib[k]);
    if (style.sorted || style.style === 'authoryear') listed.sort((a, b) => authorShort(bib[a].fields).localeCompare(authorShort(bib[b].fields)) || (bib[a].fields.year || '').localeCompare(bib[b].fields.year || ''));
    const num = {};
    listed.forEach((k, n) => { num[k] = String(n + 1); });
    for (const k in items) num[k] = items[k].num;
    for (const c of cites) {
        const keys = (c.dataset.keys || '').split(',').map(x => x.trim()).filter(Boolean);
        const missing = keys.filter(k => !num[k]);
        c.classList.toggle('dn-unresolved', missing.length > 0);
        if (style.style === 'authoryear' && !own) {
            const cmd = c.dataset.cmd || 'cite';
            const parts = keys.map(k => {
                const e = bib[k];
                if (!e) return '?';
                const who = authorShort(e.fields), year = plain(e.fields.year || 'n.d.');
                if (/^(citeauthor)$/.test(cmd)) return who;
                if (/^(citeyear)$/.test(cmd)) return year;
                if (/^(citet|textcite|Citet)$/.test(cmd)) return who + ' (' + year + ')';
                return who + ', ' + year;
            });
            c.textContent = /^(citet|textcite|Citet|citeauthor|citealt|citealp|citeyear)$/.test(cmd) ? parts.join('; ') : '(' + parts.join('; ') + ')';
        } else {
            // natbib: (1) by default, [1] with [square]; sorted and 1–3 with sort&compress; \citet is "Who et al. (1)"
            const open = style.open || '[', close = style.close || ']', cmd = c.dataset.cmd || 'cite', d = c.ownerDocument;
            const n = text => { const s = d.createElement('span'); s.className = 'dn-cite-n'; s.textContent = text; return s; };
            let nums = keys.map(k => num[k] || '?');
            if (style.sort) nums.sort((a, b) => (+a || 1e9) - (+b || 1e9));
            const runs = [];
            for (const x of nums) {
                const last = runs[runs.length - 1];
                if (style.compress && last && +x && +x === +last[1] + 1) last[1] = x; else runs.push([x, x]);
            }
            const list = runs.flatMap((r, k) => {
                const sepr = k ? [', '] : [];
                if (r[0] === r[1]) return sepr.concat([n(r[0])]);
                return sepr.concat([n(r[0] + (+r[1] === +r[0] + 1 ? ', ' : '\u2013') + r[1])]);
            });
            if (style.natbib && /^(citet|Citet|textcite|citeauthor|Citeauthor)$/.test(cmd)) {
                const parts = [];
                keys.forEach((k, j) => {
                    if (j) parts.push(', ');
                    parts.push(bib[k] ? authorShort(bib[k].fields) : '?');
                    if (!/author/.test(cmd)) parts.push(' ' + open, n(num[k] || '?'), close);
                });
                c.replaceChildren(...parts);
            } else if (style.natbib && /^(citealp|citealt|citenum)$/.test(cmd)) c.replaceChildren(...list);
            else c.replaceChildren(open, ...list, close);
        }
        c.title = keys.map(k => bib[k] ? referenceText(bib[k]) : items[k] ? items[k].li.textContent : k + ' (not found)').join('\n');
    }
    for (const box of rootEl.querySelectorAll('.dn-references[data-bib]')) {
        const ol = box.querySelector('ol');
        ol.innerHTML = '';
        ol.classList.toggle('dn-authoryear', style.style === 'authoryear');
        for (const k of listed) {
            const li = rootEl.ownerDocument.createElement('li');
            li.dataset.key = k;
            li.textContent = referenceText(bib[k]);
            ol.appendChild(li);
        }
        if (!listed.length) {
            const li = rootEl.ownerDocument.createElement('li');
            li.className = 'dn-empty';
            li.textContent = Object.keys(bib).length ? 'Nothing cited yet.' : 'No .bib file found for this bibliography.';
            ol.appendChild(li);
        }
    }
}

// --- the page back to LaTeX -------------------------------------------------------------------------------------

const BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'FIGURE', 'TABLE', 'HR']);

function isBlock(n) { return n.nodeType === 1 && (BLOCK_TAGS.has(n.tagName) || n.dataset.kind === 'math' && n.tagName === 'DIV'); }

/** The main file the page now shows. */
function serialize(rootEl, state) { return serializeFiles(rootEl, state)[state.doc.path]; }

/** Every file the page shows ({path: text}): the main one and those it brings in with \input and \include. */
function serializeFiles(rootEl, state) {
    const need = new Set();
    const out = {};
    for (const el of rootEl.querySelectorAll('.dn-include')) {
        const doc = state.docs && state.docs[el.dataset.path];
        if (!doc) continue;
        out[doc.path] = doc.pre + serializeBlocks(el, state, need, doc.trailing, '') + doc.post;
    }
    let body = serializeBlocks(rootEl, state, need, state.doc.trailing, state.doc.hasDocument ? '\n' : '');
    let pre = state.doc.pre;
    // a title edited on the page goes back into the preamble
    const fields = [];
    for (const el of rootEl.querySelectorAll('[data-field]')) {
        const field = el.dataset.field, now = inlineOf(el, state, need);
        if (now !== state.titleCanon[field] && state.doc.title[field]) fields.push([state.doc.title[field], now.replace(/\s*\\quad\{\}\s*/g, ' \\and ')]);
    }
    fields.sort((a, b) => b[0].from - a[0].from);
    for (const [t, text] of fields) pre = pre.slice(0, t.from) + text + pre.slice(t.to);
    if (state.doc.hasDocument) pre = withPackages(pre, need, state);
    out[state.doc.path] = pre + body + state.doc.post;
    return out;
}

/** The blocks under `parent`, each as its source when unchanged: with the whitespace that was before it. */
function serializeBlocks(parent, state, need, trailing, firstSep) {
    need = need || new Set();
    const out = [];
    const used = new Set();
    // an element WebKit copied (a paragraph split in two) carries the same block number: the copy that still
    // matches the source keeps it
    const byId = {};
    for (const n of parent.childNodes) {
        if (n.nodeType === 1 && n.dataset && n.dataset.b !== undefined) (byId[n.dataset.b] = byId[n.dataset.b] || []).push(n);
    }
    const keeper = {};
    for (const id in byId) {
        const e = state.entries[+id];
        const els = byId[id];
        keeper[id] = els.find(el => serializeBlock(el, state, null) === e.canon) || els[0];
    }
    let run = [];
    const emit = (src, sep) => { if (src) out.push((out.length === 0 && sep === undefined ? firstSep : (sep === undefined ? '\n\n' : sep)) + src); };
    const flush = () => {
        if (!run.length) return;
        const text = inlineRun(run, state, need);
        run = [];
        emit(text);
    };
    for (const n of Array.from(parent.childNodes)) {
        if (n.nodeType === 1 && n.classList.contains('dn-chrome')) continue;
        if (!isBlock(n) && !(n.nodeType === 1 && n.dataset && n.dataset.b !== undefined)) { run.push(n); continue; }
        flush();
        const id = n.dataset.b;
        if (id !== undefined && keeper[id] === n && !used.has(id)) {
            used.add(id);
            const e = state.entries[+id];
            // the packages a block needs count only once it is rewritten
            const uses = new Set();
            const now = serializeBlock(n, state, uses);
            if (now !== e.canon) uses.forEach(x => need.add(x));
            emit(now === e.canon ? e.b.src : keepLines(e.b.src, now), e.b.sep);
        } else {
            emit(serializeBlock(n, state, need));
        }
    }
    flush();
    return out.join('') + (trailing === undefined ? '' : trailing);
}

function serializeBlock(el, state, need) {
    const kind = el.dataset.kind;
    if (kind === 'tabedit') { const t = el.querySelector('table.dn-tabedit'); return t ? tabularOf(t, state, need) : el.dataset.tex; }
    if (kind === 'float') return floatOf(el, state, need);
    if (kind) return el.dataset.tex;
    const tag = el.tagName;
    if (/^H[1-6]$/.test(tag)) {
        const cmd = el.dataset.cmd || TAG_COMMAND[tag];
        const title = inlineOf(el, state, need);
        if (!title) return '';
        return '\\' + cmd + (el.dataset.star ? '*' : '') + (el.dataset.opt !== undefined ? '[' + el.dataset.opt + ']' : '') +
            '{' + title + '}' + (el.dataset.after || '');
    }
    if (tag === 'UL' || tag === 'OL') return listOf(el, state, need, '');
    if (el.classList.contains('dn-env') || tag === 'BLOCKQUOTE') {
        const env = el.dataset.env || 'quote';
        const open = '\\begin{' + env + '}', close = '\\end{' + env + '}';
        const entry = el.dataset.b !== undefined ? state.entries[+el.dataset.b] : null;
        const openSrc = entry && entry.b.openSrc !== undefined ? entry.b.openSrc : open;
        const closeSrc = entry && entry.b.closeSrc !== undefined ? entry.b.closeSrc : close;
        const inner = serializeBlocks(el, state, need, el.dataset.trailing !== undefined ? el.dataset.trailing : '\n', '\n');
        if (!inner.trim()) return '';
        // a theorem or a proof put on the page: declared in the preamble when it isn't (withPackages)
        if (need && (THEOREMS[env.replace('*', '')] || env === 'proof')) need.add('thm:' + env.replace('*', ''));
        return openSrc + inner + closeSrc;
    }
    if (tag === 'PRE') return '\\begin{verbatim}\n' + el.textContent.replace(/\n$/, '') + '\n\\end{verbatim}';
    if (tag === 'HR') return '\\noindent\\rule{\\linewidth}{0.4pt}';
    // a paragraph
    const text = inlineOf(el, state, need);
    if (!text) return '';
    const align = el.style && el.style.textAlign;
    const inside = el.parentNode && el.parentNode.style && el.parentNode.style.textAlign;
    if (align && align !== inside) {
        if (align === 'center') return '\\begin{center}\n' + text + '\n\\end{center}';
        if (align === 'right') return '\\begin{flushright}\n' + text + '\n\\end{flushright}';
        if (align === 'left' && inside) return '\\begin{flushleft}\n' + text + '\n\\end{flushleft}';
    }
    return text;
}

/** A rewritten block with the line breaks of the source it replaces: where a space of the new text falls
 *  between the same two words as a line break (and its indent) of the old, the line break comes back. People
 *  break their LaTeX into lines (a sentence a line, say) and an edit on the page shouldn't undo that. */
function keepLines(old, now) {
    const a = old.split(/(\s+)/), b = now.split(/(\s+)/);
    // words at even indices, the whitespace after each at the odd ones
    const wa = a.filter((_, i) => i % 2 === 0), wb = b.filter((_, i) => i % 2 === 0);
    const n = wa.length, m = wb.length;
    if (n * m > 4e6 || !/\n/.test(old)) return now;
    // the longest common run of words, by dynamic programming from the end
    const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
        L[i][j] = wa[i] === wb[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const match = new Int32Array(m).fill(-1);
    for (let i = 0, j = 0; i < n && j < m;) {
        if (wa[i] === wb[j]) { match[j] = i; i++; j++; }
        else if (L[i + 1][j] >= L[i][j + 1]) i++;
        else j++;
    }
    let out = '';
    for (let j = 0; j < m; j++) {
        out += wb[j];
        if (j === m - 1) break;
        let sep = b[2 * j + 1];
        const i = match[j];
        if (sep === ' ' && i >= 0 && match[j + 1] === i + 1 && /\n/.test(a[2 * i + 1] || '')) sep = a[2 * i + 1];
        out += sep;
    }
    return out;
}

function listOf(el, state, need, indent) {
    const own = el.dataset.env;
    const env = el.tagName === 'OL' ? (own === 'enumerate' ? own : 'enumerate') : (own === 'description' || own === 'itemize' ? own : 'itemize');
    const open = el.dataset.open || '';
    const lines = [indent + (open.startsWith('\\begin{' + env + '}') ? open : '\\begin{' + env + '}')];
    for (const li of el.children) {
        if (li.tagName !== 'LI') {
            if (li.tagName === 'UL' || li.tagName === 'OL') lines.push(listOf(li, state, need, indent + '  '));
            continue;
        }
        const parts = [], nested = [];
        let label = '';
        for (const c of li.childNodes) {
            if (c.nodeType === 1 && (c.tagName === 'UL' || c.tagName === 'OL')) nested.push(c);
            else if (c.nodeType === 1 && c.classList.contains('dn-item-label')) label = '[' + inlineOf(c, state, need) + ']';
            else parts.push(c);
        }
        const text = inlineRun(parts, state, need);
        if (!text && !nested.length) continue;
        lines.push(indent + '  \\item' + label + (text ? ' ' + text : ''));
        for (const n of nested) lines.push(listOf(n, state, need, indent + '  '));
    }
    lines.push(indent + '\\end{' + env + '}');
    return lines.join('\n');
}

function inlineOf(el, state, need) { return inlineRun(Array.from(el.childNodes), state, need); }

/** Inline nodes as LaTeX, tidied: spaces collapsed, no trailing line break. */
function inlineRun(nodes, state, need) {
    const ctx = { need: need || new Set(), prev: ' ' };
    let s = '';
    for (const n of nodes) s += inlineNode(n, state, ctx);
    s = s.replace(/^\s+/, '').replace(/(\s|\\\\\n?)+$/, '');
    return s;
}

const WRAPS = { B: 'textbf', STRONG: 'textbf', I: 'textit', EM: 'emph', U: 'underline', S: 'sout', STRIKE: 'sout',
    DEL: 'sout', SUP: 'textsuperscript', SUB: 'textsubscript', CODE: 'texttt', TT: 'texttt', KBD: 'texttt' };

function inlineNode(n, state, ctx) {
    if (n.nodeType === 3) return escapeText(n.data, ctx);
    if (n.nodeType !== 1) return '';
    // the page's own marks (a page break inside a paragraph) aren't the document's
    if (n.classList && n.classList.contains('dn-chrome')) return '';
    const tag = n.tagName;
    if (n.dataset && n.dataset.tex !== undefined && n.dataset.kind) { ctx.prev = 'x'; return n.dataset.tex; }
    if (tag === 'BR') { ctx.prev = ' '; return (n.dataset && n.dataset.tex) || '\\\\\n'; }
    if (tag === 'IMG' || tag === 'SCRIPT' || tag === 'STYLE') return '';
    if (n.classList && n.classList.contains('dn-tie')) {
        if (n.textContent === '\u00a0') { ctx.prev = '~'; return '~'; }
        return children(n, state, ctx);
    }
    const inner = () => children(n, state, ctx);
    const wrap = (cmd, body) => (body.trim() ? '\\' + cmd + '{' + body + '}' : body);
    if (n.dataset && n.dataset.decl && n.classList.contains('dn-size') === false && tag !== 'FONT') {
        const body = inner();
        return body.trim() ? '{' + n.dataset.decl + body + '}' : body;
    }
    if (n.classList && (n.classList.contains('dn-added') || n.classList.contains('dn-deleted') || n.classList.contains('dn-highlight'))) {
        ctx.need.add('changes');
        if (n.dataset.id) ctx.need.add('author:' + n.dataset.id);
        const cmd = n.classList.contains('dn-added') ? 'added' : n.classList.contains('dn-deleted') ? 'deleted' : 'highlight';
        const body = inner();
        return body || cmd === 'highlight' ? '\\' + cmd + changeOpts(n) + '{' + body + '}' : '';
    }
    if (n.classList && n.classList.contains('dn-replaced')) {
        ctx.need.add('changes');
        if (n.dataset.id) ctx.need.add('author:' + n.dataset.id);
        const ins = n.querySelector(':scope > ins'), del = n.querySelector(':scope > del');
        const a = ins ? children(ins, state, ctx) : '', b = del ? children(del, state, ctx) : '';
        if (!b) return a ? '\\added' + changeOpts(n) + '{' + a + '}' : '';
        if (!a) return '\\deleted' + changeOpts(n) + '{' + b + '}';
        return '\\replaced' + changeOpts(n) + '{' + a + '}{' + b + '}';
    }
    if (tag in WRAPS) {
        const cmd = WRAPS[tag];
        if (cmd === 'sout') ctx.need.add('ulem');
        return styled(n, wrap(cmd, inner()), ctx);
    }
    if (tag === 'SPAN' && n.classList.contains('dn-size')) {
        const body = inner();
        return body.trim() ? '{\\' + n.dataset.size + ' ' + body + '}' : body;
    }
    if (tag === 'SPAN' && n.dataset && n.dataset.cmd) return wrap(n.dataset.cmd, inner());
    if (tag === 'FONT') {
        let body = inner();
        const size = n.getAttribute('size');
        if (size && SIZE_NAMES[size] && body.trim()) body = '{\\' + SIZE_NAMES[size] + ' ' + body + '}';
        const face = (n.getAttribute('face') || '').toLowerCase();
        if (/mono|courier|typewriter/.test(face)) body = wrap('texttt', body);
        const color = n.getAttribute('color');
        if (color && body.trim()) {
            ctx.need.add('xcolor');
            if (n.dataset.color && cssColor(n.dataset.color, n.dataset.model || null) === color) {
                if (n.dataset.decl) return '{\\color' + (n.dataset.model ? '[' + n.dataset.model + ']' : '') + '{' + n.dataset.color + '}' + body + '}';
                return '\\textcolor' + (n.dataset.model ? '[' + n.dataset.model + ']' : '') + '{' + n.dataset.color + '}{' + body + '}';
            }
            return colorCommand(color, body);
        }
        return body;
    }
    if (tag === 'A') {
        ctx.need.add('hyperref');
        const href = n.getAttribute('href') || '';
        const text = n.textContent;
        if (n.dataset.url || text === href) return '\\url{' + href + '}';
        return '\\href{' + href.replace(/([%#])/g, '\\$1') + '}{' + inner() + '}';
    }
    if (tag === 'P' || tag === 'DIV' || tag === 'LI') {
        const body = inner();
        return body + ' ';
    }
    return styled(n, inner(), ctx);
}

/** The styles WebKit sometimes writes as CSS on a span (font-weight, ...) as LaTeX around `body`. */
function styled(n, body, ctx) {
    const st = n.style;
    if (!st || !body.trim()) return body;
    if (st.fontWeight === 'bold' || +st.fontWeight >= 600) body = '\\textbf{' + body + '}';
    if (st.fontStyle === 'italic') body = '\\textit{' + body + '}';
    const deco = (st.textDecoration || '') + ' ' + (st.textDecorationLine || '');
    if (/underline/.test(deco)) body = '\\underline{' + body + '}';
    if (/line-through/.test(deco)) { ctx.need.add('ulem'); body = '\\sout{' + body + '}'; }
    if (st.verticalAlign === 'super') body = '\\textsuperscript{' + body + '}';
    if (st.verticalAlign === 'sub') body = '\\textsubscript{' + body + '}';
    if (st.color && n.tagName === 'SPAN') { ctx.need.add('xcolor'); body = colorCommand(st.color, body); }
    return body;
}

function colorCommand(color, body) {
    const hex = hexOf(color);
    if (!hex) return body;
    for (const name in NAMED) if (hexOf(NAMED[name]) === hex) return '\\textcolor{' + name + '}{' + body + '}';
    return '\\textcolor[HTML]{' + hex + '}{' + body + '}';
}

function hexOf(c) {
    c = String(c).trim().toLowerCase();
    let m = /^#([0-9a-f]{3})$/.exec(c);
    if (m) return m[1].split('').map(x => x + x).join('').toUpperCase();
    m = /^#([0-9a-f]{6})$/.exec(c);
    if (m) return m[1].toUpperCase();
    m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c);
    if (m) return [m[1], m[2], m[3]].map(x => (+x).toString(16).padStart(2, '0')).join('').toUpperCase();
    if (NAMED[c]) return hexOf(NAMED[c]);
    return null;
}

function children(n, state, ctx) {
    let s = '';
    for (const c of n.childNodes) s += inlineNode(c, state, ctx);
    return s;
}

const ESCAPES = { '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', '&': '\\&', '%': '\\%', '$': '\\$', '#': '\\#',
    '_': '\\_', '^': '\\^{}', '~': '\\textasciitilde{}', '\u201c': '``', '\u201d': "''", '\u2018': '`', '\u2019': "'",
    '\u2013': '--', '\u2014': '---', '\u2009': '\\,', '\u00a0': ' ', '\u200b': '', '\ufeff': '' };

/** Page text as LaTeX: special characters escaped, curly quotes and dashes as LaTeX writes them, straight
 *  double quotes turned into `` and '' by where they stand. */
function escapeText(t, ctx) {
    let s = '';
    for (const ch of t) {
        if (ch === '"') {
            s += /[\s([{\u2014\u2013-]/.test(ctx.prev) ? '``' : "''";
        } else if (ch === ' ' || ch === '\u00a0' || ch === '\n' || ch === '\r' || ch === '\t') {
            if (ctx.prev === ' ' || ctx.prev === '\n') continue;
            s += ' '; ctx.prev = ' '; continue;
        } else if (ESCAPES[ch] !== undefined) s += ESCAPES[ch];
        else if (SYMBOL_SOURCE[ch] !== undefined) s += SYMBOL_SOURCE[ch];
        else s += ch;
        ctx.prev = ch;
    }
    return s;
}

/** The preamble with the packages the page's edits use (ulem, xcolor, hyperref) added when missing. */
function withPackages(pre, need, state) {
    const line = { ulem: '\\usepackage[normalem]{ulem}', xcolor: '\\usepackage{xcolor}', hyperref: '\\usepackage{hyperref}',
        changes: '\\usepackage{changes}' };
    const missing = [];
    // a tracked change by someone the preamble doesn't know yet: declare them (the user, from the app)
    const me = state && state.me;
    for (const x of need) {
        if (!x.startsWith('author:')) continue;
        const id = x.slice(7);
        if (new RegExp('\\\\definechangesauthor\\s*(\\[[^\\]]*\\])?\\s*\\{' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\}').test(pre)) continue;
        // the user, or someone whose edits came in from elsewhere (an agent, a co-author in Word)
        const other = state && state.authorNames && state.authorNames[id];
        const name = me && me.id === id ? me.name : other ? other.name : id;
        const color = me && me.id === id && me.color ? ', color=' + me.color : other && other.color ? ', color=' + other.color : '';
        line['author:' + id] = '\\definechangesauthor[name={' + name + '}' + color + ']{' + id + '}';
    }
    // theorems and proofs: amsthm, and \newtheorem for each kind not declared (classes such as llncs declare them)
    const declares = /\\documentclass\s*(\[[^\]]*\])?\s*\{(llncs|svjour3?|svmult|lipics[^}]*)\}/.test(pre);
    const thms = Array.from(need).filter(x => x.startsWith('thm:')).map(x => x.slice(4));
    if (thms.length && !declares) {
        if (!/\\(usepackage|RequirePackage)(\[[^\]]*\])?\{[^}]*\b(amsthm|ntheorem)\b/.test(pre) &&
            !/\\documentclass\s*(\[[^\]]*\])?\s*\{(amsart|amsbook|amsproc)\}/.test(pre)) missing.push('\\usepackage{amsthm}');
        for (const t of thms) {
            if (t === 'proof') continue;
            if (new RegExp('\\\\(newtheorem\\*?|declaretheorem)\\s*(\\[[^\\]]*\\])?\\s*\\{' + t + '\\}').test(pre)) continue;
            missing.push('\\newtheorem{' + t + '}{' + THEOREMS[t] + '}');
        }
    }
    for (const p of ['xcolor', 'ulem', 'hyperref', 'changes'].concat(Object.keys(line).filter(k => k.startsWith('author:')))) {
        if (p.startsWith('author:')) { if (line[p]) missing.push(line[p]); continue; }
        if (!need.has(p)) continue;
        const re = new RegExp('^[^%\\n]*\\\\(usepackage|RequirePackage)(\\[[^\\]]*\\])?\\{[^}]*\\b' + p + '\\b[^}]*\\}', 'm');
        if (!re.test(pre)) missing.push(line[p]);
    }
    if (!missing.length) return pre;
    // after the last \usepackage, else just before \begin{document}
    const re = /^[^%\n]*\\usepackage(\[[^\]]*\])?\{[^}]*\}[^\n]*$/gm;
    let m, at = -1;
    while ((m = re.exec(pre))) at = m.index + m[0].length;
    const add = missing.join('\n');
    if (at >= 0) return pre.slice(0, at) + '\n' + add + pre.slice(at);
    const b = pre.lastIndexOf('\\begin{document}');
    return pre.slice(0, b) + add + '\n' + pre.slice(b);
}

/** The block (element) of the page drawn from the source at offset `offset` of `file` (the main file when not given). */
function blockAt(rootEl, offset, file) {
    let best = null;
    const st = rootEl._dnState;
    const want = file || (st && st.doc.path) || '';
    for (const el of rootEl.querySelectorAll('[data-from]')) {
        if ((el.dataset.file || '') !== want) continue;
        const from = +el.dataset.from, to = +el.dataset.to;
        if (offset >= from && offset <= to && (!best || to - from <= +best.dataset.to - +best.dataset.from)) best = el;
    }
    return best;
}

/** Where in a block's source `src` a place on the page is: `before` and `after` are the page's text on either side of
 *  it, `fraction` how far through the block's text it is. A run of the words just before it (else just after it) is
 *  found in the source, the way it would be written there (spaces as any whitespace or ~, quotes and dashes as LaTeX
 *  writes them); of several, the one nearest the same fraction of the source. An offset into `src`. */
function sourceOffsetAt(src, before, after, fraction) {
    const guess = Math.round(Math.max(0, Math.min(1, fraction || 0)) * src.length);
    const pattern = text => text.split('').map(c => {
        if (/\s|\u00a0/.test(c)) return '[\\s~]+';
        if (c === '\u201c') return '(?:``|\u201c|")';
        if (c === '\u201d') return "(?:''|\u201d|\")";
        if (c === '\u2018') return "(?:`|\u2018)";
        if (c === '\u2019') return "(?:'|\u2019)";
        if (c === '\u2013') return '(?:--|\u2013)';
        if (c === '\u2014') return '(?:---|\u2014)';
        if (c === '%' || c === '$' || c === '&' || c === '#' || c === '_') return '\\\\?\\' + c;
        return c.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
    }).join('').replace(/(\[\\s~\]\+)+/g, '[\\s~]+');
    const nearest = (re, end) => {
        let best = null, m;
        re.lastIndex = 0;
        while ((m = re.exec(src))) {
            const at = end ? m.index + m[0].length : m.index;
            if (best === null || Math.abs(at - guess) < Math.abs(best - guess)) best = at;
            if (m[0].length === 0) re.lastIndex++;
        }
        return best;
    };
    // the words just before the place: as many as are found (a word broken by markup stops it)
    const tail = (before || '').replace(/\s+/g, ' ');
    for (const n of [40, 24, 14, 8, 4]) {
        if (tail.length < Math.min(n, 4)) break;
        const t = tail.slice(-n).replace(/^\S*\s/, n < tail.length ? '' : '$&');
        if (t.trim().length < 3) continue;
        const at = nearest(new RegExp(pattern(t), 'g'), true);
        if (at !== null) return at;
    }
    const head = (after || '').replace(/\s+/g, ' ');
    for (const n of [24, 14, 8, 4]) {
        const t = head.slice(0, n).replace(/\s\S*$/, n < head.length ? '' : '$&');
        if (t.trim().length < 3) continue;
        const at = nearest(new RegExp(pattern(t), 'g'), false);
        if (at !== null) return at;
    }
    return guess;
}

/** The other way: where on the page a place in a block's source is. `src` is the block's source and `at` the place
 *  in it; `text` is the block's text on the page. The plain words just after the place (else just before it) are
 *  looked for in the text, the one nearest the same fraction of it. An offset into `text`. */
function pageOffsetAt(text, src, at, end) {
    const guess = Math.round((src.length ? at / src.length : 0) * text.length);
    // the words LaTeX writes as they are shown: up to the next command, maths, brace or comment
    const plainOf = t => t.replace(/``/g, '\u201c').replace(/''/g, '\u201d').replace(/---/g, '\u2014').replace(/--/g, '\u2013')
        .replace(/~/g, ' ').replace(/\\([%$&#_])/g, '$1');
    const after = plainOf(src.slice(at, at + 80)).split(/[\\$%{}^]/)[0];
    const before = plainOf(src.slice(Math.max(0, at - 80), at)).split(/[\\$%{}^]/).pop();
    const pattern = t => t.trim().split(/\s+/).map(w => w.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&')).join('\\s+');
    const nearest = (needle, end) => {
        if (needle.trim().length < 3) return null;
        const re = new RegExp(pattern(needle), 'g');
        let best = null, m;
        while ((m = re.exec(text))) {
            const k = end ? m.index + m[0].length : m.index;
            if (best === null || Math.abs(k - guess) < Math.abs(best - guess)) best = k;
            if (!m[0].length) re.lastIndex++;
        }
        return best;
    };
    // whole words from the place on, or up to it (a place in the middle of a word keeps its part of it); the end of a
    // selection goes by the words before it, its start by those after it
    const fromAfter = () => {
        for (const n of [30, 16, 8]) {
            const t = after.replace(/^\s+/, '').slice(0, n).replace(/\s\S*$/, n < after.length ? '' : '$&');
            const k = nearest(t, false);
            if (k !== null) return k;
        }
        return null;
    };
    const fromBefore = () => {
        for (const n of [30, 16, 8]) {
            const t = before.replace(/\s+$/, '').slice(-n).replace(/^\S*\s/, n < before.length ? '' : '$&');
            const k = nearest(t, true);
            if (k !== null) return k;
        }
        return null;
    };
    const k = end ? (fromBefore() ?? fromAfter()) : (fromAfter() ?? fromBefore());
    if (k !== null) return k;
    return Math.max(0, Math.min(text.length, guess));
}

root.DNLatex = { sourceOffsetAt, pageOffsetAt, parse, parseBlocks, parseInline, render, renderFragment, inlineFragment, serialize, serializeFiles, number, drawMath,
    mathOf, blockAt, escapeText, canonize, specTokens, withWidth, sizeGraphic, parseBib, referenceText, authorShort, plain,
    parseOpts,
    withPackages, cssColor, hexOf };
if (typeof module !== 'undefined') module.exports = root.DNLatex;
})(typeof window !== 'undefined' ? window : globalThis);
