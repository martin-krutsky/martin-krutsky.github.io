// Interactive companion page for "Sufficient Reasons for Explaining GNNs".
// Section 1: the three-node motivating example (Fig. 1 of the paper),
// judged exhaustively over all completions. Section 3: real instances
// (Mutagenicity molecules and synthetic C2 targets) and the paper's
// trained GINs, run in the browser, with our sufficient reason vs. the
// baselines' explanations. Everything is computed client-side.

import { GIN, bitsToGraph } from "./gin.js";

const NS = "http://www.w3.org/2000/svg";
const DATA = "/assets/data/sufficient-reasons/";
const CEX_BUDGET = 1000;   // completions tried by "Find a counterexample"
const TEST_N = 1000;       // completions in "Test 1,000 completions"

function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}
const fmtInt = (x) => x.toLocaleString("en-US");
const pct = (x) => (100 * x).toFixed(x > 0 && x < 0.01 ? 2 : 1).replace(/\.0$/, "") + "%";
const frame = () => new Promise((r) => requestAnimationFrame(r));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// ---------------------------------------------------------------- tooltip
const tip = document.querySelector(".sr-tooltip");
function moveTip(ev) {
  const pad = 8, w = tip.offsetWidth, h = tip.offsetHeight;
  let x = ev.clientX + 14, y = ev.clientY + 16;
  if (x + w > innerWidth - pad) x = ev.clientX - w - 10;
  if (y + h > innerHeight - pad) y = ev.clientY - h - 10;
  tip.style.left = Math.max(pad, x) + "px";
  tip.style.top = Math.max(pad, y) + "px";
}
function showTip(html, ev) { tip.innerHTML = html; tip.hidden = false; moveTip(ev); }
function hideTip() { tip.hidden = true; }
let tipTimer = null;
function flashTip(html, ev) {
  showTip(html, ev);
  clearTimeout(tipTimer);
  tipTimer = setTimeout(hideTip, 1800);
}

// ------------------------------------------------------------------ world
// A fixed-size graph vocabulary: edge slots (i < j, row-major), then n*m
// node-major feature bits. Categorical worlds (molecules) have exactly one
// feature bit (the element) set per node.
const upperSlots = (n) => {
  const s = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) s.push([i, j]);
  return s;
};

class World {
  constructor({ n, m, labels, feats, pos, categorical = false, W = 240, pad = 22 }) {
    Object.assign(this, { n, m, feats, categorical });
    this.labels = labels || [...Array(n).keys()].map(String);
    this.slots = upperSlots(n);
    this.E = this.slots.length;
    this.nbits = this.E + n * m;
    this.slotIdx = new Map(this.slots.map(([u, v], i) => [`${u},${v}`, i]));
    this.setPos(pos, W, pad);
  }
  setPos(pos, W, pad) {
    const xs = pos.map((p) => p[0]), ys = pos.map((p) => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys);
    const span = Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0, 1);
    const s = (W - 2 * pad) / span;
    this.pos = pos.map(([x, y]) => [pad + (x - x0) * s, pad + (y - y0) * s]);
    this.viewW = Math.max(W * 0.6, Math.max(...this.pos.map((p) => p[0])) + pad);
    this.viewH = Math.max(...this.pos.map((p) => p[1])) + pad;
  }
  edgeBit(u, v) { return this.slotIdx.get(u < v ? `${u},${v}` : `${v},${u}`); }
  featBit(i, p) { return this.E + i * this.m + p; }
  info(b) {
    if (b < this.E) return { kind: "edge", u: this.slots[b][0], v: this.slots[b][1] };
    const r = b - this.E;
    return { kind: "feat", i: Math.floor(r / this.m), p: r % this.m };
  }
  lit(b, val) {
    const d = this.info(b);
    if (d.kind === "edge") return `${val ? "" : "¬"}E(${this.labels[d.u]},${this.labels[d.v]})`;
    if (this.categorical) return `el(${this.labels[d.i]}) ${val ? "=" : "≠"} ${this.feats[d.p].name}`;
    return `${val ? "" : "¬"}${this.feats[d.p].name}(${this.labels[d.i]})`;
  }
  element(bits, i) {
    for (let p = 0; p < this.m; p++) if (bits[this.featBit(i, p)]) return p;
    return -1;
  }
  graph(bits) { return bitsToGraph(bits, this.n, this.m, this.slots); }
}

// --------------------------------------------------------- completions
// Mirrors sufrex.encoding: GraphEncoder (independent bits),
// CategoricalFeatureEncoder (uniform element among the non-excluded ones)
// and ValenceCategoricalEncoder (valence-limited atoms and bonds).
function completion(w, base, fixed, opts = {}) {
  const out = Uint8Array.from(base);
  const coin = () => (Math.random() < 0.5 ? 1 : 0);
  if (!w.categorical) {
    for (let b = 0; b < out.length; b++) if (!fixed.has(b)) out[b] = coin();
    return out;
  }
  const { valence, caps, bondW } = opts;
  const cap = (p) => (caps[p] == null ? Infinity : caps[p]);
  const used = new Array(w.n).fill(0);
  if (valence) {
    for (let b = 0; b < w.E; b++) {
      if (fixed.has(b) && base[b]) { const [u, v] = w.slots[b]; used[u] += bondW[b]; used[v] += bondW[b]; }
    }
  }
  const elem = new Array(w.n);
  for (let i = 0; i < w.n; i++) {
    let pinned = -1;
    const allowed = [];
    for (let p = 0; p < w.m; p++) {
      const b = w.featBit(i, p);
      if (fixed.has(b)) { if (base[b]) pinned = p; }
      else if (!valence || cap(p) >= used[i]) allowed.push(p);
    }
    const p = pinned >= 0 ? pinned : pick(allowed);
    elem[i] = p;
    for (let q = 0; q < w.m; q++) {
      const b = w.featBit(i, q);
      if (!fixed.has(b)) out[b] = q === p ? 1 : 0;
    }
  }
  const free = [];
  for (let b = 0; b < w.E; b++) if (!fixed.has(b)) free.push(b);
  if (!valence) { for (const b of free) out[b] = coin(); return out; }
  for (const b of free) out[b] = 0;
  const room = elem.map((p, i) => cap(p) - used[i]);
  for (let k = free.length - 1; k > 0; k--) {           // random visiting order
    const j = Math.floor(Math.random() * (k + 1));
    [free[k], free[j]] = [free[j], free[k]];
  }
  for (const b of free) {
    if (!coin()) continue;
    const [u, v] = w.slots[b], wt = bondW[b];
    if (room[u] >= wt && room[v] >= wt) { out[b] = 1; room[u] -= wt; room[v] -= wt; }
  }
  return out;
}

function valenceViolations(w, bits, caps, bondW) {
  const load = new Array(w.n).fill(0);
  for (let b = 0; b < w.E; b++) if (bits[b]) { const [u, v] = w.slots[b]; load[u] += bondW[b]; load[v] += bondW[b]; }
  const bad = [];
  for (let i = 0; i < w.n; i++) {
    const p = w.element(bits, i), c = caps[p];
    if (c != null && load[i] > c) bad.push(i);
  }
  return bad;
}

// --------------------------------------------------------------- explorer
// Draws a graph (and optionally its literal matrix) for a base graph, a set
// of fixed literals, and the current (edited) completion.
class Explorer {
  constructor(svg, opts = {}) {
    this.svg = svg;
    this.matrix = opts.matrix || null;
    this.chips = opts.chips || null;
    this.onChange = opts.onChange || (() => {});
    this.describe = opts.describe || (() => "");
    this.R = opts.radius || 9;
    this.locked = false;
    this.bindGraph();
  }

  setWorld(w, radius) { this.w = w; if (radius) this.R = radius; }

  setCase(base, fixed) {
    this.base = Uint8Array.from(base);
    this.bits = Uint8Array.from(base);
    this.fixed = new Set(fixed);
    this.hl = null;
    this.render();
  }

  setBits(bits) { this.bits = Uint8Array.from(bits); this.render(); }

  lockedMsg(b) { return `<b>${this.w.lit(b, this.base[b])}</b> is locked: it is part of the explanation.`; }

  toggle(b, ev) {
    if (this.locked) return;
    const w = this.w;
    if (this.fixed.has(b)) { if (ev) flashTip(this.lockedMsg(b), ev); return; }
    if (w.categorical && b >= w.E) {           // set the atom's element
      const { i, p } = w.info(b);
      if (this.bits[b]) { flashTip(`Atom ${w.labels[i]} already is ${w.feats[p].name}: click another element to change it.`, ev); return; }
      const pin = this.pinnedElement(i);
      if (pin >= 0) { flashTip(this.lockedMsg(w.featBit(i, pin)), ev); return; }
      for (let q = 0; q < w.m; q++) this.bits[w.featBit(i, q)] = q === p ? 1 : 0;
    } else {
      this.bits[b] ^= 1;
    }
    this.render();
  }

  pinnedElement(i) {
    for (let p = 0; p < this.w.m; p++) {
      const b = this.w.featBit(i, p);
      if (this.fixed.has(b) && this.base[b]) return p;
    }
    return -1;
  }

  cycleNode(i, ev) {
    if (this.locked) return;
    const w = this.w;
    if (w.categorical) {
      const pin = this.pinnedElement(i);
      if (pin >= 0) { flashTip(this.lockedMsg(w.featBit(i, pin)), ev); return; }
      const allowed = [...Array(w.m).keys()].filter((p) => !this.fixed.has(w.featBit(i, p)));
      const cur = w.element(this.bits, i);
      const next = allowed[(allowed.indexOf(cur) + 1) % allowed.length];
      for (let q = 0; q < w.m; q++) this.bits[w.featBit(i, q)] = q === next ? 1 : 0;
      this.render();
      return;
    }
    const free = [];
    for (let p = 0; p < w.m; p++) {
      const b = w.featBit(i, p);
      if (!this.fixed.has(b)) free.push(b);
    }
    if (!free.length) {
      flashTip(`All features of node ${w.labels[i]} are locked by the explanation.`, ev);
      return;
    }
    let code = 0;
    free.forEach((b, k) => { if (this.bits[b]) code |= 1 << k; });
    code = (code + 1) % (1 << free.length);
    free.forEach((b, k) => { this.bits[b] = (code >> k) & 1; });
    this.render();
  }

  changed(b) { return this.bits[b] !== this.base[b]; }
  nodeChanged(i) {
    for (let p = 0; p < this.w.m; p++) if (this.changed(this.w.featBit(i, p))) return true;
    return false;
  }

  // ---- tooltips
  litTip(b) {
    const v = this.bits[b], w = this.w;
    let s = `<b>${w.lit(b, v)}</b><br>`;
    if (this.fixed.has(b)) s += "Fixed by the explanation.";
    else if (this.changed(b)) s += `Free. Changed by you (input: ${w.lit(b, this.base[b])}).`;
    else s += w.categorical && b >= w.E && v ? "Free. Click another element to change the atom." : "Free: completions may set it either way. Click to toggle.";
    const extra = this.describe(b);
    return extra ? s + "<br>" + extra : s;
  }
  nodeTip(i) {
    const w = this.w;
    let body;
    if (w.categorical) {
      const p = w.element(this.bits, i), pin = this.pinnedElement(i);
      const excl = [...Array(w.m).keys()].filter((q) => this.fixed.has(w.featBit(i, q)) && !this.base[w.featBit(i, q)]);
      body = `${w.feats[p].title || w.feats[p].name}${pin >= 0 ? " (pinned 🔒)" : this.nodeChanged(i) ? " (changed ✎)" : ""}` +
        (excl.length ? `<br>excluded: ${excl.map((q) => w.feats[q].name).join(", ")} 🔒` : "");
    } else {
      body = w.feats.map((f, p) => {
        const b = w.featBit(i, p);
        const lock = this.fixed.has(b) ? " 🔒" : this.changed(b) ? " ✎" : "";
        return `${w.lit(b, this.bits[b])}${lock}`;
      }).join(", ");
    }
    const what = w.categorical ? "Atom" : "Node";
    const act = w.categorical ? "Click: next element" : "Click: cycle free features";
    return `<b>${what} ${w.labels[i]}</b><br>${body}<br><span style="opacity:.75">${act} · drag to another ${what.toLowerCase()}: toggle ${w.categorical ? "bond" : "edge"}</span>`;
  }

  // ---- graph events (click node, drag node→node, click edge)
  bindGraph() {
    const svg = this.svg;
    const toSvg = (ev) => {
      const pt = svg.createSVGPoint();
      pt.x = ev.clientX; pt.y = ev.clientY;
      return pt.matrixTransform(svg.getScreenCTM().inverse());
    };
    let drag = null;
    svg.addEventListener("pointerdown", (ev) => {
      const g = ev.target.closest("[data-node]");
      if (!g) return;
      ev.preventDefault();
      drag = { from: +g.dataset.node, x: ev.clientX, y: ev.clientY, moved: false, line: null };
      svg.setPointerCapture(ev.pointerId);
    });
    svg.addEventListener("pointermove", (ev) => {
      if (!drag) return;
      if (!drag.moved && Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) > 5) {
        drag.moved = true;
        hideTip();
        const [x, y] = this.w.pos[drag.from];
        drag.line = el("line", { class: "drag-line", x1: x, y1: y, x2: x, y2: y }, svg);
      }
      if (drag.moved) {
        const p = toSvg(ev);
        drag.line.setAttribute("x2", p.x);
        drag.line.setAttribute("y2", p.y);
      }
    });
    const end = (ev) => {
      if (!drag) return;
      const d = drag;
      drag = null;
      if (d.line) d.line.remove();
      if (ev.type === "pointercancel") return;
      if (!d.moved) { this.cycleNode(d.from, ev); return; }
      const t = document.elementFromPoint(ev.clientX, ev.clientY)?.closest("[data-node]");
      if (t && +t.dataset.node !== d.from && svg.contains(t)) {
        this.toggle(this.w.edgeBit(d.from, +t.dataset.node), ev);
      }
    };
    svg.addEventListener("pointerup", end);
    svg.addEventListener("pointercancel", end);
  }

  setHighlight(b) {
    this.hl = b;
    this.drawHighlights();
    if (this.chips) {
      for (const c of this.chips.children) c.classList.toggle("hl", +c.dataset.bit === b);
    }
  }

  hoverable(node, b, tipFn) {
    node.addEventListener("pointerenter", (ev) => { this.setHighlight(b); showTip(tipFn(), ev); });
    node.addEventListener("pointermove", moveTip);
    node.addEventListener("pointerleave", () => { this.setHighlight(null); hideTip(); });
  }

  // ---- rendering
  render() {
    this.renderGraph();
    if (this.matrix) this.renderMatrix();
    if (this.chips) this.renderChips();
    this.onChange(this);
  }

  renderGraph() {
    const { w, svg, R } = this;
    svg.replaceChildren();
    svg.setAttribute("viewBox", `0 0 ${w.viewW} ${w.viewH}`);
    const gEdges = el("g", {}, svg);
    this.gGraphHl = el("g", {}, svg);
    const gHits = el("g", {}, svg);
    const gNodes = el("g", {}, svg);
    const order = { "e-removed": 0, "e-free": 1, "e-fixed-abs": 2, "e-fixed": 3, "e-added": 4 };
    const lines = [];
    w.slots.forEach(([u, v], b) => {
      const cur = this.bits[b], orig = this.base[b], fx = this.fixed.has(b);
      let cls = null;
      if (fx) cls = cur ? "e-fixed" : "e-fixed-abs";
      else if (cur && orig) cls = "e-free";
      else if (cur) cls = "e-added";
      else if (orig) cls = "e-removed";
      if (cls) lines.push({ u, v, b, cls });
    });
    lines.sort((a, b) => order[a.cls] - order[b.cls]);
    for (const { u, v, b, cls } of lines) {
      const [x1, y1] = w.pos[u], [x2, y2] = w.pos[v];
      el("line", { class: cls, x1, y1, x2, y2 }, gEdges);
      const hit = el("line", { class: "e-hit", x1, y1, x2, y2 }, gHits);
      this.hoverable(hit, b, () => this.litTip(b));
      hit.addEventListener("click", (ev) => this.toggle(b, ev));
    }
    for (let i = 0; i < w.n; i++) {
      const [x, y] = w.pos[i];
      const g = el("g", { class: "n-node", "data-node": i }, gNodes);
      if (w.categorical) {
        el("circle", { cx: x, cy: y, r: R, class: "n-atom" }, g);
      } else {
        const on = [];
        for (let p = 0; p < w.m; p++) if (this.bits[w.featBit(i, p)]) on.push(p);
        if (on.length <= 1) {
          el("circle", { cx: x, cy: y, r: R, style: `fill:${on.length ? w.feats[on[0]].fill : "#fff"}` }, g);
        } else {
          // pie slices, starting at the bottom and going clockwise (P1 on the left)
          const step = (2 * Math.PI) / on.length;
          on.forEach((p, k) => {
            const a0 = Math.PI / 2 + k * step, a1 = a0 + step;
            const d = `M${x},${y} L${x + R * Math.cos(a0)},${y + R * Math.sin(a0)} A${R},${R} 0 ${step > Math.PI ? 1 : 0} 1 ${x + R * Math.cos(a1)},${y + R * Math.sin(a1)} Z`;
            el("path", { d, style: `fill:${w.feats[p].fill}` }, g);
          });
        }
        el("circle", { class: "n-body", cx: x, cy: y, r: R, fill: "none" }, g);
      }
      // rings: one per fixed feature literal (dashed = fixed absent / excluded)
      let rr = R + 2.6;
      for (let p = 0; p < w.m; p++) {
        const b = w.featBit(i, p);
        if (!this.fixed.has(b)) continue;
        el("circle", {
          cx: x, cy: y, r: rr, fill: "none",
          style: `stroke:${w.feats[p].ring};stroke-width:2;${this.base[b] ? "" : "stroke-dasharray:2.4 1.8"}`,
        }, g);
        rr += 3.2;
      }
      if (this.nodeChanged(i)) el("circle", { class: "n-changed", cx: x, cy: y, r: rr + 0.6 }, g);
      if (w.categorical) {
        const p = w.element(this.bits, i);
        el("text", { class: "n-elem", x, y, style: `fill:${w.feats[p].ring}` }, g).textContent = w.feats[p].short || w.feats[p].name;
        el("text", { class: "n-idx", x: x + R * 0.95, y: y - R * 0.95 }, g).textContent = w.labels[i];
      } else {
        el("text", { class: "n-label", x, y }, g).textContent = w.labels[i];
      }
      g.addEventListener("pointerenter", (ev) => { if (!ev.buttons) showTip(this.nodeTip(i), ev); this.setHighlight(`n${i}`); });
      g.addEventListener("pointermove", (ev) => { if (!ev.buttons) moveTip(ev); });
      g.addEventListener("pointerleave", () => { hideTip(); this.setHighlight(null); });
    }
    this.drawHighlights();
  }

  renderMatrix() {
    const { w } = this, svg = this.matrix, C = 10, off = 12, gap = 6;
    const fx0 = off + w.n * C + gap;
    svg.replaceChildren();
    svg.setAttribute("viewBox", `0 0 ${fx0 + w.m * C + 2} ${off + w.n * C + 2}`);
    const head = el("g", {}, svg);
    for (let i = 0; i < w.n; i++) {
      el("text", { class: "m-head", x: off + i * C + C / 2, y: off / 2 }, head).textContent = w.labels[i];
      el("text", { class: "m-head", x: off / 2, y: off + i * C + C / 2 }, head).textContent = w.labels[i];
    }
    for (let p = 0; p < w.m; p++) {
      el("text", { class: "m-head", x: fx0 + p * C + C / 2, y: off / 2 }, head).textContent = w.feats[p].short || w.feats[p].name;
    }
    const cells = el("g", {}, svg), over = el("g", {}, svg);
    this.gMatHl = el("g", {}, svg);
    const cell = (x, y, b, fill) => {
      const r = el("rect", { class: "m-cell", x, y, width: C, height: C, style: `fill:${fill}` }, cells);
      if (this.fixed.has(b)) el("rect", { class: "m-fixed", x: x + 1, y: y + 1, width: C - 2, height: C - 2 }, over);
      else if (this.changed(b)) el("rect", { class: "m-changed", x: x + 1, y: y + 1, width: C - 2, height: C - 2 }, over);
      this.hoverable(r, b, () => this.litTip(b));
      r.addEventListener("click", (ev) => this.toggle(b, ev));
    };
    for (let i = 0; i < w.n; i++) {
      for (let j = 0; j < w.n; j++) {
        const x = off + j * C, y = off + i * C;
        if (i === j) { el("rect", { class: "m-cell m-diag", x, y, width: C, height: C }, cells); continue; }
        const b = w.edgeBit(i, j);
        cell(x, y, b, this.bits[b] ? "color-mix(in srgb, var(--fixed) 55%, transparent)" : "var(--bg)");
      }
      for (let p = 0; p < w.m; p++) {
        const b = w.featBit(i, p);
        cell(fx0 + p * C, off + i * C, b, this.bits[b] ? w.feats[p].fill : "var(--bg)");
      }
    }
    this.matGeom = { C, off, fx0 };
    this.drawHighlights();
  }

  drawHighlights() {
    const { w } = this, b = this.hl;
    if (this.gGraphHl) {
      this.gGraphHl.replaceChildren();
      if (b !== null && b !== undefined) {
        if (typeof b === "string") {
          const [x, y] = w.pos[+b.slice(1)];
          el("circle", { class: "n-hl", cx: x, cy: y, r: this.R + 9 }, this.gGraphHl);
        } else {
          const d = w.info(b);
          if (d.kind === "edge") {
            const [x1, y1] = w.pos[d.u], [x2, y2] = w.pos[d.v];
            el("line", { class: "e-hl", x1, y1, x2, y2 }, this.gGraphHl);
          } else {
            const [x, y] = w.pos[d.i];
            el("circle", { class: "n-hl", cx: x, cy: y, r: this.R + 9 }, this.gGraphHl);
          }
        }
      }
    }
    if (this.gMatHl && this.matGeom) {
      const { C, off, fx0 } = this.matGeom;
      this.gMatHl.replaceChildren();
      if (b === null || b === undefined) return;
      const box = (x, y, wd = C, h = C) => el("rect", { class: "m-hl", x, y, width: wd, height: h }, this.gMatHl);
      if (typeof b === "string") {
        const i = +b.slice(1);
        box(fx0, off + i * C, w.m * C);
        box(off, off + i * C, w.n * C);
        return;
      }
      const d = w.info(b);
      if (d.kind === "edge") { box(off + d.v * C, off + d.u * C); box(off + d.u * C, off + d.v * C); }
      else box(fx0 + d.p * C, off + d.i * C);
    }
  }

  renderChips() {
    const bits = [...this.fixed].sort((a, b) => a - b);
    this.chips.replaceChildren(...bits.map((b) => {
      const c = document.createElement("span");
      c.className = "sr-chip" + (this.base[b] ? "" : " neg");
      c.dataset.bit = b;
      c.textContent = this.w.lit(b, this.base[b]);
      c.addEventListener("pointerenter", (ev) => { this.setHighlight(b); showTip(this.litTip(b), ev); });
      c.addEventListener("pointermove", moveTip);
      c.addEventListener("pointerleave", () => { this.setHighlight(null); hideTip(); });
      return c;
    }));
  }
}

// ============================================================ section 1
function initHook() {
  const root = document.getElementById("hook");
  const w = new World({
    n: 3, m: 3, labels: ["a", "b", "c"],
    feats: ["p1", "p2", "p3"].map((c, k) => ({
      name: ["Blue", "Green", "Red"][k], fill: `var(--${c}-fill)`, ring: `var(--${c}-ring)`,
    })),
    pos: [[100, 10], [30, 115], [170, 115]], W: 200, pad: 24,
  });
  const base = new Uint8Array(w.nbits);
  base[0] = base[1] = base[2] = 1;                // triangle
  base[w.featBit(0, 1)] = 1;                      // a green
  base[w.featBit(1, 0)] = 1;                      // b blue
  base[w.featBit(2, 2)] = 1;                      // c red

  // "no green neighbour and at least one blue neighbour", on a node subset
  const phi = (bits, nodes = [0, 1, 2]) => {
    const { feats, adj } = w.graph(bits);
    const S = new Set(nodes);
    return nodes.some((x) => {
      const nb = adj[x].filter((y) => S.has(y));
      return nb.every((y) => !feats[y][1]) && nb.some((y) => feats[y][0]);
    }) ? 1 : 0;
  };
  const E = (u, v) => w.edgeBit(u, v), F = (i, p) => w.featBit(i, p);
  const expls = {
    H: { nodes: [1, 2], bits: [E(1, 2), F(1, 0), F(2, 2)],
      note: "Both fidelity tests pass, yet 𝓗 does not even contain the witness <em>a</em>. Keeping only {b, c} makes <em>c</em> a witness, and removing them deletes the only blue node." },
    H2: { nodes: [0, 1], bits: [E(0, 1), F(0, 1), F(1, 0)],
      note: "𝓗′ contains the witness and passes fidelity. It even survives adding back any part of 𝒢. But a same-size graph in which <em>c</em> is green and adjacent to <em>a</em> satisfies 𝓗′ and is negative." },
    S: { nodes: null, bits: [E(0, 1), F(1, 0), F(1, 1), F(2, 1)],
      note: "Four facts, two of them <em>negative</em>: <em>a</em> has the blue neighbour <em>b</em>, and neither <em>b</em> nor <em>c</em> is green. No completion can change the prediction, and dropping any one fact would let one in." },
  };
  const target = phi(base);

  // exhaustive check over all completions of a set of fixed bits
  const completions = (fixed) => {
    const free = [...Array(w.nbits).keys()].filter((b) => !fixed.has(b));
    const out = [];
    for (let code = 0; code < 1 << free.length; code++) {
      const v = Uint8Array.from(base);
      free.forEach((b, k) => { v[b] = (code >> k) & 1; });
      out.push(v);
    }
    return out;
  };
  const dist = (v) => v.reduce((s, x, i) => s + (x !== base[i]), 0);

  const pred = root.querySelector(".sr-pred");
  const ex = new Explorer(root.querySelector(".sr-graph"), {
    chips: root.querySelector(".sr-chips"),
    radius: 14,
    onChange: (e) => {
      const y = phi(e.bits);
      const edited = e.bits.some((x, i) => x !== base[i]);
      pred.innerHTML = `f = ${y} ` + (y === target
        ? `<span class="same">${edited ? "(still positive)" : "(positive: <em>a</em> is a witness)"}</span>`
        : `<span class="flip">flipped: a counterexample</span>`);
    },
  });
  ex.setWorld(w);

  let cur = null, cexList = [], cexPos = 0;
  const cell = (k) => root.querySelector(`[data-t="${k}"]`);
  const cexBtn = root.querySelector('[data-act="cex"]');
  const mark = (ok, txt) => `<span class="${ok ? "ok" : "ko"}">${ok ? "✓" : "✗"} ${txt}</span>`;
  function select(key) {
    cur = expls[key];
    root.querySelectorAll(".sr-tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.expl === key));
    const fixed = new Set(cur.bits);
    ex.setCase(base, fixed);
    if (cur.nodes) {
      const keep = phi(base, cur.nodes), rest = phi(base, [0, 1, 2].filter((i) => !cur.nodes.includes(i)));
      cell("fm").innerHTML = mark(keep === target, `f = ${keep}`);
      cell("fp").innerHTML = mark(rest !== target, `f = ${rest}`);
    } else {
      cell("fm").innerHTML = cell("fp").innerHTML = `<span class="sr-sub">n/a (not a subgraph)</span>`;
    }
    const all = completions(fixed);
    cexList = all.filter((v) => phi(v) !== target).sort((a, b) => dist(a) - dist(b));
    cell("all").innerHTML = mark(!cexList.length, `${fmtInt(all.length - cexList.length)} / ${fmtInt(all.length)}`);
    cell("note").innerHTML = cur.note;
    resetCex();
  }
  // Counterexample button: "Show …" until clicked, then "Next counterex. (k/N)"
  // with k = the one on display; Reset starts over.
  function resetCex() {
    cexPos = 0;
    cexBtn.disabled = !cexList.length;
    cexBtn.textContent = cexList.length ? "Show a counterexample" : "No counterexample exists";
  }
  root.querySelectorAll(".sr-tabs button").forEach((b) => b.addEventListener("click", () => select(b.dataset.expl)));
  root.querySelector('[data-act="reset"]').addEventListener("click", () => { ex.setBits(base); resetCex(); });
  cexBtn.addEventListener("click", () => {
    if (!cexList.length) return;
    ex.setBits(cexList[cexPos % cexList.length]);
    cexPos++;
    cexBtn.textContent = `Next counterex. (${(cexPos - 1) % cexList.length + 1}/${cexList.length})`;
  });
  select("H");
}

// ============================================================ section 3
const PHI = {
  exist_forall_neg: (feats, adj) =>
    adj.some((nb) => nb.some((y) => feats[y][0]) && nb.every((y) => !feats[y][1])),
  neg_edge: (feats, adj) =>
    feats.some((fx, x) => fx[0] &&
      feats.filter((fy, y) => fy[1] && !adj[x].includes(y)).length >= 4),
};
const INSTANCE_LABELS = {
  "mol-2552": "Molecule #2552: mutagen (Fig. 5 of the paper)",
  "mol-633": "Molecule #633: mutagen",
  "exist_forall_neg-422": "#422: ∃∀¬P, positive (Fig. 4 of the paper)",
  "exist_forall_neg-1231": "#1231: ∃∀¬P, negative",
  "neg_edge-932": "#932: ∃≥4¬E, positive",
  "neg_edge-95": "#95: ∃≥4¬E, negative",
};
const EXPL_NAMES = {
  ours: "Our sufficient reason", gnnexplainer: "GNNExplainer", graphmask: "GraphMask", subgraph: "Subgraph search",
};
// element colours as in the paper's molecule figures
const ELEMENT_COLORS = {
  C: "var(--el-c)", O: "#d62728", N: "#1f4fd6", Cl: "#2b8a3e", S: "#b08900", Br: "#8c2d04", F: "#5c940d", other: "#7048e8",
};
const SYN_FEATS = ["p1", "p2"].map((c, k) => ({
  name: ["P₁", "P₂"][k], fill: `var(--${c}-fill)`, ring: `var(--${c}-ring)`,
}));

async function initPlay() {
  const root = document.getElementById("play");
  const meta = await (await fetch(DATA + "instances.json")).json();
  const models = {};
  const getModel = (key) => (models[key] ||= GIN.load(DATA + `model_${key}.json`));

  const sel = root.querySelector('[data-c="instance"]');
  const groups = { molecule: "Mutagenicity (real molecules)", synthetic: "Synthetic C₂ properties (10 nodes)" };
  for (const [kind, label] of Object.entries(groups)) {
    const og = document.createElement("optgroup");
    og.label = label;
    for (const inst of meta.instances.filter((x) => x.kind === kind)) {
      const o = document.createElement("option");
      o.value = inst.id;
      o.textContent = INSTANCE_LABELS[inst.id] || inst.id;
      og.appendChild(o);
    }
    sel.appendChild(og);
  }

  const predEl = root.querySelector(".sr-pred");
  const infoEl = root.querySelector(".sr-expl-info");
  const modeBox = root.querySelector(".sr-modes");
  const testBox = root.querySelector(".sr-test");
  const dotsSvg = root.querySelector(".sr-dots");
  const summary = root.querySelector(".sr-test-summary");
  const legendEl = root.querySelector(".sr-legend-graph");
  const buttons = [...root.querySelectorAll("button, select")];
  let inst = null, w = null, gin = null, explKey = "ours", mode = "uniform", target = 0, busy = false;
  let bondW = null;

  const isMol = () => inst.kind === "molecule";
  const clsName = (y) => (isMol() ? (y ? "mutagen" : "non-mutagen") : (y ? "positive" : "negative"));
  const modeData = () => inst.modes[mode];
  const sampleOpts = () => ({ valence: mode === "valence", caps: inst.caps, bondW });
  const randomCompletion = () => completion(w, ex.base, ex.fixed, sampleOpts());

  const predict = (bits) => {
    const { feats, adj } = w.graph(bits);
    const l = gin.logits(feats, adj);
    const p1 = 1 / (1 + Math.exp(l[0] - l[1]));
    return { y: p1 > 0.5 ? 1 : 0, p1, phi: isMol() ? null : (PHI[inst.pattern](feats, adj) ? 1 : 0) };
  };

  const ex = new Explorer(root.querySelector(".sr-graph"), {
    matrix: root.querySelector(".sr-matrix"),
    chips: root.querySelector(".sr-chips"),
    describe: (b) => {
      const parts = [];
      if (inst && isMol() && b < w.E) {
        if (ex.base[b]) parts.push(`Bond order ${bondW[b]} in the molecule (used only by valence-respecting completions; the GNN sees just the bond).`);
      }
      if (inst && explKey === "ours" && ex.fixed?.has(b)) {
        parts.push(`During pruning, removing it was rejected in ${Math.round(100 * modeData().rejection_rate[b])}% of the sufficiency tests.`);
      }
      return parts.join("<br>");
    },
    onChange: (e) => {
      if (!gin) return;
      const r = predict(e.bits);
      const nChanged = changes(e.bits);
      const conf = `p(${isMol() ? "mutagen" : "positive"}) = ${r.p1.toFixed(3)}`;
      const extra = [conf];
      if (r.phi !== null) extra.push(`property φ ${r.phi ? "holds" : "does not hold"}`);
      if (isMol() && mode === "valence") {
        const bad = valenceViolations(w, e.bits, inst.caps, bondW);
        if (bad.length) extra.push(`<span class="ko">atom${bad.length > 1 ? "s" : ""} ${bad.join(", ")} over the valence limit: not a valid completion</span>`);
      }
      predEl.innerHTML = r.y === target
        ? `GNN: <span class="same">${clsName(r.y)}</span>${nChanged ? ` (unchanged after ${nChanged} edit${nChanged > 1 ? "s" : ""})` : " (the input)"}<br><span class="sub">${extra.join(" · ")}</span>`
        : `GNN: <span class="flip">${clsName(r.y)}: the prediction flipped!</span><br><span class="sub">${extra.join(" · ")} · a counterexample</span>`;
    },
  });

  // edits counted per edge and per atom/feature (an element change = 1 edit)
  function changes(bits) {
    let n = 0;
    for (let b = 0; b < w.E; b++) n += bits[b] !== ex.base[b];
    for (let i = 0; i < w.n; i++) {
      for (let p = 0; p < w.m; p++) {
        const b = w.featBit(i, p);
        if (bits[b] !== ex.base[b]) { n++; if (w.categorical) break; }
      }
    }
    return n;
  }

  function describeExpl() {
    const e = modeData().explanations[explKey];
    const k = e.bits.length;
    const neg = e.bits.filter((b) => inst.bits[b] === "0").length;
    let s = `<strong>${EXPL_NAMES[explKey]}</strong>: ${k} fact${k === 1 ? "" : "s"} (${k - neg} present, ${neg} ${isMol() ? "absent or excluded" : "absent"}). `;
    const verdict = `<span class="${e.sufficient ? "ok" : "ko"}">${e.sufficient ? "sufficient" : "not sufficient"}</span>`;
    const under = isMol() ? ` under ${mode === "valence" ? "valence-respecting" : "uniform"} completions` : "";
    if (explKey === "ours") {
      s += `Certified ε-sufficient${under} with ε = ${inst.eps}, δ = ${meta.delta}.`;
      if (e.verified_rate !== undefined) s += ` In the paper's check, ${pct(e.verified_rate)} of ${fmtInt(e.verified_n)} fresh completions changed the prediction.`;
    } else if (explKey === "subgraph") {
      const whole = e.nodes.length === inst.n;
      s += `The subgraph induced by ${isMol() ? "atoms" : "nodes"} {${e.nodes.join(", ")}}${whole ? " (the whole input)" : ""}. Paper's verdict${under}: ${verdict}.`;
    } else {
      s += `Its top-${k} facts, matching the size of our reason. Paper's verdict${under}: ${verdict}`;
      s += e.calibrated_k == null ? ", and no top-k is sufficient for this instance." : e.sufficient ? "." : `. It becomes sufficient only at k = ${e.calibrated_k}.`;
    }
    infoEl.innerHTML = s;
  }

  function show() {
    root.querySelectorAll('.sr-tabs[data-tabs="expl"] button').forEach((b) => b.setAttribute("aria-selected", b.dataset.expl === explKey));
    root.querySelectorAll('.sr-tabs[data-tabs="mode"] button').forEach((b) => b.setAttribute("aria-selected", b.dataset.mode === mode));
    testBox.hidden = true;
    ex.setCase([...inst.bits].map(Number), modeData().explanations[explKey].bits);
    describeExpl();
  }

  async function loadInstance(id) {
    inst = meta.instances.find((x) => x.id === id);
    predEl.textContent = "Loading the model…";
    gin = await getModel(inst.model);
    if (isMol()) {
      w = new World({
        n: inst.n, m: inst.m, categorical: true, pos: inst.layout, W: 240, pad: 26,
        feats: inst.elements.map((name) => ({ name, short: name === "other" ? "X" : name, title: name === "other" ? "other (P, I, Na, K, Li, Ca)" : name, fill: "color-mix(in srgb, " + ELEMENT_COLORS[name] + " 45%, transparent)", ring: ELEMENT_COLORS[name] })),
      });
      bondW = new Array(w.E).fill(1);
      for (const [u, v, o] of inst.bond_orders) bondW[w.edgeBit(u, v)] = o;
      root.querySelector(".sr-pattern").innerHTML =
        `A real molecule from the Mutagenicity dataset (hydrogens removed), with ${inst.n} atoms and ${inst.bond_orders.length} bonds, including ${inst.nitro_groups.length} nitro group${inst.nitro_groups.length > 1 ? "s" : ""} (NO₂, a known mutagenic alert). GIN prediction: <strong>${clsName(inst.predicted)}</strong>.`;
    } else {
      w = new World({ n: inst.n, m: inst.m, feats: SYN_FEATS, pos: inst.layout, W: 240, pad: 22 });
      bondW = null;
      const p = gin.meta;
      root.querySelector(".sr-pattern").innerHTML =
        `Target property (${p.name}): ${p.text}, <span class="f">${p.formula}</span>. GIN prediction for this graph: <strong>${clsName(inst.predicted)}</strong>.`;
    }
    ex.setWorld(w, isMol() ? 9.5 : 9);
    modeBox.hidden = !isMol();
    root.classList.toggle("is-mol", isMol());
    legendEl.innerHTML = isMol()
      ? "Atoms are labelled by element (index top-right). Solid black bonds are fixed present, dashed black lines are fixed <em>absent</em> bonds, and a solid ring pins the atom's element (dashed ring = element excluded)."
      : "Solid black edges are fixed present, dashed black edges are fixed <em>absent</em>, and rings are fixed features (dashed ring = fixed <em>absent</em> feature).";
    if (!inst.modes[mode]) mode = "uniform";
    target = inst.predicted;
    show();
  }

  const setBusy = (b) => { busy = b; ex.locked = b; buttons.forEach((x) => (x.disabled = b)); };

  // Revert every edit that is not needed for the flip (greedy; an atom's
  // element is one unit, so the graph stays a valid molecule).
  function simplify(v) {
    const out = Uint8Array.from(v);
    const units = [];
    for (let b = 0; b < w.E; b++) if (out[b] !== ex.base[b]) units.push([b]);
    for (let i = 0; i < w.n; i++) {
      const bs = [...Array(w.m).keys()].map((p) => w.featBit(i, p)).filter((b) => out[b] !== ex.base[b]);
      if (!bs.length) continue;
      if (w.categorical) units.push(bs); else bs.forEach((b) => units.push([b]));
    }
    units.sort(() => Math.random() - 0.5);
    const valid = (x) => !(isMol() && mode === "valence") || !valenceViolations(w, x, inst.caps, bondW).length;
    for (const u of units) {
      const saved = u.map((b) => out[b]);
      u.forEach((b) => (out[b] = ex.base[b]));
      if (predict(out).y === target || !valid(out)) u.forEach((b, k) => (out[b] = saved[k]));
    }
    return out;
  }

  async function findCex() {
    setBusy(true);
    let found = null, tried = 0;
    while (!found && tried < CEX_BUDGET) {
      for (let k = 0; k < 40 && tried < CEX_BUDGET; k++) {
        const v = randomCompletion();
        tried++;
        if (predict(v).y !== target) { found = v; break; }
      }
      predEl.innerHTML = `Sampling completions… ${fmtInt(tried)} / ${fmtInt(CEX_BUDGET)}`;
      await frame();
    }
    setBusy(false);
    if (found) {
      const simple = simplify(found);
      ex.setBits(simple);
      const n = changes(simple);
      predEl.innerHTML += `<br><span class="sub">Found after ${fmtInt(tried)} random completion${tried > 1 ? "s" : ""}, then simplified to the ${n} edit${n > 1 ? "s" : ""} (orange) it needs.` +
        (explKey === "ours" ? ` Our reason is ε-sufficient, not exact: up to ε = ${pct(inst.eps)} of completions may flip. Use “Test 1,000 completions” to see how rare this is.` : "") + `</span>`;
    } else {
      ex.render();
      predEl.innerHTML += `<br><span class="sub">No counterexample among ${fmtInt(CEX_BUDGET)} random completions.</span>`;
    }
  }

  async function runTest() {
    const N = TEST_N, cols = 40, cell = 500 / cols, rows = N / cols;
    setBusy(true);
    testBox.hidden = false;
    dotsSvg.setAttribute("viewBox", `0 0 500 ${rows * cell}`);
    dotsSvg.replaceChildren();
    const dots = [];
    for (let i = 0; i < N; i++) {
      dots.push(el("circle", {
        class: "dot", cx: (i % cols) * cell + cell / 2, cy: Math.floor(i / cols) * cell + cell / 2,
        r: cell * 0.36, style: "fill:var(--border)",
      }, dotsSvg));
    }
    let flips = 0;
    for (let i = 0; i < N;) {
      for (let k = 0; k < 40 && i < N; k++, i++) {
        const v = randomCompletion();
        const bad = predict(v).y !== target;
        dots[i].style.fill = bad ? "var(--bad)" : "var(--good)";
        if (bad) {
          flips++;
          dots[i].classList.add("bad");
          dots[i].addEventListener("click", () => { if (!busy) ex.setBits(v); });
          dots[i].addEventListener("pointerenter", (ev) => showTip("Counterexample: click to load this completion", ev));
          dots[i].addEventListener("pointerleave", hideTip);
        }
      }
      summary.textContent = `${fmtInt(i)} completions sampled, ${fmtInt(flips)} flipped the prediction…`;
      await frame();
    }
    setBusy(false);
    const rate = flips / N;
    const e = modeData().explanations[explKey], m = modeData().samples_per_test;
    let verdict;
    if (rate > inst.eps) {
      verdict = `<span class="ko">Above ε = ${pct(inst.eps)}</span>: not a sufficient reason.`;
    } else if (!e.sufficient && m) {
      // within eps, but the paper's strict test (no flip among m samples) rejected it
      const fail = 1 - Math.pow(1 - rate, m);
      verdict = `<span class="ok">Within ε = ${pct(inst.eps)}</span>, yet the paper's verdict is <span class="ko">not sufficient</span>: its strict test rejects an explanation as soon as one of m = ${m} sampled completions flips, which at this rate happens with probability ≈ ${pct(fail)}.`;
    } else {
      verdict = `<span class="ok">Within ε = ${pct(inst.eps)}</span>${e.sufficient ? ", as for a sufficient reason." : "."}`;
    }
    summary.innerHTML = `<strong>${fmtInt(flips)} of ${fmtInt(N)}</strong> random${isMol() && mode === "valence" ? " valence-respecting" : ""} completions flip the prediction (${pct(rate)}). ` +
      verdict + (flips ? " Click a red dot to load that completion." : "");
  }

  sel.addEventListener("change", () => loadInstance(sel.value));
  root.querySelectorAll('.sr-tabs[data-tabs="expl"] button').forEach((b) => b.addEventListener("click", () => {
    if (busy) return;
    explKey = b.dataset.expl;
    show();
  }));
  root.querySelectorAll('.sr-tabs[data-tabs="mode"] button').forEach((b) => b.addEventListener("click", () => {
    if (busy) return;
    mode = b.dataset.mode;
    show();
  }));
  root.querySelector('[data-act="reset"]').addEventListener("click", () => ex.setBits(ex.base));
  root.querySelector('[data-act="sample"]').addEventListener("click", () => ex.setBits(randomCompletion()));
  root.querySelector('[data-act="cex"]').addEventListener("click", findCex);
  root.querySelector('[data-act="test"]').addEventListener("click", runTest);

  await loadInstance(sel.value);
}

initHook();
initPlay().catch((err) => {
  console.error(err);
  document.querySelector("#play .sr-pred").textContent = "Could not load the model data.";
});
