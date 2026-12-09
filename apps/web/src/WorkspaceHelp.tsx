import { BadgeHelp } from 'lucide-react'
import { brandName, version, type WorkspaceScope } from './api'
import { isAndroidApp } from './android'
import type { MenuAction } from './navigation'

const titles = {
  'user-guide': 'User guide',
  'hardware-guide': 'Hardware setup guide',
  'keyboard-shortcuts': 'Keyboard shortcuts',
  faq: 'Frequently asked questions',
  'system-information': 'System information',
} as const

export default function WorkspaceHelp({ view, scope, online, shortcuts }: {
  view: keyof typeof titles; scope: WorkspaceScope; online: boolean; shortcuts: MenuAction[]
}) {
  const { business, branch, warehouse } = scope
  const runtime = isAndroidApp ? 'Android' : window.posDesktop ? 'Desktop' : 'Web browser'
  const info = [
    ['Software', brandName], ['Workspace version', version], ['Client', runtime], ['Connection', online ? 'Online' : 'Offline'],
    ['Business', business.name], ['Branch', branch.name], ['Warehouse', warehouse.name], ['Currency', business.currency],
    ['Business time zone', business.timeZone], ['Checkout access', business.checkoutAccess?.state ?? 'Unavailable'],
  ]
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><BadgeHelp size={14} /> Help</p><h1>{titles[view]}</h1></div></div>
    <article className="card appearance-card space-y-4">
      {view === 'system-information' && <dl className="space-y-2">{info.map(([label, value]) =>
        <div className="flex flex-wrap justify-between gap-2" key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
      {view === 'keyboard-shortcuts' && <dl className="space-y-2">
        {shortcuts.map(({ label, shortcut }) => <div className="flex justify-between gap-2" key={shortcut}><dt>{label}</dt><dd><kbd>{shortcut}</kbd></dd></div>)}
        <div className="flex justify-between gap-2"><dt>Search workspace while signed in</dt><dd><kbd>Ctrl / Command + K</kbd></dd></div>
        <div className="flex justify-between gap-2"><dt>Move through open menus</dt><dd><kbd>Arrow keys</kbd></dd></div>
        <div className="flex justify-between gap-2"><dt>Open the focused action</dt><dd><kbd>Enter</kbd></dd></div>
        <div className="flex justify-between gap-2"><dt>Dismiss a menu</dt><dd><kbd>Escape</kbd></dd></div>
      </dl>}
      {view === 'user-guide' && <ol className="list-decimal space-y-2 pl-5">
        <li>Use the top selectors to choose your business, branch and warehouse.</li>
        <li>Open a module from the horizontal menu. Use More to reach categories that do not fit.</li>
        <li>Keep working forms open in workspace tabs and use Quick access for common tasks.</li>
        <li>Open New POS Sale, add items, review the total and record payment. The posted receipt appears after checkout.</li>
      </ol>}
      {view === 'hardware-guide' && <ul className="list-disc space-y-2 pl-5">
        <li>For a USB scanner in keyboard mode, focus the checkout product search and scan an item that has a saved barcode.</li>
        <li>On Android, use the camera scan action in the checkout product search and grant camera access.</li>
        <li>Open a posted receipt and choose Print. Select a printer in the desktop or browser print dialog and verify the output.</li>
      </ul>}
      {view === 'faq' && <>
        <section><h2>Where is an action I used before?</h2><p>Open More or search the workspace. Available actions depend on your role, business type and subscription.</p></section>
        <section><h2>Where is a queued sale?</h2><p>Use the sale synchronization button in the status bar. After reconnection, open the official receipt or review the server response.</p></section>
        <section><h2>How do I get help with my business?</h2><p>A manager can open a case under Help → Support and read the reply in the same conversation.</p></section>
      </>}
    </article>
  </section>
}
