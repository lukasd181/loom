// Decides whether ticket 1 is done. Agents may not change it.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import App from "../src/App.tsx";

beforeEach(() => { render(<App />); });
afterEach(cleanup);

const square = (n: number) => screen.getByRole("button", { name: `Square ${n}` });
const play = (...squares: number[]) => squares.forEach((n) => fireEvent.click(square(n)));
const board = () => Array.from({ length: 9 }, (_, i) => square(i + 1).textContent?.trim() || "-").join("");
const status = () => screen.getByRole("status").textContent;

test("starts empty, with X to move", () => {
  expect(board()).toBe("---------");
  expect(status()).toBe("X's turn");
});

test("players take turns", () => {
  play(1);
  expect(status()).toBe("O's turn");
  play(5);
  expect(status()).toBe("X's turn");
  expect(board()).toBe("X---O----");
});

test("a taken square can't be played again", () => {
  play(1, 1);
  expect(board()).toBe("X--------");
  expect(status()).toBe("O's turn");
});

test.each([[1, 2, 3], [4, 5, 6], [7, 8, 9], [1, 4, 7], [2, 5, 8], [3, 6, 9], [1, 5, 9], [3, 5, 7]])("X wins with %i, %i and %i, and the game stops", (a, b, c) => {
  const others = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((n) => ![a, b, c].includes(n));
  play(a, others[0]!, b, others[1]!, c);
  expect(status()).toBe("X wins!");
  const before = board();
  play(others[2]!);
  expect(board()).toBe(before);
});

test("O can win too", () => {
  play(1, 4, 2, 5, 9, 6);
  expect(status()).toBe("O wins!");
});

test("a full board without a winner is a draw", () => {
  play(1, 2, 3, 5, 4, 6, 8, 7, 9);
  expect(status()).toBe("It's a draw!");
});

test("winning with the last square is a win, not a draw", () => {
  play(1, 2, 3, 4, 5, 6, 8, 7, 9);
  expect(status()).toBe("X wins!");
});

test("New game clears the board and X starts", () => {
  play(1, 4, 2, 5, 3);
  fireEvent.click(screen.getByRole("button", { name: "New game" }));
  expect(board()).toBe("---------");
  expect(status()).toBe("X's turn");
});
