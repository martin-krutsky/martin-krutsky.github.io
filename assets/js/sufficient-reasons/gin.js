// Minimal GIN forward pass (sum aggregation, BatchNorm folded into the
// second MLP layer, sum pooling, 2-layer head) — the paper's trained model,
// exported by sufrex/scripts/web_export.py as raw float32 weights.

function view(buf, [off, len]) {
  return new Float32Array(buf, off * 4, len);
}

// y[r] = act(W x[r] + b), W row-major (outD x inD)
function linear(x, rows, W, b, inD, outD, relu, y) {
  for (let r = 0; r < rows; r++) {
    const xo = r * inD, yo = r * outD;
    for (let o = 0; o < outD; o++) {
      let acc = b[o];
      const wo = o * inD;
      for (let i = 0; i < inD; i++) acc += W[wo + i] * x[xo + i];
      y[yo + o] = relu && acc < 0 ? 0 : acc;
    }
  }
  return y;
}

export class GIN {
  constructor(meta, buffer, maxNodes = 32) {
    this.layers = meta.layers.map((l) => ({
      eps: l.eps, inD: l.in, outD: l.out, hid: l.W1[1] / l.in,
      W1: view(buffer, l.W1), b1: view(buffer, l.b1),
      W2: view(buffer, l.W2), b2: view(buffer, l.b2),
    }));
    const h = meta.head;
    this.head = { inD: h.in, hid: h.hid, outD: h.out,
      W1: view(buffer, h.W1), b1: view(buffer, h.b1),
      W2: view(buffer, h.W2), b2: view(buffer, h.b2) };
    const w = Math.max(...this.layers.map((l) => Math.max(l.hid, l.outD, l.inD)));
    this.bufA = new Float32Array(maxNodes * w);
    this.bufB = new Float32Array(maxNodes * w);
    this.bufC = new Float32Array(maxNodes * w);
  }

  static async load(url) {
    const meta = await (await fetch(url)).json();
    const wurl = new URL(meta.weights, new URL(url, location.href));
    const buf = await (await fetch(wurl)).arrayBuffer();
    return Object.assign(new GIN(meta, buf), { meta });
  }

  // feats: Array(n) of [P1, P2] (0/1); adj: Array(n) of neighbour lists
  logits(feats, adj) {
    const n = feats.length;
    let d = feats[0].length;
    let x = this.bufA;
    for (let i = 0; i < n; i++) for (let k = 0; k < d; k++) x[i * d + k] = feats[i][k];
    for (const L of this.layers) {
      const agg = x === this.bufA ? this.bufB : this.bufA;
      for (let i = 0; i < n; i++) {
        const io = i * d;
        for (let k = 0; k < d; k++) agg[io + k] = (1 + L.eps) * x[io + k];
        for (const j of adj[i]) {
          const jo = j * d;
          for (let k = 0; k < d; k++) agg[io + k] += x[jo + k];
        }
      }
      linear(agg, n, L.W1, L.b1, L.inD, L.hid, true, this.bufC);
      x = linear(this.bufC, n, L.W2, L.b2, L.hid, L.outD, true, x);
      d = L.outD;
    }
    const H = this.head;
    const pooled = new Float32Array(d);
    for (let i = 0; i < n; i++) for (let k = 0; k < d; k++) pooled[k] += x[i * d + k];
    const z = linear(pooled, 1, H.W1, H.b1, H.inD, H.hid, true, new Float32Array(H.hid));
    return Array.from(linear(z, 1, H.W2, H.b2, H.hid, H.outD, false, new Float32Array(H.outD)));
  }

  predict(feats, adj) {
    const l = this.logits(feats, adj);
    return l[1] > l[0] ? 1 : 0;
  }
}

// bit vector (edge bits in edgeSlots order, then n*m node-major feature
// bits) -> { feats, adj }
export function bitsToGraph(bits, n, m, edgeSlots) {
  const adj = Array.from({ length: n }, () => []);
  edgeSlots.forEach(([u, v], i) => { if (bits[i]) { adj[u].push(v); adj[v].push(u); } });
  const E = edgeSlots.length, feats = [];
  for (let i = 0; i < n; i++) {
    const f = [];
    for (let p = 0; p < m; p++) f.push(bits[E + i * m + p] ? 1 : 0);
    feats.push(f);
  }
  return { feats, adj };
}
