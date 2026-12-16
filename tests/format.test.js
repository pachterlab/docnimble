// The document's format (apps/macos/Resources/web/format.js): the PDF's look read from the class and the preamble.
//
//   cd tests && npm install && npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../apps/macos/Resources/web/format.js');

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.5, (msg || '') + ': ' + a + ' is not ' + b);

test('the standard article: letter paper, 345pt of text, Computer Modern', () => {
    const f = F.formatOf('\\documentclass{article}\n');
    assert.equal(f.columns, 1);
    assert.equal(f.size, 10);
    near(f.paper[0], 614.295, 'paper');
    near(f.textwidth, 345, 'text');
    near(f.left, (614.295 - 345) / 2, 'centred');
    assert.equal(f.fonts.serif, '');
    assert.equal(f.headings.section.size, 14.4);
    assert.equal(f.title.size, 17.28);
});

test('options and geometry: 11pt on A4 with inch margins, two columns', () => {
    const f = F.formatOf('\\documentclass[11pt,a4paper,twocolumn]{article}\n\\usepackage[margin=1in]{geometry}\n');
    assert.equal(f.size, 11);
    assert.equal(f.columns, 2);
    near(f.paper[0], 210 * 72.27 / 25.4, 'A4');
    near(f.textwidth, 210 * 72.27 / 25.4 - 2 * 72.27, 'text');
    near(f.colwidth, (f.textwidth - 10) / 2, 'column');
});

test('font packages, the last one winning, and \\familydefault', () => {
    let f = F.formatOf('\\documentclass{article}\n\\usepackage{lmodern}\n\\usepackage{mathptmx}\n');
    assert.equal(f.fonts.serif, 'Times');
    assert.equal(f.fonts.sans, 'Helvetica');
    f = F.formatOf('\\documentclass{article}\n\\usepackage{mathptmx}\n\\usepackage{lmodern}\n');
    assert.equal(f.fonts.serif, '');
    f = F.formatOf('\\documentclass{article}\n\\usepackage{helvet}\n\\renewcommand{\\familydefault}{\\sfdefault}\n');
    assert.equal(f.fonts.body, 'sans');
    f = F.formatOf('\\documentclass{article}\n% \\usepackage{times}\n');
    assert.equal(f.fonts.serif, '', 'a commented-out package is not loaded');
});

test('line spacing and paragraphs: setspace, parskip, \\setlength', () => {
    let f = F.formatOf('\\documentclass{article}\n\\usepackage{setspace}\n\\doublespacing\n');
    near(f.stretch * 10, 16.67, 'double');
    f = F.formatOf('\\documentclass{article}\n\\usepackage{parskip}\n');
    assert.equal(f.parindent, 0);
    assert.ok(f.parskip > 0);
    f = F.formatOf('\\documentclass{article}\n\\setlength{\\parindent}{0pt}\n\\setlength\\columnsep{20pt}\n');
    assert.equal(f.parindent, 0);
    assert.equal(f.columnsep, 20);
});

test('a class of TeX Live by its profile: IEEEtran is Times in two columns', () => {
    const f = F.formatOf('\\documentclass[conference]{IEEEtran}\n');
    assert.equal(f.columns, 2);
    assert.equal(f.fonts.serif, 'Times');
    assert.equal(f.headings.section.caps, true);
    assert.equal(f.caption.figure, 'Fig.');
    assert.equal(f.abstract.prefix, 'Abstract\u2014');
});

test('slides and letters have no format', () => {
    assert.equal(F.formatOf('\\documentclass{beamer}\n'), null);
    assert.equal(F.formatOf('\\documentclass{letter}\n'), null);
});

// a class kept with the document, as bioRxiv's is: its geometry, fonts, headings, title, abstract and captions
const BIORXIV = String.raw`
\NeedsTeXFormat{LaTeX2e}
\ProvidesClass{biorxiv}
\LoadClass[a4paper]{article}
\newif\if@times \@timesfalse
\DeclareOption{times}{\@timestrue}
\ExecuteOptions{times,twoside,twocolumn}
\ProcessOptions
\RequirePackage{mathptmx}
\RequirePackage{authblk}
\RequirePackage{lmodern}
\RequirePackage[scaled]{helvet}
\RequirePackage[twoside,letterpaper,includeheadfoot,layoutsize={8.125in,10.875in},left=38.5pt,right=43pt,top=43pt,bottom=32pt]{geometry}
\RequirePackage[labelfont={bf,sf},labelsep=period,figurename=Fig.]{caption}
\if@times\RequirePackage{times}\fi
\columnsep 7mm
\long\def\@makefntext#1{\parindent .8em\indent$^{\@thefnmark}$#1}
\renewcommand\Authfont{\color{color0}\normalfont\sffamily\bfseries\fontsize{9}{11}\selectfont}
\renewcommand\Affilfont{\color{color0}\normalfont\sffamily\fontsize{7}{8}\selectfont}
\RequirePackage[explicit]{titlesec}
\titleformat{\section}{\large\sffamily\bfseries}{}{0em}{#1}[]
\titleformat{\subsection}[runin]{\sffamily\bfseries}{\thesubsection.}{0.5em}{#1. }[]
\DeclareCaptionFormat{smallformat}{\normalfont\sffamily\fontsize{7}{9}\selectfont#1#2#3}
\captionsetup*{format=smallformat}
\renewcommand\bibfont{\normalfont\sffamily\fontsize{6}{8}\selectfont}
\def\maketitle{\par\begingroup
\if@tmptwocolumn
  \twocolumn[\@maketitle]
\else
  \@maketitle
\fi
\endgroup}
\def\@maketitle{\newpage
  \begin{center}
    \vskip0.2em{\Huge\bfseries\@title\par}\vskip1.0em%
    {\lineskip.5em\large\@author\par}
  \end{center}\par\vskip 1.4em}
\def\abstract{\ifbfabstract\small\bfseries\else\footnotesize\fi}
\def\keywords{\ifbfabstract\Affilfont\bfseries\else\footnotesize\fi}
\twocolumn \sloppy \flushbottom
\parindent=0pt
`;

test("a project's own class: bioRxiv's", () => {
    const f = F.formatOf('\\documentclass[times,twoside]{biorxiv}\n\\title{T}\n', { biorxiv: BIORXIV });
    assert.equal(f.columns, 2, 'the class sets \\twocolumn');
    near(f.paper[0], 8.125 * 72.27, 'the layout is the page');
    near(f.left, 38.5, 'left');
    near(f.textwidth, 8.125 * 72.27 - 38.5 - 43, 'text');
    near(f.columnsep, 7 * 72.27 / 25.4, 'columnsep');
    assert.equal(f.parindent, 0, 'the footnote\'s \\parindent is inside a definition and does not count');
    assert.equal(f.fonts.serif, 'Times');
    assert.equal(f.fonts.sans, 'Helvetica');
    assert.deepEqual([f.headings.section.family, f.headings.section.size, f.headings.section.bold], ['sans', 12, true]);
    assert.equal(f.headings.section.nonum, true);
    assert.equal(f.headings.subsection.runin, true);
    assert.equal(f.headings.subsection.suffix, '. ');
    assert.deepEqual([f.title.size, f.title.bold, f.title.align], [24.88, true, 'center']);
    assert.deepEqual([f.author.family, f.author.size, f.author.bold], ['sans', 9, true], "authblk's \\Authfont");
    assert.deepEqual([f.abstract.size, f.abstract.bold, f.abstract.heading], [9, true, false]);
    assert.deepEqual([f.keywords.family, f.keywords.size, f.keywords.heading], ['sans', 7, false]);
    assert.deepEqual([f.caption.family, f.caption.size, f.caption.figure, f.caption.sep], ['sans', 7, 'Fig.', '. ']);
    assert.deepEqual(f.caption.label, { bold: true, family: 'sans' });
    assert.equal(f.bib.size, 6);
});

test('the preamble overrides its class, and the stylesheet is drawn from the format', () => {
    const f = F.formatOf('\\documentclass[onecolumn]{biorxiv}\n\\setlength{\\parindent}{12pt}\n', { biorxiv: BIORXIV });
    assert.equal(f.parindent, 12);
    const css = F.formatCss(f);
    assert.match(css, /#page\.dn-format \{ width: calc\(var\(--pt\) \* 587\.19\)/);
    assert.match(css, /#page\.dn-format h3 \{[^}]*display: inline/);
    assert.match(css, /#page\.dn-format :is\(p, ul, ol, div, figure, blockquote\):has\(\+ h3\)/, 'selector lists keep their parentheses');
    assert.match(css, /\.dn-abstract-title \{ display: none \}/);
    assert.match(css, /font-family: "Times"/);
});

test('fontOf: sizes, \\fontsize, macros and \\normalfont', () => {
    const s = F.SIZES[10];
    assert.deepEqual(F.fontOf('\\large\\sffamily\\bfseries', s), { size: 12, family: 'sans', bold: true });
    assert.deepEqual(F.fontOf('\\fontsize{7}{9}\\selectfont', s), { size: 7, lead: 9 / 7 });
    assert.deepEqual(F.fontOf('\\myfont\\itshape', s, { '\\myfont': '\\sffamily\\small' }), { family: 'sans', size: 9, italic: true });
    assert.deepEqual(F.fontOf('\\bfseries\\normalfont\\Large', s), { bold: false, italic: false, caps: false, size: 14.4 });
});

test('lengths', () => {
    near(F.dim('1in'), 72.27);
    near(F.dim('7mm'), 19.92);
    near(F.dim('0.5\\paperwidth', 600), 300);
    assert.equal(F.dim('wide'), null);
});
