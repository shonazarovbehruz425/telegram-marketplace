// Local demo data for UI work (never touches Neon): DATABASE_URL=pglite:./data/pgdemo
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../src/pgconn.mjs';
import { createDb } from '../src/db.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite:./data/pgdemo', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn);
const names = ['Aziz Karimov', 'Dilnoza Yusupova', 'Jasur Tursunov', 'Malika Rahimova', 'Sardor Aliyev', 'Nodira Ergasheva', 'Bobur Mirzayev', 'Zarina Qodirova', 'Otabek Nazarov', 'Shahnoza Ismoilova', 'Timur Abdullayev', 'Madina Sobirova', 'Rustam Xolmatov', 'Kamola Saidova', 'Behruz Ochilov', 'Lola Hamidova', 'Anvar Jalilov', 'Gulnora Bekmurodova', 'Sherzod Po\'latov', 'Feruza Normatova', 'Ilhom Safarov', 'Umida Toshpulatova', 'Davron Ruziyev', 'Nigora Azimova'];
const prods = db.allProducts();
const rnd = (n) => Math.floor(Math.random() * n);
const ago = (d, h = rnd(20)) => new Date(Date.now() - d * 864e5 - h * 36e5).toISOString();
const ids = [];
for (let i = 0; i < names.length; i++) {
  const [fn, ln] = names[i].split(' ');
  const id = 7000000000 + i * 137;
  ids.push(id);
  await db.touchUser({ id, first_name: fn, last_name: ln, username: Math.random() > 0.2 ? (fn + i).toLowerCase() : undefined });
  await conn.query('UPDATE users SET created_at = $2 WHERE telegram_id = $1', [id, ago(rnd(30))]);
  if (Math.random() > 0.35) await db.setPhone(id, '+99890' + String(1000000 + i * 7919).slice(0, 7), Math.random() > 0.3);
}
for (let i = 4; i < ids.length; i++) if (Math.random() > 0.45) await db.registerReferral(ids[i], (await db.getUser(ids[rnd(4)])).referral_code);
for (let k = 0; k < 46; k++) {
  const uid = ids[rnd(ids.length)]; const p = prods[rnd(prods.length)];
  if (await db.paidOrderFor(uid, p.id)) continue;
  const stars = Math.random() > 0.4;
  const oid = await db.createOrder(uid, p.id, stars ? 'stars' : 'card', stars ? p.price_stars : p.price_uzs, stars ? 'XTR' : 'UZS', 'pending');
  await db.markPaid(oid, stars ? 'demo_' + oid : null);
  const when = ago(rnd(30));
  await conn.query('UPDATE orders SET paid_at = $2, created_at = $2 WHERE id = $1', [oid, when]);
}
for (let k = 0; k < 3; k++) {
  const uid = ids[10 + k]; const p = prods[8 + k];
  if (await db.paidOrderFor(uid, p.id)) continue;
  const oid = await db.createOrder(uid, p.id, 'card', p.price_uzs, 'UZS', 'awaiting_receipt');
  await db.setReceipt(oid, 'demo_receipt', 'photo');
}
await db.creditBalance(ids[0], 120000, 'admin', 'demo');
await db.setSetting('card_text', 'Karta: 8600 1234 5678 9012\nEgasi: Behruz Y.');
console.log('seeded', (await db.stats()).paid, 'paid orders');
await db.close(); process.exit(0);
