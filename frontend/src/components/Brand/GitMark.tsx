/** Compact Git branch mark. Its accompanying label supplies the name. */
export function GitMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" style={{ flex: "none" }}>
      <rect
        x="2.4"
        y="2.4"
        width="11.2"
        height="11.2"
        rx="1"
        transform="rotate(45 8 8)"
        fill="currentColor"
      />
      <g stroke="var(--g1)" fill="var(--g1)" strokeWidth="1.2">
        <path d="M4.6 2.8 11 9.2M7.5 5.7v5.8" />
        <circle cx="7.5" cy="5.7" r=".65" />
        <circle cx="7.5" cy="11.5" r=".65" />
        <circle cx="11" cy="9.2" r=".65" />
      </g>
    </svg>
  );
}
