// A stand-in for the board runtime, so the tests need no network. Like the real one it mounts the <x-dc> template
// into #dc-root and numbers its elements. The {{ values }} come from the board's JSON script and are filled in late,
// after the page has looked still for a while, as a board that is still loading does.
(() => {
  const FILL_MS = 2500;
  const boot = () => {
    const name = decodeURIComponent(location.pathname.split('/').pop()).replace(/\.dc\.html$/, '');
    const src = document.querySelector('x-dc');
    const vals = JSON.parse(document.querySelector('script[data-dc-script]')?.textContent || '{}');
    const tpl = document.createElement('template');
    tpl.innerHTML = src.innerHTML;
    tpl.content.querySelectorAll('*').forEach((e, i) => e.setAttribute('data-dc-tpl', i + 1));
    src.style.display = 'none';
    const annotated = tpl.innerHTML;
    const root = document.createElement('div');
    root.id = 'dc-root';
    document.body.append(root);
    window.__dcRootName = () => name;
    window.__dcAnnotatedTemplate = () => annotated;
    if (!src.children.length) return; // an empty template: the board never starts
    const host = document.createElement('div');
    host.setAttribute('data-sc-name', name);
    host.innerHTML = annotated.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => `<span class="sc-interp sc-missing" data-k="${k}"></span>`);
    root.append(host);
    // What React leaves on an element with onClick.
    for (const e of host.querySelectorAll('[data-click]')) e.__reactProps$test = { onClick() {} };
    for (const e of host.querySelectorAll('[data-down]')) e.__reactProps$test = { onPointerDown() {} };
    setTimeout(() => {
      for (const e of host.querySelectorAll('.sc-missing')) {
        const k = e.dataset.k;
        if (!(k in vals)) console.warn(`[dc-runtime] ${name}: {{ ${k} }} never resolved — rendered as empty`);
        e.replaceWith(document.createTextNode(vals[k] ?? ''));
      }
    }, FILL_MS);
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', boot);
  else boot();
})();
