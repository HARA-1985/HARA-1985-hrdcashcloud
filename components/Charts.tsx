"use client";
/** 軽量なSVGグラフ（棒・折れ線）。幅は親に合わせて伸縮する */

const H = 240, L = 52, R = 12, T = 14, B = 28;
const man = (v: number) => (Math.abs(v) >= 1e8 ? `${(v / 1e8).toFixed(1)}億` : Math.abs(v) >= 1e4 ? `${Math.round(v / 1e4).toLocaleString("ja-JP")}万` : `${Math.round(v)}`);

function ticks(min: number, max: number, n = 4) {
  if (max === min) max = min + 1;
  const raw = (max - min) / n, p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? raw;
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const out: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

export interface Series { name: string; color: string; values: (number | null)[]; dash?: boolean }

function Frame({ labels, ys, fmt, sel, children, aria, W }: { labels: string[]; ys: number[]; fmt: (v: number) => string; sel?: number; children: (x: (i: number) => number, y: (v: number) => number, bw: number) => React.ReactNode; aria: string; W: number }) {
  const lo = ys[0], hi = ys[ys.length - 1];
  const bw = (W - L - R) / Math.max(1, labels.length);
  const x = (i: number) => L + bw * i + bw / 2;
  const y = (v: number) => T + (H - T - B) * (1 - (v - lo) / (hi - lo || 1));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={aria} style={{ display: "block", overflow: "visible" }}>
      {ys.map((v) => (
        <g key={v}>
          <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke={v === 0 && lo < 0 ? "#C9C6BE" : "#EFEDE8"} />
          <text x={L - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill="#8A8E97" className="num">{fmt(v)}</text>
        </g>
      ))}
      {sel !== undefined && sel >= 0 && <rect x={L + bw * sel} y={T} width={bw} height={H - T - B} fill="#F2F4FE" />}
      {children(x, y, bw)}
      {labels.map((l, i) => <text key={i} x={x(i)} y={H - 8} textAnchor="middle" fontSize="11" fill={i === sel ? "#17191E" : "#8A8E97"} fontWeight={i === sel ? 700 : 400}>{l}</text>)}
    </svg>
  );
}

export function Legend({ items }: { items: { name: string; color: string; dash?: boolean }[] }) {
  return (
    <div className="row wrap muted" style={{ gap: 14, fontSize: 12 }}>
      {items.map((s) => (
        <span key={s.name} className="row" style={{ gap: 6 }}>
          <span style={{ width: 14, height: s.dash ? 0 : 10, borderRadius: 3, background: s.dash ? "transparent" : s.color, borderTop: s.dash ? `2px dashed ${s.color}` : undefined }} />{s.name}
        </span>
      ))}
    </div>
  );
}

/** 棒グラフ（複数系列を横に並べる）＋任意の点線（予算など） */
export function Bars({ labels, bars, line, sel, aria, W = 640 }: { labels: string[]; bars: Series[]; line?: Series; sel?: number; aria: string; W?: number }) {
  const all = [...bars, ...(line ? [line] : [])].flatMap((s) => s.values).filter((v): v is number => v !== null);
  const ys = ticks(Math.min(0, ...all), Math.max(1, ...all));
  return (
    <Frame labels={labels} ys={ys} fmt={man} sel={sel} aria={aria} W={W}>
      {(x, y, bw) => {
        const gw = Math.min(bw * 0.7, 44), w = gw / bars.length;
        return (
          <>
            {bars.map((s, si) => s.values.map((v, i) => v === null ? null : (
              <rect key={`${si}-${i}`} x={x(i) - gw / 2 + w * si + 1} width={Math.max(1, w - 2)} y={Math.min(y(v), y(0))} height={Math.abs(y(0) - y(v))} rx={2}
                fill={s.color} opacity={sel === undefined || sel === i ? 1 : 0.45}><title>{`${labels[i]} ${s.name} ¥${Math.round(v).toLocaleString("ja-JP")}`}</title></rect>
            )))}
            {line && <Path s={line} x={x} y={y} />}
          </>
        );
      }}
    </Frame>
  );
}

function Path({ s, x, y, sel }: { s: Series; x: (i: number) => number; y: (v: number) => number; sel?: number }) {
  const pts = s.values.map((v, i) => (v === null ? null : [x(i), y(v)] as const));
  let d = "", pen = false;
  pts.forEach((p) => { if (!p) { pen = false; return; } d += `${pen ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`; pen = true; });
  return (
    <g>
      <path d={d} fill="none" stroke={s.color} strokeWidth={2} strokeDasharray={s.dash ? "5 4" : undefined} strokeLinejoin="round" />
      {pts.map((p, i) => p && <circle key={i} cx={p[0]} cy={p[1]} r={i === sel ? 5 : s.dash ? 0 : 2.5} fill={s.color} />)}
    </g>
  );
}

/** 折れ線グラフ */
export function Lines({ labels, series, sel, fmt = man, aria, pad = 0, W = 640 }: { labels: string[]; series: Series[]; sel?: number; fmt?: (v: number) => string; aria: string; pad?: number; W?: number }) {
  const all = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
  const lo = all.length ? Math.min(...all) : 0, hi = all.length ? Math.max(...all) : 1;
  const ys = ticks(lo - pad, hi + pad);
  return (
    <Frame labels={labels} ys={ys} fmt={fmt} sel={sel} aria={aria} W={W}>
      {(x, y) => series.map((s) => <Path key={s.name} s={s} x={x} y={y} sel={sel} />)}
    </Frame>
  );
}
