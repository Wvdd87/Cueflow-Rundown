'use client'

import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * CueFlow switch — follows the UI kit's checkbox language: square, flat,
 * 1px cf-edge border, cf-amber when on, kit focus ring (shadow-cf-focus).
 *
 * Track 36×18 (1px border → 34×16 inside); square 12px knob with 2px inset on
 * every side, sliding 18px. A native <button role="switch"> gives Space/Enter
 * toggling and focus for free. `showState` adds a mono ON/OFF label so the
 * state doesn't rely on colour alone.
 */
export function Switch({
  checked,
  onCheckedChange,
  showState = true,
  className,
  id,
  disabled,
  ...aria
}: {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  showState?: boolean
  className?: string
  id?: string
  disabled?: boolean
  'aria-label'?: string
  'aria-labelledby'?: string
  'data-testid'?: string
}) {
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      {showState && (
        <span
          aria-hidden
          data-testid={aria['data-testid'] ? `${aria['data-testid']}-state` : undefined}
          className="w-[22px] text-right font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-cf-label"
        >
          {checked ? 'On' : 'Off'}
        </span>
      )}
      <button
        type="button"
        role="switch"
        id={id}
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onCheckedChange(!checked)}
        data-state={checked ? 'on' : 'off'}
        {...aria}
        className={cn(
          'relative shrink-0 w-[36px] h-[18px] border outline-none cursor-pointer',
          'transition-colors duration-100 focus-visible:shadow-cf-focus',
          'disabled:cursor-not-allowed disabled:opacity-50',
          checked
            ? 'bg-cf-amber border-cf-amber'
            : 'bg-cf-tile border-cf-edge'
        )}
      >
        <span
          aria-hidden
          className={cn(
            'absolute top-[2px] left-[2px] w-[12px] h-[12px] transition-transform duration-100 ease-out',
            checked ? 'translate-x-[18px] bg-cf-bg-deep' : 'translate-x-0 bg-cf-label'
          )}
        />
      </button>
    </span>
  )
}

/**
 * A labelled settings row: text on the left, Switch on the right. The whole
 * row is a <label>, so clicking the text toggles too (a button is labelable).
 */
export function SwitchRow({
  label,
  checked,
  onCheckedChange,
  className,
  disabled,
  'data-testid': testid,
}: {
  label: React.ReactNode
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  className?: string
  disabled?: boolean
  'data-testid'?: string
}) {
  return (
    <label
      className={cn(
        'flex items-center justify-between w-full gap-3 px-3 py-2 border border-cf-line-strong bg-cf-tile select-none',
        disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
        className
      )}
    >
      <span className="text-[12.5px] text-cf-ink">{label}</span>
      <Switch checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} data-testid={testid} />
    </label>
  )
}
