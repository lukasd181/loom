import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import App from "./App.tsx";

afterEach(cleanup);

test("the page has a heading", () => {
  render(<App />);
  expect(screen.getAllByRole("heading").length).toBeGreaterThan(0);
});
