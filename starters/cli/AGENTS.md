# {{NAME}}

What it is for and what was decided is in PLAN.md. It is a program for the terminal: TypeScript that Node runs directly, without a build step.

- `node src/main.ts` runs it.
- `npm run check` runs the types and the tests. It has to pass.
- Pass/fail tests in `acceptance/` start `src/main.ts` the way a person would.
- Tests are in `test/`, with Node's own test runner.
