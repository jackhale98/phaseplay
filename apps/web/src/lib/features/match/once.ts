/**
 * One at a time: a second tap while the first is still being saved does nothing. Cold thumbs
 * double-tap, and every tap here is a line in the match record.
 */
export function once<A extends unknown[]>(fn: (...args: A) => Promise<unknown>) {
  let busy = false;
  return async (...args: A): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      await fn(...args);
    } finally {
      busy = false;
    }
  };
}
