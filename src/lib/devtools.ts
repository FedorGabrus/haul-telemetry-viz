/** Dev-only inspection hooks.
 *
 *  This harness is a diagnostic tool, and most of its interesting state lives in
 *  module-scoped stores that deliberately never reach React. That makes it
 *  invisible to the React devtools and awkward to reach from the console:
 *  re-importing a module by URL can hand back a *second* instance rather than the
 *  one the app is using, which produces confidently wrong readings.
 *
 *  Stripped from production builds by the `import.meta.env.DEV` guard.
 */
export function exposeForDebugging(name: string, value: unknown) {
  if (!import.meta.env.DEV) return
  const global = globalThis as { __shootout?: Record<string, unknown> }
  global.__shootout ??= {}
  global.__shootout[name] = value
}
