// A shop's settings and logo, in shop_settings and shop_logos (one row each per shop, behind row-level security).
// Stateless: every call takes the request's in-shop q. A shop with no row reads as DEFAULT_SETTINGS: a blank
// header, no technicians, no notice, no Oil Change button, the first 7-digit number and SHOP1_RULE. A shop's admin
// saves everything but the rule and the first number (put, which checks the version); only the owner sets those
// (setOwnerFields, from the `shop-setup` command).
import { SHOP1_RULE, type TaxRule } from '@shop/domain';
import { Conflict } from '../errors';
import type { Q } from '../pg/db';

const SHOP = "current_setting('app.shop_id')::int";

export type ShopHeader = { name: string; address: string[]; phone: string; hours: string };
/** One of Oil Change's lines, as the desk's lines (dollars). */
export type OilLine = { kind: 'labor' | 'part'; desc: string; qty: number; price: number | null; labor: number | null };
export type ShopSettings = ShopHeader & {
  technicianNames: string[];
  /** Printed on every bill; '' prints none. */
  billNotice: string;
  /** What the Oil Change button adds; [] means no button. */
  oilChange: OilLine[];
  firstInvoiceNo: number;
  rule: TaxRule;
  /** How many times the settings were saved (0: never; no row). */
  version: number;
};
/** What a shop's admin may change, with the version they read. */
export type SettingsEdit = Omit<ShopSettings, 'firstInvoiceNo' | 'rule' | 'version'> & { version: number };
/** What the owner may set: the rule, the first number and any of the admin's fields. */
export type OwnerFields = Partial<{ rule: TaxRule; firstInvoiceNo: number }> & Partial<Omit<SettingsEdit, 'version'>>;
export type ShopLogo = { type: string; bytes: Buffer };

export const DEFAULT_SETTINGS: ShopSettings = Object.freeze({
  name: '',
  address: [],
  phone: '',
  hours: '',
  technicianNames: [],
  billNotice: '',
  oilChange: [],
  firstInvoiceNo: 1_000_000,
  rule: SHOP1_RULE,
  version: 0,
}) as ShopSettings;

type Row = {
  name: string;
  address: string[];
  phone: string;
  hours: string;
  technician_names: string[];
  bill_notice: string;
  oil_change: OilLine[];
  first_invoice_no: number;
  tax_rate_bp: number;
  tax_labor: boolean;
  tax_supplies: boolean;
  supplies_bp: number;
  supplies_cap: number | null;
  version: number;
};

const COLUMNS =
  'name, address, phone, hours, technician_names, bill_notice, oil_change, first_invoice_no, ' +
  'tax_rate_bp, tax_labor, tax_supplies, supplies_bp, supplies_cap, version';

const fromRow = (r: Row): ShopSettings => ({
  name: r.name,
  address: r.address,
  phone: r.phone,
  hours: r.hours,
  technicianNames: r.technician_names,
  billNotice: r.bill_notice,
  // jsonb keeps its own key order: back in the lines' order
  oilChange: r.oil_change.map(({ kind, desc, qty, price, labor }) => ({ kind, desc, qty, price, labor })),
  firstInvoiceNo: r.first_invoice_no,
  rule: {
    taxRateBp: r.tax_rate_bp,
    taxLabor: r.tax_labor,
    taxSupplies: r.tax_supplies,
    suppliesBp: r.supplies_bp,
    suppliesCapCents: r.supplies_cap,
  },
  version: r.version,
});

/** A fresh copy of the defaults (nothing shared with DEFAULT_SETTINGS). */
const defaults = (): ShopSettings => structuredClone({ ...DEFAULT_SETTINGS, rule: { ...SHOP1_RULE } });

/** The values of every column but version, in COLUMNS' order, then `updated`: $1-$14. */
const values = (s: Omit<ShopSettings, 'version'>, at: string): unknown[] => [
  s.name,
  s.address,
  s.phone,
  s.hours,
  s.technicianNames,
  s.billNotice,
  JSON.stringify(s.oilChange),
  s.firstInvoiceNo,
  s.rule.taxRateBp,
  s.rule.taxLabor,
  s.rule.taxSupplies,
  s.rule.suppliesBp,
  s.rule.suppliesCapCents,
  at,
];
const SET =
  'name = $1, address = $2, phone = $3, hours = $4, technician_names = $5, bill_notice = $6, oil_change = $7::jsonb, ' +
  'first_invoice_no = $8, tax_rate_bp = $9, tax_labor = $10, tax_supplies = $11, supplies_bp = $12, supplies_cap = $13, ' +
  'updated = $14, version = shop_settings.version + 1';

export class SettingsStore {
  /** The shop's settings; the defaults when it has no row. */
  async get(q: Q): Promise<ShopSettings> {
    const r = await q.one<Row>(`SELECT ${COLUMNS} FROM shop_settings`);
    return r ? fromRow(r) : defaults();
  }

  /**
   * Writes `s` as the whole row if the stored version is `version` (a missing row is version 0), as one statement:
   * of two saves from the same version, the second finds the first's and changes nothing. -> the row, or null.
   */
  private async write(q: Q, s: Omit<ShopSettings, 'version'>, version: number, at: string): Promise<ShopSettings | null> {
    const v = values(s, at);
    const r =
      version === 0
        ? await q.one<Row>(
            `INSERT INTO shop_settings (shop_id, ${COLUMNS.replace(', version', '')}, updated, version)
             VALUES (${SHOP}, $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13, $14, 1)
             ON CONFLICT (shop_id) DO UPDATE SET ${SET} WHERE shop_settings.version = 0
             RETURNING ${COLUMNS}`,
            v,
          )
        : await q.one<Row>(`UPDATE shop_settings SET ${SET} WHERE version = $15 RETURNING ${COLUMNS}`, [...v, version]);
    return r ? fromRow(r) : null;
  }

  /**
   * The admin's save: everything but the rule and the first number, which stay as stored. Conflict (409, with the
   * settings stored now) when `e.version` is not the stored version.
   */
  async put(q: Q, e: SettingsEdit, at: string): Promise<ShopSettings> {
    const cur = await this.get(q);
    const { version, ...edit } = e;
    const saved = await this.write(q, { ...cur, ...edit, firstInvoiceNo: cur.firstInvoiceNo, rule: cur.rule }, version, at);
    if (saved) return saved;
    throw new Conflict('someone else saved the settings first', { current: await this.get(q) });
  }

  /** The owner's change (the `shop-setup` command): only the fields given; the rest stay as stored. */
  async setOwnerFields(q: Q, f: OwnerFields, at: string): Promise<ShopSettings> {
    await q.run(`INSERT INTO shop_settings (shop_id) VALUES (${SHOP}) ON CONFLICT (shop_id) DO NOTHING`);
    const cur = await this.get(q);
    const saved = await this.write(q, { ...cur, ...f }, cur.version, at);
    if (!saved) throw new Conflict('the settings changed meanwhile; run it again');
    return saved;
  }

  /**
   * The shop as the pages and the tax report name it: its slug, and the settings name (trimmed), else the shop's
   * own name (shops.name) while that is blank. One place, so /api/me and the tax report can't drift apart.
   */
  async shop(q: Q): Promise<{ slug: string; name: string }> {
    const row = await q.one<{ slug: string; name: string }>(`SELECT slug, name FROM shops WHERE id = ${SHOP}`);
    const named = (await this.get(q)).name.trim();
    return { slug: row?.slug ?? '', name: named || (row?.name ?? '') };
  }

  /** Whether the shop has a logo (without reading it). */
  async hasLogo(q: Q): Promise<boolean> {
    return (await q.one('SELECT 1 AS x FROM shop_logos')) !== undefined;
  }

  /** The shop's logo, or null when it has none. */
  async logo(q: Q): Promise<ShopLogo | null> {
    const r = await q.one<{ type: string; bytes: Buffer }>('SELECT type, bytes FROM shop_logos');
    return r ? { type: r.type, bytes: r.bytes } : null;
  }

  /** Sets the shop's logo, or removes it (null). */
  async setLogo(q: Q, l: ShopLogo | null, at: string): Promise<void> {
    if (!l) {
      await q.run('DELETE FROM shop_logos');
      return;
    }
    await q.run(
      `INSERT INTO shop_logos (shop_id, type, bytes, updated) VALUES (${SHOP}, $1, $2, $3)
       ON CONFLICT (shop_id) DO UPDATE SET type = excluded.type, bytes = excluded.bytes, updated = excluded.updated`,
      [l.type, l.bytes, at],
    );
  }
}
