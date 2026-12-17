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
// each size's \baselineskip (size10.clo, size11.clo, size12.clo): [size, skip]
const SKIPS = {
    10: [[5, 6], [7, 8], [8, 9.5], [9, 11], [10, 12], [12, 14], [14.4, 18], [17.28, 22], [20.74, 25], [24.88, 30]],
    11: [[6, 7], [8, 9.5], [9, 11], [10, 12], [10.95, 13.6], [12, 14], [14.4, 18], [17.28, 22], [20.74, 25], [24.88, 30]],
    12: [[6, 7], [8, 9.5], [10, 12], [10.95, 13.6], [12, 14.5], [14.4, 18], [17.28, 22], [20.74, 25], [24.88, 30]],
};

/** The \baselineskip LaTeX gives a size (\small's in a 10pt document is 11pt). */
function skipOf(f, size) {
    if (Math.abs(size - f.size) < 0.01) return f.size * f.lead;
    const row = (SKIPS[f.size] || SKIPS[10]).find(r => Math.abs(r[0] - size) < 0.01);
    return row ? row[1] : 1.2 * size;
}

/** A line height of `skip` points, in whole pixels: WebKit sets lines in columns a whole pixel apart (rounding
 *  down), so the page asks for the nearest whole pixel itself, the same in its columns and where it measures. */
const lineHeight = skip => 'line-height: round(nearest, calc(var(--pt) * ' + (+skip).toFixed(3) + '), 1px)';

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
        // the space above and below the text for the running head and foot (size10.clo)
        headheight: 12, headsep: 25, footskip: 30,
        // the part of the paper the page is laid out on (geometry's layout), and where it sits on the paper
        layout: null, offset: [0, 0],
        // lengths a class sets itself (\textheight 243mm), which win over geometry's when they come after it
        raw: {},
        floats: floatDefaults(),
        // fancyhdr's page styles: the running heads and feet
        styles: { plain: { foot: { CE: '\\thepage', CO: '\\thepage' }, head: {} }, empty: { foot: {}, head: {} } },
        pagestyle: 'plain', titlestyle: 'plain',
    };
}

/** LaTeX's float placement parameters, as the standard classes set them. */
function floatDefaults() {
    return { top: 0.7, bottom: 0.3, text: 0.2, page: 0.5, dbltop: 0.7, dblpage: 0.5, topnumber: 2, bottomnumber: 1, totalnumber: 3,
        dbltopnumber: 2, floatsep: 12, textfloatsep: 20, intextsep: 12, dblfloatsep: 12, dbltextfloatsep: 20, fpsep: 8, dblfpsep: 8 };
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
function formatOf(pre, classes, measured) {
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
    f.macros = macros;
    f.pre = p;
    if (measured) applyMeasured(f, measured);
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
            if (n === 'natbib') f.natbib = pk.opts || '';
            if (n === 'hyperref') hyper(f, options(pk.opts));
            if (n === 'cmbright') f.fonts.body = 'sans';
            if (n === 'fullpage') { f.textwidth = f.paper[0] - 2 * 72.27; f.left = 72.27; f.top = 72.27; f.bottom = 72.27; }
        }
    } });
    at(/\\geometry\s*\{/g, (m, end) => geometry(f, options(group(t, end - 1).inner)));
    at(/\\newgeometry\s*\{/g, (m, end) => geometry(f, options(group(t, end - 1).inner)));
    at(/\\hypersetup\s*\{/g, (m, end) => hyper(f, options(group(t, end - 1).inner)));
    at(/\\captionsetup\*?\s*(?:\[[^\]]*\])?\s*\{/g, (m, end) => caption(f, options(group(t, end - 1).inner), macros));
    // \setlength{\columnsep}{7mm}, \columnsep 7mm, \parindent=0pt
    at(/(?:\\setlength\s*\{?\s*)?\\(columnsep|parindent|parskip|textwidth|oddsidemargin|evensidemargin|textheight|topmargin|headheight|headsep|footskip|floatsep|textfloatsep|intextsep|dblfloatsep|dbltextfloatsep)\s*\}?\s*(=\s*)?(\{[^}]*\}|-?[\d.]+\s*[a-z]{2}|\\z@)/g, m => {
        if (insideDefinition(t, m.index)) return;
        let v = m[3] === '\\z@' ? 0 : dim(m[3].replace(/[{}]/g, ''), f.textwidth || null);
        if (v === null) return;
        // \addtolength adds to what the length was
        const add = /\\addtolength\s*\{?\s*$/.test(t.slice(Math.max(0, m.index - 20), m.index));
        if (m[1] in f.floats) { f.floats[m[1]] = v + (add ? f.floats[m[1]] : 0); return; }
        if (/^(textheight|topmargin)$/.test(m[1])) { f.raw[m[1]] = v + (add ? (f.raw[m[1]] || 0) : 0); return; }
        if (/^(headheight|headsep|footskip)$/.test(m[1])) { f[m[1]] = v + (add ? f[m[1]] : 0); return; }
        if (add) return;
        if (m[1] === 'columnsep') f.columnsep = v;
        else if (m[1] === 'parindent') f.parindent = v;
        else if (m[1] === 'parskip') f.parskip = v / (f.size || 10);
        else if (m[1] === 'textwidth') f.textwidth = v;
        else if (m[1] === 'oddsidemargin') f.oddside = v;
    });
    // where floats may go: \renewcommand{\dbltopfraction}{0.9}, \setcounter{dbltopnumber}{2}
    const FRACTION = { top: 'top', bottom: 'bottom', text: 'text', floatpage: 'page', dbltop: 'dbltop', dblfloatpage: 'dblpage' };
    at(/\\(?:renewcommand\*?\s*\{?\\|def\\)(top|bottom|text|floatpage|dbltop|dblfloatpage)fraction\}?\s*\{([\d.]+)\}/g, m => {
        if (!insideDefinition(t, m.index)) f.floats[FRACTION[m[1]]] = parseFloat(m[2]);
    });
    at(/\\setcounter\s*\{(top|bottom|total|dbltop)number\}\s*\{(\d+)\}/g, m => {
        if (!insideDefinition(t, m.index)) f.floats[m[1] + 'number'] = +m[2];
    });
    // the running heads and feet: \pagestyle, fancyhdr's \fancyhead and \fancyfoot (and \lhead...), \fancypagestyle
    const styleBodies = [];
    at(/\\fancypagestyle\s*\{([^}]*)\}\s*\{/g, (m, end) => {
        const g = group(t, end - 1);
        styleBodies.push([end, g.end]);
        const st = copyStyle(f.styles.fancy || fancyDefault());
        fancyCommands(st, g.inner);
        f.styles[m[1].trim()] = st;
    });
    at(/\\(fancyhead|fancyfoot|fancyhf|lhead|chead|rhead|lfoot|cfoot|rfoot)\b/g, m => {
        if (styleBodies.some(([a, b]) => m.index >= a && m.index < b) || insideDefinition(t, m.index)) return;
        f.styles.fancy = f.styles.fancy || fancyDefault();
        const r = /^\\[A-Za-z]+\s*(?:\[[^\]]*\]\s*)?(?:\{)/.exec(t.slice(m.index));
        if (!r) return;
        const g = group(t, m.index + r[0].length - 1);
        fancyCommands(f.styles.fancy, t.slice(m.index, g.end));
    });
    at(/\\renewcommand\s*\{?\\(head|foot)rulewidth\}?\s*\{([^}]*)\}/g, m => {
        if (styleBodies.some(([a, b]) => m.index >= a && m.index < b)) return;
        f.styles.fancy = f.styles.fancy || fancyDefault();
        f.styles.fancy[m[1] + 'rule'] = dim(m[2]) || 0;
    });
    at(/\\pagestyle\s*\{(\w+)\}/g, m => {
        if (insideDefinition(t, m.index)) return;
        f.pagestyle = m[1];
        if (m[1] === 'fancy') f.styles.fancy = f.styles.fancy || fancyDefault();
    });
    // the marks the running heads show (fancyhdr's \leftmark and \rightmark): a class can turn one off
    at(/\\(?:def|renewcommand\*?\s*\{?)\\(section|subsection)mark\}?\s*(?:#1|\[1\])\s*\{\s*(\\relax)?\s*\}/g, m => {
        f.nomark = Object.assign({}, f.nomark, { [m[1]]: true });
    });
    at(/\\thispagestyle\s*\{(\w+)\}/g, m => {
        // in \maketitle: the style of the title's page
        if (/\\maketitle/.test(t.slice(Math.max(0, m.index - 800), m.index))) f.titlestyle = m[1];
    });
    // columns: a class that sets \twocolumn for the whole document, or \onecolumn
    at(/\\(twocolumn|onecolumn)\b(?!\s*\[)/g, m => {
        // inside a definition (\maketitle's \twocolumn[...]) it isn't the document's
        const before = t.slice(Math.max(0, m.index - 400), m.index);
        if (/\\if@\w*twocolumn\s*$/.test(before.trim()) || /\\(def|newcommand|renewcommand)[^\n]*$/.test(before)) return;
        if (isClass && insideDefinition(t, m.index)) return;
        f.columns = m[1] === 'twocolumn' ? 2 : 1;
    });
    // how counters are shown: \renewcommand{\thesubsection}{\arabic{subsection}}
    at(/\\renewcommand\*?\s*\{?\\the(part|chapter|section|subsection|subsubsection|figure|table|equation)\}?\s*\{/g, (m, end) => {
        if (insideDefinition(t, m.index)) return;
        f.counters = Object.assign({}, f.counters, { [m[1]]: group(t, end - 1).inner });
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
    at(/\\renewcommand\*?\s*\{?\\Affilfont\}?\s*\{/g, (m, end) => {
        f.affil = style(fontOf(group(t, end - 1).inner, S(), macros));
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
    at(/\\renewcommand\*?\s*\{?\\bibsection\}?\s*\{\s*\}/g, () => { f.bib = Object.assign({}, f.bib, { heading: false }); });
    at(/\\setlength\s*\{?\\bibsep\}?\s*\{([^}]*)\}/g, m => { const v = dim(m[1]); if (v !== null) f.bibsep = v; });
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
// --- running heads and feet (fancyhdr) ---------------------------------------------------------------------------

/** fancyhdr's own style before a document changes it: the marks in the head, the page's number in the foot. */
function fancyDefault() {
    return { head: { LE: '\\slshape\\rightmark', RO: '\\slshape\\rightmark', LO: '\\slshape\\leftmark', RE: '\\slshape\\leftmark' },
        foot: { CE: '\\thepage', CO: '\\thepage' }, headrule: 0.4, footrule: 0 };
}

function copyStyle(st) { return JSON.parse(JSON.stringify(st)); }

/** Apply fancyhdr's commands in `s` to a page style: \fancyhead[LE,RO]{...}, \fancyfoot, \fancyhf, and the older
 *  \lhead[even]{odd} ... \rfoot. A slot is its place (L, C, R) and the pages it is on (E even, O odd). */
function fancyCommands(st, s) {
    const re = /\\(fancyhead|fancyfoot|fancyhf|lhead|chead|rhead|lfoot|cfoot|rfoot)\b\s*/g;
    let m;
    while ((m = re.exec(s))) {
        let i = re.lastIndex, opt = null;
        if (s[i] === '[') { const e = s.indexOf(']', i); if (e < 0) break; opt = s.slice(i + 1, e); i = e + 1; while (/\s/.test(s[i])) i++; }
        if (s[i] !== '{') continue;
        const g = group(s, i);
        re.lastIndex = g.end;
        const body = g.inner.trim();
        const short = /^([lcr])(head|foot)$/.exec(m[1]);
        if (short) {
            const pos = short[1].toUpperCase();
            st[short[2]][pos + 'O'] = body;
            st[short[2]][pos + 'E'] = opt !== null ? opt : body;
            continue;
        }
        const parts = m[1] === 'fancyhead' ? ['head'] : m[1] === 'fancyfoot' ? ['foot'] : ['head', 'foot'];
        for (const sel of opt === null ? [''] : opt.split(',').map(x => x.trim().toUpperCase())) {
            const where = /[HF]/.test(sel) ? parts.filter(p => sel.includes(p[0].toUpperCase())) : parts;
            const pos = /[LCR]/.test(sel) ? ['L', 'C', 'R'].filter(c => sel.includes(c)) : ['L', 'C', 'R'];
            const pages = /[EO]/.test(sel) ? ['E', 'O'].filter(c => sel.includes(c)) : ['E', 'O'];
            for (const w of where) for (const p of pos) for (const e of pages) st[w][p + e] = body;
        }
    }
}

// --- what TeX itself says ------------------------------------------------------------------------------------------

// the Mac font shown for a font family of NFSS (\rmdefault, \sfdefault, \ttdefault)
const NFSS = { ptm: 'Times', qtm: 'Times', ntxtlf: 'Times', ntxrm: 'Times', txr: 'Times', phv: 'Helvetica', qhv: 'Helvetica',
    pcr: 'Courier', qcr: 'Courier', txtt: 'Courier', ppl: 'Palatino', qpl: 'Palatino', pplx: 'Palatino', pplj: 'Palatino', zpltlf: 'Palatino',
    pnc: 'New Century Schoolbook', pbk: 'Bookman', qbk: 'Bookman', put: 'Utopia', bch: 'Charter', pag: 'Avant Garde',
    lmr: '', cmr: '', lmss: '', cmss: '', lmtt: '', cmtt: '' };

/** The layout as TeX reports it for this preamble (the app typesets a page of nothing to ask it, TeXLayout.swift):
 *  lengths in points, the float parameters, the fonts. What TeX says wins over what was read from the files. */
function applyMeasured(f, m) {
    const n = k => (m[k] !== undefined && m[k] !== null && m[k] !== '' && !isNaN(+m[k])) ? +m[k] : null;
    if (n('pagewidth') && n('pageheight')) f.paper = [n('pagewidth'), n('pageheight')];
    if (n('textwidth')) f.textwidth = n('textwidth');
    if (n('textheight')) f.textheight = n('textheight');
    // geometry puts its layout's offset on the paper into the margins it sets
    const inch = 72.27, h = n('hoffset') || 0, v = n('voffset') || 0;
    if (n('oddsidemargin') !== null) f.left = inch + h + n('oddsidemargin');
    if (n('evensidemargin') !== null) f.evenLeft = inch + h + n('evensidemargin');
    for (const k of ['headheight', 'headsep', 'footskip']) if (n(k) !== null) f[k] = n(k);
    if (n('topmargin') !== null) f.top = inch + v + n('topmargin') + f.headheight + f.headsep;
    f.bottom = f.paper[1] - f.top - f.textheight;
    f.right = Math.max(0, f.paper[0] - f.left - f.textwidth);
    if (m.twocolumn !== undefined) f.columns = m.twocolumn === '1' ? 2 : 1;
    if (m.twoside !== undefined) f.twoside = m.twoside === '1';
    if (n('columnsep') !== null) f.columnsep = n('columnsep');
    if (n('size')) f.size = n('size');
    if (n('parindent') !== null) f.parindent = n('parindent');
    if (n('parskip') !== null) f.parskip = n('parskip') / f.size;
    if (n('baselineskip')) { f.lead = n('baselineskip') / f.size; f.stretch = 1; }
    if (m.flushbottom !== undefined) f.flushbottom = m.flushbottom === '1';
    for (const k of Object.keys(f.floats)) if (n('float.' + k) !== null) f.floats[k] = n('float.' + k);
    for (const [k, which] of [['rm', 'serif'], ['sf', 'sans'], ['tt', 'mono']]) {
        if (m[k] !== undefined && NFSS[m[k]] !== undefined && !f.fontspec) f.fonts[which] = NFSS[m[k]];
    }
    if (m.family && m.family === m.sf) f.fonts.body = 'sans';
    else if (m.family && m.family === m.rm) f.fonts.body = 'serif';
    if (n('sfscale')) f.fonts.sansScale = n('sfscale') !== 1 ? n('sfscale') : undefined;
    f.colwidth = f.columns === 2 ? (f.textwidth - f.columnsep) / 2 : f.textwidth;
    f.measured = true;
    return f;
}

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
        // "\thesubsection." : the number with a full stop after it, then the space given
        const after = /\\the[A-Za-z]+\s*(.*)$/.exec(rest[0].trim());
        if (after && after[1]) h.numSuffix = after[1].replace(/[{}]/g, '');
        if (dim(rest[1]) !== null) h.numSep = dim(rest[1]);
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
    if (o.landscape) f.paper = [f.paper[1], f.paper[0]];
    // the layout: the part of the paper the page is set on (bioRxiv's class sets it smaller than the paper), and
    // where on the paper it is
    f.layout = null;
    if (o.layoutsize) {
        const ls = o.layoutsize.split(',').map(x => dim(x));
        if (ls[0] && ls[1]) f.layout = [ls[0], ls[1]];
    }
    if (o.layoutwidth && dim(o.layoutwidth)) f.layout = [dim(o.layoutwidth), (f.layout || f.paper)[1]];
    if (o.layoutheight && dim(o.layoutheight)) f.layout = [(f.layout || f.paper)[0], dim(o.layoutheight)];
    f.offset = [dim(o.layouthoffset) || 0, dim(o.layoutvoffset) || 0];
    if (o.layoutoffset) { const lo = o.layoutoffset.split(',').map(x => dim(x) || 0); f.offset = [lo[0], lo.length > 1 ? lo[1] : lo[0]]; }
    if (o.twoside) f.twoside = true;
    // geometry sets the lengths it is given, over what was set before it
    f.raw = {};
    for (const k of ['headheight', 'headsep', 'footskip']) if (o[k] !== undefined && dim(o[k]) !== null) f[k] = dim(o[k]);
    if (o.includeheadfoot) { f.includehead = true; f.includefoot = true; }
    if (o.includehead) f.includehead = true;
    if (o.includefoot) f.includefoot = true;
    if (o.includeall) { f.includehead = true; f.includefoot = true; }
    const W = (f.layout || f.paper)[0];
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
    f.geometry = true;
}

/** hyperref's options: links in colour (colorlinks, and the colours), or not. */
function hyper(f, o) {
    f.hyper = f.hyper || { colorlinks: false, cite: 'green', link: 'red', url: 'magenta' };
    if (o.colorlinks !== undefined) f.hyper.colorlinks = o.colorlinks !== 'false';
    if (o.allcolors) { f.hyper.cite = f.hyper.link = f.hyper.url = o.allcolors; }
    for (const k of ['cite', 'link', 'url']) if (o[k + 'color']) f.hyper[k] = o[k + 'color'];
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
    const lay = f.layout || f.paper;
    if (f.left === null || f.left === undefined) f.left = (lay[0] - f.textwidth) / 2;
    if (f.parindent === null || f.parindent === undefined) f.parindent = f.columns === 2 ? f.size : 1.5 * f.size;
    // the text's height: geometry's margins (the head and the foot inside them when it includes them), or the
    // class's own \textheight and \topmargin when it sets them after geometry
    let top = f.top, textheight = lay[1] - f.top - f.bottom;
    if (f.geometry) {
        if (f.includehead) { top += f.headheight + f.headsep; textheight -= f.headheight + f.headsep; }
        if (f.includefoot) textheight -= f.footskip;
    }
    if (f.raw.textheight !== undefined) textheight = f.raw.textheight;
    // on the paper: geometry's margins are from its layout's corner; a class's own \topmargin from the paper's
    f.left += f.offset[0];
    f.top = f.raw.topmargin !== undefined ? 72.27 + f.raw.topmargin + f.headheight + f.headsep : top + f.offset[1];
    f.textheight = textheight;
    f.bottom = f.paper[1] - f.top - f.textheight;
    f.right = Math.max(0, f.paper[0] - f.left - f.textwidth);
    // authblk sets the authors in its own font, inside the group \@maketitle gives them
    if (f.authfont) f.author = Object.assign({}, f.author, f.authfont);
    // two columns: LaTeX fills every column to its foot (\flushbottom)
    if (f.flushbottom === undefined) f.flushbottom = f.columns === 2;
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
    if (st.size || st.lead) {
        const size = st.size || f.size;
        out.push(lineHeight((st.lead ? st.lead * size : skipOf(f, size)) * f.stretch));
    }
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
        'font-family: ' + family(f, f.fonts.body) + '; font-size: ' + px(f.size) + '; ' + lineHeight(f.size * f.lead * f.stretch) + '; ' +
        'text-align: ' + (f.ragged ? 'left' : 'justify') + '; ' +
        (f.columns === 2 ? 'column-count: 2; column-gap: ' + px(f.columnsep) + '; column-fill: balance; ' : '') + '}');
    if (f.fonts.sansScale) rule('.dn-sf', 'font-size: ' + f.fonts.sansScale + 'em');
    // TeX shrinks the spaces of a justified line by up to a third to fit a word in; a browser only stretches them.
    // Spaces a little narrower to start with (about as much as TeX shrinks them on the whole) set about as many
    // words to a line; and words are broken as TeX's English patterns allow (two letters before, three after)
    if (!f.ragged) {
        const body = f.fonts[f.fonts.body] || '';
        const space = /Times|Palatino|Bookman|Schoolbook|Utopia|Charter/.test(body) ? 0.25 : /Helvetica|Avant/.test(body) || f.fonts.body === 'sans' ? 0.278 : 0.333;
        rules.push(P + ' { word-spacing: ' + (-0.38 * space).toFixed(3) + 'em; -webkit-hyphenate-limit-before: 2; -webkit-hyphenate-limit-after: 3 }');
        // lines that aren't justified keep their spaces
        rule(':is(.dn-maketitle, h1, h2, h3, h4, h5, h6, td, .dn-silent, .dn-comment)', 'word-spacing: normal');
    }
    // paragraphs: LaTeX's indent, and no space between them unless the document asks for it
    rule('p', 'margin: 0 0 ' + (f.parskip ? (f.parskip * f.size * +lead / f.size).toFixed(3) + 'em' : '0') + '; text-indent: ' + px(f.parindent));
    // headings
    const chapters = /book|report|memoir|scrreprt/.test(f.cls);
    for (const [name, h] of Object.entries(f.headings)) {
        const tag = HEAD_TAG[name];
        if (!tag || name === (chapters ? 'part' : 'chapter')) continue;
        const body = [decls(f, Object.assign({ bold: false, italic: false }, h, { align: h.align || 'left' }), shown)];
        body.push('margin: ' + px((h.before || 2) * 4.3 * f.size / 10) + ' 0 ' + px(h.runin ? 0 : (h.after || 1) * 4.3 * f.size / 10));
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
        if (h.numSuffix !== undefined || h.numSep !== undefined) rule(tag + '[data-num]:not([data-num=""])::before', 'content: attr(data-num) "' + (h.numSuffix || '').replace(/"/g, '\\"') + '"; margin-right: ' + px(h.numSep !== undefined ? h.numSep : 0));
        rule(tag + ' + p, ' + tag + ' + * > p:first-child', 'text-indent: 0');
    }
    // the title, authors and date; in two columns they span the page
    rule('.dn-maketitle', 'margin: 0 0 ' + px(1.5 * f.size) + (f.columns === 2 && f.spanTitle ? '; column-span: all' : ''));
    rule('.dn-title', decls(f, Object.assign({ bold: false }, f.title), shown) + '; margin-bottom: ' + px(0.8 * f.size));
    rule('.dn-author', decls(f, f.author, shown) + '; margin-bottom: ' + px(0.4 * f.size));
    rule('.dn-date', f.date && f.date.hidden ? 'display: none' : decls(f, f.date, shown));
    // authblk: the lines after the authors' are the affiliations, in their own font
    if (f.affil) rule('.dn-author .dn-affil', 'display: block; ' + decls(f, f.affil, shown));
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
    rule('figcaption', decls(f, Object.assign({ align: 'left' }, f.caption, { label: undefined }), shown) + '; margin: ' + px(0.5 * f.size) + ' 0 0');
    // a caption of one line is centred, a longer one fills the column (caption's singlelinecheck, LaTeX's own)
    if (!f.caption.align) rule('figcaption', 'display: table; margin-left: auto; margin-right: auto');
    rule('.dn-caption-num', decls(f, f.caption.label, shown));
    // the references: justified, as LaTeX sets them, natbib's \bibsep apart, without a heading when the class takes
    // it away (\renewcommand{\bibsection}{})
    rule('.dn-references ol', 'text-align: justify; font-size: 1em; margin: 0');
    rule('.dn-references li', 'margin: ' + px(f.bibsep !== undefined ? f.bibsep : 0) + ' 0 0');
    if (f.bib && f.bib.heading === false) rule('.dn-references-title', 'display: none');
    // \newpage and the like make a break on the page; their mark takes no room
    rule('.dn-pagebreak', 'height: 0; margin: 0; padding: 0; border: 0; overflow: hidden; visibility: hidden');
    rule('.dn-references', decls(f, Object.assign({ size: f.size }, f.bib), shown));
    rule('.dn-references-title', decls(f, f.headings.section, shown));
    // links: in colour as hyperref draws them (only the number of a citation), or in the text's colour
    const hy = f.hyper && f.hyper.colorlinks ? f.hyper : null;
    rule(':is(.dn-cite, .dn-ref, .dn-hyperref)', 'color: ' + (hy ? hy.link : 'inherit'));
    if (hy) { rule('.dn-cite', 'color: inherit'); rule('.dn-cite .dn-cite-n', 'color: ' + hy.cite); rule('a', 'color: ' + hy.url + '; text-decoration: none'); }
    // maths and tables at the document's size
    rule('.dn-math', 'margin: ' + px(0.6 * f.size) + ' 0');
    // KaTeX draws maths a fifth bigger than the text around it, to match screen fonts; in LaTeX it is the text's size
    rule('.katex', 'font-size: 1.05em');
    // tables as tabular sets them: \tabcolsep each side of a cell, rows a strut (\arraystretch) tall, booktabs' rules
    // and the space around them; --dn-tcs and --dn-as are what the float sets (latex.js)
    rule('.dn-table', 'font-size: ' + px(sizes.normalsize) + '; --dn-skip: ' + skipOf(f, sizes.normalsize).toFixed(2));
    const strut = (share, extra) => 'calc(var(--pt) * (var(--dn-as, 1) - 1) * ' + share + ' * var(--dn-skip)' + (extra ? ' + ' + extra : '') + ')';
    rule('.dn-table td', 'padding: ' + strut(0.7) + ' calc(var(--pt) * var(--dn-tcs, 6)) ' + strut(0.3) +
        '; line-height: round(nearest, calc(var(--pt) * var(--dn-skip)), 1px); vertical-align: top; hyphens: manual; -webkit-hyphens: manual');
    rule('.dn-table tr.dn-rule-above td', 'padding-top: ' + strut(0.7, '0.65ex'));
    rule('.dn-table tr:is(.dn-before-rule, .dn-rule) td', 'padding-bottom: ' + strut(0.3, '0.4ex'));
    rule('.dn-table tr.dn-rule-above td', 'border-top: calc(var(--pt) * 0.5) solid currentColor');
    rule('.dn-table tr:first-child.dn-rule-above td', 'border-top-width: calc(var(--pt) * 0.8)');
    rule('.dn-table tr.dn-rule td', 'border-bottom: calc(var(--pt) * 0.8) solid currentColor');
    for (const name of ['tiny', 'scriptsize', 'footnotesize', 'small', 'normalsize', 'large', 'Large']) {
        rule('.dn-float[data-size="' + name + '"] :is(.dn-table, .dn-tabular)', 'font-size: ' + px(sizes[name]) + '; --dn-skip: ' + skipOf(f, sizes[name]).toFixed(2));
    }
    // LaTeX comments between paragraphs take no room in the PDF, nor here: a mark in the margin shows where one is
    rule('.dn-silent', 'height: 0; margin: 0; padding: 0; border: 0; overflow: visible; position: relative; visibility: hidden; line-height: 0');
    rule('.dn-silent::before', 'content: "\\\\"; visibility: visible; position: absolute; left: ' + px(-14) + '; top: ' + px(-3) +
        '; font: ' + px(7) + '/1 Menlo, monospace; color: var(--muted); opacity: 0.6; cursor: default');
    rule('.dn-comment:not(.dn-atom)', 'height: 0; margin: 0; padding: 0; overflow: visible; position: relative; visibility: hidden; line-height: 0');
    rule('.dn-comment:not(.dn-atom)::before', 'content: "%"; visibility: visible; position: absolute; left: ' + px(-14) + '; top: ' + px(-3) +
        '; font: ' + px(7) + '/1 Menlo, monospace; color: var(--muted); opacity: 0.6; cursor: default');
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
    // LaTeX's breaks set by the page (editor.js paginate): a column's end, the room at a page's head for its floats,
    // the hyphen and the full line before a break inside a word or a paragraph
    rule('.dn-colbreak', 'display: block; height: 0; break-before: column; -webkit-column-break-before: always');
    rule('.dn-floatroom', 'display: block; column-span: all; user-select: none; -webkit-user-select: none');
    rule(':is(.dn-colbreak, .dn-pagegap, .dn-floatroom) + *', 'margin-top: 0 !important');
    rule('.dn-broken', 'text-align-last: justify');
    rule('.dn-endfill', 'display: inline-block; height: 0; vertical-align: top');
    rule('.dn-hyph::before', 'content: "-"');
    // a float LaTeX moved to the head of a page, or to a page of floats
    rule('.dn-float.dn-placed', 'position: absolute; margin: 0; column-span: none; z-index: 1');
    // measuring (editor.js): the blocks in one column of a column's width, those across the page at the text's width
    rules.push(P + '.dn-measure { column-count: auto; width: ' + px(f.colwidth + f.left + f.right) + ' }');
    rules.push(P + '.dn-measure .dn-spanning { width: ' + px(f.textwidth) + ' }');
    return rules.join('\n');
}

root.DNFormat = { formatOf, formatCss, applyMeasured, fancyCommands, decls, dim, fontOf, options, stripComments, macrosOf, PAPERS, SIZES };
if (typeof module !== 'undefined') module.exports = root.DNFormat;
})(typeof window !== 'undefined' ? window : globalThis);
