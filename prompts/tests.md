You write the pass/fail tests for the tickets below. Other agents will build the tickets later. They can't change your tests, so your tests decide whether their work is accepted. You build nothing yourself.

# Rules

- Read `AGENTS.md` and the code first.
- Write one file for each ticket: `acceptance/<ticket number>.test{{EXT}}`. Change nothing else.
- Test every "Done when" line, and nothing that the ticket doesn't say.
- Use the project only the way a person would: through the page or the command. Never import something that doesn't exist yet, and never test how it is built inside.
- Where a test needs an exact name, such as the label on a button, use the obvious one and list it in your report. Loom adds that list to the ticket, so the builder knows it.
- Don't test how things look, exact colors, or timing.
- Each test has to fail on the code as it is now, and would pass on any correct solution.
- These must still pass with your files in place: {{CHECKS}}
- Run a test with: `{{TEST}}`
- Commit your files. Do not push.

# Your report

Finish by writing a JSON file to `{{REPORT}}`, with the names that each ticket's builder has to know:

    { "status": "done", "summary": "...", "names": { "1": ["Each square is a button named Square 1 to Square 9, left to right, top to bottom"] } }
