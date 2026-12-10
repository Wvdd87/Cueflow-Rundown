/** Script text size — a per-user display preference (localStorage), applied to
 *  every script block through the `--script-font-size` CSS custom property set
 *  on the rundown container. */
export type ScriptTextSize = 'small' | 'medium' | 'large' | 'xlarge'

export const SCRIPT_TEXT_SIZES: { value: ScriptTextSize; label: string; px: number }[] = [
  { value: 'small', label: 'Small', px: 11 },
  { value: 'medium', label: 'Medium', px: 13 },
  { value: 'large', label: 'Large', px: 15 },
  { value: 'xlarge', label: 'X-Large', px: 17 },
]

export const DEFAULT_SCRIPT_TEXT_SIZE: ScriptTextSize = 'medium'

export const SCRIPT_FONT_SIZE_VAR = '--script-font-size'

export function scriptTextSizePx(size: ScriptTextSize): number {
  return (SCRIPT_TEXT_SIZES.find((s) => s.value === size) ?? SCRIPT_TEXT_SIZES[1]).px
}

export function isScriptTextSize(v: unknown): v is ScriptTextSize {
  return SCRIPT_TEXT_SIZES.some((s) => s.value === v)
}
