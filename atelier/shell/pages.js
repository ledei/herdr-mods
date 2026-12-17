// Page switcher pill + searchable popover menu for canvases with 2 to 100+ pages.
export const SEARCH_THRESHOLD = 6;

const CHECK_SVG = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

export function pageBoardCounts(boards, firstPageId) {
  const counts = new Map();
  for (const b of boards || []) {
    const pid = b?.page ?? firstPageId;
    if (pid === undefined || pid === null) continue;
    counts.set(pid, (counts.get(pid) || 0) + 1);
  }
  return counts;
}

export function filterPages(pages, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return pages || [];
  return (pages || []).filter((p) => {
    const name = String(p?.name ?? p?.id ?? "").toLowerCase();
    const id = String(p?.id ?? "").toLowerCase();
    return name.includes(q) || id.includes(q);
  });
}

export function createPagePicker({ button, popover, tooltips, onSelect, onOpenChange = () => {} }) {
  const curEl = button?.querySelector(".page-cur");
  const searchRow = popover?.querySelector(".ppop-search");
  const filterInput = popover?.querySelector("#pages-filter");
  const listEl = popover?.querySelector("#pages-list");
  const emptyEl = popover?.querySelector("#pages-empty");

  let pages = [];
  let boards = [];
  let activePage = null;
  let open = false;
  let query = "";

  function syncButton() {
    if (!button) return;
    const hide = pages.length < 2;
    button.hidden = hide;
    if (hide) {
      if (open) setOpen(false);
      return;
    }
    const cur = pages.find((p) => p.id === activePage) ?? pages[0];
    const label = cur ? (cur.name || cur.id) : "";
    if (curEl) curEl.textContent = label;
    tooltips?.setTip(button, `Switch page · ${pages.length} pages`, "P");
    button.setAttribute("aria-label", `Switch page: ${label} (P)`);
  }

  function renderList() {
    if (!listEl) return;
    const firstId = pages[0]?.id ?? null;
    const counts = pageBoardCounts(boards, firstId);
    const items = filterPages(pages, query);
    listEl.replaceChildren(...items.map((p) => {
      const selected = p.id === activePage;
      const btn = el("button", "ppop-item");
      btn.type = "button";
      btn.setAttribute("role", "option");
      btn.dataset.page = p.id;
      btn.setAttribute("aria-selected", String(selected));
      const chk = el("span", "ppop-chk");
      chk.innerHTML = CHECK_SVG;
      const name = el("span", "ppop-name", p.name || p.id);
      const cnt = el("span", "ppop-cnt", String(counts.get(p.id) || 0));
      btn.append(chk, name, cnt);
      btn.onclick = () => {
        setOpen(false);
        if (p.id !== activePage) onSelect?.(p.id);
      };
      return btn;
    }));
    const hasItems = items.length > 0;
    listEl.hidden = !hasItems;
    if (emptyEl) emptyEl.hidden = hasItems;
  }

  function setOpen(on) {
    const want = Boolean(on) && pages.length >= 2;
    if (want === open && (!popover || popover.hidden === !want)) return;
    open = want;
    if (popover) popover.hidden = !open;
    button?.setAttribute("aria-expanded", String(open));
    if (open) {
      tooltips?.hide(true);
      query = "";
      if (filterInput) filterInput.value = "";
      if (searchRow) searchRow.hidden = pages.length < SEARCH_THRESHOLD;
      renderList();
      listEl?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
      requestAnimationFrame(() => {
        if (!open) return;
        if (searchRow && !searchRow.hidden && filterInput) filterInput.focus();
        else (listEl?.querySelector('[aria-selected="true"]') || listEl?.querySelector(".ppop-item"))?.focus();
      });
    }
    onOpenChange(open);
  }

  if (button) button.onclick = () => setOpen(!open);
  if (filterInput) {
    filterInput.addEventListener("input", () => {
      query = filterInput.value;
      renderList();
    });
  }
  if (popover) {
    popover.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        button?.focus();
        return;
      }
      const opts = listEl ? [...listEl.querySelectorAll(".ppop-item")] : [];
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!opts.length) return;
        const down = e.key === "ArrowDown";
        const idx = opts.indexOf(document.activeElement);
        if (document.activeElement === filterInput || idx < 0) (down ? opts[0] : opts[opts.length - 1]).focus();
        else opts[(idx + (down ? 1 : opts.length - 1)) % opts.length].focus();
        return;
      }
      if (e.key === "Enter" && document.activeElement === filterInput) {
        e.preventDefault();
        const pick = query.trim() ? opts[0] : (listEl?.querySelector('[aria-selected="true"]') || opts[0]);
        pick?.click();
      }
    });
  }

  document.addEventListener("pointerdown", (e) => {
    if (open && !popover?.contains(e.target) && !button?.contains(e.target)) setOpen(false);
  }, true);
  addEventListener("blur", () => {
    if (open) setOpen(false);
  });

  return {
    update({ pages: nextPages, boards: nextBoards, activePage: nextActive }) {
      pages = Array.isArray(nextPages) ? nextPages : [];
      boards = Array.isArray(nextBoards) ? nextBoards : [];
      activePage = nextActive ?? null;
      syncButton();
      if (open) {
        if (searchRow) searchRow.hidden = pages.length < SEARCH_THRESHOLD;
        renderList();
      }
    },
    isOpen: () => open,
    setOpen,
    toggle: () => setOpen(!open),
  };
}
