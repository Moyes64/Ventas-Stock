import Database from 'better-sqlite3'
import path from 'path'
import fs from 'fs'
import { watchTurso } from './turso-watchdog'

let _db: Database.Database | null = null

/**
 * Conexión a Turso vencida: después de suspender el equipo (o de muchos minutos
 * sin grabar) la conexión que la réplica tiene abierta puede estar muerta sin
 * que se note, y la próxima escritura espera una respuesta que nunca llega (la
 * ventana queda congelada; pasó en la Mac el 06/11 y el 12/11). Antes de grabar
 * se abre una conexión nueva si pasó más de IDLE_RECONNECT_MS sin hablar con
 * Turso o si el equipo volvió de una suspensión.
 */
const IDLE_RECONNECT_MS = 5 * 60 * 1000
let forceReconnect = false
let forceReconnectReason = ''

/** El equipo volvió de una suspensión: renovar la conexión antes de la próxima escritura. */
export function markTursoStale(reason = 'el equipo volvió de una suspensión'): void {
  forceReconnect = true
  forceReconnectReason = reason
}

/** Una sincronización en segundo plano que no terminó en este tiempo se da por trabada. */
const BACKGROUND_STUCK_MS = 60 * 1000

let refreshAsyncFn: (() => Promise<void>) | null = null

/**
 * Trae a la réplica local lo que otros equipos grabaron en Turso, aunque este
 * equipo no grabe nada (la sincronización de fondo de libsql puede morir tras
 * una suspensión: la Mac mostraba los datos del día anterior, 03/12 y 11/12).
 * Va en segundo plano: la espera a Turso no congela la ventana. Las
 * sincronizaciones que no siguen a una escritura (subida a la web cada 5 min,
 * refresco cada 90 s, al volver de una suspensión o a la ventana) congelaban la app entre 6 y 42 s cuando Turso tardaba, y el 10/12
 * Windows la cerró por "no responde". Resuelve cuando la réplica quedó al día,
 * cuando falla (queda en el registro) o a los timeoutMs (sigue de fondo). Nunca
 * rechaza. Sin réplica resuelve enseguida.
 */
export function refreshReplicaAsync(timeoutMs = 30_000): Promise<void> {
  if (!refreshAsyncFn) return Promise.resolve()
  const run = refreshAsyncFn()
  return new Promise(resolve => {
    const timer = setTimeout(resolve, timeoutMs)
    void run.then(() => { clearTimeout(timer); resolve() })
  })
}

/**
 * Driver de la base:
 * - `better-sqlite3` (default): archivo SQLite local en DB_PATH.
 * - `libsql`: se activa con DB_DRIVER=libsql o con TURSO_DATABASE_URL. Con
 *   TURSO_DATABASE_URL abre una réplica embebida — DB_PATH es la copia local
 *   (lecturas) y las escrituras van a la base de Turso.
 */
export function usingLibsql(): boolean {
  return process.env.DB_DRIVER === 'libsql' || !!process.env.TURSO_DATABASE_URL
}

/**
 * Returns the singleton Database instance.
 * The DB file path is resolved from the DB_PATH env var.
 * Creates the directory if it does not exist.
 */
export function getDb(): Database.Database {
  if (_db) return _db

  const dbPath = process.env.DB_PATH ?? './data/ventas.db'
  const resolvedPath = path.resolve(dbPath)
  const dir = path.dirname(resolvedPath)

  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }

  if (usingLibsql()) {
    _db = openLibsql(resolvedPath)
    return _db
  }

  _db = new Database(resolvedPath)

  // Performance & safety settings
  _db.pragma('journal_mode = WAL')
  _db.pragma('foreign_keys = ON')
  _db.pragma('synchronous = NORMAL')
  _db.pragma('cache_size = -16000') // 16 MB cache

  return _db
}

interface CompatContext {
  db: { sync(): unknown }
  /** Sincroniza tras grabar sin propagar errores (lo grabado ya está en Turso). */
  syncAfterWrite(): void
  /** Transacción abierta en la conexión vigente (la conexión puede renovarse). */
  inTx(): boolean
  /** Renueva la conexión a Turso si quedó vieja (ver IDLE_RECONNECT_MS). */
  ensureFresh(kind: 'write' | 'sync'): void
  replica: boolean
  originalPrepare: (sql: string) => unknown
  txStatements: Map<string, CompatStatement> | null
}

interface CompatStatement {
  __sql?: string
  __ctx?: CompatContext
  __paramNames?: string[]
  pluckMode?: boolean
}

/**
 * Abre la base con libsql y tapa las diferencias con better-sqlite3 que usa el
 * código, así los módulos siguen tipados y escritos contra better-sqlite3:
 * - `get()` agrega un campo `_metadata` a la fila → se quita.
 * - `transaction()` no admite anidamiento → los niveles internos usan SAVEPOINT,
 *   igual que better-sqlite3.
 * - `backup()` no está implementado → se resuelve con VACUUM INTO.
 */
function openLibsql(resolvedPath: string): Database.Database {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Libsql = require('libsql')
  const syncUrl = process.env.TURSO_DATABASE_URL
  const openReplica = () => new Libsql(resolvedPath, {
    syncUrl,
    authToken: process.env.TURSO_AUTH_TOKEN ?? '',
    syncPeriod: Number(process.env.TURSO_SYNC_PERIOD ?? 2),
    // Sin readYourWrites cada escritura no espera traerse el cambio: se
    // sincroniza una sola vez al terminar la escritura suelta o el COMMIT.
    readYourWrites: process.env.TURSO_READ_YOUR_WRITES === '1',
  })
  // Al abrir, la réplica se baja de Turso lo que le falte (la primera vez, toda la base).
  const db = syncUrl ? watchTurso('abrir base', openReplica) : new Libsql(resolvedPath)

  // Conexión vigente. Al renovarla se cambia el manejador interno de `db`
  // (db.db), así todo el código sigue usando el mismo objeto; `inTransaction`
  // en cambio quedó atado al primer manejador, por eso se consulta acá.
  let conn: { inTransaction: boolean } = db
  const lastUse = { write: Date.now(), sync: Date.now() }
  const reconnect = (reason: string) => {
    const fresh = watchTurso('reconectar', openReplica)
    const old = db.db
    db.db = fresh.db
    conn = fresh
    forceReconnect = false
    try {
      // La vieja puede tener una sincronización trabada; cerrarla es inmediato.
      Libsql.prototype.close.call({ db: old })
    } catch (err) {
      console.warn('[turso] No se pudo cerrar la conexión anterior:', err)
    }
    console.log(`[turso] Conexión renovada (${reason})`)
  }
  // Solo se renueva antes de grabar (lo que se colgaba) o al volver de una
  // suspensión. Renovar también por "minutos sin sincronizar" abría una conexión
  // nueva cada ~10 min sobre el mismo archivo local, cada una con su
  // sincronización periódica, y terminó en WalConflict (04/12, venta #364).
  const ensureFresh = (kind: 'write' | 'sync') => {
    if (!syncUrl || conn.inTransaction) return
    const idle = Date.now() - lastUse.write
    if (forceReconnect) reconnect(forceReconnectReason || 'el equipo volvió de una suspensión')
    else if (kind === 'write' && idle > IDLE_RECONNECT_MS) reconnect(`${Math.round(idle / 60000)} min sin grabar`)
    // Se marca antes de la operación: la sincronización que sigue a una
    // escritura no debe volver a renovar.
    lastUse[kind] = Date.now()
  }

  if (syncUrl) {
    // Cada viaje a Turso congela la ventana mientras dura: se mide y, si se
    // traba, queda anotado en el registro (ver turso-watchdog.ts).
    const rawSync = db.sync.bind(db)
    db.sync = () => {
      ensureFresh('sync')
      return watchTurso('sincronizar réplica', rawSync)
    }
    const rawExec = db.exec.bind(db)
    db.exec = (sql: string) => {
      ensureFresh('write')
      return watchTurso(`exec: ${sqlLabel(sql)}`, () => rawExec(sql))
    }
    db.sync()
  } else {
    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = NORMAL')
    db.pragma('cache_size = -16000')
  }
  db.pragma('foreign_keys = ON')

  /**
   * Sincronización que sigue a una escritura o a un COMMIT. La escritura ya
   * quedó en Turso: si traerse el cambio a la réplica local falla (ej.
   * WalConflict) no hay que informarlo como si la operación hubiera fallado —
   * el 04/12 eso hizo que se volviera a confirmar una venta y quedara
   * duplicada (#365). Se renueva la conexión, se reintenta una vez y, si
   * igual falla, solo queda en el registro.
   */
  const syncAfterWrite = () => {
    if (!syncUrl) return
    try {
      db.sync()
    } catch (err) {
      console.error('[turso] Falló la sincronización después de grabar (lo grabado ya está en Turso):', err)
      try {
        reconnect(`error al sincronizar: ${err instanceof Error ? err.message : String(err)}`)
        db.sync()
        console.log('[turso] Sincronización recuperada tras renovar la conexión')
      } catch (retryErr) {
        console.error('[turso] La sincronización sigue fallando; la réplica local puede estar desactualizada:', retryErr)
      }
    }
  }
  if (syncUrl) {
    // Sincronización en segundo plano (la variante asíncrona de libsql, la de
    // libsql/promise, sobre el mismo manejador). Una por vez: si ya hay una en
    // curso se espera esa. Si no termina en BACKGROUND_STUCK_MS se la da por
    // trabada (conexión muerta): se abandona y la próxima renueva la conexión.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    // Un error inmediato de libsql (no solo el de la promesa) también se vuelve
    // un rechazo: nunca debe escapar.
    const syncAsync = (handle: unknown): Promise<unknown> =>
      new Promise(resolve => resolve(require('libsql/promise').prototype.sync.call({ db: handle })))
    let inFlight: { promise: Promise<void>; startedAt: number } | null = null
    refreshAsyncFn = () => {
      if (inFlight) {
        if (Date.now() - inFlight.startedAt < BACKGROUND_STUCK_MS) return inFlight.promise
        console.warn(`[turso] La sincronización en segundo plano sigue sin respuesta tras ${Math.round((Date.now() - inFlight.startedAt) / 1000)} s: se renueva la conexión`)
        markTursoStale('sincronización en segundo plano trabada')
        inFlight = null
      }
      // Con una transacción abierta no se toca la conexión.
      if (conn.inTransaction) return Promise.resolve()
      try {
        // Tras una suspensión o una sincronización trabada, conexión nueva
        // antes (esto sí espera a Turso, vigilado como siempre).
        ensureFresh('sync')
      } catch (err) {
        console.error('[turso] No se pudo renovar la conexión antes de sincronizar:', err)
        return Promise.resolve()
      }
      const startedAt = Date.now()
      const entry: { promise: Promise<void>; startedAt: number } = {
        startedAt,
        promise: syncAsync(db.db).then(
          () => {
            const ms = Date.now() - startedAt
            if (ms >= 3000) console.warn(`[turso] sincronizar réplica (en segundo plano) tardó ${(ms / 1000).toFixed(1)} s — la ventana siguió respondiendo`)
          },
          (err: unknown) => {
            // Se renueva la conexión en la próxima (refresco o escritura).
            markTursoStale('falló la sincronización en segundo plano')
            console.error('[turso] Falló la sincronización en segundo plano (se renueva la conexión en la próxima):', err)
          },
        ).finally(() => {
          if (inFlight === entry) inFlight = null
        }),
      }
      inFlight = entry
      return entry.promise
    }
  }

  // Contra Turso los parámetros con nombre (@x, :x, $x) llegan vacíos al
  // servidor: se reescriben a numerados (?1, ?2…) y el objeto se pasa como array.
  const originalPrepare = db.prepare.bind(db)
  // Estado de esta conexión. Cada sentencia lo lleva consigo porque el parche
  // del prototipo se instala una sola vez y la conexión puede reabrirse
  // (closeDb + getDb, ej. al restaurar un backup).
  const ctx: CompatContext = {
    db,
    syncAfterWrite,
    inTx: () => conn.inTransaction,
    ensureFresh,
    replica: !!syncUrl,
    originalPrepare,
    // Sentencias preparadas dentro de la transacción en curso (solo réplica).
    txStatements: null,
  }
  db.prepare = (sql: string) => {
    const { sql: rewritten, names } = namedToNumbered(sql)
    const stmt = originalPrepare(rewritten)
    if (names.length > 0) stmt.__paramNames = names
    // Réplica embebida: una sentencia preparada antes del BEGIN se ejecuta fuera
    // de la transacción (se graba aunque haya ROLLBACK y rompe la transacción).
    // Se vuelve a preparar al ejecutarla, en el estado actual de la conexión.
    if (ctx.replica) {
      stmt.__sql = rewritten
      stmt.__ctx = ctx
      if (ctx.txStatements && ctx.inTx() && !ctx.txStatements.has(rewritten)) ctx.txStatements.set(rewritten, stmt)
    }
    return stmt
  }

  const probe = db.prepare('SELECT 1')
  const statementProto = Object.getPrototypeOf(probe)
  if (!statementProto.__compatPatched) {
    const fixArgs = (stmt: { __paramNames?: string[] }, args: unknown[]) => {
      const names = stmt.__paramNames
      const single = args.length === 1 ? args[0] : undefined
      if (names && single && typeof single === 'object' && !Array.isArray(single) && !Buffer.isBuffer(single)) {
        const params = single as Record<string, unknown>
        return [names.map(name => {
          // Mismo error que better-sqlite3 ante un parámetro con nombre faltante.
          if (params[name] === undefined) throw new RangeError(`Missing named parameter "${name}"`)
          return params[name]
        })]
      }
      // Un único parámetro null lo toma como objeto de parámetros nombrados y
      // falla ("failed to downcast any to object"); envuelto en array va posicional.
      return args.length === 1 && args[0] === null ? [[null]] : args
    }
    // Fuera de una transacción preparar es local (~0 ms); dentro es un viaje a
    // Turso, así que cada SQL se prepara una vez por transacción y se reutiliza.
    const target = (stmt: CompatStatement) => {
      const ctx = stmt.__ctx
      if (!ctx || !stmt.__sql) return stmt
      let fresh = ctx.txStatements?.get(stmt.__sql)
      if (!fresh) {
        fresh = ctx.originalPrepare(stmt.__sql) as CompatStatement
        if (ctx.txStatements && ctx.inTx()) ctx.txStatements.set(stmt.__sql, fresh)
      }
      fresh.pluckMode = stmt.pluckMode
      return fresh
    }
    for (const method of ['run', 'all', 'iterate']) {
      const original = statementProto[method]
      statementProto[method] = function (this: CompatStatement, ...args: unknown[]) {
        const ctx = this.__ctx
        const exec = () => {
          const result = original.apply(target(this), fixArgs(this, args))
          if (ctx && method === 'run' && !ctx.inTx()) ctx.syncAfterWrite()
          return result
        }
        if (!ctx || method !== 'run') return exec()
        // Una escritura en la réplica va a Turso (y después sincroniza).
        if (!ctx.inTx()) ctx.ensureFresh('write')
        return watchTurso(`escritura: ${sqlLabel(this.__sql ?? '')}`, exec)
      }
    }
    const originalGet = statementProto.get
    statementProto.get = function (this: CompatStatement, ...args: unknown[]) {
      const row = originalGet.apply(target(this), fixArgs(this, args))
      if (row && typeof row === 'object') delete (row as Record<string, unknown>)._metadata
      return row
    }
    statementProto.__compatPatched = true
  }

  let savepointSeq = 0
  db.transaction = (fn: (...args: unknown[]) => unknown) => {
    if (typeof fn !== 'function') throw new TypeError('Expected first argument to be a function')
    const wrap = (mode: string) => (...args: unknown[]) => {
      if (ctx.inTx()) {
        const name = `sp_${++savepointSeq}`
        db.exec(`SAVEPOINT ${name}`)
        try {
          const result = fn(...args)
          db.exec(`RELEASE ${name}`)
          return result
        } catch (err) {
          db.exec(`ROLLBACK TO ${name}`)
          db.exec(`RELEASE ${name}`)
          throw err
        }
      }
      db.exec(`BEGIN ${mode}`)
      if (ctx.replica) ctx.txStatements = new Map()
      try {
        const result = fn(...args)
        db.exec('COMMIT')
        // No lanza: un error al sincronizar no debe intentar un ROLLBACK ni
        // informar como fallida una transacción que ya quedó grabada.
        syncAfterWrite()
        return result
      } catch (err) {
        // En una réplica embebida la transacción vive en Turso: si el error la
        // cerró allá, el ROLLBACK falla y no debe tapar el error original.
        try {
          if (ctx.inTx()) db.exec('ROLLBACK')
        } catch (rollbackErr) {
          console.error('[db] ROLLBACK falló:', rollbackErr)
        }
        throw err
      } finally {
        ctx.txStatements = null
      }
    }
    const txn = wrap('') as ((...args: unknown[]) => unknown) & Record<string, unknown>
    txn.deferred = wrap('DEFERRED')
    txn.immediate = wrap('IMMEDIATE')
    txn.exclusive = wrap('EXCLUSIVE')
    txn.database = db
    return txn
  }

  db.backup = async (destPath: string) => {
    if (fs.existsSync(destPath)) fs.unlinkSync(destPath)
    db.exec(`VACUUM INTO '${destPath.replace(/'/g, "''")}'`)
  }

  if (!syncUrl) return db as Database.Database
  // `db.inTransaction` de libsql quedó atado al primer manejador: tras renovar
  // la conexión consultarlo tira abajo el proceso (panic de libsql). Se responde
  // con la conexión vigente.
  return new Proxy(db, {
    get: (target, prop, receiver) => (prop === 'inTransaction' ? conn.inTransaction : Reflect.get(target, prop, receiver)),
  }) as Database.Database
}

/** Comienzo de una sentencia para el registro (sin valores: van como parámetros). */
function sqlLabel(sql: string): string {
  const flat = sql.replace(/\s+/g, ' ').trim()
  return flat.length > 70 ? `${flat.slice(0, 70)}…` : flat
}

/**
 * Reemplaza los parámetros con nombre (@x, :x, $x) por numerados (?1, ?2…),
 * ignorando literales, identificadores entre comillas y comentarios. Devuelve
 * los nombres en el orden de su número. Si la sentencia mezcla `?` sueltos con
 * nombres no se toca (la numeración no sería confiable).
 */
function namedToNumbered(sql: string): { sql: string; names: string[] } {
  const names: string[] = []
  let out = ''
  let hasBarePositional = false
  let i = 0
  while (i < sql.length) {
    const ch = sql[i]
    if (ch === "'" || ch === '"' || ch === '`' || ch === '[') {
      const close = ch === '[' ? ']' : ch
      let j = i + 1
      while (j < sql.length) {
        if (sql[j] === close) {
          if (close !== ']' && sql[j + 1] === close) { j += 2; continue }
          break
        }
        j++
      }
      out += sql.slice(i, j + 1)
      i = j + 1
    } else if (ch === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf('\n', i)
      const j = end === -1 ? sql.length : end
      out += sql.slice(i, j)
      i = j
    } else if (ch === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2)
      const j = end === -1 ? sql.length : end + 2
      out += sql.slice(i, j)
      i = j
    } else if ((ch === '@' || ch === ':' || ch === '$') && /[A-Za-z_]/.test(sql[i + 1] ?? '')) {
      const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(i + 1))!
      const name = match[0]
      let idx = names.indexOf(name)
      if (idx === -1) idx = names.push(name) - 1
      out += `?${idx + 1}`
      i += 1 + name.length
    } else {
      if (ch === '?' && !/[0-9]/.test(sql[i + 1] ?? '')) hasBarePositional = true
      out += ch
      i++
    }
  }
  if (names.length === 0 || hasBarePositional) return { sql, names: [] }
  return { sql: out, names }
}

/** Closes the database connection (call on app quit). */
export function closeDb(): void {
  if (_db) {
    refreshAsyncFn = null
    _db.close()
    _db = null
  }
}
