import { afterEach, expect, test } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import StatusBadge from './StatusBadge.jsx';

afterEach(cleanup);

test.each(['Ready', 'Failing', 'Never tested', 'Overdue'])('says "%s" in words', (status) => {
  render(<StatusBadge status={status} />);
  expect(screen.getByText(status)).toBeTruthy();
});
