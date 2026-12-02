// Product photos for the fictional Lumen Bikes store in the listing images: simple flat SVG drawings made here (no
// stock photos, nothing fetched). One look per product: frame colour, wheel size and a detail (rear shock, rack and
// mudguards, battery, drop bars, small wheels).
const LOOKS = {
  'trail-pro': { bg: '#e3efe9', frame: '#0f766e', kind: 'trail' },
  'commuter-lite': { bg: '#e7e9f4', frame: '#3b4a8c', kind: 'commuter' },
  'e-city': { bg: '#f5ebdd', frame: '#b45309', kind: 'ebike' },
  'kids-16': { bg: '#f6e6ee', frame: '#be185d', kind: 'kids' },
  'gravel-x': { bg: '#e6eaee', frame: '#475569', kind: 'gravel' },
};

function wheel(cx, cy, r) {
  const spokes = Array.from({ length: 12 }, (_, i) => {
    const a = (i / 12) * Math.PI * 2;
    return `M${cx} ${cy}L${(cx + Math.cos(a) * (r - 7)).toFixed(1)} ${(cy + Math.sin(a) * (r - 7)).toFixed(1)}`;
  }).join('');
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#1f2430" stroke-width="7"/>
  <circle cx="${cx}" cy="${cy}" r="${r - 6}" fill="none" stroke="#9aa3ad" stroke-width="1.6"/>
  <path d="${spokes}" stroke="#9aa3ad" stroke-width="1.1"/><circle cx="${cx}" cy="${cy}" r="4" fill="#1f2430"/>`;
}

/** An SVG drawing of the product (480 x 360, 4:3 like a product card). */
export function productSvg(handle) {
  const L = LOOKS[handle] || { bg: '#eceff1', frame: '#334155', kind: 'commuter' };
  const kids = L.kind === 'kids';
  const r = kids ? 46 : 58;
  const ground = kids ? 330 : 336;
  const cy = ground - r;
  const rx = kids ? 150 : 128, fx = kids ? 330 : 352; // rear and front hub x
  // geometry: bottom bracket, seat top, head tube top/bottom
  const bb = { x: kids ? 228 : 232, y: cy + (kids ? 6 : 8) };
  const st = { x: bb.x - (kids ? 18 : 26), y: cy - (kids ? 84 : 112) };
  const ht = { x: fx - (kids ? 34 : 44), y: cy - (kids ? 92 : 118) };
  const hb = { x: ht.x + 10, y: ht.y + (kids ? 30 : 38) };
  const f = L.frame;
  const tube = (pts, w = 9) => `<path d="${pts}" fill="none" stroke="${f}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  let extra = '';
  if (L.kind === 'trail') extra = `<rect x="${(bb.x + st.x) / 2 - 4}" y="${(bb.y + st.y) / 2 - 2}" width="34" height="12" rx="6" fill="#f59e0b" transform="rotate(-28 ${(bb.x + st.x) / 2} ${(bb.y + st.y) / 2})"/>`;
  if (L.kind === 'commuter') extra = `<path d="M${rx - 10} ${cy - r - 12}Q${rx + 30} ${cy - r - 26} ${st.x + 12} ${st.y + 26}" fill="none" stroke="#1f2430" stroke-width="5" stroke-linecap="round"/>
    <path d="M${rx - 48} ${cy - 30}A${r + 8} ${r + 8} 0 0 1 ${rx + 30} ${cy - r - 4}" fill="none" stroke="${f}" stroke-width="5" stroke-linecap="round" opacity=".6"/>
    <path d="M${fx - 40} ${cy - r}A${r + 8} ${r + 8} 0 0 1 ${fx + 50} ${cy - 24}" fill="none" stroke="${f}" stroke-width="5" stroke-linecap="round" opacity=".6"/>
    <circle cx="${hb.x + 14}" cy="${hb.y + 6}" r="7" fill="#fde68a" stroke="#1f2430" stroke-width="3"/>`;
  if (L.kind === 'ebike') extra = `<rect x="${(bb.x + ht.x) / 2 - 30}" y="${(bb.y + hb.y) / 2 - 12}" width="64" height="22" rx="8" fill="#1f2430" transform="rotate(-41 ${(bb.x + ht.x) / 2} ${(bb.y + hb.y) / 2})"/>
    <circle cx="${rx}" cy="${cy}" r="16" fill="#1f2430"/>`;
  const bars = L.kind === 'gravel'
    ? `<path d="M${ht.x} ${ht.y}L${ht.x + 4} ${ht.y - 14}L${ht.x + 30} ${ht.y - 14}Q${ht.x + 46} ${ht.y - 12} ${ht.x + 40} ${ht.y + 8}L${ht.x + 30} ${ht.y + 12}" fill="none" stroke="#1f2430" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`
    : `<path d="M${ht.x} ${ht.y}L${ht.x - 4} ${ht.y - 20}M${ht.x - 18} ${ht.y - 22}L${ht.x + 14} ${ht.y - 18}" fill="none" stroke="#1f2430" stroke-width="6" stroke-linecap="round"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="40 130 400 300" width="480" height="360">
  <rect width="480" height="480" fill="${L.bg}"/>
  <ellipse cx="240" cy="${ground + 6}" rx="190" ry="10" fill="#000" opacity=".08"/>
  ${wheel(rx, cy, r)}${wheel(fx, cy, r)}
  ${tube(`M${rx} ${cy}L${bb.x} ${bb.y}L${st.x} ${st.y}Z`, 7)}
  ${tube(`M${bb.x} ${bb.y}L${ht.x + 6} ${hb.y}L${ht.x} ${ht.y}L${st.x + 2} ${st.y + 6}`)}
  ${tube(`M${ht.x} ${ht.y}L${fx} ${cy}`, 8)}
  ${extra}
  <circle cx="${bb.x}" cy="${bb.y}" r="13" fill="none" stroke="#1f2430" stroke-width="4"/>
  <path d="M${st.x} ${st.y}L${st.x - 4} ${st.y - 16}" stroke="#1f2430" stroke-width="6" stroke-linecap="round"/>
  <path d="M${st.x - 26} ${st.y - 20}Q${st.x - 6} ${st.y - 28} ${st.x + 18} ${st.y - 20}L${st.x + 12} ${st.y - 13}L${st.x - 22} ${st.y - 13}Z" fill="#1f2430"/>
  ${bars}
</svg>`;
}

export const HANDLES = Object.keys(LOOKS);
