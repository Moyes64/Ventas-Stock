import { useEffect, useRef, useState } from 'react'
import { principal } from '../lib/ipc'
import { localToday } from '../lib/date'

/**
 * Popup grande para no olvidar el cierre de lote FISERV (sin cierre, el cobro del día
 * se acredita un día hábil más tarde). Aparece 5 minutos antes del cierre del local:
 * lunes a viernes 19:55 y sábados 12:55 (si la app se abre más tarde, aparece igual).
 * No se cierra con Escape ni tocando afuera: solo con sus botones. Solo en la PC
 * principal, que es la del local; el "ya lo hice" se recuerda por día en esta PC.
 */

const DONE_KEY = 'fiservLoteDoneDate'
const SNOOZE_MINUTES = 5
const CHECK_EVERY_MS = 15_000

/** Minutos desde la medianoche en que aparece el aviso, por día de la semana (0 = domingo). */
const REMINDER_MINUTE: Record<number, number | undefined> = {
  1: 19 * 60 + 55,
  2: 19 * 60 + 55,
  3: 19 * 60 + 55,
  4: 19 * 60 + 55,
  5: 19 * 60 + 55,
  6: 12 * 60 + 55,
}

function isDue(now: Date): boolean {
  const at = REMINDER_MINUTE[now.getDay()]
  if (at === undefined) return false
  return now.getHours() * 60 + now.getMinutes() >= at
}

export default function FiservLoteReminder() {
  const [enabled, setEnabled] = useState(false)
  const [visible, setVisible] = useState(false)
  const snoozeUntil = useRef(0)

  useEffect(() => {
    principal
      .getStatus()
      .then(s => setEnabled(s.isPrincipal))
      .catch(() => setEnabled(false))
  }, [])

  useEffect(() => {
    if (!enabled) return
    const check = () => {
      const now = new Date()
      if (localStorage.getItem(DONE_KEY) === localToday()) return
      if (now.getTime() < snoozeUntil.current) return
      if (!isDue(now)) return
      setVisible(prev => {
        if (!prev) void principal.requestAttention().catch(() => undefined)
        return true
      })
    }
    check()
    const timer = setInterval(check, CHECK_EVERY_MS)
    return () => clearInterval(timer)
  }, [enabled])

  if (!visible) return null

  function markDone() {
    localStorage.setItem(DONE_KEY, localToday())
    setVisible(false)
  }

  function snooze() {
    snoozeUntil.current = Date.now() + SNOOZE_MINUTES * 60_000
    setVisible(false)
  }

  return (
    <div className="lote-reminder-overlay" role="alertdialog" aria-modal="true" aria-labelledby="lote-reminder-title">
      <div className="lote-reminder">
        <div className="lote-reminder__icon">💳</div>
        <h1 id="lote-reminder-title" className="lote-reminder__title">¡HACER EL CIERRE DE LOTE FISERV!</h1>
        <p className="lote-reminder__text">
          El local está por cerrar. Si no se cierra el lote en el posnet, los cobros con tarjeta de hoy
          se acreditan un día hábil más tarde.
        </p>
        <div className="lote-reminder__actions">
          <button className="lote-reminder__done" onClick={markDone}>
            ✅ Ya hice el cierre de lote
          </button>
          <button className="lote-reminder__snooze" onClick={snooze}>
            ⏰ Recordármelo en {SNOOZE_MINUTES} minutos
          </button>
        </div>
      </div>
    </div>
  )
}
