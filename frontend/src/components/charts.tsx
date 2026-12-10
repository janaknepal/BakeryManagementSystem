import { useMemo, useRef, useState, type ReactNode } from 'react';

/*
 * Small SVG chart kit following the data-viz rules used across the app:
 * - categorical colours in fixed order (series-1 blue, series-2 orange), assigned to the
 *   entity (outlet), never to rank;
 * - one y-axis, recessive grid, thin marks (2px lines, bars <= 24px with 4px rounded ends);
 * - hover tooltip on every chart, legend for >= 2 series plus direct end labels;
 * - a table view for every chart (identity is never colour alone).
 */

const W = 640;
const PAD = { top: 16, right: 72, bottom: 28, left: 56 };

function niceMax(v: number) {
  if (v <= 0) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / exp;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * exp;
}

interface Tip { x: number; y: number; content: ReactNode }

function Tooltip({ tip }: { tip: Tip | null }) {
  if (!tip) return null;
  return (
    <div className="chart-tooltip" style={{ left: tip.x, top: tip.y, transform: 'translate(-50%, calc(-100% - 10px))' }}>
      {tip.content}
    </div>
  );
}

function ChartFrame({ title, legend, table, children }: { title: string; legend?: ReactNode; table: ReactNode; children: ReactNode }) {
  const [asTable, setAsTable] = useState(false);
  return (
    <figure className="chart stack" style={{ margin: 0 }} aria-label={title}>
      <div className="row-between">
        {legend ?? <span />}
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAsTable((v) => !v)} aria-pressed={asTable}>
          {asTable ? 'Show chart' : 'Show table'}
        </button>
      </div>
      {asTable ? <div className="table-wrap">{table}</div> : children}
    </figure>
  );
}

/* ------------------------------------------------------------------ Line chart */

export interface LineSeries { name: string; color: string; values: number[] }

export function LineChart({ title, labels, series, format, height = 240 }: { title: string; labels: string[]; series: LineSeries[]; format: (v: number) => string; height?: number }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values)));
  const innerW = W - PAD.left - PAD.right;
  const innerH = height - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (labels.length <= 1 ? innerW / 2 : (i * innerW) / (labels.length - 1));
  const y = (v: number) => PAD.top + innerH - (v / max) * innerH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const i = Math.round(((px - PAD.left) / innerW) * (labels.length - 1));
    setHover(Math.max(0, Math.min(labels.length - 1, i)));
  };

  let tip: Tip | null = null;
  if (hover !== null && wrap.current) {
    const scale = wrap.current.clientWidth / W;
    tip = {
      x: x(hover) * scale,
      y: y(Math.max(...series.map((s) => s.values[hover] ?? 0))) * scale,
      content: (
        <>
          <div className="t-title">{labels[hover]}</div>
          {series.map((s) => (
            <div className="t-row" key={s.name}>
              <span className="swatch" style={{ background: s.color }} /> {s.name} <b>{format(s.values[hover] ?? 0)}</b>
            </div>
          ))}
        </>
      ),
    };
  }

  const legend = series.length >= 2 ? (
    <div className="legend">
      {series.map((s) => (
        <span key={s.name} className="row" style={{ gap: 6 }}>
          <span className="swatch" style={{ background: s.color }} /> {s.name}
        </span>
      ))}
    </div>
  ) : undefined;

  const table = (
    <table className="table">
      <thead>
        <tr><th>Day</th>{series.map((s) => <th key={s.name} className="num">{s.name}</th>)}</tr>
      </thead>
      <tbody>
        {labels.map((l, i) => (
          <tr key={l}><td>{l}</td>{series.map((s) => <td key={s.name} className="num">{format(s.values[i] ?? 0)}</td>)}</tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <ChartFrame title={title} legend={legend} table={table}>
      <div ref={wrap} style={{ position: 'relative' }}>
        <svg viewBox={`0 0 ${W} ${height}`} role="img" aria-label={title} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
          <g className="axis">
            {ticks.map((t) => (
              <g key={t}>
                <line className={t === 0 ? 'baseline' : 'gridline'} x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} />
                <text x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end">{format(t)}</text>
              </g>
            ))}
            {labels.map((l, i) => (
              (labels.length <= 8 || i % Math.ceil(labels.length / 8) === 0) && (
                <text key={l} x={x(i)} y={height - 8} textAnchor="middle">{l}</text>
              )
            ))}
          </g>
          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + innerH} stroke="var(--border-strong)" strokeDasharray="3 3" />}
          {series.map((s) => (
            <g key={s.name}>
              <path d={s.values.map((v, i) => `${i ? 'L' : 'M'}${x(i)},${y(v)}`).join(' ')} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              {s.values.map((v, i) => (
                <circle key={i} cx={x(i)} cy={y(v)} r={hover === i ? 5 : 0} fill={s.color} stroke="var(--surface)" strokeWidth={2} />
              ))}
              {series.length <= 4 && s.values.length > 0 && (
                <text x={x(s.values.length - 1) + 8} y={y(s.values[s.values.length - 1])} dy="0.32em" fontSize={11} fill="var(--text-2)">{s.name}</text>
              )}
            </g>
          ))}
        </svg>
        <Tooltip tip={tip} />
      </div>
    </ChartFrame>
  );
}

/* ------------------------------------------------------------------ Column chart */

export function ColumnChart({ title, labels, values, format, color = 'var(--series-1)', height = 220, seriesName }: { title: string; labels: string[]; values: number[]; format: (v: number) => string; color?: string; height?: number; seriesName: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const max = niceMax(Math.max(0, ...values));
  const innerW = W - PAD.left - 16;
  const innerH = height - PAD.top - PAD.bottom;
  const band = innerW / Math.max(1, labels.length);
  const barW = Math.min(24, band * 0.7);
  const y = (v: number) => PAD.top + innerH - (v / max) * innerH;
  const ticks = [0, 0.5, 1].map((t) => t * max);

  let tip: Tip | null = null;
  if (hover !== null && wrap.current) {
    const scale = wrap.current.clientWidth / W;
    tip = {
      x: (PAD.left + band * hover + band / 2) * scale,
      y: y(values[hover]) * scale,
      content: (
        <>
          <div className="t-title">{labels[hover]}</div>
          <div className="t-row"><span className="swatch" style={{ background: color }} /> {seriesName} <b>{format(values[hover])}</b></div>
        </>
      ),
    };
  }

  const table = (
    <table className="table">
      <thead><tr><th>{title}</th><th className="num">{seriesName}</th></tr></thead>
      <tbody>{labels.map((l, i) => <tr key={l}><td>{l}</td><td className="num">{format(values[i])}</td></tr>)}</tbody>
    </table>
  );

  return (
    <ChartFrame title={title} table={table}>
      <div ref={wrap} style={{ position: 'relative' }}>
        <svg viewBox={`0 0 ${W} ${height}`} role="img" aria-label={title} onMouseLeave={() => setHover(null)}>
          <g className="axis">
            {ticks.map((t) => (
              <g key={t}>
                <line className={t === 0 ? 'baseline' : 'gridline'} x1={PAD.left} x2={W - 16} y1={y(t)} y2={y(t)} />
                <text x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end">{format(t)}</text>
              </g>
            ))}
          </g>
          {values.map((v, i) => {
            const cx = PAD.left + band * i + band / 2;
            const top = y(v);
            const h = PAD.top + innerH - top;
            const r = Math.min(4, h);
            const x0 = cx - barW / 2;
            // 4px rounded data end, square at the baseline
            const d = h <= 0 ? '' : `M${x0},${top + h} V${top + r} Q${x0},${top} ${x0 + r},${top} H${x0 + barW - r} Q${x0 + barW},${top} ${x0 + barW},${top + r} V${top + h} Z`;
            return (
              <g key={labels[i]} onMouseEnter={() => setHover(i)}>
                <rect x={PAD.left + band * i} y={PAD.top} width={band} height={innerH} fill="transparent" />
                {d && <path d={d} fill={color} opacity={hover === null || hover === i ? 1 : 0.55} />}
                {(labels.length <= 12 || i % 2 === 0) && (
                  <text className="axis" x={cx} y={height - 8} textAnchor="middle" fontSize={11} fill="var(--text-3)">{labels[i]}</text>
                )}
              </g>
            );
          })}
        </svg>
        <Tooltip tip={tip} />
      </div>
    </ChartFrame>
  );
}

/* ------------------------------------------------------------------ Bar list (horizontal, HTML) */

export function BarList({ items, format, color = 'var(--series-1)' }: { items: { label: string; value: number; sub?: string }[]; format: (v: number) => string; color?: string }) {
  const max = useMemo(() => Math.max(1, ...items.map((i) => i.value)), [items]);
  if (!items.length) return <p className="subtle">No data for this period.</p>;
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }}>
      {items.map((it) => (
        <li key={it.label} title={`${it.label}: ${format(it.value)}${it.sub ? ` (${it.sub})` : ''}`}>
          <div className="row-between" style={{ fontSize: 'var(--fs-sm)' }}>
            <span>{it.label}{it.sub && <span className="subtle"> · {it.sub}</span>}</span>
            <b className="num">{format(it.value)}</b>
          </div>
          <div style={{ height: 8, background: 'var(--surface-sunken)', borderRadius: 4, marginTop: 4 }}>
            <div style={{ width: `${(Math.max(0, it.value) / max) * 100}%`, height: '100%', background: color, borderRadius: 4 }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
