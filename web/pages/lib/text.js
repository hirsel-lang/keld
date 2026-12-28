const BOM = [0xef, 0xbb, 0xbf];
const strict = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true});

// The exact text of a saved file, or why it cannot be shown.
export function decode(bytes) {
  if (bytes.includes(0)) return {kind: "binary", reason: "Contains NUL bytes"};
  const bom = BOM.every((byte, i) => bytes[i] === byte);
  let text;
  try { text = strict.decode(bom ? bytes.subarray(3) : bytes); }
  catch { return {kind: "binary", reason: "Not valid UTF-8"}; }
  const endings = new Set(text.match(/\r\n?|\n/g));
  const eol = endings.size > 1 ? "Mixed line endings" : {"\r\n": "CRLF", "\r": "CR"}[[...endings][0]] ?? "LF";
  return {kind: "text", text, bom, eol};
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KiB`;
  return `${(n / 1024 / 1024).toFixed(1)} MiB`;
}
