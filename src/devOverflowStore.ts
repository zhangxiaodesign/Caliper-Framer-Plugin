// DEV-only overflow scan store. DevOverflowMonitor is not mounted in the
// production build, so this store stays empty there; keep this module free of
// side effects and identifiable strings.
let hits: string[] = []
const listeners = new Set<() => void>()

export function setOverflowHits(next: string[]) {
  hits = next
  for (const l of listeners) l()
}

export function subscribeOverflowHits(cb: () => void) {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

export function getOverflowHits() {
  return hits
}
