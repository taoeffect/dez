// Characters that Windows forbids in file names, plus control characters.
// Linux allows all but `/`, and macOS Finder shows `:` as `/`, so this set
// gives a name that is safe on every platform.
const UNSAFE_FILE_NAME_CHARS = /[/\\:*?"<>|\u0000-\u001F\u007F]/g

// Makes `name` usable as a file name (without extension). Unsafe characters
// become spaces, so "2/3" does not turn into "23". Leading dots are removed,
// because they hide the file on Linux and macOS. Trailing dots are removed,
// because the caller appends an extension.
export function safeFileName(name: string, fallback: string): string {
  const safe = name
    .replace(UNSAFE_FILE_NAME_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '')
  return safe || fallback
}

/** The last segment of a `/`-separated path: `/a/b/c.png` → `c.png`. */
export function fileNameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

/** The extension at the end of `path`, in lower case (`/a/clip.MOV` →
 *  `mov`); null for a name with none. A neutral copy of a file for a
 *  bundled program keeps it, which helps the program find the format. */
export function fileExtensionOf(path: string): string | null {
  return /\.([A-Za-z0-9]{1,10})$/.exec(path)?.[1].toLowerCase() ?? null
}
