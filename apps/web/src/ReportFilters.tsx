import type { ReactNode } from 'react'
import type { Business } from './api'
import { Field } from './ui'

export type ReportRange = { from: string; through: string; branchId?: string }

export function ReportFilters({ branches, range, onChange, onRun, disabled, children }: {
  branches: Business['branches']; range: ReportRange; onChange: (range: ReportRange) => void
  onRun: () => void; disabled: boolean; children?: ReactNode
}) {
  return <div className="table-toolbar"><form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
    event.preventDefault()
    onRun()
  }}>
    <Field label="From date"><input type="date" required max={range.through} value={range.from}
      onChange={(event) => onChange({ ...range, from: event.target.value })} /></Field>
    <Field label="Through date"><input type="date" required min={range.from} value={range.through}
      onChange={(event) => onChange({ ...range, through: event.target.value })} /></Field>
    <Field label="Report branch"><select value={range.branchId ?? ''}
      onChange={(event) => onChange({ ...range, branchId: event.target.value || undefined })}>
      <option value="">All branches</option>
      {branches.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select></Field>
    {children}
    <button className="button button-primary" type="submit" disabled={disabled}>Run report</button>
  </form></div>
}
