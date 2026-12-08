// Hostile seed of vcs-to-ics (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
// vCalendar 1.0: one event of a calendar with the body as its lines (VCS to ICS reads each item's lines)
export function vcs(body) {
  const te = new TextEncoder(), head = te.encode('BEGIN:VCALENDAR\r\nVERSION:1.0\r\nBEGIN:VEVENT\r\nDTSTART:20240101T000000\r\n'), tail = te.encode('\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n');
  const out = new Uint8Array(head.length + body.length + tail.length);
  out.set(head, 0); out.set(body, head.length); out.set(tail, head.length + body.length);
  return out;
}
