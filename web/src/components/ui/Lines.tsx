/** A headline whose line breaks are set by hand. Each line rises out of its own mask. */
export function Lines({ as: Tag = "h2", lines, className = "" }: { as?: "h1" | "h2" | "p"; lines: string[]; className?: string }) {
  return (
    <Tag className={`display ${className}`} data-lines>
      {lines.map((l, i) => (
        <span className="line" key={l}>
          <span data-line>
            {l}
            {i < lines.length - 1 && " "}
          </span>
        </span>
      ))}
    </Tag>
  );
}
