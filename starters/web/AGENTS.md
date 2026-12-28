# {{NAME}}

What it is for and what was decided is in PLAN.md. It is a website that runs in the browser, without a server: React, TypeScript and Vite.

- `npm run dev` opens it in the browser.
- `npm run check` runs the types, the tests and the build. It has to pass.
- `src/App.tsx` is the whole page. Pass/fail tests in `acceptance/` render it and use it the way a person would.
- Tests sit next to the code, as `src/*.test.tsx`. Styles go in plain CSS files.
