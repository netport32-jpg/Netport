import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

interface Sale {
  id: string;
  trader_invoice_number: string;
  status: string;
  created: string;
  kind: 'sale' | 'credit';
  body: Record<string, any>;
  total: number;
  tax: number;
  code: string;
  original?: string;
  reason?: string;
}

/** DigiTax as its public documentation describes it, on this computer. Two businesses: a test and a live key. */
export class FakeDigiTax {
  readonly sales: Sale[] = [];
  readonly requests: { method: string; path: string; body: any }[] = [];
  /** For the next messages, in order: what goes wrong. */
  faults: ('lost' | 'silent' | '500' | '429' | 'refuse' | '400')[] = [];
  keys: Record<string, { pin: string; test: boolean }> = { 'live-key-0001': { pin: 'P051234567X', test: false }, 'test-key-0001': { pin: 'P000000001T', test: true }, 'mixed-key-0001': { pin: 'P051234567X', test: true } };
  /** Documents stay "pending" until they were asked for this many times. */
  slow = 0;
  private asked = new Map<string, number>();
  private server!: Server;
  url = '';

  async start() {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/ke/v2`;
    return this;
  }
  stop() {
    this.server.closeAllConnections();
    return new Promise((r) => this.server.close(r));
  }
  of(number: string) {
    return this.sales.filter((s) => s.trader_invoice_number === number);
  }

  private view(s: Sale, test: boolean) {
    const done = s.status === 'completed';
    const c = s.code.toLowerCase();
    return {
      id: s.id,
      trader_invoice_number: s.trader_invoice_number,
      status: s.status,
      ...(s.reason ? { kra_response_message: s.reason } : {}),
      serial_number: done ? 'KRACU0400000001' : '',
      receipt_number: done ? this.sales.indexOf(s) + 1 : 0,
      invoice_number: done ? this.sales.indexOf(s) + 1 : 0,
      internal_data: done ? 'INTERNALDATA' : '',
      receipt_signature: done ? 'SIGNATURE0000001' : '',
      etims_url: done ? `https://etims${test ? '-sbx' : ''}.kra.go.ke/common/link/etims/receipt/indexEtimsReceiptData?Data=${s.id}` : '',
      sales_tax_summary: { [`taxable_amount_${c}`]: s.total - s.tax, [`tax_amount_${c}`]: s.tax },
      item_list: s.kind === 'sale' ? [{ id: `saleitem_${s.id}`, item_id: `item_${s.body.items[0].id}` }] : [],
    };
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    let raw = '';
    for await (const chunk of req) raw += String(chunk);
    const url = new URL(req.url!, 'http://x');
    const path = url.pathname.replace('/ke/v2', '');
    const body = raw ? JSON.parse(raw) : null;
    this.requests.push({ method: req.method!, path, body });
    const reply = (status: number, data: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const key = this.keys[String(req.headers['x-api-key'])];
    if (!key) return reply(401, { code: 'unauthorized', message: 'Invalid API key' });
    const fault = this.faults.shift();
    if (fault === 'silent') return void req.socket.destroy();
    if (fault === '500') return reply(500, { code: 'server_error', message: 'Oops' });
    if (fault === '429') return reply(429, { code: 'slow_down', message: 'Too many' });
    if (fault === '400') return reply(400, { code: 'bad_request', message: 'customer_tin: unknown taxpayer' });

    if (req.method === 'GET' && path === '/etims-info') return reply(200, { tax_pin: key.pin, branch_office_name: 'Main office' });
    if (req.method === 'GET' && (path === '/sales' || path === '/credit-notes')) {
      const kind = path === '/sales' ? 'sale' : 'credit';
      const all = this.sales.filter((s) => s.kind === kind && (!url.searchParams.get('start_date') || s.created >= url.searchParams.get('start_date')!) && (!url.searchParams.get('end_date') || s.created <= url.searchParams.get('end_date')!));
      const size = Math.min(20, Number(url.searchParams.get('page_size') ?? 20));
      const from = url.searchParams.get('after') ? all.findIndex((s) => s.id === url.searchParams.get('after')) + 1 : 0;
      const page = all.slice(from, from + size);
      return reply(200, { data: page.map((s) => this.view(s, key.test)), pagination: { page_size: size, ...(from + size < all.length ? { next: page.at(-1)!.id } : {}) } });
    }
    if (req.method === 'GET' && path.startsWith('/sales/')) {
      const s = this.sales.find((x) => x.id === path.slice(7));
      if (!s) return reply(404, { code: 'not_found', message: 'No such sale' });
      const n = (this.asked.get(s.id) ?? 0) + 1;
      this.asked.set(s.id, n);
      if (s.status === 'pending' && n > this.slow) s.status = 'completed';
      return reply(200, this.view(s, key.test));
    }
    if (req.method === 'POST') {
      const number = body.trader_invoice_number as string;
      if (this.of(number).some((s) => s.status !== 'failed')) return reply(409, { code: 'conflict', message: 'trader_invoice_number exists' });
      const base = { id: `sale_${this.sales.length + 1}`, trader_invoice_number: number, status: fault === 'refuse' ? 'failed' : this.slow ? 'pending' : 'completed', created: new Date().toISOString().slice(0, 10), body, reason: fault === 'refuse' ? 'Invalid customer PIN' : undefined };
      let made: Sale;
      if (path === '/sales-with-items') {
        const [i] = body.items;
        if (body.sale_date > new Date().toISOString().slice(0, 10)) return reply(400, { code: 'bad_date', message: 'sale_date is in the future' });
        made = { ...base, kind: 'sale', total: i.total_amount - i.discount_amount, tax: i.tax_amount, code: i.item_tax_type_code };
      } else {
        const o = this.sales.find((s) => s.id === body.sale_id)!;
        const total = path.endsWith('express') ? o.total : body.items[0].total_amount;
        if (!path.endsWith('express') && body.items[0].id !== `item_${o.body.items[0].id}`) return reply(400, { code: 'bad_item', message: 'Unknown item' });
        made = { ...base, kind: 'credit', total, tax: Number(((total * o.tax) / o.total).toFixed(2)), code: o.code, original: o.id };
      }
      this.sales.push(made);
      if (fault === 'lost') return void req.socket.destroy();
      return reply(201, this.view(made, key.test));
    }
    reply(404, { code: 'not_found', message: 'No such route' });
  }
}
