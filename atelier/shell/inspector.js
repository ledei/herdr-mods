// The inspector (V2Select's right panel): for the selected element, its text, colours (fill, colour), size (width,
// height, font size) and position (margin, padding) as the source has them (GET /__atelier/element), and the source
// line. A change goes to POST /__atelier/edit with the sha the fields were read from, as one style declaration or the
// text, so the file changes in that one place; the board reloads from the file watch. Errors show under the field.
import * as api from './api.js';
import { own } from './scope.js';
import { toast } from './comments.js';

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const long = (h) => (h.length === 4 ? '#' + [...h.slice(1)].map((c) => c + c).join('') : h).toLowerCase();
const swatch = (v) => (v && HEX.test(v) ? long(v) : '#000000');
const CLOSE = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
const CHAT_ADD = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h9"/><path d="M16 5h6"/><path d="M19 2v6"/></svg>';
// [section, [label, style property, kind, placeholder from the rendered box]]
const FIELDS = [
  ['Position', [['Margin', 'margin'], ['Padding', 'padding']]],
  ['Size', [['W', 'width', 'num', (b) => b?.[2]], ['H', 'height', 'num', (b) => b?.[3]], ['Font size', 'font-size', 'num']]],
  ['Colour', [['Fill', 'background', 'colour'], ['Colour', 'color', 'colour']]],
];

/** canvas: the canvas id. show({board, id, label, bbox}) or show(null); refresh(file) after a file change. */
export function createInspector({ canvas, onClose = () => {}, onAddToChat = null }) {
  let cur = null, data = null, loadedId = null, n = 0, timer = 0;
  let wantedOpen = false, chatMode = false;
  const panel = own(el('aside', 'ipanel'));
  panel.setAttribute('aria-label', 'Inspector');
  panel.hidden = true;
  document.body.append(panel);

  const typing = () => Boolean(document.activeElement?.matches?.('.ipanel .ifield'));
  async function load() {
    const want = cur, k = ++n;
    if (!want || !wantedOpen) return;
    try {
      const d = await api.json('GET', `/__atelier/element?canvas=${encodeURIComponent(canvas)}&id=${encodeURIComponent(want.id)}`);
      if (k !== n || want !== cur) return;
      loadedId = want.id;
      data = d;
      // A field being typed in keeps what is typed (a hot swap re-reads the element); the next change uses the new sha.
      if (!typing()) render();
    } catch (e) {
      if (k === n && !typing()) { data = null; render(e.message); }
    }
  }

  // The fill is the background-color declaration when the element has one, else background.
  const prop = (p) => (p === 'background' && data.style && data.style['background-color'] !== undefined ? 'background-color' : p);
  // One edit at a time, each with the sha the one before it left: a quick tab to the next field never sends a stale sha.
  // A 409 (the file changed under the panel: an agent's edit) is not retried, since the id may name another element
  // now: the element is read again, and what was typed stays in its field with the reason under it, until it is saved,
  // changed or dropped (Esc). Shown elsewhere by then, it is there when the person comes back to the element.
  let chain = Promise.resolve();
  const refused = new Map(); // element id → Map(field label → {text, why})
  const refusal = (label) => refused.get(data?.id)?.get(label);
  // The element is the one it was typed for: another may be shown by the time it is sent.
  const commit = (edit, label, text, saved) => { const to = data, name = cur.label || to.tag; chain = chain.then(() => send(to, edit, label, text, name, saved)); return chain; };
  const leave = () => { if (panel.contains(document.activeElement)) document.activeElement.blur(); }; // saves what is typed
  async function send(to, edit, label, text, name, saved) {
    const at = data?.id === to.id ? data : to; // still shown: with what was read last
    refused.get(at.id)?.delete(label);
    try {
      const r = await api.json('POST', '/__atelier/edit', { canvas, expectSha: at.sha, edits: [{ id: at.id, ...edit }] });
      const next = r.ids?.[at.id] ?? at.id;
      if (data === at && next !== cur.id) cur = { ...cur, id: next };
      if (next !== at.id && refused.has(at.id)) { refused.set(next, refused.get(at.id)); refused.delete(at.id); }
      Object.assign(at, { sha: r.sha, id: next });
      saved(); // the panel may not be drawn again: another field has the focus
    } catch (e) {
      const why = e.status === 409 ? 'the file changed meanwhile (another edit)' : e.message;
      if (!refused.has(at.id)) refused.set(at.id, new Map());
      refused.get(at.id).set(label, { text, why: `Not saved for ${name}: ${why}. Check it, and press Enter in the field to save it.` });
      if (data !== at || !wantedOpen) toast(`${label} “${text}” for ${name} was not saved: ${why}. It is still in its field.`);
    }
    notes();
    await load();
  }
  const notes = () => { for (const k of panel.querySelectorAll('.inote[data-for]')) k.textContent = refusal(k.dataset.for)?.why || ''; };
  function noteFor(label) {
    const note = el('div', 'inote', refusal(label)?.why || '');
    note.setAttribute('role', 'alert');
    note.dataset.for = label;
    return note;
  }
  function input(value, placeholder, onCommit, label) {
    const i = el('input', 'ifield');
    i.type = 'text';
    i.value = value ?? '';
    i.defaultValue = i.value; // what is saved, as the field shows it: other text isn't saved yet (stepin.js)
    i.value = refusal(label)?.text ?? i.value;
    if (placeholder != null) i.placeholder = String(Math.round(placeholder));
    i.setAttribute('aria-label', label);
    i.spellcheck = false;
    let changes = 0;
    const save = () => { const raw = i.value, text = raw.trim(); if (text !== i.defaultValue) onCommit(text, () => { i.defaultValue = text; if (i.value === raw) i.value = text; }); else { refused.get(data?.id)?.delete(label); notes(); } };
    i.onkeydown = (e) => {
      if (e.key === 'Enter') { const n = changes; i.blur(); if (n === changes) save(); } // also a refused text nobody changed
      if (e.key === 'Escape') { i.value = i.defaultValue; save(); i.blur(); }
    };
    i.onchange = () => { changes++; save(); };
    return i;
  }
  function field(label, p, kind, ph) {
    const row = el('div', 'ikv'), note = noteFor(label);
    const key = prop(p), value = data.style?.[key];
    let sw = null;
    const set = (v, saved) => { const had = sw?.value; return commit({ style: { [key]: v === '' ? null : kind === 'num' && /^-?\d+(\.\d+)?$/.test(v) ? `${v}px` : v } }, label, v, () => { saved(); if (sw) { sw.defaultValue = swatch(v); if (sw.value === had) sw.value = sw.defaultValue; } }); };
    const shown = kind === 'num' && value && /^-?\d+(\.\d+)?px$/.test(value) ? value.slice(0, -2) : value;
    const i = input(shown, ph?.(cur.bbox), set, label);
    i.disabled = !data.style;
    const wrap = el('span', 'ival');
    if (kind === 'colour') {
      sw = el('input', 'iswatch');
      sw.type = 'color';
      sw.value = sw.defaultValue = swatch(value);
      sw.disabled = !data.style;
      sw.setAttribute('aria-label', `${label} colour`);
      sw.style.setProperty('--c', value || 'transparent');
      sw.onchange = () => { const text = i.value = sw.value.toUpperCase(); set(text, () => { i.defaultValue = text; }); };
      wrap.append(sw);
    }
    wrap.append(i);
    row.append(el('span', 'ik', label), wrap);
    return [row, note];
  }

  function render(error) {
    panel.hidden = !(wantedOpen && cur);
    if (panel.hidden) return panel.replaceChildren();
    const head = el('div', 'ihead');
    head.append(el('span', 'iname', cur.label || data?.tag || ''), el('span', 'tag', data ? `${data.tag} · #${data.tid}` : ''));
    if (chatMode && onAddToChat) {
      const addBtn = el('button', 'pclose');
      addBtn.type = 'button';
      addBtn.innerHTML = CHAT_ADD;
      addBtn.title = 'Add to chat';
      addBtn.setAttribute('aria-label', 'Add selection to chat');
      addBtn.onclick = () => onAddToChat(cur);
      head.append(addBtn);
    }
    const closeBtn = el('button', 'pclose');
    closeBtn.type = 'button';
    closeBtn.innerHTML = CLOSE;
    closeBtn.setAttribute('aria-label', 'Close Inspector');
    closeBtn.onclick = () => { wantedOpen = false; render(); onClose(); };
    head.append(closeBtn);
    if (!data) { panel.replaceChildren(head, el('div', 'inote pad err', error || 'Loading…')); return; }
    const parts = [head];
    if (data.text !== null) {
      const sec = el('div', 'isec'), note = noteFor('Text');
      const t = input(data.text, null, (v, saved) => commit({ text: v }, 'Text', v, saved), 'Text');
      t.classList.add('wide');
      const row = el('div', 'ikv');
      row.append(el('span', 'ik', 'Text'), t);
      sec.append(row, note);
      parts.push(sec);
    }
    for (const [title, list] of FIELDS) {
      const sec = el('div', 'isec');
      sec.append(el('div', 'ititle', title));
      for (const [label, p, kind, ph] of list) sec.append(...field(label, p, kind, ph));
      parts.push(sec);
    }
    if (!data.style) parts.push(el('div', 'inote pad', `This element's style is ${data.styleWhy}.`));
    parts.push(el('div', 'isrc', `Source: ${data.file}, line ${data.line}`));
    panel.replaceChildren(...parts);
  }

  return {
    show(s) {
      const same = s && cur && s.id === cur.id && s.board === cur.board;
      if (!same) leave();
      cur = s && s.id ? s : null;
      if (!cur) wantedOpen = false;
      if (!same) { data = null; loadedId = null; render(); if (wantedOpen && cur) load(); }
      else if (s.bbox) cur = { ...cur, bbox: s.bbox };
    },
    setOpen(on) {
      if (!on) leave();
      wantedOpen = Boolean(on) && Boolean(cur);
      render();
      if (wantedOpen && cur && loadedId !== cur.id) load();
    },
    isOpen: () => wantedOpen && Boolean(cur),
    setChatMode(on) {
      chatMode = Boolean(on);
      if (wantedOpen && cur && !typing()) render();
    },
    refresh(file) {
      if (!cur || cur.board !== file) return;
      loadedId = null;
      if (!wantedOpen) return;
      clearTimeout(timer);
      timer = setTimeout(load, 150);
    },
  };
}
