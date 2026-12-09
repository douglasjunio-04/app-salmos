// Teste A/B das headlines da página /oferta/.
// GET /api/ab/?t=oferta-h1           -> sorteia em rodízio (1, 2, 3, 1, 2, 3...) e conta a visita
// GET /api/ab/?t=oferta-h1&ev=click&v=2 -> conta um clique no botão de compra
// GET /api/ab/?stats=oferta-h1       -> resultado do teste (visitas, cliques e vendas por headline)
// As vendas chegam pelo webhook da Hotmart (parâmetro xcod=hl1/hl2/hl3 no link do checkout).
const { redis } = require('./_lib/store');
const TESTS = { 'oferta-h1': 3 };

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const q = req.query || {};
  try {
    if (q.stats) {
      const t = String(q.stats);
      if (!TESTS[t]) return res.status(404).json({ error: 'teste não existe' });
      const n = TESTS[t];
      const [views, clicks, sales] = await Promise.all(['views', 'clicks', 'sales'].map(k => redis('HGETALL', `pcp:ab:${t}:${k}`)));
      const obj = a => { const o = {}; for (let i = 0; a && i < a.length; i += 2) o[a[i]] = +a[i + 1]; return o; };
      const V = obj(views), C = obj(clicks), S = obj(sales);
      const pct = (a, b) => b ? (100 * a / b).toFixed(1) + '%' : '-';
      const rows = [];
      for (let v = 1; v <= n; v++) {
        const vendas = Object.entries(S).filter(([k]) => k.startsWith(v + ':')).reduce((s, [, x]) => s + x, 0);
        const porOferta = Object.fromEntries(Object.entries(S).filter(([k]) => k.startsWith(v + ':')).map(([k, x]) => [k.split(':')[1], x]));
        rows.push({ headline: v, visitas: V[v] || 0, cliques: C[v] || 0, vendas, por_oferta: porOferta,
          clique_por_visita: pct(C[v] || 0, V[v] || 0), venda_por_visita: pct(vendas, V[v] || 0) });
      }
      return res.status(200).json({ teste: t, resultado: rows });
    }
    const t = String(q.t || '');
    const n = TESTS[t];
    if (!n) return res.status(404).json({ error: 'teste não existe' });
    if (q.ev === 'click') {
      const v = parseInt(q.v, 10);
      if (v >= 1 && v <= n) await redis('HINCRBY', `pcp:ab:${t}:clicks`, String(v), 1);
      return res.status(200).json({ ok: true });
    }
    // rodízio: cada visitante novo recebe a próxima headline da fila
    const seq = await redis('INCR', `pcp:ab:${t}:seq`);
    const v = ((seq - 1) % n) + 1;
    await redis('HINCRBY', `pcp:ab:${t}:views`, String(v), 1);
    return res.status(200).json({ v });
  } catch (e) {
    return res.status(500).json({ error: 'erro' });
  }
};
