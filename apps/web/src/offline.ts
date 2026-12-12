import { useEffect, useState } from 'react'
import { OfflineStorage, offlineSalePayload, type BrowserDevice, type SignedGrant } from '@pos-pro/sync-engine'
import { apiScope, store, stored, type Product, type SaleWrite, type WorkspaceScope } from './api'

export type CheckoutProduct = Pick<Product, 'id' | 'name' | 'sku' | 'barcode' | 'price' | 'stock' | 'sellableStock' | 'recipe'> & { categoryId?: string | null }
export type OfflineGrant = {
  version: number; id: string; userId: string; deviceId: string; expiresAt: string; issuedAt: string
  branchId: string; warehouseId: string; scope: WorkspaceScope; catalog: CheckoutProduct[]
}

const storage = new OfflineStorage()
const localKey = `pos-pro:offline-user:${apiScope}`
const changeEvent = 'pos-pro-offline-change'
const curve = { name: 'ECDSA', namedCurve: 'P-256' } as const
const signatureOptions = { name: 'ECDSA', hash: 'SHA-256' } as const
const bytes = new TextEncoder()

function decode(value: string) { return Uint8Array.from(atob(value), (character) => character.charCodeAt(0)) }
function encode(value: ArrayBuffer) { return btoa(String.fromCharCode(...new Uint8Array(value))) }
function userScope(userId: string) { return JSON.stringify([apiScope, userId]) }

export function preparedUser() { return stored<string | undefined>(localKey, undefined) }

export function browserDevice(userId: string) { return storage.device(userScope(userId)) }

export async function createBrowserDevice(userId: string): Promise<BrowserDevice> {
  const existing = await browserDevice(userId)
  if (existing) return existing
  const keys = await crypto.subtle.generateKey(curve, false, ['sign', 'verify'])
  return storage.saveDevice(userScope(userId), {
    id: crypto.randomUUID(), signingKey: keys.privateKey, publicKey: encode(await crypto.subtle.exportKey('spki', keys.publicKey)),
  })
}

async function validateGrant(userId: string, signed: SignedGrant): Promise<OfflineGrant | undefined> {
  const publicKey = await crypto.subtle.importKey('spki', decode(signed.publicKey), curve, false, ['verify'])
  if (!await crypto.subtle.verify(signatureOptions, publicKey, decode(signed.signature), bytes.encode(signed.payload))) return
  const grant = JSON.parse(signed.payload) as OfflineGrant
  const device = await browserDevice(userId)
  if (grant.version !== 1 || grant.userId !== userId || !device || grant.deviceId !== device.id ||
      !(Date.parse(grant.expiresAt) > Date.now()) || Date.parse(grant.issuedAt) - Date.now() > 300_000) return
  return grant
}

export async function prepareBrowser(userId: string, signed: SignedGrant) {
  const grant = await validateGrant(userId, signed)
  if (!grant) throw new Error('The offline authorization could not be verified.')
  await storage.saveGrant(userScope(userId), signed)
  store(localKey, userId)
  window.dispatchEvent(new Event(changeEvent))
  return grant
}

export async function forgetOfflineGrant(userId: string) {
  if (preparedUser() === userId) store(localKey, null)
  await storage.clearGrant(userScope(userId))
  window.dispatchEvent(new Event(changeEvent))
}

export async function replaceBrowserDevice(userId: string) {
  if (preparedUser() === userId) store(localKey, null)
  await storage.clearDevice(userScope(userId))
  window.dispatchEvent(new Event(changeEvent))
}

export function useOfflineGrant(userId?: string) {
  const [grant, setGrant] = useState<OfflineGrant>()
  useEffect(() => {
    if (!userId) return
    let active = true
    let expiry: ReturnType<typeof setTimeout> | undefined
    async function load() {
      if (!userId) return
      if (expiry !== undefined) clearTimeout(expiry)
      try {
        const saved = await storage.grant(userScope(userId))
        const verified = saved && await validateGrant(userId, saved.grant)
        if (!active) return
        setGrant(verified)
        if (verified) expiry = setTimeout(() => setGrant(undefined), Math.max(0, Date.parse(verified.expiresAt) - Date.now()))
      } catch {
        if (active) setGrant(undefined)
      }
    }
    void load()
    window.addEventListener(changeEvent, load)
    return () => {
      active = false
      clearTimeout(expiry)
      window.removeEventListener(changeEvent, load)
    }
  }, [userId])
  return grant?.userId === userId ? grant : undefined
}

export async function signOfflineSale(grant: OfflineGrant, sale: SaleWrite): Promise<SaleWrite> {
  if (!sale.payment || sale.payment.method !== 'cash' || sale.customerId) throw new Error('Offline checkout requires a walk-in cash sale.')
  const signedAt = new Date(Math.max(Date.now(), Date.parse(grant.issuedAt) + 1)).toISOString()
  if (sale.warehouseId !== grant.warehouseId || sale.branchId !== grant.branchId || signedAt >= grant.expiresAt) {
    throw new Error('Reconnect to renew the offline authorization for this warehouse.')
  }
  const device = await browserDevice(grant.userId)
  if (!device || device.id !== grant.deviceId) throw new Error('Register this browser again to restore offline checkout.')
  const proof = { leaseId: grant.id, signedAt }
  const message = offlineSalePayload(grant.scope.business.id, proof, sale, sale.payment.amount)
  const signature = encode(await crypto.subtle.sign(signatureOptions, device.signingKey, bytes.encode(message)))
  return { ...sale, offline: { ...proof, signature } }
}
