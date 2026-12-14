export interface PackedSection {
  file: string;
  text: string;
}

export function parsePackedSnapshot(snapshot: string): PackedSection[] {
  const sections: PackedSection[] = [];
  let current: { file: string; lines: string[] } | null = null;

  function flush(): void {
    if (!current) return;
    sections.push({ file: current.file, text: current.lines.join("\n") });
    current = null;
  }

  for (const line of snapshot.split("\n")) {
    const match = /^=== FILE: (.+) \(L\d+-L\d+\) ===$/.exec(line);
    if (match) {
      flush();
      current = { file: match[1] ?? "", lines: [] };
      continue;
    }
    if (!current) continue;
    current.lines.push(line.replace(/^\d+: ?/, ""));
  }
  flush();
  return sections;
}
