// ============================================================
// A small floating action menu: what opens when you click an item's name
// or right-click its row (the sheet's inventory, the ship's hold).
//
// One menu at a time. It opens at the pointer for a right-click and under
// the clicked element otherwise, stays on screen, and closes on Escape, a
// click elsewhere, scrolling or resizing. Arrow keys move between entries;
// focus goes back to where it was when it closes.
// ============================================================

let current = null;

export function closeMenu({ restoreFocus = true } = {}) {
  if (!current) return;
  const { el, previousFocus, onKey, onDown, onAway } = current;
  current = null;
  el.remove();
  document.removeEventListener("keydown", onKey, true);
  document.removeEventListener("pointerdown", onDown, true);
  window.removeEventListener("scroll", onAway, true);
  window.removeEventListener("resize", onAway);
  if (restoreFocus && previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
}

// items: [{ label, hint?, danger?, disabled?, run() }] — or "-" for a line.
// Lines at either end or next to each other are dropped, so callers can
// add groups that may turn out empty.
// at: { x, y } (page pointer position) or { anchor: element }.
export function openMenu({ title = "", items: given, at }) {
  closeMenu({ restoreFocus: false });
  const items = given.filter((item, i, all) =>
    item !== "-" || (i > 0 && all[i - 1] !== "-" && all.slice(i + 1).some(next => next !== "-")));
  if (!items.some(i => i !== "-")) return false;

  const el = document.createElement("div");
  el.className = "context-menu";
  el.setAttribute("role", "menu");
  if (title) {
    const head = document.createElement("div");
    head.className = "context-menu-title";
    head.textContent = title;
    el.appendChild(head);
  }
  items.forEach(item => {
    if (item === "-") {
      const line = document.createElement("div");
      line.className = "context-menu-line";
      line.setAttribute("role", "separator");
      el.appendChild(line);
      return;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("role", "menuitem");
    btn.className = item.danger ? "context-menu-item danger-text" : "context-menu-item";
    btn.disabled = !!item.disabled;
    const label = document.createElement("span");
    label.textContent = item.label;
    btn.appendChild(label);
    if (item.hint) {
      const hint = document.createElement("span");
      hint.className = "context-menu-hint";
      hint.textContent = item.hint;
      btn.appendChild(hint);
    }
    btn.addEventListener("click", () => {
      closeMenu();
      item.run();
    });
    el.appendChild(btn);
  });
  document.body.appendChild(el);

  // Place it, then keep it inside the viewport.
  let x, y;
  if (at.anchor) {
    const r = at.anchor.getBoundingClientRect();
    x = r.left;
    y = r.bottom + 4;
  } else {
    x = at.x - window.scrollX;
    y = at.y - window.scrollY;
  }
  const w = el.offsetWidth, h = el.offsetHeight;
  const vw = document.documentElement.clientWidth, vh = window.innerHeight;
  if (x + w > vw - 8) x = Math.max(8, vw - w - 8);
  if (y + h > vh - 8) y = Math.max(8, (at.anchor ? at.anchor.getBoundingClientRect().top - h - 4 : y - h));
  el.style.left = `${x + window.scrollX}px`;
  el.style.top = `${y + window.scrollY}px`;

  const buttons = () => [...el.querySelectorAll(".context-menu-item:not(:disabled)")];
  const onKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); closeMenu(); return; }
    if (e.key === "Tab") { closeMenu({ restoreFocus: false }); return; }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const list = buttons();
      const i = list.indexOf(document.activeElement);
      list[(i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus();
    }
  };
  const onDown = (e) => { if (!el.contains(e.target)) closeMenu({ restoreFocus: false }); };
  const onAway = (e) => { if (e.type === "resize" || !el.contains(e.target)) closeMenu({ restoreFocus: false }); };
  current = { el, previousFocus: document.activeElement, onKey, onDown, onAway };
  document.addEventListener("keydown", onKey, true);
  // Next tick, so the click that opened the menu doesn't close it again.
  setTimeout(() => {
    if (current?.el !== el) return;
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("scroll", onAway, true);
    window.addEventListener("resize", onAway);
  }, 0);
  buttons()[0]?.focus({ preventScroll: true });
  return true;
}
