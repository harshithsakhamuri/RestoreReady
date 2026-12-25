const DIFFERENCES = ['missing', 'extra', 'changed'];

export const sum = (numbers) => numbers.reduce((total, number) => total + number, 0);

// The kinds of difference that were found, with how many of each.
export const findDifferences = (collections) =>
  DIFFERENCES.map((kind) => [kind, sum(collections.map((row) => row[kind]))]).filter(
    ([, count]) => count > 0,
  );

// A check that is absent counts as failed.
export const hasPassed = ({ checks }, name) =>
  checks.some((check) => check.name === name && check.passed);
