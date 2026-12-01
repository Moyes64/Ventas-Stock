import { app, BrowserWindow, ipcMain } from 'electron'
import type { Database } from 'better-sqlite3'
import { PrincipalService } from '../modules/principal/service'
import { recheckPrincipalJobs } from '../principal-jobs'

export function registerPrincipalHandlers(db: Database): void {
  const principalService = new PrincipalService(db)

  ipcMain.handle('principal:getStatus', () => {
    return { ...principalService.status(), appVersion: app.getVersion() }
  })

  // Esta PC arranca sus tareas ya; la que deja de ser principal las frena en
  // su próximo chequeo (electron/principal-jobs.ts, cada minuto).
  ipcMain.handle('principal:setThisAsPrincipal', async () => {
    const status = principalService.setThisAsPrincipal()
    await recheckPrincipalJobs()
    return status
  })

  // Recordatorio de cierre de lote FISERV: trae la ventana al frente (aunque esté
  // minimizada o tapada por otro programa) y hace titilar el ícono en la barra de tareas.
  ipcMain.handle('principal:requestAttention', event => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.setAlwaysOnTop(true)
    win.focus()
    win.setAlwaysOnTop(false)
    win.flashFrame(true)
    win.once('focus', () => win.flashFrame(false))
  })
}
