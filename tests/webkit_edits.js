// Edits made the way a person makes them (selection + toolbar commands + typing) in the app's real page.
// Run by tests/run_webkit.sh through the app's DOCNIMBLE_TEST hook; the body of an async function.
const page = document.getElementById('page');
for (let i = 0; i < 100 && !page.childNodes.length; i++) await new Promise(r => setTimeout(r, 100));
const before = DN.serialize();
function select(needle, from) {
    const w = document.createTreeWalker(from || page, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
        const i = n.data.indexOf(needle);
        if (i < 0) continue;
        const r = document.createRange();
        r.setStart(n, i); r.setEnd(n, i + needle.length);
        const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
        return true;
    }
    throw new Error('not found: ' + needle);
}
page.focus();
select('independent draws'); DN.exec('bold');
select('sample mean'); DN.exec('italic');
select('says'); document.execCommand('insertText', false, 'shows');
select('simple'); DN.exec('strikeThrough');
select('What we assume'); DN.exec('formatBlock', 'h4');
select('Their variance is finite'); document.execCommand('insertText', false, 'The variance is finite');
// a new paragraph after the last one
select('shows, see');
const last = window.getSelection().anchorNode.parentElement.closest('p');
const r = document.createRange(); r.selectNodeContents(last); r.collapse(false);
window.getSelection().removeAllRanges(); window.getSelection().addRange(r);
document.execCommand('insertParagraph');
document.execCommand('insertText', false, 'A new paragraph with 50% of "quotes" & H');
DN.exec('subscript'); document.execCommand('insertText', false, '2');
DN.exec('subscript'); document.execCommand('insertText', false, 'O.');
return { save: true, before, dirty: DN.isDirty() };
