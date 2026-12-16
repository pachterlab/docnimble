/* The document's format: what the typeset PDF looks like, read from the document class, its options and the
 * preamble, so the page can be drawn the same way (the paper and its margins, one or two columns, the fonts and
 * their sizes, and how headings, the title, the abstract, captions and the references are set).
 *
 * formatOf(pre, classes) reads it. `classes` has the text of the project's own .cls and .sty files by name (a class
 * such as bioRxiv's is often kept next to the document); a class from TeX Live is known by a profile here
 * (IEEEtran, revtex, acmart, ...). Nothing is typeset: the class and the preamble are read for the commands that
 * set the look (geometry, font packages, \titleformat, \@maketitle, \captionsetup, ...), the last one winning, as in
 * LaTeX. What isn't found keeps the standard article's look.
 *
 * formatCss(f) turns it into the page's stylesheet. Lengths are in TeX points times var(--pt), the pixels a point
 * takes on screen, which the page sets so the paper fits the pane.
 *
 * Runs in the app's page and under Node for the tests.
 */
(function (root) {
'use strict';

// --- lengths and sizes -----------------------------------------------------------------------------------------

const UNIT = { pt: 1, bp: 72.27 / 72, in: 72.27, cm: 72.27 / 2.54, mm: 72.27 / 25.4, pc: 12, dd: 1238 / 1157, cc: 14856 / 1157, px: 72.27 / 96, sp: 1 / 65536 };

/** A TeX length ("1in", "38.5pt", "7mm", "0.75\paperwidth") in points, or null. */
function dim(s, rel) {
    if (s === undefined || s === null) return null;
    const m = /^\s*(-?[\d.]*)\s*(pt|bp|in|cm|mm|pc|dd|cc|px|sp|em|ex|\\paperwidth|\\textwidth|\\linewidth|\\columnwidth)\b/.exec(String(s));
    if (!m) return null;
    const n = m[1] === '' || m[1] === '-' ? (m[1] === '-' ? -1 : 1) : parseFloat(m[1]);
    if (isNaN(n)) return null;
    if (m[2] === 'em') return n * 10;
    if (m[2] === 'ex') return n * 4.3;
    if (m[2].startsWith('\\')) return rel ? n * rel : null;
    return n * UNIT[m[2]];
}

const PAPERS = {
    letterpaper: [8.5 * 72.27, 11 * 72.27], a4paper: [210 * UNIT.mm, 297 * UNIT.mm], a5paper: [148 * UNIT.mm, 210 * UNIT.mm],
    b5paper: [176 * UNIT.mm, 250 * UNIT.mm], legalpaper: [8.5 * 72.27, 14 * 72.27], executivepaper: [7.25 * 72.27, 10.5 * 72.27],
    a4: [210 * UNIT.mm, 297 * UNIT.mm], letter: [8.5 * 72.27, 11 * 72.27],
};

// LaTeX's sizes for each base size (size10.clo, size11.clo, size12.clo; 9pt and 8pt as acmart and extarticle set them)
const SIZES = {
    8: { tiny: 5, scriptsize: 5, footnotesize: 6, small: 7, normalsize: 8, large: 9, Large: 10, LARGE: 12, huge: 14.4, Huge: 17.28 },
    9: { tiny: 5, scriptsize: 6, footnotesize: 7, small: 8, normalsize: 9, large: 10, Large: 12, LARGE: 14.4, huge: 17.28, Huge: 20.74 },
    10: { tiny: 5, scriptsize: 7, footnotesize: 8, small: 9, normalsize: 10, large: 12, Large: 14.4, LARGE: 17.28, huge: 20.74, Huge: 24.88 },
    11: { tiny: 6, scriptsize: 8, footnotesize: 9, small: 10, normalsize: 10.95, large: 12, Large: 14.4, LARGE: 17.28, huge: 20.74, Huge: 24.88 },
    12: { tiny: 6, scriptsize: 8, footnotesize: 10, small: 10.95, normalsize: 12, large: 14.4, Large: 17.28, LARGE: 20.74, huge: 24.88, Huge: 24.88 },
};
// \baselineskip over the size, for each base size
const LEADING = { 8: 9.5 / 8, 9: 10.5 / 9, 10: 1.2, 11: 13.6 / 10.95, 12: 14.5 / 12 };

// the typefaces font packages choose: [family, Mac font shown for it]
const SERIF_PACKAGES = {
    times: 'Times', mathptmx: 'Times', newtxtext: 'Times', ptm: 'Times', txfonts: 'Times', tgtermes: 'Times', newtx: 'Times',
    stix: 'STIX Two Text', stix2: 'STIX Two Text',
    palatino: 'Palatino', mathpazo: 'Palatino', newpxtext: 'Palatino', pxfonts: 'Palatino', tgpagella: 'Palatino',
    charter: 'Charter', XCharter: 'Charter', bera: 'Charter',
    libertine: 'Linux Libertine O', libertinus: 'Libertinus Serif', 'libertinus-type1': 'Libertinus Serif', libertineotf: 'Linux Libertine O',
    fourier: 'Utopia', utopia: 'Utopia', bookman: 'Bookman', tgbonum: 'Bookman', newcent: 'New Century Schoolbook',
    tgschola: 'New Century Schoolbook', garamond: 'Garamond', ebgaramond: 'EB Garamond', 'ebgaramond-maths': 'EB Garamond',
    baskervald: 'Baskerville', baskervillef: 'Baskerville', lmodern: '', kpfonts: '', cmbright: '', mlmodern: '',
};
const SANS_PACKAGES = { helvet: 'Helvetica', tgheros: 'Helvetica', avant: 'Avant Garde', tgadventor: 'Avant Garde',
    times: 'Helvetica', mathptmx: 'Helvetica', newtxtext: 'Helvetica', biolinum: 'Linux Biolinum O', libertine: 'Linux Biolinum O',
    libertinus: 'Libertinus Sans', 'libertinus-type1': 'Libertinus Sans', sourcesanspro: 'Source Sans Pro', opensans: 'Open Sans',
    roboto: 'Roboto', cmbright: '', lmodern: '' };
const MONO_PACKAGES = { courier: 'Courier', times: 'Courier', mathptmx: 'Courier', inconsolata: 'Inconsolata', zi4: 'Inconsolata',
    beramono: 'Menlo', sourcecodepro: 'Source Code Pro', lmodern: '' };

// --- reading the class and the preamble ----------------------------------------------------------------------------

/** The text without its comments (a % not escaped, to the end of the line). */
function stripComments(s) {
    return s.replace(/(^|[^\\])%.*$/gm, '$1');
}

/** The {...} group opening at i: {inner, end}. */
function group(s, i) {
    let depth = 0;
    for (let k = i; k < s.length; k++) {
        const c = s[k];
        if (c === '\\') { k++; continue; }
        if (c === '{') depth++;
        else if (c === '}' && --depth === 0) return { inner: s.slice(i + 1, k), end: k + 1 };
    }
    return { inner: s.slice(i + 1), end: s.length };
}

/** The arguments after i, up to `max`: [{t: '{' or '[', v}], and where they end. */
function args(s, i, max) {
    const out = [];
    while (out.length < (max || 9)) {
        let j = i;
        while (j < s.length && /\s/.test(s[j])) j++;
        if (s[j] === '{') { const g = group(s, j); out.push({ t: '{', v: g.inner }); i = g.end; }
        else if (s[j] === '[') {
            const e = s.indexOf(']', j);
            if (e < 0) break;
            out.push({ t: '[', v: s.slice(j + 1, e) }); i = e + 1;
        } else break;
    }
    return { args: out, end: i };
}

/** key=value options: {key: value}, a bare key as true. Values in braces kept whole. */
function options(s) {
    const out = {};
    let depth = 0, cur = '';
    const parts = [];
    for (const c of s || '') {
        if (c === '{') depth++;
        if (c === '}') depth--;
        if (c === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
        cur += c;
    }
    parts.push(cur);
    for (let p of parts) {
        p = p.trim();
        if (!p) continue;
        const k = p.indexOf('=');
        if (k < 0) { out[p] = true; continue; }
        let v = p.slice(k + 1).trim();
        if (v.startsWith('{') && v.endsWith('}')) v = v.slice(1, -1);
        out[p.slice(0, k).trim()] = v;
    }
    return out;
}

/** Every \usepackage / \RequirePackage: [{opts, names, at}]. */
function packagesOf(s) {
    const out = [];
    const re = /\\(?:usepackage|RequirePackage)\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/g;
    let m;
    while ((m = re.exec(s))) out.push({ opts: m[1] || '', names: m[2].split(',').map(x => x.trim()).filter(Boolean), at: m.index });
    return out;
}

/** The body of a macro the text defines (\newcommand, \renewcommand, \def, \providecommand): {name: body}. */
function macrosOf(s) {
    const out = {};
    const re = /\\(?:renew|provide|new)command\*?\s*|\\[gex]?def\s*/g;
    let m;
    while ((m = re.exec(s))) {
        let i = re.lastIndex, name = null;
        if (s[i] === '{') { const g = group(s, i); name = g.inner.trim(); i = g.end; }
        else { const n = /^\\[A-Za-z@]+/.exec(s.slice(i)); if (n) { name = n[0]; i += n[0].length; } }
        if (!name || !name.startsWith('\\')) continue;
        // skip [n] and parameter text (#1#2) to the body
        while (i < s.length && s[i] !== '{') {
            if (s[i] === '[') { const e = s.indexOf(']', i); if (e < 0) break; i = e + 1; continue; }
            if (/[#\d\s]/.test(s[i])) { i++; continue; }
            break;
        }
        if (s[i] !== '{') continue;
        const g = group(s, i);
        out[name] = g.inner;
        re.lastIndex = g.end;
    }
    return out;
}

/** The font a run of LaTeX font commands selects: {family, size (pt), lead (ratio), bold, italic, caps, upper,
 *  align}. `base` is the size table; `macros` expands a class's own font macros (\Authfont, \absfont). */
function fontOf(code, sizes, macros, depth) {
    const f = {};
    if (!code) return f;
    depth = depth || 0;
    const re = /\\([A-Za-z@]+)\*?|\{|\}/g;
    let m;
    while ((m = re.exec(code))) {
        const c = m[1];
        if (!c) continue;
        switch (c) {
        case 'normalfont': delete f.family; f.bold = false; f.italic = false; f.caps = false; break;
        case 'sffamily': case 'sf': case 'textsf': f.family = 'sans'; break;
        case 'rmfamily': case 'rm': case 'textrm': f.family = 'serif'; break;
        case 'ttfamily': case 'tt': case 'texttt': f.family = 'mono'; break;
        case 'bfseries': case 'bf': case 'textbf': case 'boldmath': f.bold = true; break;
        case 'mdseries': case 'textmd': f.bold = false; break;
        case 'itshape': case 'it': case 'slshape': case 'sl': case 'textit': case 'textsl': case 'em': case 'emph': f.italic = true; break;
        case 'upshape': case 'textup': f.italic = false; break;
        case 'scshape': case 'sc': case 'textsc': f.caps = true; break;
        case 'MakeUppercase': case 'uppercase': f.upper = true; break;
        case 'centering': case 'center': f.align = 'center'; break;
        case 'raggedright': case 'flushleft': f.align = 'left'; break;
        case 'raggedleft': case 'flushright': f.align = 'right'; break;
        case 'fontfamily': {
            const a = args(code, re.lastIndex, 1);
            const v = a.args[0] ? a.args[0].v : '';
            if (/^(lmss|cmss|phv|pag|qhv|ua1|fvs|cmbr)$/.test(v)) f.family = 'sans';
            else if (/^(lmtt|cmtt|pcr|qcr|fvm)$/.test(v)) f.family = 'mono';
            else if (v) f.family = 'serif';
            re.lastIndex = a.end;
            break;
        }
        case 'fontsize': {
            const a = args(code, re.lastIndex, 2);
            const size = a.args[0] && dim(/^[\d.]+$/.test(a.args[0].v.trim()) ? a.args[0].v + 'pt' : a.args[0].v);
            const skip = a.args[1] && dim(/^[\d.]+$/.test(a.args[1].v.trim()) ? a.args[1].v + 'pt' : a.args[1].v);
            if (size) { f.size = size; if (skip) f.lead = skip / size; }
            re.lastIndex = a.end;
            break;
        }
        default:
            if (sizes[c] !== undefined) { f.size = sizes[c]; delete f.lead; }
            else if (macros && macros['\\' + c] !== undefined && depth < 3) Object.assign(f, fontOf(macros['\\' + c], sizes, macros, depth + 1));
        }
    }
    return f;
}

/** The standard article's look at a base size: what a class or the preamble doesn't change. */
function articleFormat(size) {
    const s = SIZES[size] || SIZES[10];
    return {
        cls: 'article', size, paper: PAPERS.letterpaper.slice(), columns: 1, columnsep: 10, twoside: false,
        textwidth: null, left: null, top: 1.5 * 72.27, bottom: 1.5 * 72.27,
        lead: LEADING[size] || 1.2, stretch: 1, parindent: null, parskip: 0, ragged: false,
        fonts: { serif: '', sans: '', mono: '', body: 'serif' },
        headings: {
            part: { size: s.huge, bold: true, before: 4, after: 3 },
            chapter: { size: s.Huge, bold: true, before: 4, after: 3 },
            section: { size: s.Large, bold: true, before: 3.5, after: 2.3 },
            subsection: { size: s.large, bold: true, before: 3.25, after: 1.5 },
            subsubsection: { size: s.normalsize, bold: true, before: 3.25, after: 1.5 },
            paragraph: { size: s.normalsize, bold: true, before: 3.25, runin: true },
            subparagraph: { size: s.normalsize, bold: true, before: 3.25, runin: true },
        },
        title: { size: s.LARGE, align: 'center' },
        author: { size: s.large },
        date: { size: s.large },
        spanTitle: true,
        abstract: { size: s.small, heading: true, headingStyle: { bold: true, size: s.small, align: 'center' }, indent: 2.5 * s.small },
        keywords: { heading: true },
        caption: { size: s.normalsize, label: { }, sep: ': ', figure: 'Figure', table: 'Table' },
        bib: { size: s.normalsize },
        known: false,
    };
}

// Classes from TeX Live, by what they set (their own .cls is not in the project to read).
const PROFILES = {
    IEEEtran(f, o) {
        const conf = !!o.conference;
        f.size = o['9pt'] ? 9 : o['11pt'] ? 11 : o['12pt'] ? 12 : 10;
        const s = SIZES[f.size];
        f.columns = o.onecolumn ? 1 : 2; f.textwidth = 516; f.columnsep = 12; f.top = 54; f.bottom = 54;
        f.fonts.serif = 'Times'; f.fonts.sans = 'Helvetica'; f.fonts.mono = 'Courier';
        f.parindent = 1 * f.size;
        f.headings.section = { size: s.normalsize, caps: true, align: 'center', before: 1.5, after: 1, numStyle: 'roman' };
        f.headings.subsection = { size: s.normalsize, italic: true, before: 1, after: 0.5, numStyle: 'alpha' };
        f.headings.subsubsection = { size: s.normalsize, italic: true, runin: true, before: 1 };
        f.title = { size: conf ? s.Huge : 24, align: 'center' };
        f.author = { size: s.normalsize };
        f.abstract = { size: s.small, bold: true, heading: false, prefix: 'Abstract—', prefixStyle: { bold: true, italic: true }, indent: 0 };
        f.keywords = { heading: false, prefix: 'Index Terms—', prefixStyle: { bold: true, italic: true }, bold: true, size: s.small };
        f.caption = { size: s.footnotesize, label: {}, sep: '. ', figure: 'Fig.', table: 'TABLE' };
        f.bib = { size: s.footnotesize };
    },
    revtex4(f, o) {
        const pre = !!o.preprint;
        f.size = o['12pt'] || pre ? 12 : o['11pt'] ? 11 : 10;
        const s = SIZES[f.size];
        f.columns = o.reprint || o.twocolumn ? 2 : 1;
        f.textwidth = f.columns === 2 ? 510 : 6.5 * 72.27;
        f.columnsep = 18; f.top = 54; f.bottom = 54;
        f.headings.section = { size: s.small, bold: true, upper: true, align: 'center', before: 2, after: 1, numStyle: 'roman' };
        f.headings.subsection = { size: s.small, bold: true, align: 'center', before: 2, after: 1, numStyle: 'alpha' };
        f.headings.subsubsection = { size: s.small, italic: true, align: 'center', before: 2, after: 1 };
        f.title = { size: s.large, bold: true, align: 'center' };
        f.author = { size: s.small };
        f.abstract = { size: s.small, heading: false, indent: 3 * s.small, span: f.columns === 2 };
        f.caption = { size: s.small, label: {}, sep: '. ', figure: 'FIG.', table: 'TABLE' };
        f.bib = { size: s.small };
        f.lead = pre ? 1.66 : f.lead;
    },
    acmart(f, o) {
        const sig = /sigconf|sigplan|sigchi/.test(Object.keys(o).join(' ')) || !Object.keys(o).some(k => /^(acmsmall|acmlarge|acmtog|manuscript)$/.test(k));
        f.size = sig ? 9 : 10;
        const s = SIZES[f.size];
        f.columns = sig ? 2 : 1;
        f.textwidth = sig ? 506 : 0.8 * 72.27 * 6.75;
        f.columnsep = 24; f.top = 57; f.bottom = 64;
        f.fonts.serif = 'Linux Libertine O'; f.fonts.sans = 'Linux Biolinum O'; f.fonts.mono = 'Inconsolata';
        f.parindent = 10;
        f.headings.section = { size: s.large, bold: true, upper: sig, before: 2, after: 1 };
        f.headings.subsection = { size: s.normalsize, bold: true, before: 2, after: 1 };
        f.headings.subsubsection = { size: s.normalsize, italic: true, before: 2, after: 1 };
        f.headings.paragraph = { size: s.normalsize, italic: true, runin: true, before: 2 };
        f.title = { size: s.Huge, bold: true, family: 'sans', align: sig ? 'center' : 'left' };
        f.author = { size: s.large, family: 'sans' };
        f.abstract = { size: s.normalsize, heading: !sig, headingStyle: { bold: true, family: 'sans' }, indent: 0, span: sig };
        f.caption = { size: s.small, label: { bold: true }, sep: '. ', figure: 'Figure', table: 'Table' };
        f.bib = { size: s.footnotesize };
    },
    elsarticle(f, o) {
        f.size = o['12pt'] ? 12 : o['11pt'] ? 11 : 10;
        const s = SIZES[f.size];
        f.columns = o['5p'] || o.twocolumn ? 2 : 1;
        f.paper = PAPERS.a4paper.slice();
        f.textwidth = o.preprint ? 360 : f.columns === 2 ? 522 : 397;
        f.columnsep = 18;
        if (o.preprint) f.stretch = 1.2;
        f.headings.section = { size: s.normalsize, bold: true, before: 2, after: 1 };
        f.headings.subsection = { size: s.normalsize, italic: true, before: 2, after: 1 };
        f.title = { size: s.Large, align: 'center' };
        f.abstract = { size: s.normalsize, heading: true, headingStyle: { bold: true }, indent: 0, rule: true };
        f.caption = { size: s.small, label: {}, sep: '. ', figure: 'Figure', table: 'Table' };
    },
    amsart(f, o) {
        f.size = o['12pt'] ? 12 : o['11pt'] ? 11 : 10;
        const s = SIZES[f.size];
        f.textwidth = 30 * 12; f.top = 72; f.bottom = 72;
        f.parindent = 12;
        f.headings.section = { size: s.normalsize, caps: true, align: 'center', before: 2, after: 1, numSuffix: '. ' };
        f.headings.subsection = { size: s.normalsize, bold: true, runin: true, before: 1.5, numSuffix: '. ' };
        f.headings.subsubsection = { size: s.normalsize, italic: true, runin: true, before: 1.5, numSuffix: '. ' };
        f.title = { size: s.normalsize, bold: true, upper: true, align: 'center' };
        f.author = { size: s.small, upper: true };
        f.abstract = { size: s.small, heading: false, prefix: 'Abstract. ', prefixStyle: { caps: true }, indent: 3 * s.small };
        f.caption = { size: s.small, label: { caps: true }, sep: '. ', figure: 'Figure', table: 'Table' };
        f.bib = { size: s.small };
    },
    llncs(f, o) {
        f.size = 10;
        const s = SIZES[10];
        f.textwidth = 12.2 * UNIT.cm; f.top = 3 * 72.27 / 2.54 * 2; f.parindent = 15;
        f.headings.section = { size: s.large, bold: true, before: 2, after: 1 };
        f.headings.subsection = { size: s.normalsize, bold: true, before: 2, after: 1 };
        f.headings.subsubsection = { size: s.normalsize, bold: true, runin: true, before: 1.5 };
        f.headings.paragraph = { size: s.normalsize, italic: true, runin: true, before: 1.5 };
        f.title = { size: s.LARGE, bold: true, align: 'center' };
        f.author = { size: s.normalsize };
        f.abstract = { size: s.small, heading: false, prefix: 'Abstract. ', prefixStyle: { bold: true }, indent: 25 };
        f.keywords = { heading: false, prefix: 'Keywords: ', prefixStyle: { bold: true }, size: s.small };
        f.caption = { size: s.small, label: { bold: true }, sep: '. ', figure: 'Fig.', table: 'Table' };
        f.bib = { size: s.small };
    },
    amsbook(f, o) { PROFILES.amsart(f, o); },
    amsproc(f, o) { PROFILES.amsart(f, o); },
    svjour3(f, o) { PROFILES.llncs(f, o); f.columns = o.twocolumn ? 2 : 1; f.textwidth = f.columns === 2 ? 487 : 347; },
    report(f) { f.cls = 'report'; },
    book(f) { f.cls = 'book'; f.twoside = true; },
    scrartcl(f) { const s = SIZES[f.size]; for (const k of ['section', 'subsection', 'subsubsection', 'paragraph']) f.headings[k].family = 'sans';
        f.title = { size: s.huge, family: 'sans', bold: true, align: 'center' }; f.caption.label = {}; },
    scrreprt(f) { PROFILES.scrartcl(f); },
    scrbook(f) { PROFILES.scrartcl(f); f.twoside = true; },
    memoir(f) { f.cls = 'memoir'; },
    extarticle(f) { },
};
PROFILES['revtex4-1'] = PROFILES['revtex4-2'] = PROFILES.revtex4;
PROFILES.svjour = PROFILES.svjour3;
// classes that are slides or letters: not a page of text, left as the page draws them
const NOT_PAGES = new Set(['beamer', 'letter', 'standalone', 'tikzposter', 'a0poster', 'baposter', 'moderncv']);

/** The format of a document: its class (and options) and preamble, with the project's own class and style files.
 *  Returns null for slides, letters and posters. */
function formatOf(pre, classes) {
    classes = classes || {};
    const p = stripComments(pre || '');
    const dc = /\\documentclass\s*(?:\[([^\]]*)\])?\s*\{([^}]+)\}/.exec(p);
    const cls = dc ? dc[2].trim() : 'article';
    if (NOT_PAGES.has(cls)) return null;
    const docOpts = options(dc && dc[1] || '');
    const own = classes[cls] !== undefined ? stripComments(classes[cls]) : null;

    // the class this one is built on (\LoadClass), and the options it gives it
    let baseCls = cls, baseOpts = {};
    if (own !== null) {
        const lc = /\\LoadClass(?:WithOptions)?\s*(?:\[([^\]]*)\])?\s*\{([^}]+)\}/.exec(own);
        baseCls = lc ? lc[2].trim() : 'article';
        baseOpts = options(lc && lc[1] || '');
        // the class's own defaults (\ExecuteOptions) and what it passes on to its base
        const ex = /\\ExecuteOptions\s*\{([^}]*)\}/.exec(own);
        if (ex) for (const k of Object.keys(options(ex[1]))) if (/^(\d+pt|twocolumn|onecolumn|a4paper|letterpaper)$/.test(k)) baseOpts[k] = true;
        const pass = /\\PassOptionsToClass\s*\{([^}]*)\}\s*\{[^}]*\}/g;
        let m;
        while ((m = pass.exec(own))) Object.assign(baseOpts, options(m[1]));
    }
    const opts = Object.assign({}, baseOpts, docOpts);
    const sizeOpt = Object.keys(opts).map(k => /^(\d+)pt$/.exec(k)).filter(Boolean).map(m => +m[1]).pop();
    const f = articleFormat(SIZES[sizeOpt] ? sizeOpt : 10);
    f.cls = cls;
    const profile = PROFILES[cls] || (own !== null && PROFILES[baseCls]);
    if (profile) { profile(f, opts); f.known = !!PROFILES[cls]; }
    for (const [k, v] of Object.entries(PAPERS)) if (opts[k] && k.endsWith('paper')) f.paper = v.slice();
    if (opts.twocolumn) f.columns = 2;
    if (opts.twoside) f.twoside = true;

    // what the class's own file sets, then the project's style files the preamble loads, then the preamble
    const texts = [];
    if (own !== null) texts.push(own);
    for (const pk of packagesOf(p)) for (const n of pk.names) if (classes[n] !== undefined && n !== cls) texts.push(stripComments(classes[n]));
    texts.push(p);
    const macros = {};
    for (const t of texts) Object.assign(macros, macrosOf(t));
    for (const t of texts) read(f, t, macros, t === own);
    if (opts.onecolumn && !opts.twocolumn) f.columns = 1;
    if (docOpts.twocolumn) f.columns = 2;
    layout(f);
    return f;
}

/** Apply what one file (a class, a style file or the preamble) sets, in the order written. */
function read(f, t, macros, isClass) {
    const S = () => SIZES[f.size] || SIZES[10];
    const events = [];
    const at = (re, fn) => { let m; re.lastIndex = 0; while ((m = re.exec(t))) events.push({ i: m.index, m, fn, end: re.lastIndex }); };

    // packages: fonts, geometry, caption, parskip, setspace
    for (const pk of packagesOf(t)) events.push({ i: pk.at, fn: () => {
        for (const n of pk.names) {
            if (SERIF_PACKAGES[n] !== undefined) f.fonts.serif = SERIF_PACKAGES[n];
            if (SANS_PACKAGES[n] !== undefined) f.fonts.sans = SANS_PACKAGES[n];
            if (MONO_PACKAGES[n] !== undefined) f.fonts.mono = MONO_PACKAGES[n];
            if (n === 'helvet' && /\bscaled/.test(pk.opts)) f.fonts.sansScale = 0.95;
            if (n === 'geometry') geometry(f, options(pk.opts));
            if (n === 'caption' || n === 'subcaption') caption(f, options(pk.opts), macros);
            if (n === 'parskip') { f.parindent = 0; f.parskip = 0.5; }
            if (n === 'cmbright') f.fonts.body = 'sans';
            if (n === 'fullpage') { f.textwidth = f.paper[0] - 2 * 72.27; f.left = 72.27; f.top = 72.27; f.bottom = 72.27; }
        }
    } });
    at(/\\geometry\s*\{/g, (m, end) => geometry(f, options(group(t, end - 1).inner)));
    at(/\\newgeometry\s*\{/g, (m, end) => geometry(f, options(group(t, end - 1).inner)));
    at(/\\captionsetup\*?\s*(?:\[[^\]]*\])?\s*\{/g, (m, end) => caption(f, options(group(t, end - 1).inner), macros));
    // \setlength{\columnsep}{7mm}, \columnsep 7mm, \parindent=0pt
    at(/(?:\\setlength\s*\{?\s*)?\\(columnsep|parindent|parskip|textwidth|oddsidemargin|evensidemargin)\s*\}?\s*(=\s*)?(\{[^}]*\}|-?[\d.]+\s*[a-z]{2}|\\z@)/g, m => {
        if (insideDefinition(t, m.index)) return;
        const v = m[3] === '\\z@' ? 0 : dim(m[3].replace(/[{}]/g, ''), f.textwidth || null);
        if (v === null) return;
        if (m[1] === 'columnsep') f.columnsep = v;
        else if (m[1] === 'parindent') f.parindent = v;
        else if (m[1] === 'parskip') f.parskip = v / (f.size || 10);
        else if (m[1] === 'textwidth') f.textwidth = v;
        else if (m[1] === 'oddsidemargin') f.oddside = v;
    });
    // columns: a class that sets \twocolumn for the whole document, or \onecolumn
    at(/\\(twocolumn|onecolumn)\b(?!\s*\[)/g, m => {
        // inside a definition (\maketitle's \twocolumn[...]) it isn't the document's
        const before = t.slice(Math.max(0, m.index - 400), m.index);
        if (/\\if@\w*twocolumn\s*$/.test(before.trim()) || /\\(def|newcommand|renewcommand)[^\n]*$/.test(before)) return;
        if (isClass && insideDefinition(t, m.index)) return;
        f.columns = m[1] === 'twocolumn' ? 2 : 1;
    });
    // the body in sans serif, the line spacing
    at(/\\renewcommand\s*\{?\\familydefault\}?\s*\{\\(sfdefault|rmdefault|ttdefault)\}/g, m => { f.fonts.body = m[1] === 'sfdefault' ? 'sans' : m[1] === 'ttdefault' ? 'mono' : 'serif'; });
    at(/\\setmainfont\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g, m => { f.fonts.serif = m[1].trim(); f.fonts.body = 'serif'; f.fontspec = true; });
    at(/\\setsansfont\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g, m => { f.fonts.sans = m[1].trim(); });
    at(/\\setmonofont\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g, m => { f.fonts.mono = m[1].trim(); });
    at(/\\(doublespacing|onehalfspacing|singlespacing)\b/g, m => { if (!insideDefinition(t, m.index)) f.stretch = m[1] === 'doublespacing' ? 5 / 3 : m[1] === 'onehalfspacing' ? 1.25 : 1; });
    at(/\\(?:setstretch|linespread)\s*\{([\d.]+)\}/g, m => { if (!insideDefinition(t, m.index)) f.stretch = parseFloat(m[1]) || 1; });
    at(/\\(?:renewcommand|def)\s*\{?\\baselinestretch\}?\s*\{([\d.]+)\}/g, m => { f.stretch = parseFloat(m[1]) || 1; });
    at(/\\raggedright\b/g, m => { if (!insideDefinition(t, m.index) && !isClass) f.ragged = true; });

    // headings: titlesec's \titleformat, \@startsection, sectsty
    at(/\\titleformat\*?\s*\{/g, (m, end) => {
        const g = group(t, end - 1);
        const name = /\\(\w+)/.exec(g.inner);
        if (!name || !f.headings[name[1]]) return;
        let i = g.end;
        while (/\s/.test(t[i])) i++;
        let shape = '';
        if (t[i] === '[') { const e = t.indexOf(']', i); shape = t.slice(i + 1, e).trim(); i = e + 1; }
        while (/\s/.test(t[i])) i++;
        if (t[i] !== '{') return;
        const fmt = group(t, i);
        // \titleformat*{\section}{format} has only the format; the full form has the label and the text after it
        const rest = args(t, fmt.end, 4).args.filter(a => a.t === '{').map(a => a.v);
        heading(f, name[1], fmt.inner, shape === 'runin', macros, S(), rest);
    });
    at(/\\(?:re)?newcommand\s*\{?\\(section|subsection|subsubsection|paragraph)\}?\s*\{\s*\\@startsection\s*\{/g, (m, end) => {
        const a = args(t, end - 1, 6).args.map(x => x.v);
        if (a.length < 6) return;
        const after = dim(a[4]);
        heading(f, m[1], a[5], after !== null && after < 0, macros, S());
    });
    at(/\\def\\(section|subsection|subsubsection|paragraph)\s*\{\s*\\@startsection\s*\{/g, (m, end) => {
        const a = args(t, end - 1, 6).args.map(x => x.v);
        if (a.length < 6) return;
        const after = dim(a[4]);
        heading(f, m[1], a[5], after !== null && after < 0, macros, S());
    });
    at(/\\(allsectionsfont|sectionfont|subsectionfont|subsubsectionfont|paragraphfont)\s*\{/g, (m, end) => {
        const code = group(t, end - 1).inner;
        const which = m[1] === 'allsectionsfont' ? ['section', 'subsection', 'subsubsection', 'paragraph'] : [m[1].replace(/font$/, '')];
        for (const w of which) Object.assign(f.headings[w], style(fontOf(code, S(), macros)));
    });

    // the title: what \@maketitle sets \@title, \@author and \@date in
    at(/\\(?:def|gdef)\\@maketitle\s*\{|\\renewcommand\*?\s*\{?\\@maketitle\}?\s*\{/g, (m, end) => {
        const body = group(t, end - 1).inner;
        titleParts(f, body, macros, S());
    });
    // authblk's fonts for the authors
    at(/\\renewcommand\*?\s*\{?\\Authfont\}?\s*\{/g, (m, end) => {
        f.authfont = style(fontOf(group(t, end - 1).inner, S(), macros));
    });

    // the abstract and the keywords: \def\abstract{...} or \renewenvironment{abstract}{...}{...}
    at(/\\def\\(abstract|keywords)\s*\{|\\(?:re)?newenvironment\s*\{(abstract|keywords)\}\s*(?:\[[^\]]*\])?\s*\{/g, (m, end) => {
        const which = m[1] || m[2];
        const code = group(t, end - 1).inner;
        const st = style(fontOf(code.replace(/\\if[A-Za-z@]*\s*(.*?)\\else.*?\\fi/s, '$1'), S(), macros));
        const shows = /\\abstractname|\bAbstract\b|\\keywordsname|\bKey ?words\b|Index Terms/.test(code);
        if (which === 'abstract') f.abstract = Object.assign({ heading: shows, indent: /quotation|quote|\\list|\\leftskip|\\leftmargin/.test(code) ? 2.5 * S().small : 0 },
            st, shows ? { headingStyle: { bold: true, size: st.size, align: /\\centering|center/.test(code) ? 'center' : undefined } } : {});
        else f.keywords = Object.assign({ heading: shows }, st);
    });
    // the references' font (natbib's \bibfont)
    at(/\\renewcommand\*?\s*\{?\\bibfont\}?\s*\{/g, (m, end) => { f.bib = Object.assign({}, f.bib, style(fontOf(group(t, end - 1).inner, S(), macros))); });
    at(/\\renewcommand\*?\s*\{?\\(figurename|tablename)\}?\s*\{([^}]*)\}/g, m => { f.caption[m[1] === 'figurename' ? 'figure' : 'table'] = m[2]; });
    at(/\\DeclareCaptionFormat\s*\{([^}]*)\}\s*\{/g, (m, end) => {
        f.captionFormats = f.captionFormats || {};
        f.captionFormats[m[1]] = group(t, end - 1).inner;
    });

    events.sort((a, b) => a.i - b.i);
    for (const e of events) e.fn(e.m, e.end);
}

/** Whether offset i of a class file is inside a macro's definition (its braces), not at the top. */
function insideDefinition(t, i) {
    let depth = 0;
    for (let k = 0; k < i; k++) {
        const c = t[k];
        if (c === '\\') { k++; continue; }
        if (c === '{') depth++;
        else if (c === '}') depth = Math.max(0, depth - 1);
    }
    return depth > 0;
}

/** The style of a heading: its format's fonts, run in or on its own line, and what its label and text add. */
function heading(f, name, code, runin, macros, sizes, rest) {
    const st = style(fontOf(code, sizes, macros));
    const h = Object.assign({ before: f.headings[name] && f.headings[name].before }, st, { runin: !!runin });
    if (!st.size) h.size = sizes.normalsize;
    if (rest && rest.length >= 3) {
        // {label}{sep}{before-code}: a label of {} shows no number; "#1. " ends a run-in heading with a full stop
        if (!rest[0].trim()) h.nonum = true;
        const text = rest[2] || '';
        if (/#1\s*\.\s*$/.test(text)) h.suffix = '. ';
        else if (/#1\s*:\s*$/.test(text)) h.suffix = ': ';
        if (/\\MakeUppercase|\\uppercase/.test(text)) h.upper = true;
    } else if (runin) h.suffix = h.suffix || '';
    f.headings[name] = h;
}

/** A font (fontOf) as the page's style: only what is set. */
function style(font) {
    const out = {};
    for (const k of ['family', 'size', 'lead', 'bold', 'italic', 'caps', 'upper', 'align']) if (font[k] !== undefined) out[k] = font[k];
    return out;
}

/** The fonts \@maketitle sets the title, the authors and the date in: the commands in the group around each. */
function titleParts(f, body, macros, sizes) {
    const align = /\\begin\{flushleft\}|\\raggedright/.test(body) ? 'left' : /\\begin\{flushright\}|\\raggedleft/.test(body) ? 'right' :
        /\\begin\{center\}|\\centering|\\center\b/.test(body) ? 'center' : null;
    for (const field of ['title', 'author', 'date']) {
        const k = body.indexOf('\\@' + field);
        if (k < 0) continue;
        // the group \@title is in: from its opening brace (or the line's start) to \@title
        let depth = 0, open = -1;
        for (let j = k - 1; j >= 0; j--) {
            const c = body[j];
            if (c === '}' && body[j - 1] !== '\\') depth++;
            else if (c === '{' && body[j - 1] !== '\\') { if (depth === 0) { open = j; break; } depth--; }
        }
        let code = body.slice(open + 1, k);
        if (open < 0) code = body.slice(Math.max(0, body.lastIndexOf('\n', k)), k);
        const st = style(fontOf(code, sizes, macros));
        if (!st.size) st.size = sizes.normalsize;
        if (align && !st.align) st.align = align;
        f[field] = st;
    }
    // a class whose title doesn't print the date (bioRxiv's): the page doesn't show one either
    if (body.indexOf('\\@title') >= 0 && body.indexOf('\\@date') < 0) f.date = { hidden: true };
}

/** geometry's options: the paper, the margins, the text's width, two-sided. */
function geometry(f, o) {
    for (const [k, v] of Object.entries(PAPERS)) if (o[k] && k.endsWith('paper')) f.paper = v.slice();
    if (o.paper && PAPERS[o.paper]) f.paper = PAPERS[o.paper].slice();
    if (o.papersize) {
        const ps = o.papersize.split(',').map(x => dim(x));
        if (ps[0] && ps[1]) f.paper = [ps[0], ps[1]];
    }
    if (o.paperwidth && dim(o.paperwidth)) f.paper[0] = dim(o.paperwidth);
    if (o.paperheight && dim(o.paperheight)) f.paper[1] = dim(o.paperheight);
    // the layout: the part of the paper the page is set on (bioRxiv's class sets it smaller than the paper)
    if (o.layoutsize) {
        const ls = o.layoutsize.split(',').map(x => dim(x));
        if (ls[0] && ls[1]) f.paper = [ls[0], ls[1]];
    }
    if (o.landscape) f.paper = [f.paper[1], f.paper[0]];
    if (o.twoside) f.twoside = true;
    const W = f.paper[0];
    const m = dim(o.margin, W);
    const hm = o.hmargin ? o.hmargin.split(',').map(x => dim(x, W)) : [];
    const vm = o.vmargin ? o.vmargin.split(',').map(x => dim(x, W)) : [];
    let left = dim(o.left, W) ?? dim(o.lmargin, W) ?? dim(o.inner, W) ?? hm[0] ?? m;
    let right = dim(o.right, W) ?? dim(o.rmargin, W) ?? dim(o.outer, W) ?? hm[1] ?? hm[0] ?? m;
    const width = dim(o.textwidth, W) ?? dim(o.width, W) ?? (o.hscale ? parseFloat(o.hscale) * W : null) ?? (o.scale ? parseFloat(o.scale) * W : null);
    if (width !== null && width !== undefined) {
        f.textwidth = width;
        if (left === null || left === undefined) left = right !== null && right !== undefined ? W - width - right : (W - width) / 2;
    } else if (left !== null && left !== undefined || right !== null && right !== undefined) {
        if (left === null || left === undefined) left = right;
        if (right === null || right === undefined) right = left;
        f.textwidth = W - left - right;
    } else if (f.geometryDefault === undefined && !Object.keys(o).some(k => /margin|left|right|width|scale|inner|outer/.test(k))) {
        // geometry with no width or margins: 70% of the paper
        f.textwidth = 0.7 * W;
        left = 0.15 * W;
    }
    if (left !== null && left !== undefined) f.left = left;
    const top = dim(o.top, W) ?? dim(o.tmargin, W) ?? vm[0] ?? m;
    const bottom = dim(o.bottom, W) ?? dim(o.bmargin, W) ?? vm[1] ?? vm[0] ?? m;
    if (top !== null && top !== undefined) f.top = top;
    if (bottom !== null && bottom !== undefined) f.bottom = bottom;
    if (o.columnsep && dim(o.columnsep)) f.columnsep = dim(o.columnsep);
}

/** caption's options: the font of captions and of their labels, the separator, the names. */
function caption(f, o, macros) {
    const sizes = SIZES[f.size] || SIZES[10];
    const fontWord = v => {
        const st = {};
        for (const w of String(v).split(/[,\s]+/)) {
            if (sizes[w]) st.size = sizes[w];
            else if (w === 'sf') st.family = 'sans';
            else if (w === 'rm') st.family = 'serif';
            else if (w === 'tt') st.family = 'mono';
            else if (w === 'bf') st.bold = true;
            else if (w === 'it' || w === 'sl') st.italic = true;
            else if (w === 'sc') st.caps = true;
        }
        return st;
    };
    if (o.font) Object.assign(f.caption, fontWord(o.font));
    if (o.labelfont) f.caption.label = Object.assign({}, f.caption.label, fontWord(o.labelfont));
    if (o.labelsep) f.caption.sep = { period: '. ', colon: ': ', space: ' ', quad: ' ', newline: '\n', endash: ' – ', none: '' }[o.labelsep] ?? f.caption.sep;
    if (o.figurename) f.caption.figure = o.figurename;
    if (o.tablename) f.caption.table = o.tablename;
    if (o.name) f.caption.figure = o.name;
    if (o.justification) f.caption.align = /center/.test(o.justification) ? 'center' : /raggedleft/.test(o.justification) ? 'right' : 'left';
    if (o.format && f.captionFormats && f.captionFormats[o.format]) Object.assign(f.caption, style(fontOf(f.captionFormats[o.format], sizes, macros)));
}

/** The text's width and the left margin, where neither the class nor geometry gave them, the way the standard
 *  classes work them out (size10.clo and the others). */
function layout(f) {
    const W = f.paper[0];
    const one = { 8: 330, 9: 340, 10: 345, 11: 360, 12: 390 }[f.size] || 345;
    if (!f.textwidth) {
        const room = W - 2 * 72.27;
        f.textwidth = f.columns === 2 ? Math.min(room, 2 * one) : Math.min(room, one);
    }
    if (f.left === null || f.left === undefined) f.left = (W - f.textwidth) / 2;
    f.right = Math.max(0, W - f.left - f.textwidth);
    if (f.parindent === null || f.parindent === undefined) f.parindent = f.columns === 2 ? f.size : 1.5 * f.size;
    f.textheight = f.paper[1] - f.top - f.bottom;
    // authblk sets the authors in its own font, inside the group \@maketitle gives them
    if (f.authfont) f.author = Object.assign({}, f.author, f.authfont);
    f.colwidth = f.columns === 2 ? (f.textwidth - f.columnsep) / 2 : f.textwidth;
}

// --- the page's stylesheet ------------------------------------------------------------------------------------------

const GENERIC = { serif: 'serif', sans: 'sans-serif', mono: 'monospace' };
const DEFAULT_FACE = {
    serif: 'KaTeX_Main, "Latin Modern Roman", "Computer Modern", Georgia',
    sans: 'KaTeX_SansSerif, "Latin Modern Sans", "Helvetica Neue", Helvetica',
    mono: 'KaTeX_Typewriter, "Latin Modern Mono", Menlo',
};

/** A CSS font-family for one of the document's families, with what to fall back on. `shown` maps a TeX font to the
 *  Mac font the page shows it with (the TeX Gyre fonts). */
function family(f, which, shown) {
    const name = f.fonts[which];
    const face = name ? '"' + ((shown && shown[name]) || name).replace(/"/g, '') + '", ' : '';
    return face + DEFAULT_FACE[which] + ', ' + GENERIC[which];
}

// the desk between two sheets, in screen pixels
const DESK_GAP = 22;

const px = n => 'calc(var(--pt) * ' + (+n).toFixed(2) + ')';

/** CSS declarations for a style ({family, size, bold, ...}). */
function decls(f, st, shown) {
    if (!st) return '';
    const out = [];
    if (st.family) out.push('font-family: ' + family(f, st.family, shown));
    if (st.size) out.push('font-size: ' + px(st.size));
    if (st.lead) out.push('line-height: ' + (st.lead * f.stretch).toFixed(3));
    if (st.bold !== undefined) out.push('font-weight: ' + (st.bold ? 'bold' : 'normal'));
    if (st.italic !== undefined) out.push('font-style: ' + (st.italic ? 'italic' : 'normal'));
    if (st.caps !== undefined) out.push('font-variant: ' + (st.caps ? 'small-caps' : 'normal'));
    if (st.upper) out.push('text-transform: uppercase');
    if (st.align) out.push('text-align: ' + st.align);
    return out.join('; ');
}

/** A selector list split at its top-level commas. */
function topLevel(sel) {
    const out = [];
    let depth = 0, cur = '';
    for (const c of sel) {
        if (c === '(') depth++;
        if (c === ')') depth--;
        if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
        cur += c;
    }
    out.push(cur);
    return out;
}

const HEAD_TAG = { part: 'h1', chapter: 'h1', section: 'h2', subsection: 'h3', subsubsection: 'h4', paragraph: 'h5', subparagraph: 'h6' };

/** The page's stylesheet for a format. Every rule is under #page.dn-format, so the page's own look is what a
 *  document without one (slides) gets. */
function formatCss(f, shown) {
    const P = '#page.dn-format';
    const rules = [];
    // each selector of a list under the page (commas inside :is() and :has() belong to them)
    const rule = (sel, body) => { if (body) rules.push(topLevel(sel).map(s => P + ' ' + s.trim()).join(', ') + ' { ' + body + ' }'); };
    const sizes = SIZES[f.size] || SIZES[10];
    const lead = (f.lead * f.stretch).toFixed(3);
    rules.push(P + ' { width: ' + px(f.paper[0]) + '; max-width: none; flex: 0 0 auto; min-height: ' + px(f.paper[1]) + '; ' +
        'padding: ' + px(f.top) + ' ' + px(f.right) + ' ' + px(f.bottom) + ' ' + px(f.left) + '; ' +
        'font-family: ' + family(f, f.fonts.body) + '; font-size: ' + px(f.size) + '; line-height: ' + lead + '; ' +
        'text-align: ' + (f.ragged ? 'left' : 'justify') + '; ' +
        (f.columns === 2 ? 'column-count: 2; column-gap: ' + px(f.columnsep) + '; column-fill: balance; ' : '') + '}');
    if (f.fonts.sansScale) rule('.dn-sf', 'font-size: ' + f.fonts.sansScale + 'em');
    // paragraphs: LaTeX's indent, and no space between them unless the document asks for it
    rule('p', 'margin: 0 0 ' + (f.parskip ? (f.parskip * f.size * +lead / f.size).toFixed(3) + 'em' : '0') + '; text-indent: ' + px(f.parindent));
    // headings
    const chapters = /book|report|memoir|scrreprt/.test(f.cls);
    for (const [name, h] of Object.entries(f.headings)) {
        const tag = HEAD_TAG[name];
        if (!tag || name === (chapters ? 'part' : 'chapter')) continue;
        const body = [decls(f, Object.assign({ bold: false, italic: false }, h, { align: h.align || 'left' }), shown)];
        body.push('margin: ' + px((h.before || 2) * 4.3 * f.size / 10) + ' 0 ' + px(h.runin ? 0 : (h.after || 1) * 4.3 * f.size / 10));
        body.push('line-height: ' + lead);
        if (h.runin) body.push('display: inline');
        rule(tag, body.join('; '));
        if (h.runin) {
            // the paragraph after a run-in heading goes on its line; the block before it keeps the space
            rule(tag + ' + p', 'display: inline; text-indent: 0');
            rule(':is(p, ul, ol, div, figure, blockquote):has(+ ' + tag + ')', 'margin-bottom: ' + px((h.before || 2) * 4.3 * f.size / 10));
            rule(tag + '::after', 'content: "' + (h.suffix !== undefined ? h.suffix : ' ').replace(/"/g, '\\"') + '"; white-space: pre');
            rule(tag + ' + p::after', 'content: ""; display: block');
        }
        if (h.nonum) rule(tag + '[data-num]::before', 'content: none');
        else rule(tag + '[data-num]:not([data-num=""])::before', 'margin-right: 0.6em');
        if (h.numSuffix) rule(tag + '[data-num]:not([data-num=""])::before', 'content: attr(data-num) "' + h.numSuffix + '"; margin-right: 0');
        rule(tag + ' + p, ' + tag + ' + * > p:first-child', 'text-indent: 0');
    }
    // the title, authors and date; in two columns they span the page
    rule('.dn-maketitle', 'margin: 0 0 ' + px(1.5 * f.size) + '; line-height: 1.2' + (f.columns === 2 && f.spanTitle ? '; column-span: all' : ''));
    rule('.dn-title', decls(f, Object.assign({ bold: false }, f.title), shown) + '; margin-bottom: ' + px(0.8 * f.size));
    rule('.dn-author', decls(f, f.author, shown) + '; margin-bottom: ' + px(0.4 * f.size));
    rule('.dn-date', f.date && f.date.hidden ? 'display: none' : decls(f, f.date, shown));
    // titles and headings are not hyphenated
    rule(':is(.dn-maketitle, h1, h2, h3, h4, h5, h6)', 'hyphens: manual; -webkit-hyphens: manual');
    // the abstract
    const a = f.abstract || {};
    rule('.dn-abstract', [decls(f, Object.assign({}, a, { align: a.align }), shown),
        'margin: 0 ' + px(a.indent || 0) + ' ' + px(f.size) + ' ' + px(a.indent || 0),
        a.span && f.columns === 2 ? 'column-span: all' : ''].filter(Boolean).join('; '));
    rule('.dn-abstract > p', 'text-indent: 0');
    if (!a.heading) rule('.dn-abstract-title', 'display: none');
    else rule('.dn-abstract-title', decls(f, Object.assign({ bold: true }, a.headingStyle || {}), shown));
    if (a.prefix) rule('.dn-abstract > p:first-of-type::before', 'content: "' + a.prefix + '"; ' + decls(f, a.prefixStyle, shown));
    // the keywords
    const k = f.keywords || {};
    rule('.dn-keyword', decls(f, k, shown) + '; margin: 0 0 ' + px(f.size));
    rule('.dn-keyword > p', 'text-indent: 0');
    if (!k.heading) rule('.dn-keyword-title', 'display: none');
    if (k.prefix) rule('.dn-keyword > p:first-of-type::before', 'content: "' + k.prefix + '"; ' + decls(f, k.prefixStyle, shown));
    // floats: in a column, or across the page (figure*, table*)
    rule('.dn-float', 'margin: ' + px(f.size) + ' 0; break-inside: avoid');
    if (f.columns === 2) rule('.dn-float[data-env$="*"]', 'column-span: all');
    rule('figcaption', 'line-height: 1.25; ' + decls(f, Object.assign({ align: 'left' }, f.caption, { label: undefined }), shown) + '; margin: ' + px(0.5 * f.size) + ' 0 0');
    // a caption of one line is centred, a longer one fills the column (caption's singlelinecheck, LaTeX's own)
    if (!f.caption.align) rule('figcaption', 'display: table; margin-left: auto; margin-right: auto');
    rule('.dn-caption-num', decls(f, f.caption.label, shown));
    // the references
    rule('.dn-references', 'line-height: 1.25; ' + decls(f, f.bib, shown));
    rule('.dn-references-title', decls(f, f.headings.section, shown));
    // maths and tables at the document's size
    rule('.dn-math', 'margin: ' + px(0.6 * f.size) + ' 0');
    // KaTeX draws maths a fifth bigger than the text around it, to match screen fonts; in LaTeX it is the text's size
    rule('.katex', 'font-size: 1.05em');
    rule('.dn-table', 'font-size: ' + px(sizes.normalsize) + '; line-height: 1.2');
    rule('.dn-table td', 'padding: ' + px(1) + ' ' + px(6));
    for (const name of ['tiny', 'scriptsize', 'footnotesize', 'small', 'normalsize', 'large', 'Large']) {
        rule('.dn-float[data-size="' + name + '"] :is(.dn-table, .dn-tabular)', 'font-size: ' + px(sizes[name]));
    }
    // LaTeX comments between paragraphs take no room in the PDF: kept small here
    rule('.dn-comment:not(.dn-atom)', 'font-size: ' + px(0.6 * f.size) + '; margin: 0; padding: 0 0 0 ' + px(3) + '; opacity: 0.6; line-height: 1.3');
    rule(':is(ul, ol)', 'padding-left: ' + px(2.5 * f.size));
    // paragraphs LaTeX doesn't indent
    rule(':is(li p, .dn-env > p:first-of-type, .dn-maketitle + p, .dn-center p, .dn-right p, p[style*="center"], p[style*="right"], .dn-theorem p, .dn-proof p)', 'text-indent: 0');
    // the gaps between pages (editor.js puts them in): the bottom margin of one sheet, the desk, the top margin of
    // the next, with the page's number at the foot
    const B = px(f.bottom), BG = 'calc(var(--pt) * ' + f.bottom.toFixed(2) + ' + ' + DESK_GAP + 'px)';
    rule('.dn-pagegap', ['display: block', 'column-span: all', 'break-inside: avoid', 'user-select: none', '-webkit-user-select: none',
        'height: calc(var(--pt) * ' + (f.bottom + f.top).toFixed(2) + ' + ' + DESK_GAP + 'px)',
        'margin: 0 ' + px(-f.right) + ' 0 ' + px(-f.left), 'text-indent: 0', 'line-height: 1',
        'background: linear-gradient(to bottom, var(--paper) 0, var(--paper) ' + B + ', var(--desk) ' + B + ', var(--desk) ' + BG +
        ', var(--paper) ' + BG + ', var(--paper) 100%)'].join('; '));
    rule('.dn-pagegap::before', 'content: attr(data-page); display: block; text-align: center; color: var(--muted); ' +
        'font-size: ' + px(0.9 * f.size) + '; padding-top: ' + px(0.4 * f.bottom));
    // measuring (editor.js): the blocks in one column of a column's width, those across the page at the text's width
    rules.push(P + '.dn-measure { column-count: auto; width: ' + px(f.colwidth + f.left + f.right) + ' }');
    rules.push(P + '.dn-measure .dn-spanning { width: ' + px(f.textwidth) + ' }');
    return rules.join('\n');
}

root.DNFormat = { formatOf, formatCss, dim, fontOf, options, stripComments, macrosOf, PAPERS, SIZES };
if (typeof module !== 'undefined') module.exports = root.DNFormat;
})(typeof window !== 'undefined' ? window : globalThis);
