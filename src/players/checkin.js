// Reads the activity & sitter check-in members post in their personal room:
//   Still playing: yes / Hours per day: 3 / Sitter 1: X / Sitter 2: Y /
//   You sit for: Z / Online hours: 18-23 / Nationality/languages: .. / In Travco: yes
const FIELDS = [
  ['stillPlaying', /still\s*play/i],
  ['hoursPerDay', /hours?\s*(per|a|\/)\s*day|daily\s*hours|hours?\s*daily/i],
  ['sitter1', /sitter\s*(1|one|#1)\b|first\s*sitter/i],
  ['sitter2', /sitter\s*(2|two|#2)\b|second\s*sitter/i],
  ['sitsFor', /sits?\s*for|sitting\s*for|you\s*sit/i],
  ['onlineHours', /online\s*(hours|time)|when.*online|active\s*hours/i],
  ['languages', /nationality|language|country/i],
  ['inTravco', /travco/i],
  ['capital', /capital/i],
  ['hammers', /hammer|off(ensive)?\s*vill/i],
];
export const CHECKIN_LABELS = {
  stillPlaying: 'Still playing', hoursPerDay: 'Hours/day', sitter1: 'Sitter 1', sitter2: 'Sitter 2',
  sitsFor: 'Sits for', onlineHours: 'Online hours', languages: 'Languages', inTravco: 'In Travco', capital: 'Capital', hammers: 'Hammer',
};

// Returns { fields } when at least 3 template fields are found, else null.
export function parseCheckin(text) {
  const fields = {};
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/[*_`>~]/g, '').replace(/^\s*[-•·\d.)]+\s*/, '').trim();
    const m = line.match(/^(.{2,40}?)\s*[:=\-–—?]\s*(.*)$/);
    if (!m) continue;
    const [, key, value] = m;
    const hit = FIELDS.find(([, re]) => re.test(key));
    if (!hit || fields[hit[0]] != null) continue;
    fields[hit[0]] = value.trim().slice(0, 200);
  }
  // "Sitter: A, B" (no number) -> sitter1/sitter2
  if (!fields.sitter1) {
    const m = String(text ?? '').match(/^\s*[-•*]?\s*sitters?\s*[:=\-–]\s*(.+)$/im);
    if (m) { const [a, b] = m[1].split(/\s*[,/&]\s*|\s+and\s+/); fields.sitter1 = a?.trim(); if (b) fields.sitter2 = b.trim(); }
  }
  return Object.keys(fields).length >= 3 ? { fields } : null;
}
