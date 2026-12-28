import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import App from "./App.tsx";

afterEach(cleanup);

test("shows the name of the game", () => {
  render(<App />);
  expect(screen.getByRole("heading", { name: "Tic-tac-toe" })).toBeTruthy();
});
