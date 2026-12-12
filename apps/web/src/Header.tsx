import { useEffect, useState } from 'react'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import { Bell, Building2, Check, ChevronDown, Globe, LogOut, MapPin, Menu, Moon, Plus, Search, Shield, Sun, Warehouse, Wifi, WifiOff } from 'lucide-react'
import type { ReactNode } from 'react'
import { tabLabel, type TabId } from './navigation'
import type { Profile, WorkspaceScope } from './api'

type HeaderProps = {
  user: Profile
  scope: WorkspaceScope
  dark: boolean
  online: boolean
  active: TabId
  toggleTheme: () => void
  openMenu: () => void
  openSearch?: () => void
  setBusiness: (id: string) => void
  setBranch: (id: string) => void
  setWarehouse: (id: string) => void
  startOnboarding?: () => void
  openPlatform?: () => void
  offlineOnly?: boolean
  signOut: () => void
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

// Slim contextual header inside the content column (Emerald Fresh design):
// page title, scope selectors, search, status, and user actions. Main
// navigation lives in the sidebar.
export function Header(props: HeaderProps) {
  const { user, scope, dark, online, active, toggleTheme, openMenu, openSearch, setBusiness, setBranch, setWarehouse, startOnboarding, openPlatform, signOut, offlineOnly } = props
  const { business, branch, warehouse } = scope
  const shortName = user.fullName?.trim() || user.email.split('@')[0] || 'User'
  const initials = shortName.split(/[\s.-]+/).map((word) => word[0]).slice(0, 2).join('').toUpperCase()
  const role = business.role.replaceAll('_', ' ')

  return <header className="application-header">
    <button className="header-icon menu-button" type="button" aria-label="Open menu" onClick={openMenu}><Menu size={19} /></button>
    <div className="header-title">
      <strong title={tabLabel(active)}>{tabLabel(active)}</strong>
      <small title={`${branch.name} · ${warehouse.name}`}>{branch.name} · {warehouse.name}</small>
    </div>
    {offlineOnly ? <span className="header-selector">{business.name}</span> : <div className="scope-selectors">
      <Selector label="Business" value={business.id} icon={<Building2 size={15} />} options={user.businesses} onChange={setBusiness}
        action={startOnboarding && <Dropdown.Item className="dropdown-item" onSelect={startOnboarding}><Plus size={16} /> Create business</Dropdown.Item>} />
      <Selector label="Branch" value={branch.id} icon={<MapPin size={15} />} options={business.branches} onChange={setBranch} className="branch-selector" />
      <Selector label="Warehouse" value={warehouse.id} icon={<Warehouse size={15} />} options={branch.warehouses} onChange={setWarehouse} className="warehouse-selector" />
    </div>}
    <div className="header-tools">
      {openSearch && <button className="header-search" type="button" onClick={openSearch} aria-label="Global search"><Search size={16} /><span>Search workspace</span><kbd>Ctrl K</kbd></button>}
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
          {startOnboarding && <Dropdown.Item className="dropdown-item" onSelect={startOnboarding}><Plus size={16} /> Create business</Dropdown.Item>}
          {openPlatform && <Dropdown.Item className="dropdown-item" onSelect={openPlatform}><Shield size={16} /> Platform administration</Dropdown.Item>}
          <Dropdown.Separator className="dropdown-divider" />
          <Dropdown.Item className="dropdown-item dropdown-danger" onSelect={signOut}><LogOut size={16} /> {offlineOnly ? 'End offline session' : 'Sign out'}</Dropdown.Item>
        </Dropdown.Content></Dropdown.Portal>
      </Dropdown.Root>
    </div>
  </header>
}
