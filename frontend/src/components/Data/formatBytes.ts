/** A byte count in words. Binary units (1024): these are sizes on disk, so they follow the
 * operating system's own ladder. */
const UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  let value = bytes;
  let unit = 0;
  // A value that rounds up to 1024.0 reads in the next unit.
  while ((value >= 1024 || Number(value.toFixed(1)) >= 1024) && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${UNITS[unit]}`;
}
