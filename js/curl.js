// Pagina che si piega: geometria della piega, ombre e animazione.
// C è il punto del bordo destro che si solleva, P dove è arrivato.
// La piega è l'asse del segmento CP: ciò che sta dalla parte di C si ribalta.

const NONE = 'polygon(0 0, 0 0, 0 0)';
const poly = pts => pts.length < 3 ? NONE : `polygon(${pts.map(p => `${p[0].toFixed(1)}px ${p[1].toFixed(1)}px`).join(',')})`;
// ritaglio di un poligono convesso al semipiano f >= 0
function clip(pts, f) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const A = pts[i], B = pts[(i + 1) % pts.length];
    const fa = f(A[0], A[1]), fb = f(B[0], B[1]);
    if (fa >= 0) out.push(A);
    if ((fa >= 0) !== (fb >= 0)) { const t = fa / (fa - fb); out.push([A[0] + t * (B[0] - A[0]), A[1] + t * (B[1] - A[1])]); }
  }
  return out;
}
export const easeInOut = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
export const easeOut = t => 1 - Math.pow(1 - t, 3);

export class Curl {
  constructor(root, els) {
    this.root = root; // #reader
    Object.assign(this, els); // shadow, frontShade, flapBox, flap
  }

  begin({ moving, below, C, startFolded }) {
    this.W = this.root.clientWidth; this.H = this.root.clientHeight;
    this.moving = moving; this.below = below; this.C = C;
    below.style.zIndex = 1; this.shadow.style.zIndex = 2; moving.style.zIndex = 3; this.frontShade.style.zIndex = 4; this.flapBox.style.zIndex = 5;
    for (const e of [this.shadow, this.frontShade, this.flapBox]) e.hidden = false;
    this.P = startFolded ? this.endPoint() : { ...C };
    this.draw(this.P.x, this.P.y);
  }
  endPoint() { return { x: -this.W, y: this.C.y }; }

  // il bordo della carta non si strappa: P resta entro la larghezza della pagina dal dorso
  clamp(x, y) {
    const cx = 0, cy = this.C.y, r = this.W;
    const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy);
    if (d > r) { x = cx + dx / d * r; y = cy + dy / d * r; }
    return { x: Math.min(x, this.W), y };
  }

  draw(px, py) {
    this.P = { x: px, y: py };
    const { W, H, C } = this;
    const dx = C.x - px, dy = C.y - py, len = Math.hypot(dx, dy);
    if (len < 0.5) {
      this.moving.style.clipPath = '';
      this.frontShade.style.clipPath = NONE; this.flap.style.clipPath = NONE; this.shadow.style.background = 'none';
      return;
    }
    const ux = dx / len, uy = dy / len;            // verso la parte che si ribalta
    const mx = (C.x + px) / 2, my = (C.y + py) / 2; // punto sulla piega
    const side = (x, y) => (x - mx) * ux + (y - my) * uy;
    const rect = [[0, 0], [W, 0], [W, H], [0, H]];
    const front = clip(rect, (x, y) => -side(x, y));
    const folded = clip(rect, side);
    const fp = poly(front);
    this.moving.style.clipPath = fp;
    this.frontShade.style.clipPath = fp;

    // riflessione rispetto alla piega
    const k = mx * ux + my * uy;
    const a = 1 - 2 * ux * ux, b = -2 * ux * uy, d = 1 - 2 * uy * uy;
    this.flap.style.transform = `matrix(${a},${b},${b},${d},${2 * k * ux},${2 * k * uy})`;
    this.flap.style.clipPath = poly(folded);

    // sfumature: posizione della piega lungo una linea di gradiente di direzione v
    const L = Math.abs(W * ux) + Math.abs(H * uy);
    const foldAt = ((mx - W / 2) * ux + (my - H / 2) * uy) + L / 2; // lungo +u
    const ang = v => Math.atan2(v[0], -v[1]) * 180 / Math.PI;
    const depth = Math.min(1, len / (W * 0.5));
    const lift = len / 2; // larghezza della parte ribaltata
    const sw = Math.max(18, Math.min(70, lift * 0.35));
    // ombra sulla pagina scoperta, appena oltre la piega
    this.shadow.style.background = `linear-gradient(${ang([ux, uy])}deg, rgba(0,0,0,0) ${foldAt - 1}px, rgba(0,0,0,${0.32 * depth}) ${foldAt}px, rgba(0,0,0,0) ${foldAt + sw}px)`;
    // la pagina si incurva vicino alla piega
    const back = L - foldAt; // stessa linea, verso opposto
    this.frontShade.style.background = `linear-gradient(${ang([-ux, -uy])}deg, rgba(0,0,0,0) ${back - 1}px, rgba(0,0,0,${0.10 * depth}) ${back}px, rgba(0,0,0,0) ${back + 40}px)`;
    // retro della pagina: luce e ombra dalla piega al bordo
    this.flap.style.backgroundImage = `linear-gradient(${ang([ux, uy])}deg, rgba(0,0,0,.16) ${foldAt}px, rgba(255,255,255,.22) ${foldAt + Math.max(6, lift * 0.18)}px, rgba(255,255,255,.08) ${foldAt + lift * 0.6}px, rgba(0,0,0,.10) ${foldAt + lift}px)`;
  }

  run(to, ms, ease = easeInOut, lift = 0) {
    const from = { ...this.P };
    return new Promise(res => {
      const t0 = performance.now();
      this.done = () => { cancelAnimationFrame(this.raf); clearTimeout(this.safety); this.done = null; this.draw(to.x, to.y); res(); };
      // se lo schermo smette di disegnare (app in secondo piano), la pagina si gira comunque
      this.safety = setTimeout(() => this.done?.(), ms + 250);
      const step = now => {
        const t = Math.min(1, (now - t0) / ms), e = ease(t);
        this.draw(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e - Math.sin(Math.PI * e) * lift);
        if (t < 1) this.raf = requestAnimationFrame(step); else this.done?.();
      };
      this.raf = requestAnimationFrame(step);
    });
  }
  finishNow() { this.done?.(); }

  end() {
    for (const e of [this.moving, this.below]) { if (e) { e.style.clipPath = ''; e.style.zIndex = ''; } }
    for (const e of [this.shadow, this.frontShade, this.flapBox]) e.hidden = true;
    this.moving = this.below = null;
  }
}
