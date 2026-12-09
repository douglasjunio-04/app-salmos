// Webhook da Hotmart: recebe cada mudança de compra e atualiza o acesso do comprador.
const { redis, norm, validEmail, getBuyer, setBuyer, readBody } = require('./_lib/store');
const PRODUCT_APP = String(process.env.HOTMART_PRODUCT_APP || '9032232');
const PRODUCT_BIB = String(process.env.HOTMART_PRODUCT_BIB || '');
const ACTIVE = ['PURCHASE_APPROVED', 'PURCHASE_COMPLETE', 'APPROVED', 'COMPLETE'];
const PENDING = ['PURCHASE_BILLET_PRINTED', 'PURCHASE_DELAYED', 'BILLET_PRINTED', 'WAITING_PAYMENT', 'PRINTED_BILLET'];
const REVOKED = ['PURCHASE_REFUNDED', 'PURCHASE_CHARGEBACK', 'PURCHASE_CANCELED', 'REFUNDED', 'CHARGEBACK', 'CANCELED', 'CANCELLED', 'BLOCKED'];
const EXPIRED = ['PURCHASE_EXPIRED', 'EXPIRED'];
// ofertas do app que também liberam a Biblioteca (página /oferta/: Plan Completo + Biblioteca)
const COMBO = String(process.env.HOTMART_OFFERS_COMBO || '5exb2kca').split(',').map(x => x.trim()).filter(Boolean);
module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(200).json({ ok: true, info: 'Webhook Palabra con Poder' });
  const body = await readBody(req);
  const expected = process.env.HOTMART_HOTTOK;
  const got = req.headers['x-hotmart-hottok'] || body.hottok;
  if (!expected) return res.status(503).json({ error: 'HOTMART_HOTTOK não configurado' });
  if (got !== expected) return res.status(401).json({ error: 'hottok inválido' });
  const d = body.data || {};
  const event = String(body.event || '').toUpperCase();
  const status = String((d.purchase && d.purchase.status) || body.status || '').toUpperCase();
  const email = norm((d.buyer && d.buyer.email) || body.email);
  const prodId = String((d.product && d.product.id) || body.prod || '');
  const prodName = String((d.product && d.product.name) || body.prod_name || '');
  const tx = (d.purchase && d.purchase.transaction) || body.transaction || '';
  const offer = String((d.purchase && d.purchase.offer && d.purchase.offer.code) || body.off || '');
  try { await redis('LPUSH', 'pcp:events', JSON.stringify({ t: Date.now(), event, status, email, prodId, offer, tx })); await redis('LTRIM', 'pcp:events', 0, 499); } catch (e) {}
  // teste A/B de headline da página /oferta/: o link do checkout leva src=hl1/hl2/hl3 (xcod e sck ficam para a UTMify)
  try {
    const o = (d.purchase && d.purchase.origin) || {};
    const m = /^hl(\d)$/.exec(String(o.src || body.src || '')) || /^hl(\d)$/.exec(String(o.xcod || ''));
    const aprovada = [event, status].some(k => ACTIVE.includes(k));
    if (m && aprovada && tx && await redis('SET', 'pcp:ab:tx:' + tx, '1', 'NX', 'EX', 60 * 60 * 24 * 90)) {
      await redis('HINCRBY', 'pcp:ab:oferta-h1:sales', m[1] + ':' + (offer || '?'), 1);
    }
  } catch (e) {}
  if (!validEmail(email)) return res.status(200).json({ ok: true, ignored: 'sem e-mail' });
  const which = (PRODUCT_BIB && prodId === PRODUCT_BIB) || (!PRODUCT_BIB && /biblioteca/i.test(prodName)) ? 'bib' : (prodId === PRODUCT_APP || !prodId || /palabra|salmo/i.test(prodName)) ? 'app' : null;
  if (!which) return res.status(200).json({ ok: true, ignored: 'outro produto' });
  const key = [event, status];
  let next = null;
  if (key.some(k => ACTIVE.includes(k))) next = 'active';
  else if (key.some(k => REVOKED.includes(k))) next = 'revoked';
  else if (key.some(k => PENDING.includes(k))) next = 'pending';
  else if (key.some(k => EXPIRED.includes(k))) next = 'expired';
  if (!next) return res.status(200).json({ ok: true, ignored: event || status });
  const buyer = (await getBuyer(email)) || {};
  const combo = which === 'app' && COMBO.includes(offer);
  const targets = combo ? ['app', 'bib'] : [which];
  const result = {};
  for (const t of targets) {
    const cur = buyer[t] && buyer[t].status;
    // pendente ou expirado nunca rebaixam uma compra já aprovada
    if ((next === 'pending' || next === 'expired') && cur === 'active') { result[t] = 'kept-active'; continue; }
    // a Biblioteca já ativa por outra compra fica ligada àquela compra (nem o combo sobrescreve, nem o reembolso do combo tira)
    if (t === 'bib' && combo && buyer.bib && buyer.bib.tx && buyer.bib.tx !== tx && (cur === 'active' || next === 'revoked')) { result[t] = 'kept-separate'; continue; }
    buyer[t] = { status: next, tx, at: Date.now(), event: event || status, offer };
    result[t] = next;
  }
  await setBuyer(email, buyer);
  res.status(200).json({ ok: true, email, ...result });
};
