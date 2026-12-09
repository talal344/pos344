import { Capacitor, registerPlugin } from '@capacitor/core'
import { SnapshotOutboxBridge } from '@pos-pro/sync-engine'

export const isAndroidApp = import.meta.env.MODE === 'android' && Capacitor.getPlatform() === 'android' && Capacitor.isNativePlatform()
export const hasAndroidScanner = isAndroidApp && Capacitor.isPluginAvailable('CapacitorBarcodeScanner')
export const hasAndroidPrinter = isAndroidApp && Capacitor.isPluginAvailable('PosReceiptPrinter')
export const androidPrinter = registerPlugin<{
  paired(): Promise<{ devices: Array<{ name: string; address: string }> }>
  print(options: { address: string; text: string; paper: 58 | 80 }): Promise<void>
}>('PosReceiptPrinter')
export const androidAuthPath = '/auth/android'
export const androidAuthCallbackUrl: string | undefined = isAndroidApp && Capacitor.isPluginAvailable('PosAuthLink')
  ? import.meta.env.VITE_ANDROID_AUTH_CALLBACK_URL || undefined : undefined

const authLink = registerPlugin<{
  take(): Promise<{ url: string | null }>
  addListener(event: 'available', listener: () => void): Promise<{ remove(): Promise<void> }>
}>('PosAuthLink')

export function observeAndroidAuthLinks(exchange: (code: string) => Promise<void>, onError: () => void) {
  const callback = androidAuthCallbackUrl && URL.parse(androidAuthCallbackUrl)
  if (!callback) return
  let active = true
  let processing = Promise.resolve()
  const read = () => {
    processing = processing.then(async () => {
      if (!active) return
      const { url } = await authLink.take()
      if (!url || !active) return
      const link = URL.parse(url)
      if (!link || link.origin !== callback.origin || link.pathname !== androidAuthPath || link.username || link.password || link.hash) return
      const codes = link.searchParams.getAll('code')
      if (codes.length !== 1 || !codes[0] || link.searchParams.has('error')) {
        onError()
        return
      }
      await exchange(codes[0])
    }).catch(() => { if (active) onError() })
  }
  const listener = authLink.addListener('available', read)
  void listener.then(() => read()).catch(() => { if (active) onError() })
  return () => {
    active = false
    void listener.then((handle) => handle.remove()).catch(() => undefined)
  }
}

const checkoutStore = registerPlugin<{
  read(options: { key: string }): Promise<{ revision: number; snapshot: string | null }>
  write(options: { key: string; expectedRevision: number; snapshot: string }): Promise<{ saved: boolean }>
}>('PosCheckoutStore')

export const androidOutbox = isAndroidApp ? new SnapshotOutboxBridge({
  async read(key) {
    const stored = await checkoutStore.read({ key })
    return { revision: stored.revision, snapshot: stored.snapshot === null ? null : JSON.parse(stored.snapshot) }
  },
  async write(key, expectedRevision, snapshot) {
    return (await checkoutStore.write({ key, expectedRevision, snapshot: JSON.stringify(snapshot) })).saved
  },
}) : undefined

const session = registerPlugin<{
  get(options: { key: string }): Promise<{ value: string | null }>
  set(options: { key: string; value: string }): Promise<void>
  remove(options: { key: string }): Promise<void>
}>('PosSessionStore')

export const androidAuthStorage = {
  getItem: async (key: string) => (await session.get({ key })).value,
  setItem: (key: string, value: string) => session.set({ key, value }),
  removeItem: (key: string) => session.remove({ key }),
}

export async function scanAndroidBarcode() {
  if (import.meta.env.MODE !== 'android') return ''
  const { CapacitorBarcodeScanner, CapacitorBarcodeScannerTypeHintALLOption } = await import('@capacitor/barcode-scanner')
  const result = await CapacitorBarcodeScanner.scanBarcode({
    hint: CapacitorBarcodeScannerTypeHintALLOption.ALL,
    scanInstructions: 'Center the product barcode',
  })
  return result.ScanResult.trim()
}
