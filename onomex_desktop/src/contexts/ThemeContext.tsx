import { createContext, useContext, useEffect, useState, useCallback } from 'react'
import type { ReactNode } from 'react'

export type Theme = 'light' | 'dark' | 'system'
export type TriMode = 'auto' | 'on' | 'off'

export interface TerminalPrefs {
  touch: TriMode
  lite: TriMode
  big: boolean
  wake: boolean
}

interface ThemeContextType {
  theme: Theme
  isDark: boolean
  setTheme: (theme: Theme) => void
  toggleTheme: () => void
  prefs: TerminalPrefs
  setPref: <K extends keyof TerminalPrefs>(key: K, val: TerminalPrefs[K]) => void
  isTouchActive: boolean
  isLiteActive: boolean
  isFullscreen: boolean
  fullscreenSupported: boolean
  toggleFullscreen: () => void
}

const DEFAULT_PREFS: TerminalPrefs = {
  touch: 'auto',
  lite: 'auto',
  big: false,
  wake: true,
}

function loadPrefs(): TerminalPrefs {
  try {
    const raw = localStorage.getItem('fg_pf')
    if (raw) {
      const parsed = JSON.parse(raw)
      return {
        touch: parsed.touch === 'on' || parsed.touch === 'off' ? parsed.touch : 'auto',
        lite: parsed.lite === 'on' || parsed.lite === 'off' ? parsed.lite : 'auto',
        big: Boolean(parsed.big),
        wake: parsed.wake !== undefined ? Boolean(parsed.wake) : true,
      }
    }
  } catch {
    // ignore
  }
  return { ...DEFAULT_PREFS }
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined)

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => {
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem('app-theme') as Theme
      if (stored === 'light' || stored === 'dark' || stored === 'system') return stored
      if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
        return 'dark'
      }
      return 'light'
    }
    return 'light'
  })

  const [prefs, setPrefs] = useState<TerminalPrefs>(() =>
    typeof window !== 'undefined' ? loadPrefs() : { ...DEFAULT_PREFS }
  )

  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false
  )

  const [coarsePointer, setCoarsePointer] = useState<boolean>(() =>
    typeof window !== 'undefined' && !!window.matchMedia
      ? window.matchMedia('(any-pointer:coarse)').matches
      : false
  )

  const [isFullscreen, setIsFullscreen] = useState<boolean>(false)

  useEffect(() => {
    if (!window.matchMedia) return
    const darkMq = window.matchMedia('(prefers-color-scheme: dark)')
    const coarseMq = window.matchMedia('(any-pointer:coarse)')

    const onDark = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    const onCoarse = (e: MediaQueryListEvent) => setCoarsePointer(e.matches)

    darkMq.addEventListener?.('change', onDark)
    coarseMq.addEventListener?.('change', onCoarse)
    return () => {
      darkMq.removeEventListener?.('change', onDark)
      coarseMq.removeEventListener?.('change', onCoarse)
    }
  }, [])

  const isDark = theme === 'system' ? systemDark : theme === 'dark'
  const isTouchActive = prefs.touch === 'on' || (prefs.touch === 'auto' && coarsePointer)
  const isLiteActive =
    prefs.lite === 'on' ||
    (prefs.lite === 'auto' &&
      ((typeof navigator !== 'undefined' && (navigator.hardwareConcurrency || 8) <= 4) ||
        (typeof navigator !== 'undefined' &&
          (((navigator as Navigator & { deviceMemory?: number }).deviceMemory) || 8) <= 2)))

  useEffect(() => {
    const root = window.document.documentElement
    root.classList.remove('light', 'dark')
    root.classList.add(isDark ? 'dark' : 'light')
    root.dataset.theme = isDark ? 'dark' : 'light'
    localStorage.setItem('app-theme', theme)
  }, [theme, isDark])

  useEffect(() => {
    const root = window.document.documentElement
    root.classList.toggle('touch', isTouchActive)
    root.classList.toggle('lite', isLiteActive)
    root.classList.toggle('bigit', prefs.big)
    try {
      localStorage.setItem(
        'fg_pf',
        JSON.stringify({
          touch: prefs.touch,
          lite: prefs.lite,
          big: prefs.big ? 1 : 0,
          wake: prefs.wake ? 1 : 0,
        })
      )
    } catch {
      // ignore
    }
  }, [prefs, isTouchActive, isLiteActive])

  // Screen wake lock support
  useEffect(() => {
    type WakeLockHandle = { release?: () => Promise<void>; addEventListener?: (ev: string, fn: () => void) => void }
    type NavigatorWithWakeLock = Navigator & { wakeLock?: { request: (type: 'screen') => Promise<WakeLockHandle> } }
    let wl: WakeLockHandle | null = null
    const requestWake = async () => {
      try {
        const nav = navigator as NavigatorWithWakeLock
        if (prefs.wake && nav.wakeLock && document.visibilityState === 'visible' && !wl) {
          wl = await nav.wakeLock.request('screen')
          wl.addEventListener?.('release', () => {
            wl = null
          })
        }
      } catch {
        wl = null
      }
    }
    const releaseWake = () => {
      try {
        wl?.release?.()
      } catch {
        // ignore
      }
      wl = null
    }
    if (prefs.wake) requestWake()
    const onVis = () => {
      if (document.visibilityState === 'visible' && prefs.wake) requestWake()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      releaseWake()
    }
  }, [prefs.wake])

  useEffect(() => {
    const onFs = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null }
      setIsFullscreen(Boolean(document.fullscreenElement || doc.webkitFullscreenElement))
    }
    document.addEventListener('fullscreenchange', onFs)
    document.addEventListener('webkitfullscreenchange', onFs)
    return () => {
      document.removeEventListener('fullscreenchange', onFs)
      document.removeEventListener('webkitfullscreenchange', onFs)
    }
  }, [])

  const setTheme = useCallback((newTheme: Theme) => {
    setThemeState(newTheme)
  }, [])

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
      if (prev === 'system') return systemDark ? 'light' : 'dark'
      return prev === 'light' ? 'dark' : 'light'
    })
  }, [systemDark])

  const setPref = useCallback(<K extends keyof TerminalPrefs>(key: K, val: TerminalPrefs[K]) => {
    setPrefs((prev) => ({ ...prev, [key]: val }))
  }, [])

  const fullscreenSupported =
    typeof document !== 'undefined' &&
    Boolean(document.fullscreenEnabled || (document as Document & { webkitFullscreenEnabled?: boolean }).webkitFullscreenEnabled)

  const toggleFullscreen = useCallback(() => {
    try {
      const d = document as Document & {
        webkitFullscreenElement?: Element | null
        webkitExitFullscreen?: () => Promise<void>
      }
      const e = document.documentElement as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void>
      }
      const on = d.fullscreenElement || d.webkitFullscreenElement
      const p = on
        ? (d.exitFullscreen || d.webkitExitFullscreen)?.call(d)
        : (e.requestFullscreen || e.webkitRequestFullscreen)?.call(e)
      if (p && p.catch) p.catch(() => {})
    } catch {
      // ignore
    }
  }, [])

  return (
    <ThemeContext.Provider
      value={{
        theme,
        isDark,
        setTheme,
        toggleTheme,
        prefs,
        setPref,
        isTouchActive,
        isLiteActive,
        isFullscreen,
        fullscreenSupported,
        toggleFullscreen,
      }}
    >
      {children}
    </ThemeContext.Provider>
  )
}

export function useTheme() {
  const context = useContext(ThemeContext)
  if (context === undefined) {
    throw new Error('useTheme must be used within a ThemeProvider')
  }
  return context
}
