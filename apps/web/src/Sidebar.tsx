import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, MapPin, PanelLeftClose, PanelLeftOpen, ShoppingCart, Warehouse, Wifi, WifiOff, X, Zap } from 'lucide-react'
import { brandName } from './api'
import type { Profile, WorkspaceScope } from './api'
import { isSelected, menuLeaves, tabLabel, tabRoute } from './navigation'
import type { MenuAction, MenuItem, TabId } from './navigation'
import { Mark } from './ui'

type Props = {
  user: Profile
  scope: WorkspaceScope
  online: boolean
  active: TabId
  menus: MenuItem[]
  collapsed: boolean
  drawerOpen: boolean
  toggleCollapsed: () => void
  closeDrawer: () => void
  openTab: (tab: TabId) => void
}

// Emerald Fresh sidebar (owner-chosen design, 2026-12-13): dark green rail,
// grouped accordion menu — sub-menus expand inline below their group.
export function Sidebar({ user, scope, online, active, menus, collapsed, drawerOpen, toggleCollapsed, closeDrawer, openTab }: Props) {
  const { business, branch, warehouse } = scope
  const [preferredPath, setPreferredPath] = useState<string>()
  const matches = menuLeaves(menus).filter((item) => isSelected(item, active))
  const path = (matches.find((item) => item.path === preferredPath)
    ?? matches.find((item) => item.label === tabLabel(active)) ?? matches[0])?.path
  const leaves = useMemo(() => menuLeaves(menus), [menus])
  const canQuickSale = leaves.some((item) => item.tab === 'quick-sale')
  const canNewSale = leaves.some((item) => item.tab === 'sale-new')
  const shortName = user.fullName?.trim() || user.email.split('@')[0] || 'User'
  const initials = shortName.split(/[\s.-]+/).map((word) => word[0]).slice(0, 2).join('').toUpperCase()

  function choose(item: MenuAction) {
    setPreferredPath(item.path)
    openTab(item.tab)
    closeDrawer()
  }

  return <>
    {drawerOpen && <button className="sidebar-scrim" type="button" aria-label="Close menu" onClick={closeDrawer} />}
    <aside className={`sidebar${collapsed ? ' sidebar-collapsed' : ''}${drawerOpen ? ' sidebar-open' : ''}`} aria-label="Main navigation">
      <div className="sidebar-brand">
        <Mark />
        <span className="sidebar-brand-text"><strong>{brandName}</strong><small>{business.name}</small></span>
        <button className="sidebar-close" type="button" aria-label="Close menu" onClick={closeDrawer}><X size={18} /></button>
      </div>
      {(canQuickSale || canNewSale) && <div className="sidebar-cta">
        {canQuickSale && <button type="button" className="sidebar-cta-primary" title="Quick Sale"
          onClick={() => { openTab('quick-sale'); closeDrawer() }}><Zap size={17} /><span>Quick Sale</span></button>}
        {canNewSale && <button type="button" className="sidebar-cta-secondary" title="New POS Sale"
          onClick={() => { openTab('sale-new'); closeDrawer() }}><ShoppingCart size={17} /><span>New Sale</span></button>}
      </div>}
      <nav className="sidebar-nav">
        {menus.map((item) => <SidebarEntry key={item.label} item={item} active={active} path={path}
          depth={0} collapsed={collapsed} expand={toggleCollapsed} choose={choose} />)}
      </nav>
      <div className="sidebar-footer">
        <div className="sidebar-context" title={`${branch.name} · ${warehouse.name}`}>
          <span><MapPin size={14} /><span className="sidebar-context-text">{branch.name}</span></span>
          <span><Warehouse size={14} /><span className="sidebar-context-text">{warehouse.name}</span></span>
          <span className={online ? 'sidebar-online' : 'sidebar-offline'}>
            {online ? <Wifi size={14} /> : <WifiOff size={14} />}
            <span className="sidebar-context-text">{online ? 'Online' : 'Offline'}</span>
          </span>
        </div>
        <div className="sidebar-user" title={shortName}>
          <span className="avatar">{initials}</span>
          <span className="sidebar-user-text"><strong>{shortName}</strong>
            <small>{business.role.replaceAll('_', ' ')}</small></span>
          <button className="sidebar-collapse" type="button" onClick={toggleCollapsed}
            aria-label={collapsed ? 'Expand menu' : 'Collapse menu'} title={collapsed ? 'Expand menu' : 'Collapse menu'}>
            {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          </button>
        </div>
      </div>
    </aside>
  </>
}

function SidebarEntry({ item, active, path, depth, collapsed, expand, choose }: {
  item: MenuItem; active: TabId; path?: string; depth: number; collapsed: boolean
  expand: () => void; choose: (item: MenuAction) => void
}) {
  const Icon = item.icon
  const selected = isSelected(item, active, path)
  const [open, setOpen] = useState(selected)
  useEffect(() => { if (selected) setOpen(true) }, [selected])

  if (!('children' in item)) {
    return <a className={`sidebar-item${selected ? ' sidebar-active' : ''}`} href={tabRoute(item.tab)}
      aria-current={selected ? 'page' : undefined} title={collapsed ? item.label : undefined}
      onClick={(event) => { event.preventDefault(); choose(item) }}>
      <Icon size={17} /><span className="sidebar-item-label">{item.label}</span>
      {item.shortcut && <span className="sidebar-shortcut">{item.shortcut}</span>}
    </a>
  }

  return <div className={`sidebar-group${selected ? ' sidebar-group-current' : ''}`}>
    <button type="button" className="sidebar-item sidebar-group-trigger" aria-expanded={open}
      title={collapsed ? item.label : undefined}
      onClick={() => { if (collapsed) { expand(); setOpen(true) } else setOpen((value) => !value) }}>
      <Icon size={17} /><span className="sidebar-item-label">{item.label}</span>
      <ChevronDown className={`sidebar-chevron${open ? ' sidebar-chevron-open' : ''}`} size={15} />
    </button>
    <div className={`sidebar-children${open ? ' sidebar-children-open' : ''}`} aria-hidden={!open} inert={!open}>
      <div className="sidebar-children-inner">
        {item.children.map((child) => <SidebarEntry key={child.label} item={child} active={active} path={path}
          depth={depth + 1} collapsed={collapsed} expand={expand} choose={choose} />)}
      </div>
    </div>
  </div>
}
