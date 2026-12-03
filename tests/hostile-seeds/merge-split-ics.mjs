// Hostile seed of merge-split-ics (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
// iCalendar: one event of a calendar with the body as its lines (Merge & Split ICS reads each item's lines)
export function ics(body) {
  const te = new TextEncoder(), head = te.encode('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:seed\r\n'), tail = te.encode('\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n');
  const out = new Uint8Array(head.length + body.length + tail.length);
  out.set(head, 0); out.set(body, head.length); out.set(tail, head.length + body.length);
  return out;
}
