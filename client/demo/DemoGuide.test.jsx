import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import DemoGuide from './DemoGuide.jsx';
import { STEPS } from './demoServer.js';

afterEach(cleanup);

test('shows the next step, and the end after the last one', () => {
  let done = new Set();
  let changed;
  const server = {
    getDone: () => done,
    subscribe(listener) {
      changed = listener;
      return () => {};
    },
  };
  const finish = (steps) =>
    act(() => {
      done = new Set(steps);
      changed();
    });

  render(<DemoGuide server={server} />);
  expect(screen.getByRole('status').textContent).toContain('Step 1 of 7 Choose Create sample shop.');
  finish(['sample']);
  expect(screen.getByRole('status').textContent).toContain('Step 2 of 7');
  finish(STEPS);
  expect(screen.getByRole('status').textContent).toContain('All 7 steps done');
});
