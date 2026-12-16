export interface DebouncedFunction<T extends (...args: never[]) => unknown> {
  (...args: Parameters<T>): void
  cancel: () => void
}

/**
 * Delays invoking `fn` until after `wait` milliseconds have elapsed since the last
 * invocation. Matches legacy UI's `debounce(fn, wait, immediate?)` semantics and exposes
 * a `.cancel()` method to clear any pending timer.
 */
export function debounce<T extends (...args: never[]) => unknown>(
  fn: T,
  wait = 250,
  immediate = false,
): DebouncedFunction<T> {
  let timer: ReturnType<typeof setTimeout> | null = null

  const debounced = function (this: unknown, ...args: Parameters<T>): void {
    const callNow = immediate && timer === null

    if (timer !== null) {
      clearTimeout(timer)
    }

    timer = setTimeout(() => {
      timer = null
      if (!immediate) {
        fn.apply(this, args)
      }
    }, wait)

    if (callNow) {
      fn.apply(this, args)
    }
  } as DebouncedFunction<T>

  debounced.cancel = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  return debounced
}
