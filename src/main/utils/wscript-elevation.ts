import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app } from 'electron'
import { getSystemBinary } from './system-binaries'

export interface WscriptElevationOptions {
  target: string
  args: string[]
  workingDir?: string
  windowStyle?: 0 | 1
  timeout?: number
}

// eslint-disable-next-line no-control-regex
const sanitizeArg = (value: string) => value.replace(/[\x00-\x1f\x7f]/g, '')

export function runElevatedViaWscript(
  { target, args, workingDir = '', windowStyle = 1, timeout }: WscriptElevationOptions
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tempDir = (typeof app?.getPath === 'function' && app.getPath('temp')) || process.env?.TEMP || os.tmpdir()
    const vbsPath = path.join(tempDir, `elevate_${process.pid ?? 'proc'}_${randomUUID()}.vbs`)
    const escapedTarget = sanitizeArg(target).replace(/"/g, '""')
    const escapedDir = sanitizeArg(workingDir).replace(/"/g, '""')
    const escapedArgs = args
      .map(sanitizeArg)
      .filter((arg) => arg.length > 0)
      .map((arg) => {
        if (!/[\s"]/.test(arg)) return arg
        // Quote for Windows argument parsing before escaping the VBScript string.
        const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&')}"`
        return quoted.replace(/"/g, '""')
      })
      .join(' ')

    const vbsScript = `On Error Resume Next\nSet s = CreateObject("Shell.Application")\ns.ShellExecute "${escapedTarget}", "${escapedArgs}", "${escapedDir}", "runas", ${windowStyle}\nIf Err.Number <> 0 Then\n  WScript.Quit Err.Number\nEnd If\n`
    writeFileSync(vbsPath, Buffer.from(`\ufeff${vbsScript}`, 'utf16le'), { flag: 'wx' })

    const cleanup = () => {
      try { unlinkSync(vbsPath) } catch { /* ignore */ }
    }
    try {
      execFile(
        getSystemBinary('wscript.exe'),
        ['//nologo', vbsPath],
        { windowsHide: true, ...(timeout ? { timeout } : {}) },
        (err) => {
          cleanup()
          if (err) reject(err)
          else resolve()
        }
      )
    } catch (error) {
      cleanup()
      reject(error)
    }
  })
}
