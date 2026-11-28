import { yaml } from '@codemirror/lang-yaml'
import { indentService, indentUnit } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { createEditorTheme } from './codemirror-theme'

export const yamlEditorBasicSetup = {
  lineNumbers: true,
  highlightActiveLineGutter: true,
  foldGutter: true,
  indentOnInput: true,
  bracketMatching: true,
  closeBrackets: true,
  highlightActiveLine: true
}

function stripYamlComment(line: string): string {
  let quote: '"' | "'" | null = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i++
        continue
      }
      if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i)
    }
  }
  return line
}

export const yamlIndentExtension = [
  EditorState.tabSize.of(2),
  indentUnit.of('  '),
  indentService.of((context, pos) => {
    const doc = context.state.doc
    const targetLine = doc.lineAt(pos)
    for (let lineNo = targetLine.number - 1; lineNo >= 1; lineNo--) {
      const raw = doc.line(lineNo).text
      const clean = stripYamlComment(raw).replace(/\s+$/, '')
      if (!clean.trim()) continue
      const baseIndent = raw.match(/^[ \t]*/)?.[0].length ?? 0
      const trimmed = clean.trimStart()
      const unit = context.unit || 2

      // Sequence item with nested mapping key: e.g. "  - tls:" or "  - name: EU"
      const seqMatch = /^-\s*(.*)$/.exec(trimmed)
      if (seqMatch) {
        const rest = seqMatch[1]
        if (!rest) return baseIndent + unit
        if (/^[^:]+:\s*$/.test(rest) || /^[^:]+:\s*[|>][+-]?\d*$/.test(rest)) {
          return baseIndent + unit * 2
        }
        if (/^[^:]+:\s+\S/.test(rest)) {
          return baseIndent + unit
        }
        return baseIndent
      }

      // Mapping key opening a block or block scalar: e.g. "proxies:" or "announce: |"
      if (/^[^:]+:\s*$/.test(trimmed) || /^[^:]+:\s*[|>][+-]?\d*$/.test(trimmed)) {
        return baseIndent + unit
      }

      return baseIndent
    }
    return 0
  })
]

export function createYamlEditorExtensions(isDark: boolean) {
  return [yaml(), ...yamlIndentExtension, EditorView.lineWrapping, ...createEditorTheme(isDark)]
}
