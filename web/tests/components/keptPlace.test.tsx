// A page's fresh start in place (app/keptPlace.ts): what it kept goes back to its start, its
// `useFresh` hooks run, and nothing is drawn anew; a second one draws nothing.
import {useRef, useState} from 'react';
import {expect, test} from 'vitest';
import {page} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {KeptPlace, startFresh, useFresh, useKept} from '../../src/app/keptPlace.ts';

let draws = 0;
let mounts = 0;
let freshes = 0;

function Filter() {
  draws++;
  const mounted = useRef<number | null>(null);
  if (mounted.current === null) mounted.current = ++mounts;
  const [filter, setFilter] = useKept('filter', 'all');
  const [picked, setPicked] = useState(false);
  useFresh(() => {
    freshes++;
    setPicked(false);
  });
  return (
    <div>
      <span data-testid="filter">{filter}</span>
      <span data-testid="picked">{String(picked)}</span>
      <button type="button" onClick={() => {
        setFilter('saved');
        setPicked(true);
      }}>Saved</button>
    </div>
  );
}

test('a fresh start puts the kept filter back in place, and a second one draws nothing', async () => {
  await render(<KeptPlace page="jobs"><Filter /></KeptPlace>);
  await page.getByRole('button', {name: 'Saved'}).click();
  await expect.element(page.getByTestId('filter')).toHaveTextContent('saved');
  await expect.element(page.getByTestId('picked')).toHaveTextContent('true');

  startFresh('jobs');
  await expect.element(page.getByTestId('filter')).toHaveTextContent('all');
  await expect.element(page.getByTestId('picked')).toHaveTextContent('false');
  expect(mounts).toBe(1);
  expect(freshes).toBe(1);

  const drawn = draws;
  startFresh('jobs');
  await expect.element(page.getByTestId('filter')).toHaveTextContent('all');
  expect(freshes).toBe(2);
  expect(draws).toBe(drawn);
  expect(mounts).toBe(1);
});
