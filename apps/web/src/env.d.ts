declare const __BRAND_NAME__: string
declare const __APP_VERSION__: string

interface Window {
  posDesktop?: {
    printDocument: () => Promise<{ ok: boolean; error?: string }>
    outbox?: import('@pos-pro/sync-engine').DesktopOutboxBridge
    updates?: {
      configuration: () => Promise<{ version: string } | null>
      perform: (action: 'check' | 'download' | 'install') => Promise<
        { kind: 'current' } | { kind: 'available' | 'ready' | 'restarting'; version: string }
      >
    }
  }
}
