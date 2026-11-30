// The page's Ask on a passage: what the app would send to the agent. Run by tests/run_webkit.sh ask.
const page = document.getElementById('page');
for (let i = 0; i < 100 && !page.childNodes.length; i++) await new Promise(r => setTimeout(r, 100));
const w = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
for (let n = w.nextNode(); n; n = w.nextNode()) {
    const i = n.data.indexOf('The method has two steps');
    if (i < 0) continue;
    const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 'The method has two steps'.length);
    window.getSelection().removeAllRanges(); window.getSelection().addRange(r);
    break;
}
page.focus();
DN.exec('ask');
const pop = document.getElementById('ask');
const shown = !pop.hidden;
document.querySelector('#ask-chips [data-ask^="Tighten"]').click();
await new Promise(r => setTimeout(r, 1500));
return { popover: shown, hiddenAfter: pop.hidden };
