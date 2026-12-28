/** Shows an amount in cents as dollars: 1250 becomes "$12.50". */
export const dollars = (cents: number): string => `$${(cents / 100).toFixed(2)}`;
