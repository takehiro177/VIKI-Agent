/** Keep the latest accepted sends for a later excerpt refusal in Send history. */
export function rememberSent<T>(map: Map<string, T>, commandId: string, entry: T, cap = 64) {
  if (map.size >= cap) {
    const oldest = map.keys().next();
    if (!oldest.done) map.delete(oldest.value);
  }
  map.set(commandId, entry);
}
