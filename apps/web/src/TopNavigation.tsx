import { useLayoutEffect, useRef, useState } from 'react'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { isAndroidApp } from './android'
import { isSelected, menuLeaves, overflowMenu, tabLabel, tabRoute, type MenuAction, type MenuItem, type TabId } from './navigation'
import { Modal } from './ui'

type Props = { menus: MenuItem[]; active: TabId; openTab: (tab: TabId) => void; hover: boolean }

type EntryProps = { item: MenuItem; active: TabId; path?: string; choose: (item: MenuAction) => void }

function MenuEntry({ item, active, path, choose }: EntryProps) {
  const Icon = item.icon
  const selected = isSelected(item, active, path)
  const style = `dropdown-item${selected ? ' dropdown-active' : ''}`
  return 'children' in item ? <Dropdown.Sub>
    <Dropdown.SubTrigger className={`${style} dropdown-subtrigger`}><Icon size={16} />{item.label}<ChevronRight className="sub-chevron" size={15} /></Dropdown.SubTrigger>
    <Dropdown.Portal><Dropdown.SubContent className="dropdown-panel navigation-panel" sideOffset={5} collisionPadding={10}>
      {item.children.map((child) => <MenuEntry key={child.label} item={child} active={active} path={path} choose={choose} />)}
    </Dropdown.SubContent></Dropdown.Portal>
  </Dropdown.Sub> : <Dropdown.Item className={style} aria-current={selected ? 'page' : undefined} onSelect={() => choose(item)}>
    <Icon size={16} />{item.label}{item.shortcut && <span className="menu-hint">{item.shortcut}</span>}
  </Dropdown.Item>
}

function CompactEntry({ item, active, path, choose }: EntryProps) {
  const Icon = item.icon
  const selected = isSelected(item, active, path)
  const style = `dropdown-item${selected ? ' dropdown-active' : ''}`
  return 'children' in item ? <details>
    <summary className={style}><Icon size={16} />{item.label}<ChevronDown className="sub-chevron" size={15} /></summary>
    <div className="compact-menu-children">{item.children.map((child) => <CompactEntry key={child.label} item={child} active={active} path={path} choose={choose} />)}</div>
  </details> : <a className={style} href={tabRoute(item.tab)} aria-current={selected ? 'page' : undefined}
    onClick={(event) => { event.preventDefault(); choose(item) }}><Icon size={16} />{item.label}</a>
}

function TriggerLabel({ item }: { item: MenuItem }) {
  const Icon = item.icon
  return <><Icon size={15} />{item.label}<ChevronDown size={12} /></>
}

function menuDepth(item: MenuItem): number {
  return 'children' in item ? 1 + Math.max(0, ...item.children.map(menuDepth)) : 0
}

export function TopNavigation({ menus, active, openTab, hover }: Props) {
  const navigation = useRef<HTMLElement>(null)
  const measure = useRef<HTMLDivElement>(null)
  const compactTrigger = useRef<HTMLButtonElement>(null)
  const hoverTimer = useRef<number | undefined>(undefined)
  const [width, setWidth] = useState({ fit: menus.length, compact: false })
  const [opened, setOpened] = useState<string>()
  const [preferredPath, setPreferredPath] = useState<string>()
  const matches = menuLeaves(menus).filter((item) => isSelected(item, active))
  const path = (matches.find((item) => item.path === preferredPath)
    ?? matches.find((item) => item.label === tabLabel(active)) ?? matches[0])?.path

  function choose(item: MenuAction) {
    setPreferredPath(item.path)
    openTab(item.tab)
  }
  const visibleCount = width.compact ? isAndroidApp ? 4 : 3 : width.fit
  const available = menus.slice(0, visibleCount)
  const more = overflowMenu(menus.slice(visibleCount))
  const compactMenu = [...available, more].find(({ label }) => label === opened)
  const menuSignature = menus.map(({ label }) => label).join('|')

  useLayoutEffect(() => {
    const nav = navigation.current
    const sample = measure.current
    if (!nav || !sample) return
    const observer = new ResizeObserver(() => {
      const computed = getComputedStyle(nav)
      const usable = nav.clientWidth - parseFloat(computed.paddingLeft) - parseFloat(computed.paddingRight)
      const gap = parseFloat(computed.columnGap) || 0
      const sizes = Array.from(sample.children, (child) => child.getBoundingClientRect().width)
      const moreWidth = sizes.pop() ?? 0
      const total = sizes.reduce((sum, size) => sum + size, 0) + Math.max(0, sizes.length - 1) * gap
      let fit = sizes.length
      if (total > usable) {
        let space = usable - moreWidth
        fit = 0
        for (const size of sizes) {
          if (size + gap > space) break
          space -= size + gap
          fit++
        }
      }
      const compact = window.innerWidth <= (isAndroidApp ? 960 : 770)
      setWidth((previous) => previous.fit === fit && previous.compact === compact ? previous : { fit, compact })
    })
    observer.observe(nav)
    observer.observe(sample)
    return () => observer.disconnect()
  }, [menuSignature])

  function closeCompact() {
    setOpened(undefined)
    requestAnimationFrame(() => compactTrigger.current?.focus())
  }

  function desktopItem(item: MenuItem) {
    const reservedWidth = Math.max(0, menuDepth(item) - 1) * 245
    return <Dropdown.Root key={item.label} modal={!hover} open={opened === item.label}
      onOpenChange={(open) => setOpened((current) => open ? item.label : current === item.label ? undefined : current)}>
      <Dropdown.Trigger className={`main-menu-trigger${isSelected(item, active, path) ? ' current' : ''}`}
        onPointerEnter={(event) => {
          if (!hover || event.pointerType !== 'mouse') return
          window.clearTimeout(hoverTimer.current)
          hoverTimer.current = window.setTimeout(() => setOpened(item.label), 150)
        }}
        onPointerLeave={() => window.clearTimeout(hoverTimer.current)}
        onPointerDown={() => window.clearTimeout(hoverTimer.current)}>
        <TriggerLabel item={item} />
      </Dropdown.Trigger>
      <Dropdown.Portal><Dropdown.Content className="dropdown-panel navigation-panel" align="start" sideOffset={6} sticky="always"
        collisionPadding={{ top: 10, right: 10 + reservedWidth, bottom: 10, left: 10 }}>
        {'children' in item && item.children.map((child) => <MenuEntry key={child.label} item={child} active={active} path={path} choose={choose} />)}
      </Dropdown.Content></Dropdown.Portal>
    </Dropdown.Root>
  }

  function compactItem(item: MenuItem) {
    return <button key={item.label} type="button" className={`main-menu-trigger${isSelected(item, active, path) ? ' current' : ''}`}
      aria-haspopup="dialog" aria-expanded={opened === item.label} onClick={(event) => {
        compactTrigger.current = event.currentTarget
        setOpened(item.label)
      }}><TriggerLabel item={item} /></button>
  }

  return <nav ref={navigation} className={`main-menu workspace-menu${width.compact ? ' compact-navigation' : ''}`} aria-label="Main navigation">
    <div ref={measure} className="nav-measure" aria-hidden="true">
      {[...menus, more].map((item) => <span className="main-menu-trigger" key={item.label}><TriggerLabel item={item} /></span>)}
    </div>
    {width.compact ? <>
      <div className="compact-menu-rail">{available.map(compactItem)}</div>
      {menus.length > visibleCount && compactItem(more)}
      {compactMenu && 'children' in compactMenu && <Modal title={compactMenu.label} description="Choose a workspace action." onClose={closeCompact}>
        <div className="compact-menu-items">{compactMenu.children.map((item) => <CompactEntry key={item.label} item={item} active={active} path={path}
          choose={(entry) => { closeCompact(); choose(entry) }} />)}</div>
      </Modal>}
    </> : <>
      {available.map(desktopItem)}
      {menus.length > visibleCount && desktopItem(more)}
    </>}
  </nav>
}
