# Contributing

Thank you. The most useful contributions are real-world cases where the checker was wrong.

1. **Wrong flag or missed problem:** open an issue with the bug template and a tiny made-up CSV. Never attach real or personal data.
2. **Code:** `src/checker.js` is the engine, `src/index.template.html` is the page. Run `npm test`, then `node build.js` (it rewrites `docs/index.html`, which is the published page; CI fails if it is out of date).
3. **New checks** need two tests: one table where it fires on the right rows, and one clean table where it must stay silent. False alarms cost more than misses: a tool that cries wolf stops being read.
4. **Principles:** nothing leaves the user's computer (no network calls, analytics or external fonts/scripts); every flag is a hint for a person, not a verdict; the tidied copy may only make changes that cannot alter meaning, and logs each one.

Be kind in discussions. Assume good faith, and remember the users are often volunteers doing data work without training.
