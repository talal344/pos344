import { Dexie, type Table } from 'dexie';

export type OfflineProof = { leaseId: string; signedAt: string; signature: string };
export type OfflineSale = {
  clientId: string; branchId: string; warehouseId: string; customerId?: string; discount?: string; taxRateBps?: number;
  items: ReadonlyArray<{ productId: string; quantity: string; unitPrice: string }>;
};

export function offlineSalePayload(scope: string, proof: Pick<OfflineProof, 'leaseId' | 'signedAt'>, command: OfflineSale, cashAmount: string) {
  const { clientId, branchId, warehouseId, customerId, discount, taxRateBps, items } = command;
  return JSON.stringify([
    'pos-pro/offline-cash/v1', scope, proof.leaseId, proof.signedAt, clientId, branchId, warehouseId,
    customerId ?? null, discount ?? null, taxRateBps ?? null, cashAmount,
    items.map(({ productId, quantity, unitPrice }) => [productId, quantity, unitPrice]),
  ]);
}

export type BrowserDevice = { id: string; signingKey: CryptoKey; publicKey: string };
export type SignedGrant = { payload: string; publicKey: string; signature: string };

export class OfflineStorage {
  private readonly db: Dexie;
  private readonly devices: Table<BrowserDevice & { scope: string }, string>;
  private readonly grants: Table<{ scope: string; grant: SignedGrant }, string>;

  constructor(name = 'pos-pro-offline') {
    this.db = new Dexie(name);
    this.db.version(1).stores({ devices: 'scope', grants: 'scope' });
    this.devices = this.db.table('devices');
    this.grants = this.db.table('grants');
  }

  device(scope: string) { return this.devices.get(scope); }
  grant(scope: string) { return this.grants.get(scope); }
  saveGrant(scope: string, grant: SignedGrant) { return this.grants.put({ scope, grant }); }
  clearGrant(scope: string) { return this.grants.delete(scope); }
  clearDevice(scope: string) {
    return this.db.transaction('rw', this.devices, this.grants, async () => {
      await this.grants.delete(scope);
      await this.devices.delete(scope);
    });
  }

  async saveDevice(scope: string, device: BrowserDevice) {
    return this.db.transaction('rw', this.devices, async () => {
      const current = await this.devices.get(scope);
      if (current) return current;
      await this.devices.add({ ...device, scope });
      return device;
    });
  }
}
