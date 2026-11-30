// The page's own features in the app's real page: \input files, citations, suggesting, comments, tables, undo,
// find and replace, inserting citations and cross-references. Run by tests/run_webkit.sh features.
const page = document.getElementById('page');
for (let i = 0; i < 100 && !page.childNodes.length; i++) await new Promise(r => setTimeout(r, 100));
const wait = ms => new Promise(r => setTimeout(r, ms));
const out = {};
function select(needle, collapseEnd) {
    const w = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
        const i = n.data.indexOf(needle);
        if (i < 0) continue;
        const r = document.createRange();
        r.setStart(n, i); r.setEnd(n, i + needle.length);
        if (collapseEnd !== undefined) r.collapse(!collapseEnd);
        const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
        return r;
    }
    throw new Error('not found: ' + needle);
}
function typeIn(inputType, data) {
    page.dispatchEvent(new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true }));
}
page.focus();
out.cite = page.querySelector('.dn-cite').textContent;
out.refs = page.querySelectorAll('.dn-references li').length;
out.includeShown = !!page.querySelector('.dn-include[data-path="chapters/one.tex"]');
out.suggestionCard = !!document.querySelector('#margin .card.suggestion');

// an edit in the chapter file
select('two steps'); document.execCommand('insertText', false, 'three steps');

// suggesting: a word typed and one deleted, both tracked
DN.setMode('suggest');
select('fast', true); typeIn('insertText', ' and'); typeIn('insertText', ' simple');
select('Programs'); typeIn('deleteContentBackward', null);
DN.setMode('edit');

// a comment
select('literature');
DN.exec('comment');
await wait(50);
const ta = document.querySelector('#margin textarea');
out.commentEditor = !!ta;
if (ta) { ta.value = 'Says who?'; ta.dispatchEvent(new Event('blur')); }

// a table row
const cell = [...page.querySelectorAll('table.dn-tabedit td')].find(td => td.textContent === 'alpha');
const r = document.createRange(); r.selectNodeContents(cell); r.collapse(false);
window.getSelection().removeAllRanges(); window.getSelection().addRange(r);
document.dispatchEvent(new Event('selectionchange'));
const ops = document.getElementById('table-ops'); ops.value = 'row-below'; ops.dispatchEvent(new Event('change'));
const rows = [...page.querySelectorAll('table.dn-tabedit tr')];
rows[rows.length - 1].cells[0].textContent = 'beta'; rows[rows.length - 1].cells[1].textContent = '2';

// undo, then redo, the last change: a word made bold
select('review'); DN.exec('bold');
const bolded = !!page.querySelector('b');
DN.undo();
out.undo = bolded && !page.querySelector('b');
DN.redo();
out.redo = !!page.querySelector('b');

// find and replace
DN.find();
const fi = document.getElementById('find-input'); fi.value = 'work'; fi.dispatchEvent(new Event('input'));
out.found = document.getElementById('find-count').textContent;
document.getElementById('replace-input').value = 'papers';
document.getElementById('find-all').click();

// a citation from the bibliography, and a cross-reference to a section
select('papers', true);
DN.exec('cite');
const pk = document.getElementById('pk-input'); pk.value = 'lamport'; pk.dispatchEvent(new Event('input'));
pk.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
select('three steps', true);
DN.exec('ref');
pk.value = 'Introduction'; pk.dispatchEvent(new Event('input'));
pk.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
// a footnote, typed in its popover
select('It is fast', true);
DN.exec('footnote');
document.getElementById('se-input').value = 'Measured on a laptop.';
document.getElementById('se-apply').click();
out.footnote = (page.querySelector('.dn-footnote-mark') || {}).textContent;
// a figure for a picture the app saved into the project
select('The method', true);
DN.insertFigure('figures/diagram.png');
const cap = page.querySelector('.dn-float .dn-caption-body');
cap.textContent = 'The pipeline.';
page.dispatchEvent(new Event('input'));
await wait(400);
out.citeAfter = [...page.querySelectorAll('.dn-cite')].map(c => c.textContent);
out.refText = (page.querySelector('.dn-ref') || {}).textContent;
out.cards = document.querySelectorAll('#margin .card').length;
return Object.assign({ save: true }, out);
