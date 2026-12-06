import { useEffect, useState } from 'react'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import { Bell, Building2, Check, ChevronDown, ChevronRight, Ellipsis, Globe, LogOut, MapPin, Moon, Plus, Search, Sun, Warehouse, Wifi, WifiOff } from 'lucide-react'
import type { ReactNode } from 'react'
import { availableMenus, menu, menuLeaves } from './navigation'
import type { MenuItem, TabId } from './navigation'
import type { Profile, WorkspaceScope } from './api'
import { Modal, Wordmark } from './ui'

type HeaderProps = {
  user: Profile
  scope: WorkspaceScope
  dark: boolean
  online: boolean
  active: TabId
  openTab: (tab: TabId) => void
  toggleTheme: () => void
  openSearch: () => void
  setBusiness: (id: string) => void
  setBranch: (id: string) => void
  setWarehouse: (id: string) => void
  startOnboarding: () => void
  signOut: () => void
}

function MenuEntry({ item, active, openTab }: { item: MenuItem; active: TabId; openTab: (tab: TabId) => void }) {
  const Icon = item.icon
  const selected = item.tab === active || (item.tab === 'products' && active.startsWith('product:'))
  const tab = item.tab
  return item.children ? <Dropdown.Sub>
    <Dropdown.SubTrigger className="dropdown-item dropdown-subtrigger"><Icon size={16} />{item.label}<ChevronRight className="sub-chevron" size={15} /></Dropdown.SubTrigger>
    <Dropdown.Portal><Dropdown.SubContent className="dropdown-panel" sideOffset={5} collisionPadding={10}>
      {item.children.map((child) => <MenuEntry key={child.label} item={child} active={active} openTab={openTab} />)}
    </Dropdown.SubContent></Dropdown.Portal>
  </Dropdown.Sub> : <Dropdown.Item className={`dropdown-item ${selected ? 'dropdown-active' : ''}`} onSelect={() => { if (tab) openTab(tab) }}>
    <Icon size={16} />{item.label}{item.shortcut && <span className="menu-hint">{item.shortcut}</span>}
  </Dropdown.Item>
}

function RootMenu({ item, active, openTab, className = '' }: { item: MenuItem; active: TabId; openTab: (tab: TabId) => void; className?: string }) {
  const isActive = menuLeaves([item]).some(({ tab }) => tab === active || (tab === 'products' && active.startsWith('product:')))
  const Icon = item.icon
  return <Dropdown.Root>
    <Dropdown.Trigger className={`main-menu-trigger ${isActive ? 'current' : ''} ${className}`}><Icon size={15} />{item.label}<ChevronDown size={12} /></Dropdown.Trigger>
    <Dropdown.Portal><Dropdown.Content className="dropdown-panel" align="start" sideOffset={6} collisionPadding={10}>
      {item.children?.map((child) => <MenuEntry key={child.label} item={child} active={active} openTab={openTab} />)}
    </Dropdown.Content></Dropdown.Portal>
  </Dropdown.Root>
}

function CompactMenu({ item, active, openTab }: { item: MenuItem; active: TabId; openTab: (tab: TabId) => void }) {
  const [open, setOpen] = useState(false)
  const Icon = item.icon
  const selected = menuLeaves([item]).some(({ tab }) => tab === active || (tab === 'products' && active.startsWith('product:')))
  const choose = (tab: TabId) => { setOpen(false); openTab(tab) }
  return <div className="compact-menu">
    <button type="button" className={`main-menu-trigger ${selected ? 'current' : ''}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}><Icon size={15} />{item.label}<ChevronDown size={12} /></button>
    {open && <Modal title={item.label} description="Choose a workspace action." onClose={() => setOpen(false)}>
      <div className="compact-menu-items">{item.children?.map((entry) => <CompactEntry key={entry.label} item={entry} active={active} choose={choose} />)}</div>
    </Modal>}
  </div>
}

function CompactEntry({ item, active, choose }: { item: MenuItem; active: TabId; choose: (tab: TabId) => void }) {
  const Icon = item.icon
  const tab = item.tab
  return item.children ? <details>
    <summary className="dropdown-item"><Icon size={16} />{item.label}<ChevronDown size={15} className="sub-chevron" /></summary>
    <div className="compact-menu-children">{item.children.map((child) => <CompactEntry key={child.label} item={child} active={active} choose={choose} />)}</div>
  </details> : <button type="button" className={`dropdown-item ${tab === active ? 'dropdown-active' : ''}`} onClick={() => { if (tab) choose(tab) }}><Icon size={16} />{item.label}</button>
}

function Selector({ label, value, icon, options, onChange, action, className = '' }: {
  label: string; value: string; icon: ReactNode; options: Array<{ id: string; name: string }>;
  onChange: (id: string) => void; action?: ReactNode; className?: string
}) {
  const name = options.find((option) => option.id === value)?.name
  return <Dropdown.Root>
    <Dropdown.Trigger className={`header-selector ${className}`} aria-label={`${label}: ${name}`} title={`${label}: ${name}`}>
      {icon}<span>{name}</span><ChevronDown size={12} />
    </Dropdown.Trigger>
    <Dropdown.Portal><Dropdown.Content className="dropdown-panel" align="start" sideOffset={8} collisionPadding={10}>
      <Dropdown.Label className="dropdown-label">{label}</Dropdown.Label>
      <Dropdown.RadioGroup value={value} onValueChange={onChange}>
        {options.map((option) => <Dropdown.RadioItem key={option.id} className="dropdown-item dropdown-radio" value={option.id}>
          <Dropdown.ItemIndicator><Check size={15} /></Dropdown.ItemIndicator>
          {option.name}
        </Dropdown.RadioItem>)}
      </Dropdown.RadioGroup>
      {action && <><Dropdown.Separator className="dropdown-divider" />{action}</>}
    </Dropdown.Content></Dropdown.Portal>
  </Dropdown.Root>
}

export function useOnline() {
  const [online, setOnline] = useState(navigator.onLine)
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update) }
  }, [])
  return online
}

export function Header(props: HeaderProps) {
  const { user, scope, dark, online, active, openTab, toggleTheme, openSearch, setBusiness, setBranch, setWarehouse, startOnboarding, signOut } = props
  const { business, branch, warehouse } = scope
  const menus = availableMenus(menu, business.permissions)
  const shortName = user.fullName?.trim() || user.email.split('@')[0] || 'User'
  const initials = shortName.split(/[\s.-]+/).map((word) => word[0]).slice(0, 2).join('').toUpperCase()
  const role = business.role.replaceAll('_', ' ')

  return <header className="application-header">
    <div className="header-main">
      <Wordmark />
      <span className="header-separator" />
      <div className="scope-selectors">
        <Selector label="Business" value={business.id} icon={<Building2 size={15} />} options={user.businesses} onChange={setBusiness}
          action={<Dropdown.Item className="dropdown-item" onSelect={startOnboarding}><Plus size={16} /> Create business</Dropdown.Item>} />
        <Selector label="Branch" value={branch.id} icon={<MapPin size={15} />} options={business.branches} onChange={setBranch} className="branch-selector" />
        <Selector label="Warehouse" value={warehouse.id} icon={<Warehouse size={15} />} options={branch.warehouses} onChange={setWarehouse} className="warehouse-selector" />
      </div>
      <div className="header-tools">
        <button className="header-search" type="button" onClick={openSearch} aria-label="Global search"><Search size={16} /><span>Search workspace</span><kbd>Ctrl K</kbd></button>
        <span className={`header-connection ${online ? 'connected' : ''}`} title={online ? 'Network online' : 'Network offline'}>{online ? <Wifi size={14} /> : <WifiOff size={14} />}<span>{online ? 'Online' : 'Offline'}</span></span>
        <button className="header-icon theme-toggle" type="button" aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'} title={dark ? 'Light mode' : 'Dark mode'} onClick={toggleTheme}>{dark ? <Sun size={17} /> : <Moon size={17} />}</button>
        <Dropdown.Root>
          <Dropdown.Trigger className="header-icon notifications-trigger" aria-label="Connection notifications" title="Connection notifications"><Bell size={17} /></Dropdown.Trigger>
          <Dropdown.Portal><Dropdown.Content className="dropdown-panel" align="end" sideOffset={8} collisionPadding={10}>
            <Dropdown.Label className="dropdown-label">Connection status</Dropdown.Label>
            <div className="dropdown-info"><Globe size={16} />{online ? 'Your device is online.' : 'Your device is offline.'}</div>
          </Dropdown.Content></Dropdown.Portal>
        </Dropdown.Root>
        <Dropdown.Root>
          <Dropdown.Trigger className="profile-trigger" aria-label="User profile"><span className="avatar">{initials}</span><span className="profile-details"><strong>{shortName}</strong><small>{role}</small></span><ChevronDown className="profile-chevron" size={12} /></Dropdown.Trigger>
          <Dropdown.Portal><Dropdown.Content className="dropdown-panel" align="end" sideOffset={8} collisionPadding={10}>
            <Dropdown.Label className="dropdown-label">{user.email}</Dropdown.Label>
            <Dropdown.Item className="dropdown-item" onSelect={toggleTheme}>{dark ? <Sun size={16} /> : <Moon size={16} />}{dark ? 'Light mode' : 'Dark mode'}</Dropdown.Item>
            <Dropdown.Item className="dropdown-item" onSelect={startOnboarding}><Plus size={16} /> Create business</Dropdown.Item>
            <Dropdown.Separator className="dropdown-divider" />
            <Dropdown.Item className="dropdown-item dropdown-danger" onSelect={signOut}><LogOut size={16} /> Sign out</Dropdown.Item>
          </Dropdown.Content></Dropdown.Portal>
        </Dropdown.Root>
      </div>
    </div>
    <nav className="main-menu" aria-label="Main navigation">
      {menus.map((item) => <RootMenu key={item.label} item={item} active={active} openTab={openTab} className="wide-menu" />)}
      {menus.slice(0, 3).map((item) => <CompactMenu key={item.label} item={item} active={active} openTab={openTab} />)}
      {menus.length > 3 && <CompactMenu item={{ label: 'More', icon: Ellipsis, children: menus.slice(3) }} active={active} openTab={openTab} />}
    </nav>
  </header>
}
