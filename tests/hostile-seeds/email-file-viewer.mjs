// Hostile seed of email-file-viewer (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { cat } from './common.mjs';
// (2026-12-09) a message whose text is text/enriched (RFC 1896) with the body as that text: its commands are taken out
// when the message is read (src/mail/mime.js enrichedToText; the unclosed body's < with no > after it went from each to
// the end before)
export function eml(body) {
  return cat('From: a@example.org\r\nTo: b@example.org\r\nSubject: s\r\nDate: Mon, 1 Jan 2024 00:00:00 +0000\r\nMIME-Version: 1.0\r\nContent-Type: text/enriched\r\n\r\n', body, '\r\n');
}
