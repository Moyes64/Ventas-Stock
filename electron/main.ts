import { app, BrowserWindow, shell, dialog, protocol, net, powerMonitor } from 'electron'
import path from 'path'
import { config as dotenvConfig } from 'dotenv'
import fs from 'fs'
import { getDb, closeDb, markTursoStale, refreshReplica, usingLibsql } from '../database/db'
import { armTursoRestart, tursoRestartMarker } from '../database/turso-watchdog'
import { runMigrations } from '../database/migrate'
import { registerAllIpcHandlers } from './ipc/index'
import { initPrincipalService } from './modules/principal/service'
import { startPrincipalJobs } from './principal-jobs'
import { imagePath } from './modules/web-catalog/image-store'
import { installCrashLog } from './crash-log'

// Handle app lifecycle
const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged

// La app de desarrollo usa su propia carpeta de datos. Si compartiera la de la
// app instalada (%APPDATA%\ventas-stock), cambiar el ambiente de AFIP en
// Parámetros del sistema desde desarrollo lo cambiaba también en producción, y
// el config.env de producción (base Turso real) conectaría desarrollo a esa base.
// Debe correr antes de cualquier app.getPath('userData').
if (!app.isPackaged) {
  app.setPath('userData', path.join(app.getPath('appData'), 'ventas-stock-dev'))
}
installCrashLog()

// Load .env explicitly so that process.env.VITE_EMPRESA_* is available in the
// Electron main process (e.g. for printing/company header in remito interno).
// Must run before any module reads process.env.
{
  const appRoot = isDev ? process.cwd() : (process.resourcesPath ?? app.getAppPath())
  const envPath = path.join(appRoot, '.env')
  const { error } = dotenvConfig({ path: envPath })
  if (error) {
    console.warn(`[main] .env not loaded from "${envPath}":`, error.message)
  } else {
    console.debug(`[main] .env loaded from "${envPath}"`)
  }

  // Configuración por equipo (p. ej. TURSO_DATABASE_URL / TURSO_AUTH_TOKEN) que
  // no viaja en el instalador: <userData>/config.env. En Mac es
  // ~/Library/Application Support/ventas-stock/config.env. No pisa variables
  // ya definidas (el lanzador o el .env de arriba tienen prioridad).
  {
    const userEnvPath = path.join(app.getPath('userData'), 'config.env')
    const { error: userEnvError } = dotenvConfig({ path: userEnvPath })
    if (!userEnvError) console.debug(`[main] config.env loaded from "${userEnvPath}"`)
  }

  // In production the app ships without a .env, so DB_PATH is unset.
  // Use the platform-appropriate user-data directory so the DB is always
  // written to a writable location (e.g. %APPDATA%\ventas-stock\ on Windows).
  if (!process.env.DB_PATH) {
    process.env.DB_PATH = path.join(app.getPath('userData'), 'ventas.db')
  }
  if (!process.env.BACKUP_DIR) {
    process.env.BACKUP_DIR = path.join(app.getPath('userData'), 'backups')
  }

  // Los paths de cert/key los construye config.ts dinámicamente según el ambiente
  // (certs/<homologacion|produccion>/cert.pem) — no se sobreescriben aquí.
  if (!process.env.AFIP_CUIT) {
    process.env.AFIP_CUIT = process.env.VITE_EMPRESA_CUIT ?? ''
  }
  // AFIP_AMBIENTE no se fuerza aquí — config.ts lo lee desde system-params.json
}

async function createWindow(): Promise<void> {
  const iconPath = isDev
    ? path.join(process.cwd(), 'build/icon.ico')
    : path.join(process.resourcesPath ?? app.getAppPath(), 'build/icon.ico')

  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 600,
    title: 'Ventas-Stock',
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
    show: false, // Show only after ready-to-show
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  // Open external links in default browser.
  // Only http/https — otherwise shell.openExternal() would happily hand a
  // file:/UNC path (\\servidor\recurso) to the OS shell, which on Windows can
  // trigger an automatic NTLM auth attempt and leak the session hash.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const { protocol } = new URL(url)
      if (protocol === 'http:' || protocol === 'https:') {
        shell.openExternal(url).catch(() => undefined)
      }
    } catch {
      // Malformed URL — ignore rather than pass it to the shell.
    }
    return { action: 'deny' }
  })

  if (isDev) {
    // electron-vite sets ELECTRON_RENDERER_URL to the actual dev-server URL
    // (port may differ from 5173 if that port is already in use).
    const rendererUrl = process.env['ELECTRON_RENDERER_URL'] ?? 'http://localhost:5173'
    await mainWindow.loadURL(rendererUrl)
    mainWindow.webContents.openDevTools()
  } else {
    await mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

async function bootstrap(): Promise<void> {
  // Initialize database and run pending migrations
  try {
    const db = getDb()
    runMigrations()
    initPrincipalService(db)
    const { stockCountService, webCatalogServerService } = registerAllIpcHandlers(db)

    // Sync periódico y servidores locales (conteo de stock / catálogo web LAN)
    // solo en la PC principal. Deben ser las MISMAS instancias que ya usan los
    // handlers IPC (no `new ...Service(...)` acá) — el servidor HTTP que
    // arranca vive como estado en memoria de esa instancia puntual; con dos
    // instancias separadas, la UI (que consulta la de los handlers IPC) nunca
    // se entera de que la otra ya está escuchando el puerto, y termina
    // reportando "Inactivo" mientras el puerto sigue tomado por la primera.
    startPrincipalJobs(db, { stockCountService, webCatalogServerService })

    console.log('[main] Database initialized and IPC handlers registered')
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[main] Failed to initialize database:', err)
    dialog.showErrorBox(
      'Error al iniciar la aplicación',
      `No se pudo inicializar la base de datos:\n\n${message}\n\nRuta: ${process.env.DB_PATH ?? '(no definida)'}`,
    )
    app.quit()
    return
  }

  await createWindow()

  // A partir de acá, si una grabación queda trabada esperando a Turso, la app
  // se reinicia sola (database/turso-watchdog.ts) en vez de quedar congelada.
  armTursoRestart()
  notifyTursoRestart()
}

/** Si la app se reinició sola por una espera trabada, avisa qué revisar. */
function notifyTursoRestart(): void {
  const marker = tursoRestartMarker()
  if (!marker || !fs.existsSync(marker)) return
  let info: { at?: string; secs?: number; label?: string } = {}
  try {
    info = JSON.parse(fs.readFileSync(marker, 'utf8'))
  } catch { /* se avisa igual */ }
  try { fs.unlinkSync(marker) } catch { /* nada */ }
  const what = describeTursoOperation(info.label ?? '')
  void dialog.showMessageBox({
    type: 'warning',
    title: 'La app se reinició',
    message: 'Se perdió la conexión con la base de datos y la app se reinició sola.',
    detail:
      `Se estaba grabando: ${what}.\n\n` +
      'Puede que se haya grabado o no. Revisá si está antes de volver a cargarlo, así no queda duplicado.',
    buttons: ['Entendido'],
  })
}

function describeTursoOperation(label: string): string {
  const table = /(?:INTO|UPDATE|FROM)\s+(\w+)/i.exec(label)?.[1] ?? ''
  const names: Record<string, string> = {
    finance_movements: 'un movimiento de Finanzas',
    finance_transfers: 'una transferencia de Finanzas',
    sales: 'una venta',
    sale_items: 'una venta',
    products: 'un producto',
    web_products: 'un producto del Catálogo Web',
    web_banners: 'un banner web',
    stock_movements: 'un movimiento de stock',
    cash_register_sessions: 'la caja',
  }
  if (names[table]) return names[table]
  if (/^(exec: (BEGIN|COMMIT|SAVEPOINT|RELEASE))/.test(label)) return 'una operación con varios pasos (por ejemplo una venta o un ingreso de mercadería)'
  if (label.startsWith('sincronizar') || label.startsWith('reconectar')) return 'nada (estaba actualizando datos)'
  return 'la última operación que hiciste'
}

/**
 * Con la base compartida, la réplica local se refresca sola aunque este equipo
 * no grabe nada (database/db.ts, refreshReplica): cada REPLICA_REFRESH_MS, al
 * volver de una suspensión y al volver a la ventana si pasó más de
 * FOCUS_REFRESH_MIN_MS. Cada refresco frena la app una fracción de segundo.
 */
const REPLICA_REFRESH_MS = 90 * 1000
const FOCUS_REFRESH_MIN_MS = 30 * 1000
const RESUME_REFRESH_DELAY_MS = 5 * 1000
let lastReplicaRefresh = Date.now()

function refreshNow(): void {
  if (!usingLibsql()) return
  lastReplicaRefresh = Date.now()
  try {
    refreshReplica()
  } catch (err) {
    console.error('[turso] Error al refrescar la réplica:', err)
  }
}

function startReplicaRefresh(): void {
  if (!usingLibsql() || !process.env.TURSO_DATABASE_URL) return
  setInterval(() => {
    if (Date.now() - lastReplicaRefresh >= REPLICA_REFRESH_MS - 1000) refreshNow()
  }, REPLICA_REFRESH_MS)
  app.on('browser-window-focus', () => {
    if (Date.now() - lastReplicaRefresh >= FOCUS_REFRESH_MIN_MS) refreshNow()
  })
}

// Protocolo para servir imágenes del catálogo web sin pasar por IPC
protocol.registerSchemesAsPrivileged([
  { scheme: 'web-image', privileges: { secure: true, supportFetchAPI: true, bypassCSP: true } },
])

void app.whenReady().then(async () => {
  protocol.handle('web-image', request => {
    const filename = decodeURIComponent(request.url.replace('web-image://', ''))
    // Con la base compartida, si a esta PC le falta la foto la trae de la base.
    const filePath = imagePath(filename)
    return net.fetch(`file:///${filePath.replace(/\\/g, '/')}`)
  })
  // Al volver de una suspensión la conexión a Turso suele quedar muerta: se
  // renueva antes de la próxima grabación (database/db.ts).
  powerMonitor.on('resume', () => {
    console.log('[turso] El equipo volvió de una suspensión')
    markTursoStale()
    // Unos segundos para que vuelva la red; después se trae lo nuevo.
    setTimeout(() => refreshNow(), RESUME_REFRESH_DELAY_MS)
  })
  await bootstrap()
  startReplicaRefresh()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    void createWindow()
  }
})

app.on('quit', () => {
  closeDb()
})

// Security: prevent navigation to external URLs
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event, url) => {
    const parsedUrl = new URL(url)
    const allowedHosts = ['localhost', '127.0.0.1']
    if (!allowedHosts.includes(parsedUrl.hostname) && !url.startsWith('file://')) {
      event.preventDefault()
    }
  })
})
