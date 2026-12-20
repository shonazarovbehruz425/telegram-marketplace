// CLICK payments (docs.click.uz): the customer pays on my.click.uz, CLICK calls our SHOP API (Prepare, then Complete),
// the order is marked paid inside Complete and delivered in the background. Merchant API (optional): reversal + fiscal receipt (OFD).
//
// env: CLICK_SERVICE_ID, CLICK_MERCHANT_ID, CLICK_SECRET_KEY            - required to switch Click on
//      CLICK_MERCHANT_USER_ID                                           - Merchant API (automatic refund, fiscal receipt)
//      CLICK_SPIC (IKPU), CLICK_PACKAGE_CODE, CLICK_VAT_PERCENT,
//      CLICK_TIN | CLICK_PINFL                                          - fiscal receipt items (sent only when SPIC + package code are set)
//      CLICK_RETURN_URL                                                 - where my.click.uz sends the customer afterwards (default: the bot chat)
import crypto from 'node:crypto';
import { esc, fmt } from './util.mjs';
import { tr } from './i18n.mjs';

const ERR = {
  ok: [0, 'Success'],
  sign: [-1, 'SIGN CHECK FAILED!'],
  amount: [-2, 'Incorrect parameter amount'],
  action: [-3, 'Action not found'],
  paid: [-4, 'Already paid'],
  order: [-5, 'User does not exist'],
  tx: [-6, 'Transaction does not exist'],
  update: [-7, 'Failed to update user'],
  request: [-8, 'Error in request from click'],
  cancelled: [-9, 'Transaction cancelled'],
};
const MERCHANT_API = 'https://api.click.uz/v2/merchant';
const ID = /^\d{1,18}$/;   // fits Postgres BIGINT

export function createClick({ env, db, core, fetchImpl = (...a) => fetch(...a), botUsername = async () => '' }) {
  const cfg = {
    serviceId: String(env.CLICK_SERVICE_ID || '').trim(),
    merchantId: String(env.CLICK_MERCHANT_ID || '').trim(),
    secret: String(env.CLICK_SECRET_KEY || '').trim(),
    merchantUserId: String(env.CLICK_MERCHANT_USER_ID || '').trim(),
    spic: String(env.CLICK_SPIC || '').trim(),
    packageCode: String(env.CLICK_PACKAGE_CODE || '').trim(),
    vat: Math.max(0, Math.min(100, Number(env.CLICK_VAT_PERCENT) || 0)),
    tin: String(env.CLICK_TIN || '').trim(),
    pinfl: String(env.CLICK_PINFL || '').trim(),
    returnUrl: String(env.CLICK_RETURN_URL || '').trim(),
  };
  const enabled = () => !!(cfg.serviceId && cfg.merchantId && cfg.secret);
  const merchantApi = () => enabled() && !!cfg.merchantUserId;
  const fiscal = () => merchantApi() && !!cfg.spic && !!cfg.packageCode;

  // the my.click.uz payment page of one order (amount in N.NN, transaction_param = merchant_trans_id = the order's public id)
  async function payUrl(order) {
    const bot = await botUsername();
    const ret = cfg.returnUrl || (bot ? `https://t.me/${bot}` : '');
    const q = new URLSearchParams({ service_id: cfg.serviceId, merchant_id: cfg.merchantId, amount: Number(order.amount).toFixed(2), transaction_param: order.public_id, ...(ret ? { return_url: ret } : {}) });
    return `https://my.click.uz/services/pay/?${q}`;
  }

  const md5 = (s) => crypto.createHash('md5').update(s, 'utf8').digest('hex');
  const sameHex = (a, b) => { const x = Buffer.from(String(a || '').toLowerCase()); const y = Buffer.from(String(b || '').toLowerCase()); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  const signOk = (p, withPrepare) => sameHex(p.sign_string, md5(`${p.click_trans_id}${p.service_id}${cfg.secret}${p.merchant_trans_id}${withPrepare ? p.merchant_prepare_id : ''}${p.amount}${p.action}${p.sign_time}`));
  const sameAmount = (raw, amount) => { const n = Number(raw); return Number.isFinite(n) && Math.abs(n - Number(amount)) < 0.01; };
  const num = (v) => (Number.isSafeInteger(Number(v)) ? Number(v) : String(v));

  // ---------- Merchant API ----------
  const authHeader = () => { const ts = Math.floor(Date.now() / 1000); return `${cfg.merchantUserId}:${crypto.createHash('sha1').update(`${ts}${cfg.secret}`).digest('hex')}:${ts}`; };
  async function merchant(method, path, body) {
    const r = await fetchImpl(`${MERCHANT_API}${path}`, { method, headers: { Accept: 'application/json', 'Content-Type': 'application/json', Auth: authHeader() }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
    const data = await r.json().catch(() => null);
    // definite = CLICK answered and said no (the money did not move); anything else (timeout, 5xx, no JSON) is UNKNOWN
    if (!r.ok || !data || Number(data.error_code) !== 0) throw Object.assign(new Error(`click ${path}: ${data?.error_note || r.status}`), { definite: !!data && r.status < 500 && Number(data.error_code) !== 0 });
    return data;
  }
  const reversal = (paydocId) => merchant('DELETE', `/payment/reversal/${cfg.serviceId}/${paydocId}`);
  async function submitReceipt(tx, order) {
    const p = core.product(order.product_id);
    const price = Number(order.amount) * 100;   // tiyin
    const vat = cfg.vat ? Math.round((price * cfg.vat) / (100 + cfg.vat)) : 0;   // VAT is inside the price
    const item = {
      Name: String(p?.name || order.product_id).slice(0, 63), SPIC: cfg.spic, PackageCode: cfg.packageCode,
      GoodPrice: price, Price: price, Amount: 1, VAT: vat, VATPercent: cfg.vat,
      ...(cfg.tin || cfg.pinfl ? { CommissionInfo: cfg.tin ? { TIN: cfg.tin } : { PINFL: cfg.pinfl } } : {}),
    };
    await merchant('POST', '/payment/ofd_data/submit_items', { service_id: Number(cfg.serviceId), payment_id: num(tx.click_paydoc_id), items: [item], received_ecash: 0, received_cash: 0, received_card: price });
  }

  // ---------- after CLICK heard "success": the follow-up stored with the transaction (retried after a crash) ----------
  async function deliverFollowup(tx, r = { transitioned: false }) {
    const order = await db.getOrder(Number(tx.order_id));
    const p = core.product(order.product_id);
    const u = await db.getUser(order.user_id);
    await core.finishPaid(order.id, r);
    await core.notifyAdmins(`💰 <b>Yangi sotuv (Click)</b> · <code>${esc(order.public_id)}</code>\n${esc(p?.name || order.product_id)} · ${fmt(order.amount)} so'm\n👤 ${esc(u?.first_name || '')} (<code>${order.user_id}</code>)\nClick to'lov: <code>${esc(tx.click_paydoc_id || '-')}</code>`);
    if (fiscal()) {
      try { await submitReceipt(tx, order); }
      catch (e) { console.error('[click ofd]', e.message); await core.notifyAdmins(`🧾 <b>Click fiskal chek yuborilmadi</b> · <code>${esc(order.public_id)}</code>\nClick to'lov: <code>${esc(tx.click_paydoc_id || '-')}</code>\nSabab: ${esc(e.message.slice(0, 160))}\nChekni Click kabinetida qo'lda yuboring.`); }
    }
  }
  // The money arrived but the product cannot be given (sold out / already owned / the order was paid by another CLICK payment).
  // CLICK heard "success"; the payment is reversed through the Merchant API. A DEFINITE refusal (or no Merchant API) -> the amount goes to the
  // customer's so'm balance. An UNKNOWN outcome (timeout, 5xx) -> nothing automatic (it may have been reversed): the admins check by hand.
  // Returns the final follow-up state.
  async function undoFollowup(tx) {
    const order = await db.getOrder(Number(tx.order_id));
    const p = core.product(order.product_id);
    const name = p?.name || order.product_id;
    const t = tr(await core.langOf(order.user_id));
    const why = tx.note || '';
    const ref = `<code>${esc(order.public_id)}</code>\n${esc(name)} · ${fmt(order.amount)} so'm (👤 <code>${order.user_id}</code>)\nClick to'lov: <code>${esc(tx.click_paydoc_id || '-')}</code>${why ? `\nSabab: ${esc(why)}` : ''}`;
    if (merchantApi() && tx.click_paydoc_id) {
      try {
        await reversal(tx.click_paydoc_id);
        await db.closeOrderIfUnpaid(order.id, 'refunded', 'Click: pul qaytarildi');
        await core.tgSafe('sendMessage', { chat_id: order.user_id, parse_mode: 'HTML', text: t.click_back(name, order.public_id, order.amount) });
        await core.notifyAdmins(`🟠 <b>Click to'lovi qaytarildi</b> · ${ref}`);
        return 'done';
      } catch (e) {
        console.error('[click reversal]', e.message);
        if (!e.definite) {
          await core.notifyAdmins(`🚨 <b>Click qaytarish natijasi noma'lum</b> · ${ref}\nXato: ${esc(e.message.slice(0, 160))}\nClick kabinetida shu to'lovni tekshiring: qaytmagan bo'lsa - qaytaring yoki mijoz balansiga qo'lda qo'shing.`);
          return 'manual';
        }
      }
    }
    const bal = await db.creditBalance(order.user_id, Number(order.amount), 'refund', `Click ${tx.click_paydoc_id || tx.click_trans_id}: ${String(name).slice(0, 60)}`, { paid: true });
    await db.closeOrderIfUnpaid(order.id, 'refunded', "Click: summa balansga o'tkazildi");
    await core.tgSafe('sendMessage', { chat_id: order.user_id, parse_mode: 'HTML', text: t.click_to_balance(name, order.public_id, order.amount) });
    await core.notifyAdmins(`🟠 <b>Click to'lovi balansga o'tkazildi</b> · ${ref}\nMijoz balansi: ${fmt(bal ?? 0)} so'm. Pulni qaytarish kerak bo'lsa - Click kabinetidan.`);
    return 'done';
  }
  // claim -> run -> store the result. A run that throws goes back to its start state and is retried by the sweeper.
  async function runFollowup(tx, r) {
    if (tx.followup === 'deliver' || tx.followup === 'delivering') {
      const c = await db.clickFollowup(tx.id, tx.followup, 'delivering'); if (!c) return;
      try { await deliverFollowup(c, r); await db.clickFollowup(tx.id, 'delivering', 'done'); }
      catch (e) { console.error('[click deliver]', e); await db.clickFollowup(tx.id, 'delivering', 'deliver'); }
    } else if (tx.followup === 'undo') {
      const c = await db.clickFollowup(tx.id, 'undo', 'undoing'); if (!c) return;
      try { await db.clickFollowup(tx.id, 'undoing', await undoFollowup(c)); }
      catch (e) { console.error('[click undo]', e); await db.clickFollowup(tx.id, 'undoing', 'undo'); }
    } else if (tx.followup === 'undoing') {
      // a refund that started and never finished (crash): it may be half done - never repeated automatically
      const c = await db.clickFollowup(tx.id, 'undoing', 'manual'); if (!c) return;
      const order = await db.getOrder(Number(tx.order_id));
      await core.notifyAdmins(`🚨 <b>Click qaytarish to'xtab qolgan</b> · <code>${esc(order?.public_id || tx.order_id)}</code>\nClick to'lov: <code>${esc(tx.click_paydoc_id || '-')}</code> · ${fmt(tx.amount)} so'm (👤 <code>${order?.user_id}</code>)\nClick kabinetida va mijoz balansida tekshiring.`);
    }
  }
  const later = (tx, r) => setImmediate(() => runFollowup(tx, r).catch((e) => console.error('[click followup]', e)));
  // every 2 minutes: follow-ups a crash / an error left behind
  async function sweep() {
    if (!enabled()) return 0;
    const due = await db.clickFollowupsDue();
    for (const tx of due) await runFollowup(tx).catch((e) => console.error('[click sweep]', e));
    return due.length;
  }
  let timer = null;
  const start = () => { if (timer || !enabled()) return; setTimeout(() => sweep().catch(() => {}), 15000).unref?.(); timer = setInterval(() => sweep().catch((e) => console.error('[click sweep]', e.message)), 120000); timer.unref?.(); };

  // ---------- SHOP API ----------
  async function prepare(p) {
    const base = { click_trans_id: num(p.click_trans_id), merchant_trans_id: p.merchant_trans_id };
    const out = ([error, error_note], extra = {}) => ({ ...base, ...extra, error, error_note });
    if (!signOk(p, false)) return out(ERR.sign);
    if (p.action !== '0') return out(ERR.action);
    if (p.service_id !== cfg.serviceId) return out(ERR.request);
    const order = p.merchant_trans_id ? await db.getOrderByPublicId(p.merchant_trans_id) : null;
    if (!order || order.method !== 'click') return out(ERR.order);
    // a repeated Prepare of a transaction we already know: answer from its state, change nothing
    const known = await db.clickTxByTrans(p.click_trans_id);
    if (known) {
      if (String(known.order_id) !== String(order.id)) return out(ERR.request);
      if (known.status === 'completed') return out(ERR.paid);
      if (known.status === 'cancelled') return out(ERR.cancelled);
      if (!sameAmount(p.amount, known.amount)) return out(ERR.amount);
      return out(ERR.ok, { merchant_prepare_id: Number(known.id) });
    }
    if (order.status === 'paid') return out(ERR.paid);
    if (order.status !== 'pending') return out(ERR.cancelled);
    if (!sameAmount(p.amount, order.amount)) return out(ERR.amount);
    // the product can still be sold to this customer (stock is reserved for the order right here)
    if (!(await core.canPay(order)) || (await core.owns(order.user_id, order.product_id))) { await db.setStatus(order.id, 'cancelled'); return out(ERR.cancelled); }
    await db.renewOrder(order.id);
    const tx = await db.clickPrepare(p.click_trans_id, ID.test(p.click_paydoc_id || '') ? p.click_paydoc_id : null, order.id, order.amount);
    if (String(tx.order_id) !== String(order.id)) return out(ERR.request);
    if (tx.status === 'completed') return out(ERR.paid);
    if (tx.status === 'cancelled') return out(ERR.cancelled);
    return out(ERR.ok, { merchant_prepare_id: Number(tx.id) });
  }

  async function complete(p) {
    const base = { click_trans_id: num(p.click_trans_id), merchant_trans_id: p.merchant_trans_id };
    const out = ([error, error_note], extra = {}) => ({ ...base, ...extra, error, error_note });
    if (!signOk(p, true)) return out(ERR.sign);
    if (p.action !== '1') return out(ERR.action);
    if (p.service_id !== cfg.serviceId) return out(ERR.request);
    const tx = ID.test(p.merchant_prepare_id || '') ? await db.clickTx(p.merchant_prepare_id) : null;
    if (!tx || String(tx.click_trans_id) !== String(p.click_trans_id)) return out(ERR.tx);
    const order = await db.getOrder(Number(tx.order_id));
    if (!order || order.public_id !== String(p.merchant_trans_id || '').toUpperCase()) return out(ERR.order);
    if (!sameAmount(p.amount, tx.amount)) return out(ERR.amount);
    const confirm = { merchant_confirm_id: Number(tx.id) };
    return core.serial(`click:${order.id}`, async () => {
      const cur = await db.clickTx(tx.id);
      if (cur.status === 'completed') return out(ERR.paid, confirm);
      if (cur.status === 'cancelled') return out(ERR.cancelled);
      // CLICK reports a failed / cancelled payment: annul it on our side and answer -9 (the order stays open for another try)
      if (Number(p.error) < 0) { await db.clickFinish(tx.id, 'cancelled', String(p.error_note || p.error).slice(0, 200)); return out(ERR.cancelled); }
      if (!tx.click_paydoc_id && ID.test(p.click_paydoc_id || '')) { await db.clickSetPaydoc(tx.id, p.click_paydoc_id); tx.click_paydoc_id = p.click_paydoc_id; }
      await core.readyOrder(order).catch((e) => console.error('[click ready]', e.message));   // reseller: the item is bought / re-reserved now
      let r;
      try { r = await db.clickCompletePay(tx.id, order.id, `click:${tx.click_trans_id}`); }
      catch (e) {
        if (e?.code === 'NO_STOCK' || e?.code === '23505') {   // nothing to give / already owned: CLICK hears "success", the money goes back
          const u = await db.clickCompleteUndo(tx.id, e.code === 'NO_STOCK' ? 'zaxira tugagan' : 'mijozda bu mahsulot allaqachon bor');
          if (!u) return out(ERR.paid, confirm);
          later(u);
          return out(ERR.ok, confirm);
        }
        console.error('[click complete]', e);
        return out(ERR.update);   // nothing was stored (one transaction): CLICK retries Complete
      }
      if (!r.claimed) return out(ERR.paid, confirm);
      later(await db.clickTx(tx.id), r);   // deliver, or undo when the order had already been paid by another CLICK payment
      return out(ERR.ok, confirm);
    });
  }

  // POST /click/prepare | /click/complete - form-urlencoded (JSON accepted too), JSON answer, always HTTP 200
  async function handle(req, res, url) {
    const send = (o) => { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); return res.end(); }
    if (!enabled()) return send({ error: ERR.request[0], error_note: 'Click is not configured' });
    let raw = ''; let n = 0;
    for await (const c of req) { n += c.length; if (n > 16384) return send({ error: ERR.request[0], error_note: ERR.request[1] }); raw += c; }
    let p;
    try { p = /json/i.test(req.headers['content-type'] || '') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw)); } catch { p = null; }
    if (!p || typeof p !== 'object') return send({ error: ERR.request[0], error_note: ERR.request[1] });
    p = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v === null || v === undefined ? '' : String(v)]));
    const need = ['click_trans_id', 'service_id', 'merchant_trans_id', 'amount', 'action', 'sign_time', 'sign_string'];
    const isComplete = url.pathname.endsWith('/complete');
    if (isComplete) need.push('merchant_prepare_id');
    if (need.some((k) => !p[k]) || !ID.test(p.click_trans_id)) return send({ click_trans_id: num(p.click_trans_id || 0), merchant_trans_id: p.merchant_trans_id || '', error: ERR.request[0], error_note: ERR.request[1] });
    try {
      const r = isComplete ? await complete(p) : await prepare(p);
      if (r.error < 0) console.warn(`[click ${isComplete ? 'complete' : 'prepare'}] ${p.merchant_trans_id} trans ${p.click_trans_id}: ${r.error} ${r.error_note}`);
      return send(r);
    } catch (e) {
      console.error('[click]', e);
      return send({ click_trans_id: num(p.click_trans_id), merchant_trans_id: p.merchant_trans_id, error: ERR.update[0], error_note: ERR.update[1] });
    }
  }

  return { enabled, merchantApi, fiscal, payUrl, handle, sweep, start, cfg: { serviceId: cfg.serviceId, merchantId: cfg.merchantId } };
}
